import { z } from 'zod';
import { normalizeTerreUrl } from '../terre.js';
import { validateRelativePath } from '../filesystem.js';

export const MAX_PAGES = 50;
export const MAX_CHOICES = 20;

export function parseChoices(raw?: string): number[] {
  if (raw === undefined) return [];
  if (!/^[1-9]\d*(?:,[1-9]\d*)*$/.test(raw)) throw new Error('Invalid choices');
  const list = raw.split(',').map(Number);
  if (list.length < 1 || list.length > MAX_CHOICES || list.some(n => !Number.isInteger(n) || n < 1 || n > 100)) {
    throw new Error('Invalid choices');
  }
  return list;
}

export const expectations = z.array(z.object({
  text: z.string().min(1).max(4096),
  speaker: z.string().max(256).optional(),
  black: z.boolean().optional(),
  bgm: z.string().max(512).optional(),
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
export interface Frame { text: string; speaker: string; overflow: boolean }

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
