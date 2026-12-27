import { constants as fsConstants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import SceneParserImport, {
  ADD_NEXT_ARG_LIST,
  SCRIPT_CONFIG,
} from 'webgal-parser';
import { AppError } from './errors.js';
import { validateRelativePath } from './filesystem.js';
import { LIMITS } from './types.js';
import type { Live2dSceneCheck, Live2dSceneIssue } from './live2d/scene.js';

const SceneParserCtor = (
  typeof SceneParserImport === 'function'
    ? SceneParserImport
    : (SceneParserImport as unknown as { default: typeof SceneParserImport }).default
) as typeof SceneParserImport;

const ASSET_FOLDERS = [
  'background',
  'bgm',
  'figure',
  'scene',
  'tex',
  'vocal',
  'video',
] as const;

const COMMAND_NAME_BY_TYPE = new Map<number, string>(
  (SCRIPT_CONFIG as Array<{ scriptString: string; scriptType: number }>).map(
    ({ scriptString, scriptType }) => [scriptType, scriptString],
  ),
);

export const KNOWN_CONFIG_KEYS = new Set([
  'Game_name',
  'Game_key',
  'Description',
  'Package_name',
  'Steam_AppID',
  'Cubism_Memory_Reserved_Size_MB',
  'Title_img',
  'Title_bgm',
  'Title_logos',
  'Game_Logo',
  'Show_panic',
  'Enable_Appreciation',
  'Enable_flowchart',
  'Flowchart_Locked_Node_Visibility',
  'Enable_Continue',
  'Default_Language',
  'Textbox_theme',
  'Max_line',
  'Line_height',
  'Legacy_Expression_Blend_Mode',
]);

const REFERENCE_KIND_BY_COMMAND = new Map<string, ReferenceKind>([
  ['changeBg', 'background'],
  ['changeFigure', 'figure'],
  ['changeFigureDiff', 'figure'],
  ['miniAvatar', 'figure'],
  ['bgm', 'bgm'],
  ['playVideo', 'video'],
  ['changeScene', 'scene'],
  ['callScene', 'scene'],
  ['playEffect', 'vocal'],
  ['unlockCg', 'background'],
  ['unlockBgm', 'bgm'],
]);

const MANUAL_REFERENCE_COMMANDS = new Set([
  'playEffect',
  'unlockCg',
  'unlockBgm',
]);

const UNSUPPORTED_REFERENCE_COMMANDS = new Set([
  'character',
  'pixiPerform',
  'pixiInit',
  'setComplexAnimation',
  'setFilter',
  'setAnimation',
  'setTempAnimation',
  'setTransition',
  'applyStyle',
]);

const MAX_REFERENCE_PATH_CHARS = 2048;
const MAX_REFERENCE_DISPLAY_CHARS = 512;
const MAX_CONFIG_VALUE_CHARS = 2048;
const AUDIO_HEADER_BYTES = 16;
const MIN_COMPRESSED_AUDIO_BYTES = 4096;
const AUDIO_EXTENSIONS = new Set(['.ogg', '.mp3', '.wav', '.flac', '.opus']);
const AUDIO_FLAG_EXTENSION_RE = /\.(?:ogg|mp3|wav|flac|opus)$/i;
const RAW_AUDIO_OPTION_RE = /\s-([^\s=;]+)(?:=([^\s;]*))?(?=\s|$)/g;

const FIGURE_POSITIONS: ReadonlyArray<readonly [string, string]> = [
  ['left13', 'fig-left13'],
  ['right13', 'fig-right13'],
  ['left14', 'fig-left14'],
  ['right14', 'fig-right14'],
  ['left', 'fig-left'],
  ['right', 'fig-right'],
  ['center', 'fig-center'],
];

const KNOWN_COMMAND_OPTIONS = new Map<string, ReadonlySet<string>>([
  ['say', new Set(['speaker', 'vocal', 'volume', 'figureId', 'left', 'right', 'center', 'left13', 'right13', 'left14', 'right14', 'notend', 'concat', 'continue', 'next', 'when', 'clear', 'fontSize'])],
  ['changeBg', new Set(['next', 'when', 'transform', 'enter', 'exit', 'enterDuration', 'exitDuration', 'ease', 'unlockname', 'series', 'duration', 'order', 'ignoreDefault'])],
  ['changeFigure', new Set(['id', 'left', 'center', 'right', 'left13', 'right13', 'left14', 'right14', 'next', 'when', 'transform', 'enter', 'exit', 'enterDuration', 'exitDuration', 'ease', 'motion', 'expression', 'bounds', 'zIndex', 'blink', 'focus', 'blendMode', 'mouthOpen', 'mouthHalfOpen', 'mouthClose', 'eyesOpen', 'eyesClose', 'none', 'duration', 'animationFlag', 'skin', 'ignoreDefault', 'clear'])],
  ['changeFigureDiff', new Set(['id', 'left', 'center', 'right', 'left13', 'right13', 'left14', 'right14', 'next', 'when', 'animationFlag', 'continue', 'mouthOpen', 'mouthHalfOpen', 'mouthClose', 'eyesOpen', 'eyesClose'])],
  ['setTransform', new Set(['target', 'duration', 'ease', 'keep', 'writeDefault', 'next', 'when', 'parallel', 'transformFrom', 'ignoreDefault'])],
  ['bgm', new Set(['next', 'when', 'volume', 'enter', 'unlockname', 'series'])],
  ['playEffect', new Set(['next', 'when', 'volume', 'id', 'loop'])],
  ['miniAvatar', new Set(['next', 'when'])],
  ['playVideo', new Set(['next', 'when', 'skipOff'])],
  ['unlockCg', new Set(['next', 'when', 'name', 'series', 'order'])],
  ['unlockBgm', new Set(['next', 'when', 'name', 'series'])],
  ['changeScene', new Set(['when', 'next'])],
  ['callScene', new Set(['when', 'next'])],
  ['jumpLabel', new Set(['when', 'next'])],
  ['choose', new Set(['when'])],
  ['setVar', new Set(['next', 'when', 'global', 'local'])],
  ['label', new Set(['next', 'when'])],
]);

export interface AudioHeaderInfo {
  bytes: number;
  header: Buffer;
}

export type AudioInspector = (
  projectRelativePath: string,
) => Promise<AudioHeaderInfo | null>;

export interface AnalyzeSceneOptions {
  checkpoint?: () => void;
  onResponseTruncated?: () => void;
  checkLive2d?: Live2dSceneCheck;
  inspectAudio?: AudioInspector;
  includeInfo?: boolean;
}

type Severity = 'error' | 'warning' | 'info';
type ReferenceKind =
  | 'background'
  | 'bgm'
  | 'figure'
  | 'scene'
  | 'tex'
  | 'vocal'
  | 'video'
  | 'unknown';
type UnresolvedReason =
  | 'missing'
  | 'dynamic'
  | 'remote-url'
  | 'none'
  | 'invalid-path'
  | 'check-failed'
  | 'unsupported-static-semantics'
  | 'complex-character-dependency';

export interface Diagnostic {
  startLine: number;
  endLine: number;
  message: string;
  severity: Severity;
  code: string;
}

export interface StaticReference {
  path: string;
  kind: ReferenceKind;
  startLine: number;
  endLine: number;
  exists: boolean;
}

export interface UnresolvedReference {
  value: string;
  kind: ReferenceKind;
  startLine: number;
  endLine: number;
  reason: UnresolvedReason;
}

export interface SentenceSummary {
  startLine: number;
  endLine: number;
  command: string;
}

export interface ConfigItemSummary {
  line: number;
  command: string;
  args: Array<string>;
  options: Array<{ key: string; value: string | number | boolean }>;
  known: boolean;
  duplicateOfLine?: number;
}

export interface SceneAnalysis {
  sentenceCount: number;
  sentences: SentenceSummary[];
  diagnostics: Diagnostic[];
  staticReferences: StaticReference[];
  unresolvedReferences: UnresolvedReference[];
  live2dIssues: Live2dSceneIssue[];
  limitations: string[];
}

export interface ConfigAnalysis {
  itemCount: number;
  items: ConfigItemSummary[];
  diagnostics: Diagnostic[];
  limitations: string[];
}

interface ParsedAsset {
  url: string;
  type: number;
}

interface ParsedSentence {
  command: number;
  commandRaw: string;
  content: string;
  args: { key: string; value: string | number | boolean }[];
  sentenceAssets: ParsedAsset[];
  subScene: string[];
  startLine: number;
  endLine: number;
  isLineBreakHolder: boolean;
}

interface ParsedScene {
  sentenceList: ParsedSentence[];
}

interface ParsedConfigItem {
  command: string;
  args: string[];
  options: Array<{ key: string; value: string | number | boolean }>;
}

type WebgalConfig = ParsedConfigItem[];

const parser = new SceneParserCtor(
  () => {},
  (fileName: string, assetType: number) => {
    if (isRemoteUrl(fileName)) {
      return fileName;
    }
    const folder = ASSET_FOLDERS[assetType] ?? 'unknown';
    return `game/${folder}/${fileName}`;
  },
  ADD_NEXT_ARG_LIST,
  SCRIPT_CONFIG,
);

// Keep the physical line numbers and exact parser semantics used by scene_validate.
export function playbackLines(text: string, scenePath: string) {
  ensureTextWithinLimit(text, 'Scene text');
  const name = normalizeScenePath(scenePath);
  const scene = parser.parse(stripBom(text), name, `game/scene/${name}`) as unknown as ParsedScene;
  return scene.sentenceList.filter(s => !s.isLineBreakHolder).map(s => {
    const command = COMMAND_NAME_BY_TYPE.get(s.command) ?? s.commandRaw;
    return {
      line: s.startLine + 1, endLine: s.endLine + 1,
      command,
      text: s.content.trim(),
      transitionMs: s.args.reduce((max, arg) =>
        ['duration', 'enterDuration', 'exitDuration'].includes(arg.key) && typeof arg.value === 'number'
          ? Math.max(max, arg.value) : max, 0),
      hasCallArgs: command === 'callScene' && s.args.some(arg => arg.key !== 'next'),
      dynamic: hasDynamicToken(s.content) || s.args.some(arg =>
        ['when', 'concat', 'continue', 'notend'].includes(arg.key) || (arg.key === 'next' && s.command === 0) ||
        (typeof arg.value === 'string' && hasDynamicToken(arg.value))),
      id: s.args.find(arg => arg.key === 'id')?.value,
    };
  });
}

function casefoldPath(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function isWithinRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  const comparable = casefoldPath(relative);
  return comparable === ''
    || (!path.isAbsolute(relative)
      && comparable !== '..'
      && !comparable.startsWith(`..${path.sep}`));
}

function sameFileIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.birthtimeNs === right.birthtimeNs
    && left.size === right.size
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

export async function readAudioHeaderSafe(
  projectRoot: string,
  projectRelativePath: string,
): Promise<AudioHeaderInfo | null> {
  const validated = validateRelativePath(projectRelativePath);
  if (validated === '') {
    return null;
  }
  const expectedRoot = path.resolve(projectRoot);
  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(expectedRoot);
    if (casefoldPath(path.resolve(canonicalRoot)) !== casefoldPath(expectedRoot)) {
      return null;
    }
    if (!(await stat(canonicalRoot)).isDirectory()) {
      return null;
    }
  } catch {
    return null;
  }

  let current = canonicalRoot;
  let leafStat: BigIntStats | undefined;
  const segments = validated.split('/');
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    try {
      const entryStat = await lstat(current, { bigint: true });
      if (entryStat.isSymbolicLink()) {
        return null;
      }
      if (index === segments.length - 1) {
        if (!entryStat.isFile()) {
          return null;
        }
        leafStat = entryStat;
      }
    } catch {
      return null;
    }
  }
  if (!leafStat) {
    return null;
  }

  let target: string;
  try {
    target = await realpath(current);
  } catch {
    return null;
  }
  if (!isWithinRoot(canonicalRoot, target)) {
    return null;
  }

  const openFlags = process.platform === 'win32'
    ? 'r'
    : fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(target, openFlags);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || !sameFileIdentity(leafStat, before)) {
      return null;
    }
    const afterOpen = await realpath(target);
    if (casefoldPath(path.resolve(afterOpen)) !== casefoldPath(path.resolve(target))
      || !isWithinRoot(canonicalRoot, afterOpen)) {
      return null;
    }

    const toRead = Math.min(AUDIO_HEADER_BYTES, Number(before.size));
    let header: Buffer;
    if (toRead <= 0) {
      header = Buffer.alloc(0);
    } else {
      const buf = Buffer.allocUnsafe(toRead);
      let offset = 0;
      while (offset < toRead) {
        const { bytesRead } = await handle.read(buf, offset, toRead - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      header = buf.subarray(0, offset);
    }

    const after = await handle.stat({ bigint: true });
    if (!sameFileIdentity(before, after)) {
      return null;
    }
    return { bytes: Number(before.size), header };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function analyzeScene(
  text: string,
  scenePath: string,
  exists: (projectRelativePath: string) => Promise<boolean>,
  {
    checkpoint,
    onResponseTruncated,
    checkLive2d,
    inspectAudio,
    includeInfo = false,
  }: AnalyzeSceneOptions = {},
): Promise<SceneAnalysis> {
  checkpoint?.();
  ensureTextWithinLimit(text, 'Scene text');
  if (typeof exists !== 'function') {
    throw new AppError('INVALID_ARGUMENT', 'exists must be a function.');
  }

  const normalizedScenePath = normalizeScenePath(scenePath);
  const parseText = stripBom(text);
  const scene = parser.parse(
    parseText,
    normalizedScenePath,
    `game/scene/${normalizedScenePath}`,
  ) as unknown as ParsedScene;
  const sceneLines = parseText.replaceAll('\r', '').split('\n');
  const sentences = scene.sentenceList.filter(
    (sentence) => !sentence.isLineBreakHolder,
  );
  const diagnostics: Diagnostic[] = [];
  const staticReferences: StaticReference[] = [];
  const unresolvedReferences: UnresolvedReference[] = [];
  const existenceCache = new Map<string, Promise<boolean>>();
  const audioCache = new Map<string, Promise<AudioHeaderInfo | null>>();
  const transformedTargets = new Set<string>();
  const figureAssets = new Map<string, string>();
  const live2dIssues: Live2dSceneIssue[] = [];
  const live2dIssueLimit = 128;
  let live2dTruncated = false;

  for (let i = 0; i < sentences.length; i += 1) {
    const sentence = sentences[i];
    checkpoint?.();
    const startLine = sentence.startLine + 1;
    const endLine = sentence.endLine + 1;
    const commandName = COMMAND_NAME_BY_TYPE.get(sentence.command) ?? sentence.commandRaw;
    const rawContent = rawSentenceContent(sceneLines, sentence);

    checkOptionFlags(commandName, sentence, sceneLines, startLine, endLine, diagnostics);

    if (commandName === 'setTransform') {
      transformedTargets.add(transformTargetOf(sentence));
    } else if (commandName === 'changeFigure') {
      const target = figureTargetOf(sentence);
      const hasClear = Boolean(sentence.args.find((arg) => arg.key === 'clear')?.value);
      const isNone = rawContent.toLowerCase() === 'none';
      if (hasClear || isNone) {
        transformedTargets.delete(target);
        figureAssets.delete(target);
      } else if (rawContent !== '') {
        const assetIdentity = (sentence.content || rawContent).trim();
        const previousIdentity = figureAssets.get(target);
        if (previousIdentity !== undefined && previousIdentity !== assetIdentity) {
          transformedTargets.delete(target);
        }
        figureAssets.set(target, assetIdentity);
      }
    } else if (commandName === 'changeFigureDiff') {
      const target = figureTargetOf(sentence);
      if (transformedTargets.has(target)) {
        const next = nextNonCommentSentence(sentences, i + 1);
        const nextIsMatchingTransform = next !== undefined
          && (COMMAND_NAME_BY_TYPE.get(next.command) ?? next.commandRaw) === 'setTransform'
          && transformTargetOf(next) === target;
        if (!nextIsMatchingTransform) {
          addDiagnostic(diagnostics, {
            startLine,
            endLine,
            severity: 'warning',
            code: 'FIGURE_DIFF_TRANSFORM_RESET_RISK',
            message: `changeFigureDiff on target "${target}" follows setTransform without an immediate matching setTransform; WebGAL 4.6.7 Ctrl fast-forward may reset its position/scale. Prefer paired changeFigure + setTransform -duration=0 -keep -next.`,
          });
        }
      }
    }

    if (checkLive2d && !live2dTruncated && sentence.commandRaw === 'changeFigure'
      && rawContent.toLowerCase().endsWith('.json')) {
      const issues = await checkLive2d({
        rawPath: rawContent,
        dynamicPath: hasDynamicToken(rawContent),
        line: startLine,
        endLine,
        motion: sentence.args.find(arg => arg.key === 'motion')?.value,
        expression: sentence.args.find(arg => arg.key === 'expression')?.value,
      });
      const available = live2dIssueLimit - live2dIssues.length;
      live2dIssues.push(...issues.slice(0, available));
      if (issues.length > available || issues.some(issue => ['MODEL_INSPECTION_LIMIT', 'FILE_TOO_LARGE'].includes(issue.code))) {
        live2dTruncated = issues.length > available;
        onResponseTruncated?.();
      }
    }
    for (const asset of sentence.sentenceAssets) {
      checkpoint?.();
      const kind = assetKind(asset.type);
      await classifyAndRecordReference(
        asset.url,
        kind,
        startLine,
        endLine,
        rawContent,
        exists,
        existenceCache,
        staticReferences,
        unresolvedReferences,
        diagnostics,
        includeInfo,
        inspectAudio,
        audioCache,
      );
    }

    for (const subScene of sentence.subScene) {
      checkpoint?.();
      await classifyAndRecordReference(
        subScene,
        'scene',
        startLine,
        endLine,
        rawContent,
        exists,
        existenceCache,
        staticReferences,
        unresolvedReferences,
        diagnostics,
        includeInfo,
        inspectAudio,
        audioCache,
      );
    }

    const manualKind = REFERENCE_KIND_BY_COMMAND.get(sentence.commandRaw);
    if (manualKind && MANUAL_REFERENCE_COMMANDS.has(sentence.commandRaw)) {
      await classifyAndRecordReference(
        sentence.content,
        manualKind,
        startLine,
        endLine,
        rawContent,
        exists,
        existenceCache,
        staticReferences,
        unresolvedReferences,
        diagnostics,
        includeInfo,
        inspectAudio,
        audioCache,
      );
    } else if (
      manualKind &&
      sentence.content === '' &&
      rawContent.trim().toLowerCase() === 'none'
    ) {
      addUnresolved(
        unresolvedReferences,
        diagnostics,
        {
          value: 'none',
          kind: manualKind,
          startLine,
          endLine,
          reason: 'none',
        },
        includeInfo,
      );
    }

    if (
      sentence.commandRaw === 'character' &&
      sentence.content !== '' &&
      sentence.content.toLowerCase() !== 'none'
    ) {
      addUnresolved(
        unresolvedReferences,
        diagnostics,
        {
          value: displayValue(sentence.content),
          kind: 'figure',
          startLine,
          endLine,
          reason: 'complex-character-dependency',
        },
        includeInfo,
      );
    } else if (
      UNSUPPORTED_REFERENCE_COMMANDS.has(sentence.commandRaw) &&
      sentence.content !== '' &&
      sentence.content.toLowerCase() !== 'none'
    ) {
      addUnresolved(
        unresolvedReferences,
        diagnostics,
        {
          value: displayValue(sentence.content),
          kind: 'unknown',
          startLine,
          endLine,
          reason: 'unsupported-static-semantics',
        },
        includeInfo,
      );
    }
  }

  checkpoint?.();
  const limitations = [
    'Static analysis only; a successful parse does not prove the scene will run.',
    'Remote URLs are not fetched and are reported as unresolved.',
    'Dynamic references are not resolved and are not treated as missing local files.',
    'Explicit none values are not treated as missing files.',
    'Unsafe or ambiguous paths are not passed to the existence callback.',
    'Speaker names and unknown command names are not treated as invalid.',
    'Character templates and commands without static reference semantics are only partially analyzed.',
    'Existence checks use the supplied project-relative callback and do not inspect editor buffers.',
  ];

  const sentenceSummaries = sentences
    .slice(0, LIMITS.entries)
    .map((sentence) => ({
      startLine: sentence.startLine + 1,
      endLine: sentence.endLine + 1,
      command:
        COMMAND_NAME_BY_TYPE.get(sentence.command) ?? sentence.commandRaw,
    }));
  if (sentences.length > sentenceSummaries.length) {
    limitations.push(
      `Sentence summaries were truncated at the ${LIMITS.entries}-entry limit.`,
    );
  }
  if (live2dTruncated) limitations.push('Live2D diagnostics reached the per-scene limit.');

  const result: SceneAnalysis = {
    sentenceCount: sentences.length,
    sentences: sentenceSummaries,
    diagnostics,
    staticReferences,
    unresolvedReferences,
    live2dIssues,
    limitations,
  };
  return enforceResponseLimit(result, [
    'sentences',
    'diagnostics',
    'staticReferences',
    'unresolvedReferences',
    'live2dIssues',
  ], onResponseTruncated);
}

export function parseGameConfig(text: string): ConfigAnalysis {
  ensureTextWithinLimit(text, 'Game config text');

  const parseText = stripBom(text);
  const parsedItems = parser.parseConfig(parseText) as unknown as WebgalConfig;
  const lines = parseText.replaceAll('\r', '').split('\n');
  const items: ConfigItemSummary[] = [];
  const diagnostics: Diagnostic[] = [];
  const seenCommands = new Map<string, number>();
  let parsedIndex = 0;
  let truncatedValue = false;

  for (let index = 0; index < lines.length; index += 1) {
    const lineItems = parser.parseConfig(lines[index]) as unknown as WebgalConfig;
    if (lineItems.length === 0) {
      continue;
    }
    const parsed = parsedItems[parsedIndex] ?? lineItems[0];
    parsedIndex += 1;
    const line = index + 1;
    const duplicateOfLine = seenCommands.get(parsed.command);
    if (duplicateOfLine === undefined) {
      seenCommands.set(parsed.command, line);
    } else {
      diagnostics.push({
        startLine: line,
        endLine: line,
        message: `Duplicate configuration key "${parsed.command}" was first defined at line ${duplicateOfLine}.`,
        severity: 'warning',
        code: 'CONFIG_DUPLICATE_KEY',
      });
    }

    const safeArgs = parsed.args.map((value: string) => {
      const sanitized = sanitizeConfigString(value);
      truncatedValue ||= sanitized.truncated;
      return sanitized.value;
    });
    const safeOptions = parsed.options.map(
      (option: { key: string; value: string | number | boolean }) => {
      const sanitized = sanitizeConfigValue(option.value);
      truncatedValue ||= sanitized.truncated;
      return { key: option.key, value: sanitized.value };
      },
    );

    items.push({
      line,
      command: parsed.command,
      args: safeArgs,
      options: safeOptions,
      known: KNOWN_CONFIG_KEYS.has(parsed.command),
      ...(duplicateOfLine === undefined ? {} : { duplicateOfLine }),
    });
  }

  const limitations = [
    'The original configuration text is returned separately by the server and is not rewritten here.',
    'Unknown keys are marked but retained because WebGAL may use arbitrary global configuration keys.',
    'Duplicate keys are reported because consumers may disagree about which occurrence wins.',
  ];
  if (truncatedValue) {
    limitations.push(
      `Configuration values longer than ${MAX_CONFIG_VALUE_CHARS} characters were truncated in this analysis result.`,
    );
  }
  if (items.length > LIMITS.entries) {
    limitations.push(
      `Configuration items were truncated at the ${LIMITS.entries}-entry limit.`,
    );
  }

  const result: ConfigAnalysis = {
    itemCount: parsedItems.length,
    items: items.slice(0, LIMITS.entries),
    diagnostics,
    limitations,
  };
  return enforceResponseLimit(result, ['items', 'diagnostics']);
}

async function classifyAndRecordReference(
  value: string,
  kind: ReferenceKind,
  startLine: number,
  endLine: number,
  rawContent: string,
  exists: (projectRelativePath: string) => Promise<boolean>,
  existenceCache: Map<string, Promise<boolean>>,
  staticReferences: StaticReference[],
  unresolvedReferences: UnresolvedReference[],
  diagnostics: Diagnostic[],
  includeInfo: boolean,
  inspectAudio?: AudioInspector,
  audioCache?: Map<string, Promise<AudioHeaderInfo | null>>,
): Promise<void> {
  const classification = classifyReference(value, rawContent);
  if (classification.type === 'empty') {
    return;
  }
  if (classification.type !== 'local') {
    addUnresolved(
      unresolvedReferences,
      diagnostics,
      {
        value: displayValue(classification.value),
        kind,
        startLine,
        endLine,
        reason: classification.reason,
      },
      includeInfo,
    );
    return;
  }

  let present: boolean;
  try {
    let pending = existenceCache.get(classification.path);
    if (!pending) {
      pending = Promise.resolve(exists(classification.path)).then(Boolean);
      existenceCache.set(classification.path, pending);
    }
    present = await pending;
  } catch {
    addUnresolved(
      unresolvedReferences,
      diagnostics,
      {
        value: displayValue(classification.path),
        kind,
        startLine,
        endLine,
        reason: 'check-failed',
      },
      includeInfo,
    );
    return;
  }

  addStaticReference(staticReferences, {
    path: classification.path,
    kind,
    startLine,
    endLine,
    exists: present,
  });
  if (!present) {
    addUnresolved(
      unresolvedReferences,
      diagnostics,
      {
        value: classification.path,
        kind,
        startLine,
        endLine,
        reason: 'missing',
      },
      includeInfo,
    );
    return;
  }

  if (inspectAudio && audioCache && (kind === 'vocal' || kind === 'bgm')) {
    const ext = path.posix.extname(classification.path).toLowerCase();
    if (AUDIO_EXTENSIONS.has(ext)) {
      let pending = audioCache.get(classification.path);
      if (!pending) {
        pending = Promise.resolve()
          .then(() => inspectAudio(classification.path))
          .catch(() => null);
        audioCache.set(classification.path, pending);
      }
      const info = await pending;
      if (info) {
        checkAudioHeader(classification.path, ext, info, startLine, endLine, diagnostics);
      }
    }
  }
}

function classifyReference(
  value: string,
  rawContent: string,
):
  | { type: 'empty' }
  | { type: 'local'; path: string }
  | { type: 'non-local'; value: string; reason: UnresolvedReason } {
  const trimmed = value.trim();
  if (trimmed === '') {
    return rawContent.trim().toLowerCase() === 'none'
      ? { type: 'non-local', value: 'none', reason: 'none' }
      : { type: 'empty' };
  }
  if (trimmed.toLowerCase() === 'none') {
    return { type: 'non-local', value: 'none', reason: 'none' };
  }
  if (isRemoteUrl(trimmed)) {
    return { type: 'non-local', value: trimmed, reason: 'remote-url' };
  }
  if (hasDynamicToken(trimmed)) {
    return { type: 'non-local', value: trimmed, reason: 'dynamic' };
  }
  const normalized = normalizeGamePath(trimmed);
  if (!normalized) {
    return { type: 'non-local', value: trimmed, reason: 'invalid-path' };
  }
  return { type: 'local', path: normalized };
}

function addStaticReference(
  references: StaticReference[],
  reference: StaticReference,
): void {
  if (
    references.some(
      (existing) =>
        existing.path === reference.path &&
        existing.kind === reference.kind &&
        existing.startLine === reference.startLine &&
        existing.endLine === reference.endLine &&
        existing.exists === reference.exists,
    )
  ) {
    return;
  }
  references.push(reference);
}

function addDiagnostic(diagnostics: Diagnostic[], diagnostic: Diagnostic): void {
  if (
    !diagnostics.some(
      (existing) =>
        existing.code === diagnostic.code &&
        existing.startLine === diagnostic.startLine &&
        existing.endLine === diagnostic.endLine &&
        existing.message === diagnostic.message,
    )
  ) {
    diagnostics.push(diagnostic);
  }
}

function levenshtein(left: string, right: string): number {
  const m = left.length;
  const n = right.length;
  const prev = Array.from({ length: n + 1 }, (_, index) => index);
  const curr = new Array<number>(n + 1);
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j += 1) {
      prev[j] = curr[j];
    }
  }
  return prev[n];
}

