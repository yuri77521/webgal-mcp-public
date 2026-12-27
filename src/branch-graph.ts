import SceneParserImport, {
  ADD_NEXT_ARG_LIST,
  SCRIPT_CONFIG,
} from 'webgal-parser';
import { AppError, publicError } from './errors.js';
import { listFiles, readText, validateRelativePath } from './filesystem.js';
import { LIMITS, type FileEntry, type ProjectConfig } from './types.js';

const SceneParserCtor = (
  typeof SceneParserImport === 'function'
    ? SceneParserImport
    : (SceneParserImport as unknown as { default: typeof SceneParserImport }).default
) as typeof SceneParserImport;

const SCENE_DIRECTORY = 'game/scene';
const ENTRY_LABEL = '__entry__';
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

const IGNORED_KEYWORDS = new Set([
  'true',
  'false',
  'null',
  'undefined',
  'NaN',
  'Infinity',
  'Math',
  'random',
  'Boolean',
  'Number',
  'String',
  'parseInt',
  'parseFloat',
  'isNaN',
  'typeof',
  'void',
  'new',
  'in',
  'instanceof',
  'Date',
  'JSON',
  'Array',
  'Object',
]);

const IGNORED_ROOTS = new Set(['$stage', 'stage', '$userData', 'userData']);

const SETVAR_FLAGS = new Set(['global', 'local', 'next', 'when']);
const CHOOSE_FLAGS = new Set(['when', 'next', 'defaultChoose']);
const IF_FLAGS = new Set(['when', 'next']);
const RETURN_FLAGS = new Set(['when', 'next']);
const INPUT_FLAGS = new Set([
  'title',
  'buttonText',
  'defaultValue',
  'rule',
  'ruleFlag',
  'ruleText',
  'ruleButtonText',
  'when',
  'next',
]);
const CALLSCENE_RESERVED_ARGS = new Set([
  'when',
  'next',
  'writeReturnTo',
  'concat',
  'continue',
]);
const STRUCTURED_OBJECT_ARGS = new Set(['transform', 'bounds', 'style']);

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

export const BRANCH_ANALYZE_LIMITS = Object.freeze({
  scenes: 100,
  inventoryEntries: LIMITS.entries,
  timeMs: 5000,
  sceneBytes: 128 * 1024,
  detailBytes: 128 * 1024,
  maxFindings: 256,
  maxEndings: 128,
  maxRoutes: 32,
  maxChoicesPerRoute: 20,
});

const MAX_CALL_STACK = 16;
const MAX_CHOICE_TEXT_CHARS = 120;
const MAX_ROUTE_VISITED_STATES = 20_000;
const TRACE_UNSAFE_COMMANDS = new Set([
  'if',
  'getUserInput',
  'chooseLabel',
  'jump',
  'call',
]);
const TRACE_UNSAFE_ARGS = new Set(['when', 'concat', 'continue', 'notend']);

export interface BranchAnalyzeInput {
  entryScene?: string;
  limit?: number;
  includeGraph?: boolean;
  includeRoutes?: boolean;
}

export interface BranchRouteStep {
  scene: string;
  line: number;
  index: number;
  text: string;
  command: 'choose' | 'chooseLabel';
  guarded: boolean;
  indexMayShift: boolean;
}

export interface BranchRoute {
  target: {
    kind: 'ending' | 'dead_end';
    scene: string;
    line: number | null;
  };
  choices: number[];
  steps: BranchRouteStep[];
  guarded: boolean;
  indexMayShift: boolean;
  traceCompatible: boolean;
}

export type BranchFindingCode =
  | 'MISSING_ENTRY_SCENE'
  | 'UNREACHABLE_SCENE'
  | 'UNREACHABLE_LABEL'
  | 'MISSING_SCENE_TARGET'
  | 'MISSING_LABEL_TARGET'
  | 'DEAD_END_SCENE'
  | 'INFINITE_LOOP'
  | 'VAR_UNDEFINED'
  | 'VAR_UNUSED';

export type BranchFindingSeverity = 'error' | 'warning' | 'info';

export interface BranchFinding {
  code: BranchFindingCode;
  severity: BranchFindingSeverity;
  scene?: string;
  line?: number;
  target?: string;
  variable?: string;
  suggestion?: string;
  cycle?: string[];
  message: string;
}

export interface BranchEnding {
  scene: string;
  line: number;
  guarded: boolean;
  reachable: boolean;
  minChoiceDepth: number | null;
}

export type BranchEdgeKind = 'changeScene' | 'callScene' | 'choose';

export interface BranchEdge {
  from: string;
  to: string;
  kind: BranchEdgeKind;
  line: number;
  guarded: boolean;
  isChoice: boolean;
  isCall: boolean;
}

export type BranchStopReason =
  | 'inventory_error'
  | 'time_limit'
  | 'scene_limit'
  | 'report_limit';

export interface BranchAnalyzeReport {
  projectId: string;
  entryScene: string;
  complete: boolean;
  hasDynamicTargets: boolean;
  hasDynamicVarWrite: boolean;
  elapsedMs: number;
  limits: {
    scenes: number;
    inventoryEntries: number;
    timeMs: number;
    sceneBytes: number;
    detailBytes: number;
    maxFindings: number;
    maxEndings: number;
    maxRoutes: number;
    maxChoicesPerRoute: number;
  };
  stopReason: BranchStopReason | null;
  inventoryError: string | null;
  scope: {
    totalScenes: number | null;
    analyzedScenes: number;
    skippedScenes: number;
    incompleteScenes: number;
  };
  summary: {
    scenes: number;
    reachableScenes: number;
    unreachableScenes: number;
    labels: number;
    unreachableLabels: number;
    endings: number;
    reachableEndings: number;
    deadEndScenes: number;
    infiniteLoops: number;
    missingSceneTargets: number;
    missingLabelTargets: number;
    undefinedVars: number;
    unusedVars: number;
    definedVars: number;
    maxMinChoiceDepth: number | null;
    errors: number;
    warnings: number;
    infos: number;
  };
  endings: BranchEnding[];
  findings: BranchFinding[];
  edges?: BranchEdge[];
  routes?: BranchRoute[];
  routesTruncated?: boolean;
  limitations: string[];
}

interface ParsedSentence {
  command: number;
  commandRaw: string;
  content: string;
  args: { key: string; value: string | number | boolean }[];
  startLine: number;
  endLine: number;
  isLineBreakHolder: boolean;
}

interface ParsedScene {
  sentenceList: ParsedSentence[];
}

interface CfgEdge {
  from: string;
  to: string;
  guarded: boolean;
  isChoice: boolean;
  isCall: boolean;
  choiceCost: 0 | 1;
  clearsCallStack?: boolean;
  chooseTraceUnsafe?: boolean;
  choiceIndex?: number;
  choiceText?: string;
  choiceKind?: 'choose' | 'chooseLabel';
  hasShowCondition?: boolean;
  priorHasShowCondition?: boolean;
  choiceLine?: number;
}

interface CfgBlock {
  id: string;
  scene: string;
  line: number;
  labelName?: string;
  edges: CfgEdge[];
  hasEnd: boolean;
  hasReturn: boolean;
  hasGuardedReturn: boolean;
  hasDynamicJump: boolean;
  hasDynamicCall: boolean;
  traceUnsafe?: boolean;
  fallsOffEof: boolean;
}

interface PendingSceneEdge {
  fromBlock: string;
  fromScene: string;
  targetScene: string;
  kind: BranchEdgeKind;
  line: number;
  guarded: boolean;
  isChoice: boolean;
  isCall: boolean;
  choiceCost: 0 | 1;
  clearsCallStack?: boolean;
  chooseTraceUnsafe?: boolean;
  choiceIndex?: number;
  choiceText?: string;
  choiceKind?: 'choose' | 'chooseLabel';
  hasShowCondition?: boolean;
  priorHasShowCondition?: boolean;
  choiceLine?: number;
}

interface PendingLabelEdge {
  fromBlock: string;
  scene: string;
  labelName: string;
  line: number;
  guarded: boolean;
  isChoice: boolean;
  choiceCost: 0 | 1;
  chooseTraceUnsafe?: boolean;
  choiceIndex?: number;
  choiceText?: string;
  choiceKind?: 'choose' | 'chooseLabel';
  hasShowCondition?: boolean;
  priorHasShowCondition?: boolean;
  choiceLine?: number;
}

interface RawEnding {
  scene: string;
  blockId: string;
  line: number;
  guarded: boolean;
}

interface LabelRecord {
  scene: string;
  name: string;
  line: number;
  blockId: string;
}

interface SceneRecord {
  path: string;
  entryBlockId: string;
  blocks: CfgBlock[];
  labels: LabelRecord[];
  labelMap: Map<string, string>;
}

interface VarLocation {
  scene: string;
  line: number;
}

interface DefinedVarInfo extends VarLocation {
  externalReads: number;
}

