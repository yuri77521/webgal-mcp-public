import { createHash } from 'node:crypto';
import { playbackLines } from '../analysis.js';
import { validateRelativePath } from '../filesystem.js';
import { LIMITS } from '../types.js';
import { MAX_PAGES } from './checks.js';

export type ChoiceTaken = { afterPage: number; index: number; text: string; optionCount: number };
export type TraceOrigin = { scene: string; line: number; settledLine?: number };
export type SourceEvidence = 'linear-prefix' | 'traced-route' | 'direct-jump';

type Cue = { line: number; endLine: number; command: string; id?: string };
type Location = { path: string; revision: string; line: number; endLine: number; cues: Cue[] };
type ParsedLine = ReturnType<typeof playbackLines>[number];
type StoredScene = { revision: string; lines: ParsedLine[]; lineCount: number };
type TracedStep = {
  path: string;
  revision: string;
  line: number;
  endLine: number;
  text: string;
  cues: Cue[];
  transitionMs: number;
  live2d: boolean;
  evidence: SourceEvidence;
};

const CUE_COMMANDS = new Set(['changeFigure', 'changeFigureDiff', 'setTransform', 'changeBg', 'bgm']);
const CUE_RESET_COMMANDS = new Set(['jumpLabel', 'label', 'changeScene', 'callScene', 'choose', 'return']);
const JUMP_COMMANDS = new Set(['changeScene', 'callScene', 'jumpLabel', 'choose', 'return']);
const UNSAFE_COMMANDS = new Set(['if', 'getUserInput', 'end', 'chooseLabel', 'jump', 'call']);
const MAX_TRACE_STEPS = 4096;
const MAX_CALL_STACK = 64;

function resolveSceneTarget(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const stripped = trimmed.startsWith('game/scene/') ? trimmed.slice('game/scene/'.length) : trimmed;
  if (!stripped || /^[a-z]+:/i.test(stripped)) return null;
  try {
    const normalized = validateRelativePath(stripped);
    return normalized && normalized.includes('.') ? normalized : null;
  } catch {
    return null;
  }
}

function parseChooseOptions(raw: string): { text: string; target: string }[] | null {
  if (!raw.trim()) return null;
  const parts = raw.split(/(?<!\\)\|/);
  const options: { text: string; target: string }[] = [];
  for (const part of parts) {
    if (!part || part.includes('->') || part.includes('{') || part.includes('}')) return null;
    const pieces = part.split(/(?<!\\):/);
    if (pieces.length !== 2) return null;
    const text = pieces[0].replace(/\\([|:])/g, '$1').trim();
    const target = pieces[1].replace(/\\([|:])/g, '$1').trim();
    if (!text || !target) return null;
    options.push({ text, target });
  }
  return options.length ? options : null;
}

function findUniqueLabel(lines: ParsedLine[], name: string): { index: number; dynamic: boolean } | null {
  let match: { index: number; dynamic: boolean } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const item = lines[i];
    if (item.command === 'label' && item.text === name) {
      if (match) return null;
      match = { index: i, dynamic: item.dynamic };
    }
  }
  return match;
}