function closestOption(key: string, allowed: ReadonlySet<string>): string | undefined {
  let best: string | undefined;
  let bestDistance = 3;
  const folded = key.toLowerCase();
  for (const candidate of allowed) {
    const distance = levenshtein(folded, candidate.toLowerCase());
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best;
}

function checkOptionFlags(
  commandName: string,
  sentence: ParsedSentence,
  sceneLines: string[],
  startLine: number,
  endLine: number,
  diagnostics: Diagnostic[],
): void {
  const allowed = KNOWN_COMMAND_OPTIONS.get(commandName);
  if (!allowed) {
    return;
  }

  const raw = sceneLines
    .slice(sentence.startLine, sentence.endLine + 1)
    .join('\n')
    .split(/(?<!\\);/, 1)[0] ?? '';
  const colon = raw.indexOf(':');
  const body = colon >= 0 ? raw.slice(colon + 1) : raw;
  const rawAudioOptions: Array<{ token: string; value?: string; suffix: string }> = [];
  RAW_AUDIO_OPTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = RAW_AUDIO_OPTION_RE.exec(body)) !== null) {
    const token = match[1];
    if (AUDIO_FLAG_EXTENSION_RE.test(token)) {
      const value = match[2];
      rawAudioOptions.push({
        token,
        value,
        suffix: value === undefined ? token : `${token}=${value}`,
      });
    }
  }

  for (const arg of sentence.args) {
    if (allowed.has(arg.key)) {
      continue;
    }
    if (arg.key === 'vocal' && typeof arg.value === 'string') {
      const rewritten = rawAudioOptions.find((entry) => arg.value === entry.suffix || String(arg.value).endsWith(`/${entry.suffix}`));
      if (rewritten) {
        continue;
      }
    }
    const hint = AUDIO_FLAG_EXTENSION_RE.test(arg.key)
      ? 'did you omit "-vocal="?'
      : (() => {
        const closest = closestOption(arg.key, allowed);
        return closest ? `did you mean "-${closest}"?` : undefined;
      })();
    addDiagnostic(diagnostics, {
      startLine,
      endLine,
      severity: 'warning',
      code: 'UNKNOWN_OPTION_FLAG',
      message: `Unknown option flag "-${arg.key}" for command "${commandName}"${hint ? `; ${hint}` : '.'}`,
    });
  }

  for (const entry of rawAudioOptions) {
    if (commandName === 'say') {
      addDiagnostic(diagnostics, {
        startLine,
        endLine,
        severity: 'warning',
        code: 'UNKNOWN_OPTION_FLAG',
        message: entry.value === undefined
          ? `Option "-${entry.token}" is missing a flag key; did you mean "-vocal=${entry.token}"?`
          : `Option "-${entry.suffix}" uses a filename as a flag key; did you mean "-vocal=${entry.token}"?`,
      });
    } else {
      addDiagnostic(diagnostics, {
        startLine,
        endLine,
        severity: 'warning',
        code: 'UNKNOWN_OPTION_FLAG',
        message: `Unknown option flag "-${entry.token}" for command "${commandName}".`,
      });
    }
  }
}

