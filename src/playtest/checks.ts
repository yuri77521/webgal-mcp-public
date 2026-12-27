import { z } from 'zod';
import { normalizeTerreUrl } from '../terre.js';
import { validateRelativePath } from '../filesystem.js';

export const MAX_PAGES = 50;
export const MAX_CHOICES = 20;
export const MAX_ROUTES = 16;
export const MAX_DEBUG_VARS = 64;

export type JumpTarget = { scene: string; line: number };
export type DebugVar = { key: string; value: string | number | boolean; isGlobal?: boolean };
export type RouteSpec = {
  name?: string;
  choices: number[];
  pages?: number;
  expect?: Expectation[];
  jump?: JumpTarget;
  vars?: DebugVar[];
};

const DEBUG_VAR_KEY_RE = /^[A-Za-z_$][A-Za-z0-9_$.]{0,63}$/;
const ROUTE_KEYS = new Set(['name', 'choices', 'pages', 'expect', 'jump', 'vars']);
const DEBUG_VAR_KEYS = new Set(['key', 'value', 'isGlobal']);
const JUMP_KEYS = new Set(['scene', 'line']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function parseChoices(raw?: string): number[] {
  if (raw === undefined) return [];
  if (!/^[1-9]\d*(?:,[1-9]\d*)*$/.test(raw)) throw new Error('Invalid choices');
  const list = raw.split(',').map(Number);
  if (list.length < 1 || list.length > MAX_CHOICES || list.some(n => !Number.isInteger(n) || n < 1 || n > 100)) {
    throw new Error('Invalid choices');
  }
  return list;
}

export function jumpTarget(scene?: string, line?: string | number): JumpTarget | undefined {
  if (scene === undefined && line === undefined) return undefined;
  if (scene === undefined || line === undefined) throw new Error('Both jump scene and line are required');
  if (
    typeof scene !== 'string' ||
    !scene ||
    scene.length > 512 ||
    /[%;?#\r\n\u0000-\u001f\u007f]/.test(scene) ||
    scene.includes('://')
  ) {
    throw new Error('Invalid jump scene');
  }
  const normalized = validateRelativePath(scene);
  if (!normalized || !normalized.toLowerCase().endsWith('.txt')) {
    throw new Error('Invalid jump scene');
  }
  let parsedLine: number;
  if (typeof line === 'string') {
    if (!/^[1-9]\d*$/.test(line)) throw new Error('Invalid jump line');
    parsedLine = Number(line);
  } else if (typeof line === 'number' && Number.isInteger(line)) {
    parsedLine = line;
  } else {
    throw new Error('Invalid jump line');
  }
  if (parsedLine < 1 || parsedLine > 1_000_000) throw new Error('Invalid jump line');
  return { scene: normalized, line: parsedLine };
}

function validateDebugVarValue(value: unknown): value is string | number | boolean {
  if (typeof value === 'string') return value.length <= 1024;
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'boolean';
}

export function parseDebugVars(raw: unknown): DebugVar[] {
  if (Array.isArray(raw)) {
    if (raw.length > MAX_DEBUG_VARS) throw new Error('Too many debug vars');
    const seen = new Set<string>();
    const parsed = raw.map(item => {
      if (!isPlainObject(item)) throw new Error('Invalid debug var entry');
      for (const k of Object.keys(item)) {
        if (!DEBUG_VAR_KEYS.has(k)) throw new Error('Unexpected debug var field');
      }
      const { key, value, isGlobal } = item;
      if (typeof key !== 'string' || !DEBUG_VAR_KEY_RE.test(key)) throw new Error('Invalid debug var key');
      if (!validateDebugVarValue(value)) throw new Error('Invalid debug var value');
      if (isGlobal !== undefined && typeof isGlobal !== 'boolean') throw new Error('Invalid debug var isGlobal');
      const dedupeKey = `${isGlobal ? 'g' : 'l'}:${key}`;
      if (seen.has(dedupeKey)) throw new Error('Duplicate debug var key');
      seen.add(dedupeKey);
      return isGlobal === true ? { key, value, isGlobal: true } : { key, value };
    });
    parsed.sort((a, b) => (a.isGlobal ? 1 : 0) - (b.isGlobal ? 1 : 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return parsed;
  }
  if (isPlainObject(raw)) {
    const entries = Object.entries(raw);
    if (entries.length > MAX_DEBUG_VARS) throw new Error('Too many debug vars');
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return entries.map(([key, value]) => {
      if (!DEBUG_VAR_KEY_RE.test(key)) throw new Error('Invalid debug var key');
      if (!validateDebugVarValue(value)) throw new Error('Invalid debug var value');
      return { key, value };
    });
  }
  throw new Error('Invalid debug vars');
}

export const expectations = z.array(z.object({
  text: z.string().min(1).max(4096),
  speaker: z.string().max(256).optional(),
  black: z.boolean().optional(),
  bgm: z.string().max(512).optional(),
  vocal: z.string().max(256).refine(v => !/[\r\n]/.test(v)).optional(),
  figures: z.array(z.object({
    id: z.string().min(1).max(128),
    visible: z.boolean().default(true),
    asset: z.string().min(1).max(512).optional(),
    x: z.number().min(0).max(1).optional(),
    kind: z.enum(['img', 'gif', 'live2d', 'spine', 'character', 'video']).optional(),
  }).strict().refine(f => f.visible || (f.asset === undefined && f.x === undefined && f.kind === undefined)))
    .max(32).refine(list => new Set(list.map(f => f.id)).size === list.length).optional(),
}).strict()).min(1).max(MAX_PAGES);
export type Expected = z.infer<typeof expectations>[number];
export type Expectation = Expected;
export interface Frame { text: string; speaker: string; overflow: boolean }

export function parseRoutes(raw: unknown): RouteSpec[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_ROUTES) {
    throw new Error('Invalid routes');
  }
  return raw.map(entry => {
    if (!isPlainObject(entry)) throw new Error('Invalid route');
    for (const k of Object.keys(entry)) {
      if (!ROUTE_KEYS.has(k)) throw new Error('Unexpected route field');
    }
    let name: string | undefined;
    if (entry.name !== undefined) {
      if (typeof entry.name !== 'string' || !entry.name.length || entry.name.length > 128) {
        throw new Error('Invalid route name');
      }
      name = entry.name;
    }
    let choices: number[] = [];
    if (entry.choices !== undefined) {
      if (
        !Array.isArray(entry.choices) ||
        entry.choices.length > MAX_CHOICES ||
        entry.choices.some(c => typeof c !== 'number' || !Number.isInteger(c) || c < 1 || c > 100)
      ) {
        throw new Error('Invalid route choices');
      }
      choices = entry.choices as number[];
    }
    const hasPages = entry.pages !== undefined;
    const hasExpect = entry.expect !== undefined;
    if (hasPages === hasExpect) throw new Error('Route must specify either pages or expect');
    let pages: number | undefined;
    let expect: Expectation[] | undefined;
    if (hasPages) {
      if (typeof entry.pages !== 'number' || !Number.isInteger(entry.pages) || entry.pages < 1 || entry.pages > MAX_PAGES) {
        throw new Error('Invalid route pages');
      }
      pages = entry.pages;
    } else {
      expect = expectations.parse(entry.expect);
    }
    let jump: JumpTarget | undefined;
    if (entry.jump !== undefined) {
      if (!isPlainObject(entry.jump)) throw new Error('Invalid route jump');
      for (const k of Object.keys(entry.jump)) {
        if (!JUMP_KEYS.has(k)) throw new Error('Unexpected route jump field');
      }
      if (entry.jump.scene === undefined || entry.jump.line === undefined) {
        throw new Error('Both jump scene and line are required');
      }
      jump = jumpTarget(entry.jump.scene as string, entry.jump.line as string | number);
    }
    const vars = entry.vars !== undefined ? parseDebugVars(entry.vars) : undefined;
    if (vars !== undefined && !jump) {
      throw new Error('Debug vars require a jump target');
    }
    return {
      ...(name !== undefined ? { name } : {}),
      choices,
      ...(pages !== undefined ? { pages } : {}),
      ...(expect !== undefined ? { expect } : {}),
      ...(jump !== undefined ? { jump } : {}),
      ...(vars !== undefined ? { vars } : {}),
    };
  });
}

// Only allow exact preview-sync websocket endpoint on the scoped target host.
export function isPreviewSyncWs(target: URL, wsUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(wsUrl);
  } catch {
    return false;
  }
  const expectedProtocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
  return (
    parsed.protocol === expectedProtocol &&
    parsed.host === target.host &&
    parsed.pathname === '/api/webgalsync' &&
    parsed.search === '' &&
    parsed.hash === '' &&
    parsed.username === '' &&
    parsed.password === ''
  );
}

// Only preview_get_url and first_build_preview shapes. Check the raw path
// before URL normalization so dot segments cannot widen the request scope.
export function previewTarget(input: string): URL {
  const match = /^(http:\/\/[^/]+)\/(?:games\/([^/?#]+)\/)?$/.exec(input);
  if (!match || input.trim() !== input) throw new Error('Invalid preview');
  const origin = normalizeTerreUrl(match[1]);
  if (match[2]) {
    const dir = validateRelativePath(decodeURIComponent(match[2]));
    if (!dir || dir.includes('/')) throw new Error('Invalid game');
    return new URL('/games/' + encodeURIComponent(dir) + '/', origin);
  }
  return new URL(origin);
}

export function allowed(target: URL, input: string, method: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  try {
    const url = new URL(input);
    if (url.origin !== target.origin || url.username || url.password || !url.pathname.startsWith(target.pathname)) return false;
    const relative = url.pathname.slice(target.pathname.length);
    if (relative) validateRelativePath(decodeURIComponent(relative));
    return true;
  } catch { return false; }
}

export function checkFrame(frame: Frame, expected?: Expected) {
  const issues: string[] = [];
  if (frame.overflow) issues.push('TEXT_OVERFLOW');
  if (expected && frame.text !== expected.text) issues.push('TEXT_MISMATCH');
  if (expected?.speaker !== undefined && frame.speaker !== expected.speaker) issues.push('SPEAKER_MISMATCH');
  return issues;
}