function casefoldPath(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function isRemoteUrl(value: string): boolean {
  return /https?:\/\//i.test(value) || value.startsWith('//');
}

function hasDynamicToken(value: string): boolean {
  return hasUnescapedBraces(value);
}

function isSentenceTraceUnsafe(sentence: ParsedSentence, commandName: string): boolean {
  if (TRACE_UNSAFE_COMMANDS.has(commandName)) {
    return true;
  }
  if (commandName === 'callScene' && sentence.args.some((arg) => arg.key !== 'next')) {
    return true;
  }
  if (hasDynamicToken(sentence.content)) {
    return true;
  }
  return sentence.args.some(
    (arg) =>
      TRACE_UNSAFE_ARGS.has(arg.key)
      || (arg.key === 'next' && sentence.command === 0)
      || (typeof arg.value === 'string' && hasDynamicToken(arg.value)),
  );
}

// Mirrors parseChooseOptions() in src/playtest/source.ts.
function isChooseBodyTraceSafe(raw: string): boolean {
  if (!raw.trim()) return false;
  const parts = raw.split(/(?<!\\)\|/);
  for (const part of parts) {
    if (!part || part.includes('->') || part.includes('{') || part.includes('}')) {
      return false;
    }
    const pieces = part.split(/(?<!\\):/);
    if (pieces.length !== 2) return false;
    const text = pieces[0].replace(/\\([|:])/g, '$1').trim();
    const target = pieces[1].replace(/\\([|:])/g, '$1').trim();
    if (!text || !target) return false;
  }
  return parts.length > 0;
}

function hasUnescapedBraces(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === '\\') {
      i += 1;
      continue;
    }
    if (value[i] === '{') {
      const close = value.indexOf('}', i + 1);
      if (close > i) {
        return true;
      }
    }
  }
  return false;
}

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

function sceneRelative(filePath: string): string {
  return filePath.slice(SCENE_DIRECTORY.length + 1);
}

function stripScenePrefix(target: string): string {
  const normalized = target.replaceAll('\\', '/').trim();
  if (normalized.toLowerCase().startsWith(`${SCENE_DIRECTORY}/`)) {
    return normalized.slice(SCENE_DIRECTORY.length + 1);
  }
  return normalized;
}

function stripComment(raw: string): string {
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '\\') {
      i += 1;
      continue;
    }
    if (raw[i] === ';') {
      return raw.slice(0, i);
    }
  }
  return raw;
}

function findFirstUnescapedColon(text: string): number {
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === ':') {
      return i;
    }
  }
  return -1;
}

function splitUnescaped(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === delimiter) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function stripTrailingOptions(body: string, knownFlags: ReadonlySet<string>): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote !== null) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '-' && i > 0 && /\s/.test(body[i - 1])) {
      let j = i + 1;
      while (j < body.length && /[A-Za-z0-9_]/.test(body[j])) {
        j += 1;
      }
      const flag = body.slice(i + 1, j);
      if (
        flag.length > 0
        && knownFlags.has(flag)
        && (j === body.length || body[j] === '=' || /\s/.test(body[j]))
      ) {
        return body.slice(0, i).trimEnd();
      }
    }
  }
  return body.trim();
}

function stripQuotedStrings(expr: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (quote !== null) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

function findMatchingDelimiter(text: string, openIdx: number, openChar: string, closeChar: string): number {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function extractLeadingConditions(optionText: string): {
  conditions: string[];
  hasShowCondition: boolean;
  hasEnableCondition: boolean;
  rest: string;
} {
  const conditions: string[] = [];
  let hasShowCondition = false;
  let hasEnableCondition = false;
  let rest = optionText.trimStart();
  while (rest.length > 0 && (rest[0] === '(' || rest[0] === '[')) {
    const groupConditions: string[] = [];
    let groupHasShow = false;
    let groupHasEnable = false;
    let cursor = 0;
    while (cursor < rest.length) {
      while (cursor < rest.length && /\s/.test(rest[cursor])) {
        cursor += 1;
      }
      if (rest[cursor] !== '(' && rest[cursor] !== '[') {
        break;
      }
      const openChar = rest[cursor];
      const closeChar = openChar === '(' ? ')' : ']';
      const closeIdx = findMatchingDelimiter(rest, cursor, openChar, closeChar);
      if (closeIdx < 0) {
        return { conditions, hasShowCondition, hasEnableCondition, rest };
      }
      const inner = rest.slice(cursor + 1, closeIdx).trim();
      groupConditions.push(inner);
      if (inner.length > 0) {
        if (openChar === '(') {
          groupHasShow = true;
        } else {
          groupHasEnable = true;
        }
      }
      cursor = closeIdx + 1;
    }
    const afterGroups = rest.slice(cursor);
    const arrowMatch = /^\s*->\s*/.exec(afterGroups);
    if (!arrowMatch || groupConditions.length === 0) {
      break;
    }
    for (const cond of groupConditions) {
      if (cond.length > 0) {
        conditions.push(cond);
      }
    }
    if (groupHasShow) hasShowCondition = true;
    if (groupHasEnable) hasEnableCondition = true;
    rest = afterGroups.slice(arrowMatch[0].length);
  }
  return { conditions, hasShowCondition, hasEnableCondition, rest };
}

function findAssignmentEquals(text: string): number {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '=') {
      const prev = text[i - 1] ?? '';
      const next = text[i + 1] ?? '';
      if (prev === '=' || prev === '!' || prev === '<' || prev === '>' || next === '=') {
        continue;
      }
      return i;
    }
  }
  return -1;
}

const IDENT_RE = /\$?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/g;

function isValidVarName(name: string): boolean {
  if (!/^\$?[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    return false;
  }
  return !IGNORED_KEYWORDS.has(name) && !IGNORED_ROOTS.has(name);
}

function extractExpressionVars(expr: string): string[] {
  const cleaned = stripQuotedStrings(expr);
  const vars: string[] = [];
  IDENT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IDENT_RE.exec(cleaned)) !== null) {
    const token = match[0];
    const startIdx = match.index;
    if (
      startIdx > 0
      && (cleaned[startIdx - 1] === '.' || /[0-9]/.test(cleaned[startIdx - 1]))
    ) {
      continue;
    }
    const dotIdx = token.indexOf('.');
    const root = dotIdx >= 0 ? token.slice(0, dotIdx) : token;
    if (IGNORED_ROOTS.has(root) || IGNORED_KEYWORDS.has(root)) {
      continue;
    }
    if (isValidVarName(root)) {
      vars.push(root);
    }
  }
  return vars;
}

function extractInterpolatedVars(text: string): string[] {
  const vars: string[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === '{') {
      const matchedClose = findMatchingDelimiter(text, i, '{', '}');
      const close = matchedClose >= 0 ? matchedClose : text.indexOf('}', i + 1);
      if (close > i) {
        const inner = text.slice(i + 1, close);
        if (!inner.includes(':') && !inner.includes('{')) {
          for (const v of extractExpressionVars(inner)) {
            vars.push(v);
          }
        }
        i = close;
      }
    }
  }
  return vars;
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