function hasValidAudioHeader(ext: string, bytes: number, header: Buffer): boolean {
  if (bytes <= 0) {
    return false;
  }
  switch (ext) {
    case '.ogg':
    case '.opus':
      return header.length >= 4 && header.subarray(0, 4).toString('ascii') === 'OggS';
    case '.wav':
      return header.length >= 12
        && header.subarray(0, 4).toString('ascii') === 'RIFF'
        && header.subarray(8, 12).toString('ascii') === 'WAVE';
    case '.flac':
      return header.length >= 4 && header.subarray(0, 4).toString('ascii') === 'fLaC';
    case '.mp3':
      if (header.length >= 10
        && header.subarray(0, 3).toString('ascii') === 'ID3'
        && header[3] >= 2 && header[3] <= 4
        && header[4] !== 0xff
        && ((header[6] | header[7] | header[8] | header[9]) & 0x80) === 0) {
        return true;
      }
      if (header.length >= 3
        && header[0] === 0xff
        && (header[1] & 0xe0) === 0xe0
        && ((header[1] >> 3) & 0x03) !== 1
        && ((header[1] >> 1) & 0x03) !== 0) {
        const bitrateIdx = (header[2] >> 4) & 0x0f;
        const sampleRateIdx = (header[2] >> 2) & 0x03;
        return bitrateIdx !== 0 && bitrateIdx !== 15 && sampleRateIdx !== 3;
      }
      return false;
    default:
      return true;
  }
}