function isLive2dFigure(text: string): boolean {
  return /\.model3?\.json(?:[?#]|$)/i.test(text) && !/[?&]type=spine(?:&|#|$)/i.test(text);
}

// A preloaded scene is not necessarily the current scene. Match only unique
// complete dialogue on a verified deterministic trace from start.txt, never
// preload order or a guessed "current" script.
export class PlaybackSources {
  private readonly revisions = new Map<string, string>();
  private readonly scenes = new Map<string, StoredScene>();
  private readonly byText = new Map<string, Location[]>();
  private total = 0;
  private incomplete = false;

  add(relative: string, raw: Buffer) {
    try {
      const path = validateRelativePath(decodeURIComponent(relative));
      if (!path || raw.length > LIMITS.textBytes) { this.incomplete = true; return; }
      const revision = createHash('sha256').update(raw).digest('hex');
      if (this.revisions.get(path) === revision) return;
      if (this.revisions.has(path) || this.revisions.size >= 64 || this.total + raw.length > 4 * LIMITS.textBytes) {
        this.incomplete = true;
        return;
      }
      this.total += raw.length;
      this.revisions.set(path, revision);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
      const lineCount = text.replaceAll('\r', '').split('\n').length;
      const lines = playbackLines(text, path);
      this.scenes.set(path, { revision, lines, lineCount });
      let cues: Cue[] = [];
      for (const item of lines) {
        const { line, endLine, command, id } = item;
        if (command === 'say') {
          const entries = this.byText.get(item.text) ?? [];
          if (entries.length < 5) entries.push({ path, revision, line, endLine, cues });
          this.byText.set(item.text, entries);
          cues = [];
        } else if (CUE_COMMANDS.has(command)) {
          cues.push({ line, endLine, command, id: typeof id === 'string' ? id.slice(0, 128) : undefined });
          if (cues.length > 12) cues.shift();
        } else if (CUE_RESET_COMMANDS.has(command)) {
          cues = [];
        }
      }
    } catch { this.incomplete = true; }
  }

  sceneLineCount(scenePath: string): number | undefined {
    try {
      const normalized = validateRelativePath(scenePath);
      return this.scenes.get(normalized)?.lineCount;
    } catch {
      return undefined;
    }
  }

  trace(choicesTaken: ChoiceTaken[] = [], maxPages = MAX_PAGES, origin?: TraceOrigin): { steps: TracedStep[]; safe: boolean } {
    if (this.incomplete) return { steps: [], safe: false };
    let scenePath = 'start.txt';
    let scene = this.scenes.get(scenePath);
    let index = 0;
    let cues: Cue[] = [];
    let transitionMs = 0;
    let live2d = false;
    if (origin) {
      if (
        !Number.isInteger(origin.line) ||
        origin.line < 1 ||
        (origin.settledLine !== undefined && (!Number.isInteger(origin.settledLine) || origin.settledLine < origin.line))
      ) {
        return { steps: [], safe: false };
      }
      scenePath = origin.scene;
      scene = this.scenes.get(scenePath);
      if (!scene) return { steps: [], safe: false };
      const startLine = origin.settledLine ?? origin.line;
      if (startLine > scene.lineCount) return { steps: [], safe: false };
      let startIndex = -1;
      for (let i = 0; i < scene.lines.length; i++) {
        const item = scene.lines[i];
        if (item.line < startLine && item.endLine < startLine) {
          if (item.command === 'changeFigure' && isLive2dFigure(item.text)) {
            live2d = true;
          }
          if (item.endLine >= origin.line) {
            if (item.dynamic || UNSAFE_COMMANDS.has(item.command) || JUMP_COMMANDS.has(item.command)) {
              return { steps: [], safe: false };
            }
            if (CUE_COMMANDS.has(item.command)) {
              transitionMs = Math.max(transitionMs, item.transitionMs);
              cues.push({
                line: item.line,
                endLine: item.endLine,
                command: item.command,
                id: typeof item.id === 'string' ? item.id.slice(0, 128) : undefined,
              });
              if (cues.length > 12) cues.shift();
            } else if (item.command === 'label' || item.command === 'say') {
              cues = [];
              transitionMs = 0;
            }
          }
          continue;
        }
        // Covers either item spanning startLine or the first sentence with line >= startLine.
        if (item.line < startLine && (item.dynamic || UNSAFE_COMMANDS.has(item.command) || JUMP_COMMANDS.has(item.command))) {
          return { steps: [], safe: false };
        }
        startIndex = i;
        break;
      }
      if (startIndex < 0) return { steps: [], safe: false };
      index = startIndex;
    }
    if (!scene) return { steps: [], safe: false };

    const steps: TracedStep[] = [];
    const callStack: { scene: string; index: number }[] = [];
    let crossedControlFlow = false;
    let tracedChoices = 0;
    let instructionSteps = 0;
    let safe = true;

    while (steps.length < maxPages) {
      if (++instructionSteps > MAX_TRACE_STEPS) { safe = false; break; }
      if (index >= scene.lines.length) {
        break;
      }
      const item = scene.lines[index];
      const { command, line, endLine, id } = item;

      if (item.dynamic || UNSAFE_COMMANDS.has(command)) {
        safe = false;
        break;
      }

      if (command === 'say') {
        steps.push({
          path: scenePath,
          revision: scene.revision,
          line,
          endLine,
          text: item.text,
          cues,
          transitionMs,
          live2d,
          evidence: origin ? 'direct-jump' : crossedControlFlow ? 'traced-route' : 'linear-prefix',
        });
        cues = [];
        transitionMs = 0;
        index++;
        continue;
      }

      if (CUE_COMMANDS.has(command)) {
        transitionMs = Math.max(transitionMs, item.transitionMs);
        if (command === 'changeFigure' && isLive2dFigure(item.text)) {
          live2d = true;
        }
        cues.push({ line, endLine, command, id: typeof id === 'string' ? id.slice(0, 128) : undefined });
        if (cues.length > 12) cues.shift();
        index++;
        continue;
      }

      if (command === 'label') {
        cues = [];
        transitionMs = 0;
        index++;
        continue;
      }

      if (command === 'changeScene') {
        const target = resolveSceneTarget(item.text);
        const nextScene = target ? this.scenes.get(target) : undefined;
        if (!target || !nextScene) { safe = false; break; }
        callStack.length = 0;
        crossedControlFlow = true;
        cues = [];
        transitionMs = 0;
        scenePath = target;
        scene = nextScene;
        index = 0;
        continue;
      }

      if (command === 'callScene') {
        if (item.hasCallArgs) { safe = false; break; }
        const target = resolveSceneTarget(item.text);
        const nextScene = target ? this.scenes.get(target) : undefined;
        if (!target || !nextScene || callStack.length >= MAX_CALL_STACK) { safe = false; break; }
        callStack.push({ scene: scenePath, index: index + 1 });
        crossedControlFlow = true;
        cues = [];
        transitionMs = 0;
        scenePath = target;
        scene = nextScene;
        index = 0;
        continue;
      }

      if (command === 'return') {
        const frame = callStack.pop();
        const returnScene = frame ? this.scenes.get(frame.scene) : undefined;
        if (!frame || !returnScene) { safe = false; break; }
        crossedControlFlow = true;
        cues = [];
        transitionMs = 0;
        scenePath = frame.scene;
        scene = returnScene;
        index = frame.index;
        continue;
      }

      if (command === 'jumpLabel') {
        const target = findUniqueLabel(scene.lines, item.text);
        if (!target || target.dynamic) { safe = false; break; }
        crossedControlFlow = true;
        cues = [];
        transitionMs = 0;
        index = target.index + 1;
        continue;
      }

      if (command === 'choose') {
        const options = parseChooseOptions(item.text);
        if (!options) { safe = false; break; }
        if (tracedChoices >= choicesTaken.length) break;
        const taken = choicesTaken[tracedChoices];
        if (
          taken.afterPage !== steps.length ||
          taken.optionCount !== options.length ||
          !Number.isInteger(taken.index) ||
          taken.index < 1 ||
          taken.index > options.length ||
          taken.text !== options[taken.index - 1].text
        ) {
          safe = false;
          break;
        }
        tracedChoices++;
        crossedControlFlow = true;
        cues = [];
        transitionMs = 0;
        const rawTarget = options[taken.index - 1].target;
        if (rawTarget.includes('.')) {
          const target = resolveSceneTarget(rawTarget);
          const nextScene = target ? this.scenes.get(target) : undefined;
          if (!target || !nextScene) { safe = false; break; }
          callStack.length = 0;
          scenePath = target;
          scene = nextScene;
          index = 0;
        } else {
          const target = findUniqueLabel(scene.lines, rawTarget);
          if (!target || target.dynamic) { safe = false; break; }
          index = target.index + 1;
        }
        continue;
      }

      // setVar (non-dynamic), comment, and non-branching commands advance sequentially.
      index++;
    }

    return { steps, safe };
  }

  // Only apply timing from the verified deterministic trace, never from a preloaded branch.
  transitionFor(text: string, previous: string[], choicesTaken: ChoiceTaken[] = [], origin?: TraceOrigin) {
    const { steps } = this.trace(choicesTaken, Math.max(MAX_PAGES, previous.length + 1), origin);
    const cue = steps[previous.length];
    return cue?.text === text && previous.every((value, i) => steps[i]?.text === value)
      ? cue.transitionMs : 0;
  }

  // Only report Live2D usage from the verified deterministic trace.
  hasLive2dOnOpening(text: string, previous: string[], choicesTaken: ChoiceTaken[] = [], origin?: TraceOrigin): boolean {
    if (this.incomplete) return false;
    const { steps } = this.trace(choicesTaken, Math.max(MAX_PAGES, previous.length + 1), origin);
    const cue = steps[previous.length];
    return !!cue?.live2d && cue.text === text &&
      previous.every((value, i) => steps[i]?.text === value);
  }

  locate(text: string, previous: string[] = [], choicesTaken: ChoiceTaken[] = [], origin?: TraceOrigin) {
    const candidates = this.byText.get(text) ?? [];
    const { steps } = this.trace(choicesTaken, Math.max(MAX_PAGES, previous.length + 1), origin);
    const index = previous.length;
    const step = steps[index];
    const aligned = candidates.length === 1 && !!step &&
      step.path === candidates[0].path &&
      step.line === candidates[0].line &&
      step.text === text &&
      previous.every((value, i) => value === steps[i]?.text);
    const status = this.incomplete ? 'incomplete' : candidates.length === 0 ? 'unmatched'
      : candidates.length > 1 ? 'ambiguous' : aligned ? 'unique' : 'unverified';
    return { status, candidates, evidence: status === 'unique' ? step.evidence : undefined };
  }
}
