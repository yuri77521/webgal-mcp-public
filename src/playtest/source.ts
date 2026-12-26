import { createHash } from 'node:crypto';
import { playbackLines } from '../analysis.js';
import { validateRelativePath } from '../filesystem.js';
import { LIMITS } from '../types.js';

type Cue = { line: number; endLine: number; command: string; id?: string };
type Location = { path: string; revision: string; line: number; endLine: number; cues: Cue[] };

// A preloaded scene is not necessarily the current scene. Match only unique
// complete dialogue, never request order or a guessed "current" script.
export class PlaybackSources {
  private readonly revisions = new Map<string, string>();
  private readonly byText = new Map<string, Location[]>();
  private readonly opening: { text: string; line: number; transitionMs: number; live2d: boolean }[] = [];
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
      let cues: Cue[] = [];
      let transitionMs = 0;
      let live2d = false;
      let linear = path === 'start.txt';
      for (const item of playbackLines(text, path)) {
        const { line, endLine, command, id } = item;
        if (item.dynamic || ['jumpLabel', 'label', 'changeScene', 'callScene', 'choose', 'end', 'jump', 'call'].includes(command)) {
          linear = false;
        }
        if (command === 'say') {
          if (linear) this.opening.push({ text: item.text, line, transitionMs, live2d });
          transitionMs = 0;
          const entries = this.byText.get(item.text) ?? [];
          if (entries.length < 5) entries.push({ path, revision, line, endLine, cues });
          this.byText.set(item.text, entries);
          cues = [];
        } else if (['changeFigure', 'changeFigureDiff', 'setTransform', 'changeBg'].includes(command)) {
          transitionMs = Math.max(transitionMs, item.transitionMs);
          if (linear && command === 'changeFigure' &&
              /\.model3?\.json(?:[?#]|$)/i.test(item.text) &&
              !/[?&]type=spine(?:&|#|$)/i.test(item.text)) {
            live2d = true;
          }
          cues.push({ line, endLine, command, id: typeof id === 'string' ? id.slice(0, 128) : undefined });
          if (cues.length > 12) cues.shift();
        } else if (['jumpLabel', 'label', 'changeScene', 'callScene', 'choose'].includes(command)) {
          cues = [];
        }
      }
    } catch { this.incomplete = true; }
  }

  // Only apply timing from the observed opening, never from a preloaded branch.
  transitionFor(text: string, previous: string[]) {
    const cue = this.opening[previous.length];
    return cue?.text === text && previous.every((value, i) => this.opening[i]?.text === value)
      ? cue.transitionMs : 0;
  }

  // Only report Live2D usage from the verified linear opening prefix.
  hasLive2dOnOpening(text: string, previous: string[]): boolean {
    const cue = this.opening[previous.length];
    return !this.incomplete && !!cue?.live2d && cue.text === text &&
      previous.every((value, i) => this.opening[i]?.text === value);
  }

  locate(text: string, previous: string[] = []) {
    const candidates = this.byText.get(text) ?? [];
    // Replay evidence is deliberately limited to the static opening. The order
    // in which the browser preloads other scenes is not an execution trace.
    const index = previous.length;
    const aligned = candidates.length === 1 && candidates[0].path === 'start.txt' &&
      this.opening[index]?.line === candidates[0].line &&
      previous.every((value, i) => value === this.opening[i]?.text);
    const status = this.incomplete ? 'incomplete' : candidates.length === 0 ? 'unmatched'
      : candidates.length > 1 ? 'ambiguous' : aligned ? 'unique' : 'unverified';
    return { status, candidates, evidence: status === 'unique' ? 'linear-prefix' : undefined };
  }
}