function checkAudioHeader(
  filePath: string,
  ext: string,
  info: AudioHeaderInfo,
  startLine: number,
  endLine: number,
  diagnostics: Diagnostic[],
): void {
  if (!hasValidAudioHeader(ext, info.bytes, info.header)) {
    addDiagnostic(diagnostics, {
      startLine,
      endLine,
      severity: 'warning',
      code: 'INVALID_AUDIO_HEADER',
      message: info.bytes === 0
        ? `Audio file "${filePath}" is empty (0 bytes) and has no valid ${ext} header.`
        : `Audio file "${filePath}" does not have a valid ${ext} header.`,
    });
    return;
  }
  if ((ext === '.ogg' || ext === '.mp3' || ext === '.opus') && info.bytes < MIN_COMPRESSED_AUDIO_BYTES) {
    addDiagnostic(diagnostics, {
      startLine,
      endLine,
      severity: 'warning',
      code: 'SUSPICIOUSLY_SMALL_AUDIO',
      message: `Audio file "${filePath}" is only ${info.bytes} bytes (under ${MIN_COMPRESSED_AUDIO_BYTES} bytes); it may be empty or truncated TTS output.`,
    });
  }
}

function transformTargetOf(sentence: ParsedSentence): string {
  const value = sentence.args.find((arg) => arg.key === 'target')?.value;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : 'fig-center';
}