function suggestVariable(name: string, definedNames: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestDistance = 3;
  const folded = name.toLowerCase();
  for (const candidate of definedNames) {
    const distance = levenshtein(folded, candidate.toLowerCase());
    if (distance > 0 && distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best;
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function computeZeroOneBfs(
  entryBlockId: string,
  blocksById: Map<string, CfgBlock>,
): Map<string, number> {
  const dist = new Map<string, number>();
  const front: string[] = [entryBlockId];
  const back: string[] = [];
  let backIdx = 0;
  dist.set(entryBlockId, 0);

  while (front.length > 0 || backIdx < back.length) {
    const current = front.length > 0 ? front.pop()! : back[backIdx++];
    const currentDist = dist.get(current)!;
    const block = blocksById.get(current);
    if (!block) continue;

    for (const edge of block.edges) {
      const nextDist = currentDist + edge.choiceCost;
      const prevDist = dist.get(edge.to);
      if (prevDist === undefined || nextDist < prevDist) {
        dist.set(edge.to, nextDist);
        if (edge.choiceCost === 0) {
          front.push(edge.to);
        } else {
          back.push(edge.to);
        }
      }
    }
  }

  return dist;
}

function findTarjanSccs(blocksById: Map<string, CfgBlock>): string[][] {
  let nextIndex = 0;
  const indexMap = new Map<string, number>();
  const lowLink = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const sccs: string[][] = [];

  for (const startId of blocksById.keys()) {
    if (indexMap.has(startId)) continue;

    const callStack: Array<{ id: string; edgeIdx: number }> = [
      { id: startId, edgeIdx: 0 },
    ];
    indexMap.set(startId, nextIndex);
    lowLink.set(startId, nextIndex);
    nextIndex += 1;
    tarjanStack.push(startId);
    onStack.add(startId);

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      const block = blocksById.get(frame.id);
      const edges = block?.edges ?? [];

      let descended = false;
      while (frame.edgeIdx < edges.length) {
        const edge = edges[frame.edgeIdx];
        frame.edgeIdx += 1;
        // Exclude callScene call-edges from SCC loop detection.
        if (edge.isCall) continue;
        const target = edge.to;
        if (!blocksById.has(target)) continue;

        if (!indexMap.has(target)) {
          indexMap.set(target, nextIndex);
          lowLink.set(target, nextIndex);
          nextIndex += 1;
          tarjanStack.push(target);
          onStack.add(target);
          callStack.push({ id: target, edgeIdx: 0 });
          descended = true;
          break;
        }
        if (onStack.has(target)) {
          lowLink.set(
            frame.id,
            Math.min(lowLink.get(frame.id)!, indexMap.get(target)!),
          );
        }
      }

      if (descended) continue;

      callStack.pop();
      if (lowLink.get(frame.id) === indexMap.get(frame.id)) {
        const scc: string[] = [];
        while (tarjanStack.length > 0) {
          const w = tarjanStack.pop()!;
          onStack.delete(w);
          scc.push(w);
          if (w === frame.id) break;
        }
        sccs.push(scc);
      }

      if (callStack.length > 0) {
        const parent = callStack[callStack.length - 1].id;
        lowLink.set(
          parent,
          Math.min(lowLink.get(parent)!, lowLink.get(frame.id)!),
        );
      }
    }
  }

  return sccs;
}

const SEVERITY_ORDER: Record<BranchFindingSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

function compareFindings(a: BranchFinding, b: BranchFinding): number {
  const sev = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
  if (sev !== 0) return sev;
  if (a.code !== b.code) return a.code < b.code ? -1 : 1;
  const sa = a.scene ?? '';
  const sb = b.scene ?? '';
  if (sa !== sb) return sa < sb ? -1 : 1;
  const la = a.line ?? 0;
  const lb = b.line ?? 0;
  if (la !== lb) return la - lb;
  const ta = a.target ?? a.variable ?? '';
  const tb = b.target ?? b.variable ?? '';
  if (ta !== tb) return ta < tb ? -1 : 1;
  return a.message < b.message ? -1 : a.message > b.message ? 1 : 0;
}

function compareCfgEdgesForRoutes(a: CfgEdge, b: CfgEdge): number {
  const aUnsafe = a.guarded || a.chooseTraceUnsafe || a.priorHasShowCondition ? 1 : 0;
  const bUnsafe = b.guarded || b.chooseTraceUnsafe || b.priorHasShowCondition ? 1 : 0;
  if (aUnsafe !== bUnsafe) return aUnsafe - bUnsafe;
  const ia = a.choiceIndex ?? 0;
  const ib = b.choiceIndex ?? 0;
  if (ia !== ib) return ia - ib;
  return a.to < b.to ? -1 : a.to > b.to ? 1 : 0;
}

function routeVisitKey(blockId: string, callStack: string[], unsafePath: boolean): string {
  return `${blockId}\n${callStack.join('\0')}\n${unsafePath ? 1 : 0}`;
}

interface RouteSearchState {
  blockId: string;
  callStack: string[];
  steps: BranchRouteStep[];
  unsafePath: boolean;
}

function synthesizeRoutes(
  entryBlockId: string,
  blocksById: Map<string, CfgBlock>,
  endingByBlockId: Map<string, RawEnding>,
  isTimeUp: () => boolean,
): { routes: BranchRoute[]; routesTruncated: boolean; timedOut: boolean } {
  const routes: BranchRoute[] = [];
  const emittedIndexByKey = new Map<string, number>();
  const visited = new Set<string>();
  let routesTruncated = false;
  let timedOut = false;

  let currentLayer: RouteSearchState[] = [
    { blockId: entryBlockId, callStack: [], steps: [], unsafePath: false },
  ];
  let depth = 0;

  const tryEmitRoute = (
    target: BranchRoute['target'],
    state: RouteSearchState,
    targetGuarded: boolean,
  ): boolean => {
    const choices = state.steps.map((step) => step.index);
    const dedupKey = `${target.kind}\0${target.scene}\0${target.line ?? ''}\0${choices.join(',')}`;
    const guarded = state.steps.some((step) => step.guarded);
    const indexMayShift = state.steps.some((step) => step.indexMayShift);
    const traceCompatible =
      !state.unsafePath
      && !targetGuarded
      && state.steps.every(
        (step) => step.command === 'choose' && !step.guarded && !step.indexMayShift,
      );
    const existingIdx = emittedIndexByKey.get(dedupKey);
    if (existingIdx !== undefined) {
      if (!routes[existingIdx].traceCompatible && traceCompatible) {
        routes[existingIdx] = {
          target,
          choices,
          steps: state.steps,
          guarded,
          indexMayShift,
          traceCompatible,
        };
      }
      return true;
    }
    if (routes.length >= BRANCH_ANALYZE_LIMITS.maxRoutes) {
      routesTruncated = true;
      return false;
    }
    emittedIndexByKey.set(dedupKey, routes.length);
    routes.push({
      target,
      choices,
      steps: state.steps,
      guarded,
      indexMayShift,
      traceCompatible,
    });
    return true;
  };

  outer: while (currentLayer.length > 0) {
    if (isTimeUp()) {
      routesTruncated = true;
      timedOut = true;
      break;
    }
    const nextLayer: RouteSearchState[] = [];
    let head = 0;

    while (head < currentLayer.length) {
      if (isTimeUp()) {
        routesTruncated = true;
        timedOut = true;
        break outer;
      }
      const state = currentLayer[head++];
      const visitKey = routeVisitKey(state.blockId, state.callStack, state.unsafePath);
      if (visited.has(visitKey)) {
        continue;
      }
      if (visited.size >= MAX_ROUTE_VISITED_STATES) {
        routesTruncated = true;
        break outer;
      }
      visited.add(visitKey);

      const block = blocksById.get(state.blockId);
      if (!block) {
        continue;
      }

      const blockUnsafe =
        state.unsafePath
        || Boolean(block.traceUnsafe)
        || block.hasDynamicJump
        || block.hasDynamicCall;

      if (block.hasEnd) {
        const ending = endingByBlockId.get(block.id);
        const target: BranchRoute['target'] = {
          kind: 'ending',
          scene: block.scene,
          line: ending?.line ?? block.line,
        };
        if (!tryEmitRoute(target, { ...state, unsafePath: blockUnsafe }, Boolean(ending?.guarded))) {
          break outer;
        }
      }

      if (block.hasReturn && state.callStack.length > 0) {
        const returnTo = state.callStack[state.callStack.length - 1];
        const nextStack = state.callStack.slice(0, -1);
        const nextUnsafe = blockUnsafe || block.hasGuardedReturn;
        const nextKey = routeVisitKey(returnTo, nextStack, nextUnsafe);
        if (!visited.has(nextKey)) {
          currentLayer.push({
            blockId: returnTo,
            callStack: nextStack,
            steps: state.steps,
            unsafePath: nextUnsafe,
          });
        }
      }

      if (block.fallsOffEof) {
        if (state.callStack.length > 0) {
          const returnTo = state.callStack[state.callStack.length - 1];
          const nextStack = state.callStack.slice(0, -1);
          // PlaybackSources.trace() stops at EOF rather than implicitly returning.
          const nextUnsafe = true;
          const nextKey = routeVisitKey(returnTo, nextStack, nextUnsafe);
          if (!visited.has(nextKey)) {
            currentLayer.push({
              blockId: returnTo,
              callStack: nextStack,
              steps: state.steps,
              unsafePath: nextUnsafe,
            });
          }
        } else {
          const target: BranchRoute['target'] = {
            kind: 'dead_end',
            scene: block.scene,
            line: block.line,
          };
          if (!tryEmitRoute(target, { ...state, unsafePath: blockUnsafe }, false)) {
            break outer;
          }
        }
      }

      if (block.edges.length === 0) {
        continue;
      }

      const sortedEdges = [...block.edges].sort(compareCfgEdgesForRoutes);
      const callEdges = sortedEdges.filter((edge) => edge.isCall);

      if (callEdges.length > 0) {
        const continuationEdges = sortedEdges.filter((edge) => !edge.isCall && !edge.isChoice);
        const continuationBlockId = continuationEdges[0]?.to;
        let hasGuardedCall = false;
        let skippedDeepCall = false;

        for (const callEdge of callEdges) {
          if (callEdge.guarded) {
            hasGuardedCall = true;
          }
          if (continuationBlockId !== undefined && state.callStack.length >= MAX_CALL_STACK) {
            routesTruncated = true;
            skippedDeepCall = true;
            continue;
          }
          const nextStack =
            continuationBlockId !== undefined
              ? [...state.callStack, continuationBlockId]
              : state.callStack;
          const nextUnsafe = blockUnsafe || callEdge.guarded;
          const nextKey = routeVisitKey(callEdge.to, nextStack, nextUnsafe);
          if (!visited.has(nextKey)) {
            currentLayer.push({
              blockId: callEdge.to,
              callStack: nextStack,
              steps: state.steps,
              unsafePath: nextUnsafe,
            });
          }
        }

        // Only traverse directly past callScene when the call is guarded (or capped).
        if ((hasGuardedCall || skippedDeepCall) && continuationBlockId !== undefined) {
          const nextUnsafe = true;
          const nextKey = routeVisitKey(continuationBlockId, state.callStack, nextUnsafe);
          if (!visited.has(nextKey)) {
            currentLayer.push({
              blockId: continuationBlockId,
              callStack: state.callStack,
              steps: state.steps,
              unsafePath: nextUnsafe,
            });
          }
        }
        continue;
      }

      for (const edge of sortedEdges) {
        const nextStack = edge.clearsCallStack ? [] : state.callStack;
        const nextUnsafe =
          blockUnsafe
          || Boolean(edge.chooseTraceUnsafe)
          || (edge.guarded && !edge.isChoice);
        if (edge.isChoice && edge.choiceCost === 1) {
          if (depth >= BRANCH_ANALYZE_LIMITS.maxChoicesPerRoute) {
            routesTruncated = true;
            continue;
          }
          const stepUnsafe = nextUnsafe || edge.guarded || Boolean(edge.priorHasShowCondition) || edge.choiceKind !== 'choose';
          const nextKey = routeVisitKey(edge.to, nextStack, stepUnsafe);
          if (visited.has(nextKey)) {
            continue;
          }
          const step: BranchRouteStep = {
            scene: block.scene,
            line: edge.choiceLine ?? block.line,
            index: edge.choiceIndex ?? 1,
            text: edge.choiceText ?? '',
            command: edge.choiceKind ?? 'choose',
            guarded: edge.guarded,
            indexMayShift: Boolean(edge.priorHasShowCondition),
          };
          nextLayer.push({
            blockId: edge.to,
            callStack: nextStack,
            steps: [...state.steps, step],
            unsafePath: stepUnsafe,
          });
        } else {
          const nextKey = routeVisitKey(edge.to, nextStack, nextUnsafe);
          if (!visited.has(nextKey)) {
            currentLayer.push({
              blockId: edge.to,
              callStack: nextStack,
              steps: state.steps,
              unsafePath: nextUnsafe,
            });
          }
        }
      }
    }

    if (routes.length >= BRANCH_ANALYZE_LIMITS.maxRoutes && nextLayer.length > 0) {
      routesTruncated = true;
      break;
    }
    depth += 1;
    // Release the finished layer before advancing.
    currentLayer.length = 0;
    currentLayer = nextLayer;
  }

  currentLayer.length = 0;

  routes.sort((a, b) => {
    if (a.choices.length !== b.choices.length) {
      return a.choices.length - b.choices.length;
    }
    for (let i = 0; i < a.choices.length; i += 1) {
      if (a.choices[i] !== b.choices[i]) {
        return a.choices[i] - b.choices[i];
      }
    }
    if (a.target.kind !== b.target.kind) {
      return a.target.kind < b.target.kind ? -1 : 1;
    }
    if (a.target.scene !== b.target.scene) {
      return a.target.scene < b.target.scene ? -1 : 1;
    }
    return (a.target.line ?? 0) - (b.target.line ?? 0);
  });

  return { routes, routesTruncated, timedOut };
}

export async function analyzeBranchGraph(
  project: ProjectConfig,
  input: BranchAnalyzeInput = {},
): Promise<BranchAnalyzeReport> {
  const start = performance.now();
  const rawEntry = input.entryScene ?? 'start.txt';
  if (typeof rawEntry !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'entryScene must be a string.');
  }
  const validatedEntry = validateRelativePath(rawEntry);
  if (validatedEntry === '' || !validatedEntry.toLowerCase().endsWith('.txt')) {
    throw new AppError(
      'INVALID_ARGUMENT',
      'entryScene must be a safe relative path ending with .txt.',
    );
  }

  const limit = input.limit ?? BRANCH_ANALYZE_LIMITS.scenes;
  if (
    !Number.isInteger(limit)
    || limit < 1
    || limit > BRANCH_ANALYZE_LIMITS.scenes
  ) {
    throw new AppError('INVALID_ARGUMENT', 'Invalid branch analysis scene limit.');
  }

  const includeGraph = Boolean(input.includeGraph);
  const includeRoutes = Boolean(input.includeRoutes);
  const limitations: string[] = [
    'Static control-flow and variable analysis only; runtime expressions and dynamic targets are not evaluated.',
  ];
  let stopReason: BranchStopReason | null = null;
  let inventoryError: string | null = null;
  let hasDynamicTargets = false;
  let hasDynamicVarWrite = false;
  let totalScenes: number | null = null;
  let incompleteScenes = 0;
  let skippedScenes = 0;
  const incompleteScenePaths = new Set<string>();

  function checkpoint(): void {
    if (performance.now() - start >= BRANCH_ANALYZE_LIMITS.timeMs) {
      throw new AppError('SCAN_TIME_LIMIT', 'The branch analysis time budget elapsed.');
    }
  }

  const buildEmptyReport = (entryScene: string): BranchAnalyzeReport => ({
    projectId: project.id,
    entryScene,
    complete: false,
    hasDynamicTargets,
    hasDynamicVarWrite,
    elapsedMs: Math.round(performance.now() - start),
    limits: { ...BRANCH_ANALYZE_LIMITS, scenes: limit },
    stopReason,
    inventoryError,
    scope: {
      totalScenes,
      analyzedScenes: 0,
      skippedScenes,
      incompleteScenes,
    },
    summary: {
      scenes: 0,
      reachableScenes: 0,
      unreachableScenes: 0,
      labels: 0,
      unreachableLabels: 0,
      endings: 0,
      reachableEndings: 0,
      deadEndScenes: 0,
      infiniteLoops: 0,
      missingSceneTargets: 0,
      missingLabelTargets: 0,
      undefinedVars: 0,
      unusedVars: 0,
      definedVars: 0,
      maxMinChoiceDepth: null,
      errors: 0,
      warnings: 0,
      infos: 0,
    },
    endings: [],
    findings: [],
    ...(includeGraph ? { edges: [] } : {}),
    ...(includeRoutes ? { routes: [], routesTruncated: false } : {}),
    limitations,
  });

  let files: FileEntry[];
  try {
    files = await listFiles(project.root, SCENE_DIRECTORY, ['.txt'], {
      checkpoint,
      statOnly: true,
    });
    checkpoint();
  } catch (error) {
    inventoryError = publicError(error).code;
    stopReason =
      inventoryError === 'SCAN_TIME_LIMIT' ? 'time_limit' : 'inventory_error';
    limitations.push(`Scene inventory failed (${inventoryError}).`);
    return buildEmptyReport(validatedEntry);
  }

  totalScenes = files.length;
  const allSceneMap = new Map<string, string>();
  for (const file of files) {
    const rel = sceneRelative(file.path);
    const key = casefoldPath(rel);
    if (!allSceneMap.has(key)) {
      allSceneMap.set(key, rel);
    }
  }

  const canonicalEntry = allSceneMap.get(casefoldPath(validatedEntry));
  const entryScene = canonicalEntry ?? validatedEntry;

  // Ensure entryScene is analyzed first when it exists on disk beyond limit.
  const orderedFiles = [...files];
  if (canonicalEntry) {
    const idx = orderedFiles.findIndex(
      (file) => sceneRelative(file.path) === canonicalEntry,
    );
    if (idx >= limit) {
      const [entryFile] = orderedFiles.splice(idx, 1);
      orderedFiles.unshift(entryFile);
    }
  }

  const selectedFiles = orderedFiles.slice(0, limit);
  skippedScenes = orderedFiles.length - selectedFiles.length;
  if (skippedScenes > 0) {
    stopReason = 'scene_limit';
    limitations.push(
      `Only ${selectedFiles.length} of ${totalScenes} scenes were analyzed (limit=${limit}).`,
    );
  }

  const blocksById = new Map<string, CfgBlock>();
  const scenes = new Map<string, SceneRecord>();
  const pendingSceneEdges: PendingSceneEdge[] = [];
  const pendingLabelEdges: PendingLabelEdge[] = [];
  const rawEndings: RawEnding[] = [];
  const graphEdges: BranchEdge[] = [];
  const calledScenes = new Set<string>();
  const findings: BranchFinding[] = [];
  const definedVars = new Map<string, DefinedVarInfo>();
  const firstReadVars = new Map<string, VarLocation>();
  const uninitializedSelfReads = new Map<string, VarLocation>();
  const externalReadCounts = new Map<string, number>();

  let blockSeq = 0;
  function createBlock(scene: string, line: number, labelName?: string): CfgBlock {
    const id = labelName
      ? `${scene}#label:${labelName}#${blockSeq++}`
      : `${scene}#b${blockSeq++}`;
    const block: CfgBlock = {
      id,
      scene,
      line,
      labelName,
      edges: [],
      hasEnd: false,
      hasReturn: false,
      hasGuardedReturn: false,
      hasDynamicJump: false,
      hasDynamicCall: false,
      traceUnsafe: false,
      fallsOffEof: false,
    };
    blocksById.set(id, block);
    return block;
  }

  function recordWrite(varName: string, scene: string, line: number): void {
    const trimmed = varName.trim();
    if (trimmed === '') return;
    if (hasUnescapedBraces(trimmed)) {
      hasDynamicVarWrite = true;
      return;
    }
    if (!isValidVarName(trimmed)) return;
    if (!definedVars.has(trimmed)) {
      definedVars.set(trimmed, { scene, line, externalReads: 0 });
    }
  }

  function recordRead(
    varName: string,
    scene: string,
    line: number,
    isSelfRead = false,
  ): void {
    if (!isValidVarName(varName)) return;
    if (!firstReadVars.has(varName)) {
      firstReadVars.set(varName, { scene, line });
    }
    if (isSelfRead) {
      if (!definedVars.has(varName) && !uninitializedSelfReads.has(varName)) {
        uninitializedSelfReads.set(varName, { scene, line });
      }
    } else {
      externalReadCounts.set(varName, (externalReadCounts.get(varName) ?? 0) + 1);
    }
  }

  function recordExprReads(
    expr: string,
    scene: string,
    line: number,
    selfVar?: string,
  ): void {
    for (const v of extractExpressionVars(expr)) {
      recordRead(v, scene, line, selfVar !== undefined && v === selfVar);
    }
  }

  function recordInterpolationReads(text: string, scene: string, line: number): void {
    for (const v of extractInterpolatedVars(text)) {
      recordRead(v, scene, line, false);
    }
  }

  function resolveSceneTarget(target: string): string | undefined {
    const cleaned = stripScenePrefix(target);
    return allSceneMap.get(casefoldPath(cleaned));
  }

  for (const file of selectedFiles) {
    const scenePath = sceneRelative(file.path);
    let text: string;
    try {
      checkpoint();
      if (file.size > BRANCH_ANALYZE_LIMITS.sceneBytes) {
        throw new AppError(
          'FILE_TOO_LARGE',
          'The scene exceeds the branch analysis size limit.',
        );
      }
      const doc = await readText(project.root, file.path);
      if (doc.bytes > BRANCH_ANALYZE_LIMITS.sceneBytes) {
        throw new AppError(
          'FILE_TOO_LARGE',
          'The scene exceeds the branch analysis size limit.',
        );
      }
      text = stripBom(doc.text);
      checkpoint();
    } catch (error) {
      const { code } = publicError(error);
      if (code === 'SCAN_TIME_LIMIT') {
        stopReason = 'time_limit';
        limitations.push('Branch analysis stopped early due to time limit.');
        break;
      }
      incompleteScenes += 1;
      incompleteScenePaths.add(scenePath);
      limitations.push(`Scene "${scenePath}" could not be read (${code}).`);
      continue;
    }

    const parsed = parser.parse(
      text,
      scenePath,
      `${SCENE_DIRECTORY}/${scenePath}`,
    ) as unknown as ParsedScene;
    const sceneLines = text.replaceAll('\r', '').split('\n');
    const sentences = parsed.sentenceList.filter((s) => !s.isLineBreakHolder);

    const entryBlock = createBlock(scenePath, 1, ENTRY_LABEL);
    const sceneRecord: SceneRecord = {
      path: scenePath,
      entryBlockId: entryBlock.id,
      blocks: [entryBlock],
      labels: [],
      labelMap: new Map(),
    };
    scenes.set(scenePath, sceneRecord);

    let currentBlock: CfgBlock | null = entryBlock;
    let hasDuplicateLabel = false;
    const seenLabelNames = new Set<string>();
    const pushNewBlock = (line: number, labelName?: string): CfgBlock => {
      const b = createBlock(scenePath, line, labelName);
      sceneRecord.blocks.push(b);
      return b;
    };

    for (const sentence of sentences) {
      checkpoint();
      const line = sentence.startLine + 1;
      const rawJoined = sceneLines
        .slice(sentence.startLine, sentence.endLine + 1)
        .join('\n')
        .trimStart();
      const rawNoComment = stripComment(rawJoined);
      const trimmedNoComment = rawNoComment.trim();
      const colonIdx = findFirstUnescapedColon(rawNoComment);
      let commandName =
        COMMAND_NAME_BY_TYPE.get(sentence.command) ?? sentence.commandRaw;

      // Skip comments.
      if (commandName === 'comment' || trimmedNoComment === '') {
        continue;
      }

      // Work around webgal-parser 4.6.7 parsing `end -when=...`, `return -when=...`,
      // and whitespace-prefixed `end; // ...` as type 0 (`say`) when there is no colon.
      if (commandName === 'say' && colonIdx === -1) {
        const bareMatch = /^(end|return)(?:\s+-[A-Za-z_][A-Za-z0-9_]*(?:=|\s|$)|\s*$)/.exec(
          trimmedNoComment,
        );
        if (bareMatch) {
          commandName = bareMatch[1];
        }
      }

      const whenArg = sentence.args.find((arg) => arg.key === 'when');
      const hasWhen = whenArg !== undefined;
      if (typeof whenArg?.value === 'string') {
        recordExprReads(whenArg.value, scenePath, line);
      }

      if (commandName === 'label') {
        const labelName = sentence.content.trim();
        const labelBlock = pushNewBlock(line, labelName || undefined);
        if (isSentenceTraceUnsafe(sentence, commandName)) {
          labelBlock.traceUnsafe = true;
        }
        if (currentBlock) {
          currentBlock.edges.push({
            from: currentBlock.id,
            to: labelBlock.id,
            guarded: false,
            isChoice: false,
            isCall: false,
            choiceCost: 0,
          });
        }
        if (labelName) {
          sceneRecord.labels.push({
            scene: scenePath,
            name: labelName,
            line,
            blockId: labelBlock.id,
          });
          if (seenLabelNames.has(labelName)) {
            hasDuplicateLabel = true;
          } else {
            seenLabelNames.add(labelName);
          }
          if (!sceneRecord.labelMap.has(labelName)) {
            sceneRecord.labelMap.set(labelName, labelBlock.id);
          }
        }
        currentBlock = labelBlock;
        continue;
      }

      // Ensure dead statements after unconditional terminators still have an
      // unlinked block so endings inside them report reachable: false.
      if (currentBlock === null) {
        currentBlock = pushNewBlock(line);
      }

      if (isSentenceTraceUnsafe(sentence, commandName)) {
        currentBlock.traceUnsafe = true;
      }

      if (commandName === 'setVar') {
        const rawBody =
          colonIdx >= 0
            ? stripTrailingOptions(rawNoComment.slice(colonIdx + 1), SETVAR_FLAGS)
            : sentence.content;
        const eqIdx = findAssignmentEquals(rawBody);
        if (eqIdx >= 0) {
          const lhs = rawBody.slice(0, eqIdx).trim();
          const rhs = rawBody.slice(eqIdx + 1).trim();
          const isDynamicLhs = hasUnescapedBraces(lhs);
          recordExprReads(rhs, scenePath, line, isDynamicLhs ? undefined : lhs);
          recordWrite(lhs, scenePath, line);
        } else {
          recordExprReads(rawBody, scenePath, line);
        }
        continue;
      }

      if (commandName === 'getUserInput') {
        const targetVar =
          sentence.content.trim()
          || (colonIdx >= 0
            ? stripTrailingOptions(rawNoComment.slice(colonIdx + 1), INPUT_FLAGS).trim()
            : '');
        recordWrite(targetVar, scenePath, line);
        continue;
      }

      if (commandName === 'if') {
        const rawBody =
          colonIdx >= 0
            ? stripTrailingOptions(rawNoComment.slice(colonIdx + 1), IF_FLAGS)
            : sentence.content;
        recordExprReads(rawBody, scenePath, line);
        continue;
      }

      if (commandName === 'choose' || commandName === 'chooseLabel') {
        const rawBody =
          sentence.content.trim() !== ''
            ? sentence.content.trim()
            : colonIdx >= 0
              ? stripTrailingOptions(rawNoComment.slice(colonIdx + 1), CHOOSE_FLAGS)
              : '';
        const options = splitUnescaped(rawBody, '|');
        let optionCount = 0;
        let validOptionCount = 0;
        let seenPriorShowCondition = false;
        let chooseTraceUnsafe =
          commandName === 'chooseLabel' || !isChooseBodyTraceSafe(rawBody);

        for (const rawOption of options) {
          const trimmedOption = rawOption.trim();
          if (trimmedOption === '') continue;
          const { conditions, hasShowCondition, rest } = extractLeadingConditions(trimmedOption);
          const optionGuarded = conditions.length > 0;
          for (const cond of conditions) {
            recordExprReads(cond, scenePath, line);
          }

          const optColon = findFirstUnescapedColon(rest);
          const display = (optColon >= 0 ? rest.slice(0, optColon) : rest).trim();
          const choiceText = display.slice(0, MAX_CHOICE_TEXT_CHARS);
          const rawTarget = optColon >= 0 ? rest.slice(optColon + 1).trim() : '';

          recordInterpolationReads(display, scenePath, line);
          if (rawTarget === '') {
            optionCount += 1;
            seenPriorShowCondition = true;
            chooseTraceUnsafe = true;
            continue;
          }
          optionCount += 1;
          validOptionCount += 1;
          const choiceIndex = optionCount;
          const choiceKind: 'choose' | 'chooseLabel' =
            commandName === 'chooseLabel' ? 'chooseLabel' : 'choose';
          const priorHasShowCondition = seenPriorShowCondition;
          if (hasShowCondition) {
            seenPriorShowCondition = true;
          }

          if (hasDynamicToken(rawTarget)) {
            hasDynamicTargets = true;
            currentBlock.hasDynamicJump = true;
            recordInterpolationReads(rawTarget, scenePath, line);
            continue;
          }

          const isSceneTarget =
            commandName === 'choose' &&
            !isRemoteUrl(rawTarget) &&
            rawTarget.includes('.');

          if (isSceneTarget) {
            const resolved = resolveSceneTarget(rawTarget);
            if (resolved) {
              pendingSceneEdges.push({
                fromBlock: currentBlock.id,
                fromScene: scenePath,
                targetScene: resolved,
                kind: 'choose',
                line,
                guarded: hasWhen || optionGuarded,
                isChoice: true,
                isCall: false,
                choiceCost: 1,
                clearsCallStack: true,
                chooseTraceUnsafe,
                choiceIndex,
                choiceText,
                choiceKind,
                hasShowCondition,
                priorHasShowCondition,
                choiceLine: line,
              });
            } else {
              findings.push({
                code: 'MISSING_SCENE_TARGET',
                severity: 'error',
                scene: scenePath,
                line,
                target: stripScenePrefix(rawTarget),
                message: `Scene target "${stripScenePrefix(rawTarget)}" referenced by ${commandName} does not exist in game/scene/.`,
              });
            }
          } else if (commandName === 'choose' && isRemoteUrl(rawTarget)) {
            // Ignore remote URL targets for missing local target checks.
          } else {
            pendingLabelEdges.push({
              fromBlock: currentBlock.id,
              scene: scenePath,
              labelName: rawTarget,
              line,
              guarded: hasWhen || optionGuarded,
              isChoice: true,
              choiceCost: 1,
              chooseTraceUnsafe,
              choiceIndex,
              choiceText,
              choiceKind,
              hasShowCondition,
              priorHasShowCondition,
              choiceLine: line,
            });
          }
        }

        if (hasWhen) {
          const nextBlock = pushNewBlock(line);
          currentBlock.edges.push({
            from: currentBlock.id,
            to: nextBlock.id,
            guarded: true,
            isChoice: false,
            isCall: false,
            choiceCost: 0,
          });
          currentBlock = nextBlock;
        } else if (validOptionCount > 0) {
          currentBlock = null;
        }
        continue;
      }

      if (commandName === 'changeScene') {
        const rawTarget = sentence.content.trim();
        if (rawTarget === '') continue;

        if (hasDynamicToken(rawTarget)) {
          hasDynamicTargets = true;
          currentBlock.hasDynamicJump = true;
          recordInterpolationReads(rawTarget, scenePath, line);
        } else if (!isRemoteUrl(rawTarget)) {
          const resolved = resolveSceneTarget(rawTarget);
          if (resolved) {
            pendingSceneEdges.push({
              fromBlock: currentBlock.id,
              fromScene: scenePath,
              targetScene: resolved,
              kind: 'changeScene',
              line,
              guarded: hasWhen,
              isChoice: false,
              isCall: false,
              choiceCost: 0,
              clearsCallStack: true,
            });
          } else {
            findings.push({
              code: 'MISSING_SCENE_TARGET',
              severity: 'error',
              scene: scenePath,
              line,
              target: stripScenePrefix(rawTarget),
              message: `Scene target "${stripScenePrefix(rawTarget)}" referenced by changeScene does not exist in game/scene/.`,
            });
          }
        }

        if (hasWhen) {
          const nextBlock = pushNewBlock(line);
          currentBlock.edges.push({
            from: currentBlock.id,
            to: nextBlock.id,
            guarded: true,
            isChoice: false,
            isCall: false,
            choiceCost: 0,
          });
          currentBlock = nextBlock;
        } else {
          currentBlock = null;
        }
        continue;
      }

      if (commandName === 'callScene') {
        const rawTarget = sentence.content.trim();
        for (const arg of sentence.args) {
          if (arg.key === 'writeReturnTo') {
            if (typeof arg.value === 'string') {
              recordWrite(arg.value, scenePath, line);
            }
            continue;
          }
          if (CALLSCENE_RESERVED_ARGS.has(arg.key)) {
            continue;
          }
          recordWrite(arg.key, scenePath, line);
          if (typeof arg.value === 'string') {
            recordInterpolationReads(arg.value, scenePath, line);
          }
        }

        if (rawTarget !== '') {
          if (hasDynamicToken(rawTarget)) {
            hasDynamicTargets = true;
            currentBlock.hasDynamicCall = true;
            recordInterpolationReads(rawTarget, scenePath, line);
          } else if (!isRemoteUrl(rawTarget)) {
            const resolved = resolveSceneTarget(rawTarget);
            if (resolved) {
              calledScenes.add(resolved);
              pendingSceneEdges.push({
                fromBlock: currentBlock.id,
                fromScene: scenePath,
                targetScene: resolved,
                kind: 'callScene',
                line,
                guarded: hasWhen,
                isChoice: false,
                isCall: true,
                choiceCost: 0,
                clearsCallStack: false,
              });
            } else {
              findings.push({
                code: 'MISSING_SCENE_TARGET',
                severity: 'error',
                scene: scenePath,
                line,
                target: stripScenePrefix(rawTarget),
                message: `Scene target "${stripScenePrefix(rawTarget)}" referenced by callScene does not exist in game/scene/.`,
              });
            }
          }
        }

        // callScene always falls through to the next statement in the caller.
        const nextBlock = pushNewBlock(line);
        currentBlock.edges.push({
          from: currentBlock.id,
          to: nextBlock.id,
          guarded: false,
          isChoice: false,
          isCall: false,
          choiceCost: 0,
        });
        currentBlock = nextBlock;
        continue;
      }

      if (commandName === 'jumpLabel') {
        const rawTarget = sentence.content.trim();
        if (rawTarget !== '') {
          if (hasDynamicToken(rawTarget)) {
            hasDynamicTargets = true;
            currentBlock.hasDynamicJump = true;
            recordInterpolationReads(rawTarget, scenePath, line);
          } else {
            pendingLabelEdges.push({
              fromBlock: currentBlock.id,
              scene: scenePath,
              labelName: rawTarget,
              line,
              guarded: hasWhen,
              isChoice: false,
              choiceCost: 0,
            });
          }
        }

        if (hasWhen) {
          const nextBlock = pushNewBlock(line);
          currentBlock.edges.push({
            from: currentBlock.id,
            to: nextBlock.id,
            guarded: true,
            isChoice: false,
            isCall: false,
            choiceCost: 0,
          });
          currentBlock = nextBlock;
        } else {
          currentBlock = null;
        }
        continue;
      }

      if (commandName === 'return') {
        if (colonIdx >= 0) {
          const expr = stripTrailingOptions(
            rawNoComment.slice(colonIdx + 1),
            RETURN_FLAGS,
          );
          recordExprReads(expr, scenePath, line);
        }
        currentBlock.hasReturn = true;
        if (hasWhen) {
          currentBlock.hasGuardedReturn = true;
          const nextBlock = pushNewBlock(line);
          currentBlock.edges.push({
            from: currentBlock.id,
            to: nextBlock.id,
            guarded: true,
            isChoice: false,
            isCall: false,
            choiceCost: 0,
          });
          currentBlock = nextBlock;
        } else {
          currentBlock = null;
        }
        continue;
      }

      if (commandName === 'end') {
        currentBlock.hasEnd = true;
        rawEndings.push({
          scene: scenePath,
          blockId: currentBlock.id,
          line,
          guarded: hasWhen,
        });
        if (hasWhen) {
          const nextBlock = pushNewBlock(line);
          currentBlock.edges.push({
            from: currentBlock.id,
            to: nextBlock.id,
            guarded: true,
            isChoice: false,
            isCall: false,
            choiceCost: 0,
          });
          currentBlock = nextBlock;
        } else {
          currentBlock = null;
        }
        continue;
      }

      // General commands / dialogue: scan content and string args for {var} interpolations.
      recordInterpolationReads(sentence.content, scenePath, line);
      for (const arg of sentence.args) {
        if (
          arg.key !== 'when'
          && !STRUCTURED_OBJECT_ARGS.has(arg.key)
          && typeof arg.value === 'string'
        ) {
          recordInterpolationReads(arg.value, scenePath, line);
        }
      }
    }

    if (currentBlock !== null) {
      currentBlock.fallsOffEof = true;
    }
    if (hasDuplicateLabel) {
      for (const block of sceneRecord.blocks) {
        block.traceUnsafe = true;
      }
    }
  }

  // Resolve deferred scene edges now that all analyzed scenes have entry blocks.
  for (const edge of pendingSceneEdges) {
    const targetScene = scenes.get(edge.targetScene);
    if (!targetScene) continue;
    const fromBlock = blocksById.get(edge.fromBlock);
    if (!fromBlock) continue;
    fromBlock.edges.push({
      from: edge.fromBlock,
      to: targetScene.entryBlockId,
      guarded: edge.guarded,
      isChoice: edge.isChoice,
      isCall: edge.isCall,
      choiceCost: edge.choiceCost,
      ...(edge.clearsCallStack !== undefined ? { clearsCallStack: edge.clearsCallStack } : {}),
      ...(edge.chooseTraceUnsafe !== undefined ? { chooseTraceUnsafe: edge.chooseTraceUnsafe } : {}),
      ...(edge.choiceIndex !== undefined ? { choiceIndex: edge.choiceIndex } : {}),
      ...(edge.choiceText !== undefined ? { choiceText: edge.choiceText } : {}),
      ...(edge.choiceKind !== undefined ? { choiceKind: edge.choiceKind } : {}),
      ...(edge.hasShowCondition !== undefined ? { hasShowCondition: edge.hasShowCondition } : {}),
      ...(edge.priorHasShowCondition !== undefined ? { priorHasShowCondition: edge.priorHasShowCondition } : {}),
      ...(edge.choiceLine !== undefined ? { choiceLine: edge.choiceLine } : {}),
    });
    graphEdges.push({
      from: edge.fromScene,
      to: edge.targetScene,
      kind: edge.kind,
      line: edge.line,
      guarded: edge.guarded,
      isChoice: edge.isChoice,
      isCall: edge.isCall,
    });
  }

  // Resolve deferred intra-scene label edges and detect MISSING_LABEL_TARGET.
  for (const edge of pendingLabelEdges) {
    const sceneRecord = scenes.get(edge.scene);
    const targetBlockId = sceneRecord?.labelMap.get(edge.labelName);
    if (targetBlockId) {
      const fromBlock = blocksById.get(edge.fromBlock);
      fromBlock?.edges.push({
        from: edge.fromBlock,
        to: targetBlockId,
        guarded: edge.guarded,
        isChoice: edge.isChoice,
        isCall: false,
        choiceCost: edge.choiceCost,
        clearsCallStack: false,
        ...(edge.chooseTraceUnsafe !== undefined ? { chooseTraceUnsafe: edge.chooseTraceUnsafe } : {}),
        ...(edge.choiceIndex !== undefined ? { choiceIndex: edge.choiceIndex } : {}),
        ...(edge.choiceText !== undefined ? { choiceText: edge.choiceText } : {}),
        ...(edge.choiceKind !== undefined ? { choiceKind: edge.choiceKind } : {}),
        ...(edge.hasShowCondition !== undefined ? { hasShowCondition: edge.hasShowCondition } : {}),
        ...(edge.priorHasShowCondition !== undefined ? { priorHasShowCondition: edge.priorHasShowCondition } : {}),
        ...(edge.choiceLine !== undefined ? { choiceLine: edge.choiceLine } : {}),
      });
    } else {
      findings.push({
        code: 'MISSING_LABEL_TARGET',
        severity: 'error',
        scene: edge.scene,
        line: edge.line,
        target: edge.labelName,
        message: `Label "${edge.labelName}" was not found in scene "${edge.scene}".`,
      });
    }
  }

  // 1. Reachability & minChoiceDepth (0-1 BFS).
  const entryRecord = scenes.get(entryScene);
  let dist = new Map<string, number>();
  if (!entryRecord) {
    if (!allSceneMap.has(casefoldPath(entryScene))) {
      findings.push({
        code: 'MISSING_ENTRY_SCENE',
        severity: 'error',
        scene: entryScene,
        message: `Entry scene "${entryScene}" does not exist in game/scene/.`,
      });
    } else {
      limitations.push(
        `Entry scene "${entryScene}" exists on disk but could not be analyzed.`,
      );
    }
  } else {
    dist = computeZeroOneBfs(entryRecord.entryBlockId, blocksById);
  }

  const reachableScenes = new Set<string>();
  const nonCallEnteredScenes = new Set<string>();
  if (entryRecord) {
    nonCallEnteredScenes.add(entryScene);
  }
  for (const [scenePath, record] of scenes) {
    if (dist.has(record.entryBlockId)) {
      reachableScenes.add(scenePath);
    }
  }
  for (const block of blocksById.values()) {
    if (!dist.has(block.id)) continue;
    for (const edge of block.edges) {
      if (edge.isCall) continue;
      const targetBlock = blocksById.get(edge.to);
      if (targetBlock && targetBlock.labelName === ENTRY_LABEL) {
        nonCallEnteredScenes.add(targetBlock.scene);
      }
    }
  }

  let unreachableSceneCount = 0;
  let totalLabelCount = 0;
  let unreachableLabelCount = 0;

  const skipUnreachableScenes =
    skippedScenes > 0 || incompleteScenes > 0 || stopReason !== null || hasDynamicTargets;
  const skipAllUnreachableLabels = stopReason !== null;
  let suppressedDynamicLabelScenes = 0;

  if (entryRecord && skipUnreachableScenes && scenes.size > 0) {
    limitations.push(
      'Unreachable scene detection was skipped due to incomplete or dynamic scene coverage.',
    );
  }
  if (entryRecord && skipAllUnreachableLabels && scenes.size > 0) {
    limitations.push(
      'Unreachable label detection was skipped due to incomplete analysis coverage.',
    );
  } else if (entryRecord && incompleteScenePaths.size > 0) {
    limitations.push(
      `Unreachable label detection was skipped for ${incompleteScenePaths.size} incomplete scene(s).`,
    );
  }

  for (const [scenePath, record] of scenes) {
    totalLabelCount += record.labels.length;
    if (entryRecord && !reachableScenes.has(scenePath)) {
      if (!skipUnreachableScenes) {
        unreachableSceneCount += 1;
        findings.push({
          code: 'UNREACHABLE_SCENE',
          severity: 'warning',
          scene: scenePath,
          message: `Scene "${scenePath}" is not reachable from entry scene "${entryScene}".`,
        });
      }
    } else if (
      reachableScenes.has(scenePath)
      && !skipAllUnreachableLabels
      && !incompleteScenePaths.has(scenePath)
    ) {
      const hasReachableDynamicJump = record.blocks.some(
        (b) => b.hasDynamicJump && dist.has(b.id),
      );
      if (hasReachableDynamicJump) {
        if (record.labels.length > 0) {
          suppressedDynamicLabelScenes += 1;
        }
        continue;
      }
      for (const lbl of record.labels) {
        if (!dist.has(lbl.blockId)) {
          unreachableLabelCount += 1;
          findings.push({
            code: 'UNREACHABLE_LABEL',
            severity: 'warning',
            scene: scenePath,
            line: lbl.line,
            target: lbl.name,
            message: `Label "${lbl.name}" in scene "${scenePath}" is not reachable.`,
          });
        }
      }
    }
  }

  if (suppressedDynamicLabelScenes > 0) {
    limitations.push(
      `Unreachable label detection was skipped in ${suppressedDynamicLabelScenes} scene(s) with dynamic jump targets.`,
    );
  }

  // 2. Explicit endings vs Dead ends.
  const allEndings: BranchEnding[] = rawEndings
    .map((ending) => ({
      scene: ending.scene,
      line: ending.line,
      guarded: ending.guarded,
      reachable: dist.has(ending.blockId),
      minChoiceDepth: dist.get(ending.blockId) ?? null,
    }))
    .sort((a, b) =>
      a.scene !== b.scene ? (a.scene < b.scene ? -1 : 1) : a.line - b.line,
    );

  let maxMinChoiceDepth: number | null = null;
  let reachableEndingCount = 0;
  for (const ending of allEndings) {
    if (ending.reachable && ending.minChoiceDepth !== null) {
      reachableEndingCount += 1;
      if (maxMinChoiceDepth === null || ending.minChoiceDepth > maxMinChoiceDepth) {
        maxMinChoiceDepth = ending.minChoiceDepth;
      }
    }
  }

  const implicitReturnScenes = new Set<string>();
  for (const called of calledScenes) {
    if (!nonCallEnteredScenes.has(called)) {
      implicitReturnScenes.add(called);
    }
  }

  let deadEndSceneCount = 0;
  for (const [scenePath, record] of scenes) {
    if (!reachableScenes.has(scenePath)) continue;
    if (implicitReturnScenes.has(scenePath)) continue;
    const falloffBlock = record.blocks.find(
      (b) => b.fallsOffEof && dist.has(b.id),
    );
    if (falloffBlock) {
      deadEndSceneCount += 1;
      findings.push({
        code: 'DEAD_END_SCENE',
        severity: 'warning',
        scene: scenePath,
        line: falloffBlock.line,
        message: `Reachable scene "${scenePath}" falls through to EOF without an ending or unconditional transfer.`,
      });
    }
  }

  // 3. Unconditional infinite loops (Tarjan SCC excluding callScene edges).
  const sccs = findTarjanSccs(blocksById);
  let infiniteLoopCount = 0;
  for (const scc of sccs) {
    if (!scc.some((id) => dist.has(id))) continue;
    const inScc = new Set(scc);
    const hasSelfLoop =
      scc.length === 1
      && (blocksById.get(scc[0])?.edges.some(
        (e) => !e.isCall && e.to === scc[0],
      ) ?? false);
    if (scc.length <= 1 && !hasSelfLoop) continue;

    let escapable = false;
    for (const id of scc) {
      const block = blocksById.get(id);
      if (!block) continue;
      if (block.hasEnd || block.hasReturn || block.fallsOffEof || block.hasDynamicJump) {
        escapable = true;
        break;
      }
      for (const edge of block.edges) {
        if (edge.isCall) continue;
        if (edge.isChoice || edge.guarded || !inScc.has(edge.to)) {
          escapable = true;
          break;
        }
      }
      if (escapable) break;
    }

    if (!escapable) {
      infiniteLoopCount += 1;
      const cycleScenes = Array.from(
        new Set(scc.map((id) => blocksById.get(id)!.scene)),
      ).sort();
      const repScene = cycleScenes[0];
      const repBlock = scc
        .map((id) => blocksById.get(id)!)
        .filter((b) => b.scene === repScene)
        .sort((a, b) => a.line - b.line)[0];
      const labelTarget = repBlock.labelName && repBlock.labelName !== ENTRY_LABEL
        ? repBlock.labelName
        : undefined;
      findings.push({
        code: 'INFINITE_LOOP',
        severity: 'error',
        scene: repScene,
        line: repBlock.line,
        ...(labelTarget ? { target: labelTarget } : {}),
        cycle: cycleScenes,
        message:
          cycleScenes.length === 1
            ? `Unconditional infinite loop detected in scene "${repScene}"${labelTarget ? ` at label "${labelTarget}"` : ''}.`
            : `Unconditional infinite loop detected across scenes: ${cycleScenes.join(' -> ')}.`,
      });
    }
  }

  // 4. Variable flow (VAR_UNDEFINED, VAR_UNUSED).
  for (const [varName, count] of externalReadCounts) {
    const def = definedVars.get(varName);
    if (def) {
      def.externalReads = count;
    }
  }

  let undefinedVarCount = 0;
  const reportedUndefined = new Set<string>();
  for (const [varName, loc] of firstReadVars) {
    if (!definedVars.has(varName)) {
      reportedUndefined.add(varName);
      undefinedVarCount += 1;
      const suggestion = suggestVariable(varName, definedVars.keys());
      findings.push({
        code: 'VAR_UNDEFINED',
        severity: 'warning',
        scene: loc.scene,
        line: loc.line,
        variable: varName,
        ...(suggestion ? { suggestion } : {}),
        message: suggestion
          ? `Variable "${varName}" is read before being defined; did you mean "${suggestion}"?`
          : `Variable "${varName}" is read before being defined.`,
      });
    }
  }
  for (const [varName, loc] of uninitializedSelfReads) {
    if (reportedUndefined.has(varName)) continue;
    undefinedVarCount += 1;
    const suggestion = suggestVariable(varName, definedVars.keys());
    findings.push({
      code: 'VAR_UNDEFINED',
      severity: 'warning',
      scene: loc.scene,
      line: loc.line,
      variable: varName,
      ...(suggestion ? { suggestion } : {}),
      message: suggestion
        ? `Variable "${varName}" is read before being defined; did you mean "${suggestion}"?`
        : `Variable "${varName}" is read before being defined.`,
    });
  }

  let unusedVarCount = 0;
  for (const [varName, def] of definedVars) {
    if (def.externalReads === 0) {
      unusedVarCount += 1;
      findings.push({
        code: 'VAR_UNUSED',
        severity: 'info',
        scene: def.scene,
        line: def.line,
        variable: varName,
        message: `Variable "${varName}" is defined but never read externally.`,
      });
    }
  }

  if (hasDynamicTargets) {
    limitations.push(
      'Dynamic jump or scene targets were detected; reachability, dead-end, and cycle results may be incomplete.',
    );
  }
  if (hasDynamicVarWrite) {
    limitations.push(
      'Dynamic variable names were written; variable flow results may be incomplete.',
    );
  }
  if (incompleteScenes > 0 || skippedScenes > 0) {
    limitations.push(
      'Variable flow (VAR_UNDEFINED / VAR_UNUSED) may be incomplete because some scenes were skipped or exceeded sceneBytes.',
    );
  }

  findings.sort(compareFindings);

  let missingSceneTargets = 0;
  let missingLabelTargets = 0;
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const f of findings) {
    if (f.code === 'MISSING_SCENE_TARGET') missingSceneTargets += 1;
    if (f.code === 'MISSING_LABEL_TARGET') missingLabelTargets += 1;
    if (f.severity === 'error') errors += 1;
    else if (f.severity === 'warning') warnings += 1;
    else infos += 1;
  }

  // Enforce bounded output budgets (maxEndings, maxFindings, detailBytes).
  let detailBytes = 2; // JSON overhead
  const boundedEndings: BranchEnding[] = [];
  for (const ending of allEndings) {
    if (boundedEndings.length >= BRANCH_ANALYZE_LIMITS.maxEndings) {
      stopReason ??= 'report_limit';
      limitations.push(
        `Endings list truncated at maxEndings (${BRANCH_ANALYZE_LIMITS.maxEndings}).`,
      );
      break;
    }
    const cost = jsonBytes(ending) + 1;
    if (detailBytes + cost > BRANCH_ANALYZE_LIMITS.detailBytes) {
      stopReason ??= 'report_limit';
      limitations.push('Endings list truncated to stay within detailBytes budget.');
      break;
    }
    boundedEndings.push(ending);
    detailBytes += cost;
  }

  const boundedFindings: BranchFinding[] = [];
  for (const finding of findings) {
    if (boundedFindings.length >= BRANCH_ANALYZE_LIMITS.maxFindings) {
      stopReason ??= 'report_limit';
      limitations.push(
        `Findings list truncated at maxFindings (${BRANCH_ANALYZE_LIMITS.maxFindings}).`,
      );
      break;
    }
    const cost = jsonBytes(finding) + 1;
    if (detailBytes + cost > BRANCH_ANALYZE_LIMITS.detailBytes) {
      stopReason ??= 'report_limit';
      limitations.push('Findings list truncated to stay within detailBytes budget.');
      break;
    }
    boundedFindings.push(finding);
    detailBytes += cost;
  }

  let boundedEdges: BranchEdge[] | undefined;
  if (includeGraph) {
    graphEdges.sort((a, b) => {
      if (a.from !== b.from) return a.from < b.from ? -1 : 1;
      if (a.line !== b.line) return a.line - b.line;
      return a.to < b.to ? -1 : a.to > b.to ? 1 : 0;
    });
    boundedEdges = [];
    for (const edge of graphEdges) {
      const cost = jsonBytes(edge) + 1;
      if (detailBytes + cost > BRANCH_ANALYZE_LIMITS.detailBytes) {
        stopReason ??= 'report_limit';
        limitations.push('Graph edges truncated to stay within detailBytes budget.');
        break;
      }
      boundedEdges.push(edge);
      detailBytes += cost;
    }
  }

  let boundedRoutes: BranchRoute[] | undefined;
  let routesTruncated: boolean | undefined;
  if (includeRoutes) {
    const endingByBlockId = new Map<string, RawEnding>();
    for (const ending of rawEndings) {
      if (!endingByBlockId.has(ending.blockId)) {
        endingByBlockId.set(ending.blockId, ending);
      }
    }
    if (entryRecord) {
      const synthesized = synthesizeRoutes(
        entryRecord.entryBlockId,
        blocksById,
        endingByBlockId,
        () => performance.now() - start >= BRANCH_ANALYZE_LIMITS.timeMs,
      );
      if (synthesized.timedOut) {
        stopReason ??= 'time_limit';
        limitations.push('Route synthesis stopped early due to time limit.');
      }
      routesTruncated = synthesized.routesTruncated;
      boundedRoutes = [];
      for (const route of synthesized.routes) {
        const cost = jsonBytes(route) + 1;
        if (detailBytes + cost > BRANCH_ANALYZE_LIMITS.detailBytes) {
          routesTruncated = true;
          stopReason ??= 'report_limit';
          limitations.push('Routes list truncated to stay within detailBytes budget.');
          break;
        }
        boundedRoutes.push(route);
        detailBytes += cost;
      }
    } else {
      boundedRoutes = [];
      routesTruncated = false;
    }
  }

  const complete =
    stopReason === null
    && incompleteScenes === 0
    && skippedScenes === 0
    && !hasDynamicTargets
    && !hasDynamicVarWrite;

  return {
    projectId: project.id,
    entryScene,
    complete,
    hasDynamicTargets,
    hasDynamicVarWrite,
    elapsedMs: Math.round(performance.now() - start),
    limits: { ...BRANCH_ANALYZE_LIMITS, scenes: limit },
    stopReason,
    inventoryError,
    scope: {
      totalScenes,
      analyzedScenes: scenes.size,
      skippedScenes,
      incompleteScenes,
    },
    summary: {
      scenes: scenes.size,
      reachableScenes: reachableScenes.size,
      unreachableScenes: unreachableSceneCount,
      labels: totalLabelCount,
      unreachableLabels: unreachableLabelCount,
      endings: allEndings.length,
      reachableEndings: reachableEndingCount,
      deadEndScenes: deadEndSceneCount,
      infiniteLoops: infiniteLoopCount,
      missingSceneTargets,
      missingLabelTargets,
      undefinedVars: undefinedVarCount,
      unusedVars: unusedVarCount,
      definedVars: definedVars.size,
      maxMinChoiceDepth,
      errors,
      warnings,
      infos,
    },
    endings: boundedEndings,
    findings: boundedFindings,
    ...(includeGraph ? { edges: boundedEdges } : {}),
    ...(includeRoutes ? { routes: boundedRoutes, routesTruncated } : {}),
    limitations,
  };
}