function figureTargetOf(sentence: ParsedSentence): string {
  const id = sentence.args.find((arg) => arg.key === 'id')?.value;
  if (typeof id === 'string' && id.trim() !== '') return id.trim();
  for (const [flag, target] of FIGURE_POSITIONS) {
    if (sentence.args.find((arg) => arg.key === flag)?.value) {
      return target;
    }
  }
  return 'fig-center';
}

function nextNonCommentSentence(
  sentences: ParsedSentence[],
  startIndex: number,
): ParsedSentence | undefined {
  for (let j = startIndex; j < sentences.length; j += 1) {
    const candidate = sentences[j];
    const candidateName = COMMAND_NAME_BY_TYPE.get(candidate.command) ?? candidate.commandRaw;
    if (candidateName === 'comment' || candidate.isLineBreakHolder) {
      continue;
    }
    return candidate;
  }
  return undefined;
}

function addUnresolved(
  unresolvedReferences: UnresolvedReference[],
  diagnostics: Diagnostic[],
  reference: UnresolvedReference,
  includeInfo: boolean,
): void {
  if (
    !unresolvedReferences.some(
      (existing) =>
        existing.value === reference.value &&
        existing.kind === reference.kind &&
        existing.startLine === reference.startLine &&
        existing.endLine === reference.endLine &&
        existing.reason === reference.reason,
    )
  ) {
    unresolvedReferences.push(reference);
  }

  if (reference.reason === 'none' && !includeInfo) {
    return;
  }

  const diagnostic = diagnosticForReference(reference);
  if (diagnostic) {
    addDiagnostic(diagnostics, diagnostic);
  }
}

function diagnosticForReference(
  reference: UnresolvedReference,
): Diagnostic | undefined {
  const base = {
    startLine: reference.startLine,
    endLine: reference.endLine,
  };
  switch (reference.reason) {
    case 'missing':
      return {
        ...base,
        message: `Referenced local file does not exist: ${reference.value}`,
        severity: 'error',
        code: 'REFERENCE_MISSING',
      };
    case 'dynamic':
      return {
        ...base,
        message: `Dynamic reference was not resolved: ${reference.value}`,
        severity: 'info',
        code: 'REFERENCE_DYNAMIC_NOT_CHECKED',
      };
    case 'remote-url':
      return {
        ...base,
        message: `Remote reference was not fetched: ${reference.value}`,
        severity: 'info',
        code: 'REFERENCE_REMOTE_NOT_CHECKED',
      };
    case 'none':
      return {
        ...base,
        message: 'Reference is explicitly set to none.',
        severity: 'info',
        code: 'REFERENCE_NONE',
      };
    case 'invalid-path':
      return {
        ...base,
        message: `Reference path was not checked because it is not a safe project-relative path: ${reference.value}`,
        severity: 'warning',
        code: 'REFERENCE_PATH_INVALID',
      };
    case 'check-failed':
      return {
        ...base,
        message: `Reference existence check failed: ${reference.value}`,
        severity: 'warning',
        code: 'REFERENCE_CHECK_FAILED',
      };
    case 'unsupported-static-semantics':
      return {
        ...base,
        message: `Command has no complete static reference semantics: ${reference.value}`,
        severity: 'warning',
        code: 'REFERENCE_UNSUPPORTED_STATIC',
      };
    case 'complex-character-dependency':
      return {
        ...base,
        message: `Character dependency was not fully resolved: ${reference.value}`,
        severity: 'warning',
        code: 'REFERENCE_CHARACTER_UNRESOLVED',
      };
  }
}

function rawSentenceContent(
  lines: string[],
  sentence: ParsedSentence,
): string {
  const raw = lines
    .slice(sentence.startLine, sentence.endLine + 1)
    .join('\n')
    .trimStart();
  const colon = raw.indexOf(':');
  if (colon < 0) {
    return '';
  }
  let content = raw.slice(colon + 1);
  content = content.split(/(?<!\\);/, 1)[0] ?? '';
  const option = content.search(/ -/);
  if (option >= 0) {
    content = content.slice(0, option);
  }
  return content.trim();
}

function assetKind(assetType: number): ReferenceKind {
  return ASSET_FOLDERS[assetType] ?? 'unknown';
}

function isRemoteUrl(value: string): boolean {
  return /https?:\/\//i.test(value) || value.startsWith('//');
}

function hasDynamicToken(value: string): boolean {
  return /(?:^|[^\\])(?:\\\\)*\{[^{}]+\}/.test(value);
}

function normalizeScenePath(scenePath: string): string {
  const normalized = normalizeRelativePath(scenePath.replaceAll('\\', '/'));
  if (!normalized) {
    throw new AppError(
      'INVALID_PATH',
      'scenePath must be a safe path relative to game/scene.',
    );
  }
  return normalized;
}

function normalizeGamePath(value: string): string | undefined {
  const normalized = normalizeRelativePath(value);
  if (!normalized || !normalized.startsWith('game/')) {
    return undefined;
  }
  return normalized;
}

function normalizeRelativePath(value: string): string | undefined {
  if (
    value.length === 0 ||
    value.length > MAX_REFERENCE_PATH_CHARS ||
    value.includes('\0') ||
    value.startsWith('/') ||
    value.startsWith('\\') ||
    /^[A-Za-z]:/.test(value)
  ) {
    return undefined;
  }

  let decoded = value;
  for (let index = 0; index < 2; index += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) {
        break;
      }
      decoded = next;
    } catch {
      return undefined;
    }
  }

  const normalized = decoded.replaceAll('\\', '/');
  if (
    decoded.includes('\0') ||
    normalized.startsWith('/') ||
    normalized.includes('//') ||
    normalized.includes(':') ||
    normalized.endsWith('/')
  ) {
    return undefined;
  }
  const segments = normalized.split('/');
  if (
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === '.' ||
        segment === '..' ||
        /[. ]$/.test(segment) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(segment),
    )
  ) {
    return undefined;
  }
  return normalized;
}

function ensureTextWithinLimit(text: string, label: string): void {
  if (
    typeof text !== 'string' ||
    Buffer.byteLength(text, 'utf8') > LIMITS.textBytes
  ) {
    throw new AppError(
      'LIMIT_EXCEEDED',
      `${label} exceeds the ${LIMITS.textBytes}-byte analysis limit.`,
    );
  }
}

function displayValue(value: string): string {
  return value.length <= MAX_REFERENCE_DISPLAY_CHARS
    ? value
    : `${value.slice(0, MAX_REFERENCE_DISPLAY_CHARS - 3)}...`;
}

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

function sanitizeConfigString(value: string): {
  value: string;
  truncated: boolean;
} {
  if (value.length <= MAX_CONFIG_VALUE_CHARS) {
    return { value, truncated: false };
  }
  return {
    value: `${value.slice(0, MAX_CONFIG_VALUE_CHARS - 3)}...`,
    truncated: true,
  };
}

function sanitizeConfigValue(
  value: string | number | boolean,
): { value: string | number | boolean; truncated: boolean } {
  return typeof value === 'string'
    ? sanitizeConfigString(value)
    : { value, truncated: false };
}

function enforceResponseLimit<T extends object>(
  result: T,
  arrayKeys: string[],
  onTruncate?: () => void,
): T {
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') <= LIMITS.responseBytes) {
    return result;
  }

  onTruncate?.();
  const record = result as Record<string, unknown>;
  const limitations = record.limitations;
  if (
    Array.isArray(limitations) &&
    !limitations.includes(
      `Response arrays were truncated to stay within the ${LIMITS.responseBytes}-byte response limit.`,
    )
  ) {
    limitations.push(
      `Response arrays were truncated to stay within the ${LIMITS.responseBytes}-byte response limit.`,
    );
  }

  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (
      Buffer.byteLength(JSON.stringify(result), 'utf8') <= LIMITS.responseBytes
    ) {
      break;
    }
    let changed = false;
    for (const key of arrayKeys) {
      const value = record[key];
      if (Array.isArray(value) && value.length > 0) {
        value.splice(Math.max(1, Math.ceil(value.length * 0.75)));
        changed = true;
      }
    }
    if (!changed) {
      break;
    }
  }
  return result;
}
