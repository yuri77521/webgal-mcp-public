import { PNG } from 'pngjs';
import type { Expected } from './checks.js';

export type FigureKind = 'img' | 'gif' | 'live2d' | 'spine' | 'character' | 'video' | 'unknown';

export interface Figure {
  id: string;
  asset: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  kind?: FigureKind;
  loaded?: boolean;
}

export interface StagePixels {
  dark: number;
  rgb: Uint8Array;
  width: number;
  height: number;
}

export interface PixelStability {
  same: boolean;
  bgUnverified: boolean;
  unmaskedCount: number;
  totalCount: number;
}

export interface CheckStageOptions {
  bgUnverified?: boolean;
  bgm?: string | null;
  vocal?: { asset: string | null; carriedOver: boolean; error: boolean };
}

const LIVE2D_MASK_PAD = 0.005;

// Bounds are normalized to the stage; tolerate up to half a CSS pixel at
// the fixed 1280 x 720 test viewport for static figures, and bounded idle
// jitter for Live2D figures. Keep identity, kind, load state, and draw order exact.
export function sameFigures(a: Figure[] | null, b: Figure[] | null) {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((f, i) => {
    const g = b[i];
    if (f.id !== g.id || f.asset !== g.asset || f.kind !== g.kind || f.loaded !== g.loaded) return false;
    if (f.kind === 'live2d') {
      return Math.abs(f.x - g.x) <= 0.01 && Math.abs(f.y - g.y) <= 0.01 &&
        Math.abs(f.width - g.width) <= 0.02 && Math.abs(f.height - g.height) <= 0.02;
    }
    return Math.abs(f.x - g.x) <= 0.5 / 1280 && Math.abs(f.width - g.width) <= 0.5 / 1280 &&
      Math.abs(f.y - g.y) <= 0.5 / 720 && Math.abs(f.height - g.height) <= 0.5 / 720;
  });
}

export function samePixels(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let changed = 0;
  let total = 0;
  for (let i = 0; i < a.length; i++) {
    const delta = Math.abs(a[i] - b[i]);
    if (delta > 10) changed++;
    total += delta;
  }
  return changed <= a.length * 0.01 && total <= a.length * 2;
}

export function samePixelsMasked(
  a: StagePixels,
  b: StagePixels,
  anchorFigures: Figure[] | null,
  currentFigures: Figure[] | null,
): PixelStability {
  if (a.rgb.length !== b.rgb.length || a.width !== b.width || a.height !== b.height || !(a.width > 0 && a.height > 0)) {
    return { same: false, bgUnverified: false, unmaskedCount: 0, totalCount: 0 };
  }
  const cols = Math.ceil(a.width / 8);
  const rows = Math.ceil(a.height * 0.68 / 8);
  const totalCount = cols * rows;
  const maskBoxes = [...(anchorFigures ?? []), ...(currentFigures ?? [])]
    .filter(f => f.kind === 'live2d' && f.loaded !== false && f.width > 0 && f.height > 0)
    .map(f => ({
      left: Math.max(0, f.x - f.width / 2 - LIVE2D_MASK_PAD),
      right: Math.min(1, f.x + f.width / 2 + LIVE2D_MASK_PAD),
      top: Math.max(0, f.y - f.height / 2 - LIVE2D_MASK_PAD),
      bottom: Math.min(1, f.y + f.height / 2 + LIVE2D_MASK_PAD),
    }));
  if (!maskBoxes.length) {
    return {
      same: samePixels(a.rgb, b.rgb),
      bgUnverified: false,
      unmaskedCount: totalCount,
      totalCount,
    };
  }
  let unmaskedCount = 0;
  let changed = 0;
  let total = 0;
  for (let row = 0; row < rows; row++) {
    const ny = (row * 8) / a.height;
    for (let col = 0; col < cols; col++) {
      const nx = (col * 8) / a.width;
      let masked = false;
      for (const box of maskBoxes) {
        if (nx >= box.left && nx <= box.right && ny >= box.top && ny <= box.bottom) {
          masked = true;
          break;
        }
      }
      if (masked) continue;
      unmaskedCount++;
      const base = (row * cols + col) * 3;
      for (let c = 0; c < 3; c++) {
        const delta = Math.abs(a.rgb[base + c] - b.rgb[base + c]);
        if (delta > 10) changed++;
        total += delta;
      }
    }
  }
  if (unmaskedCount < totalCount * 0.1) {
    return { same: true, bgUnverified: true, unmaskedCount, totalCount };
  }
  const channels = unmaskedCount * 3;
  return {
    same: changed <= channels * 0.01 && total <= channels * 2,
    bgUnverified: false,
    unmaskedCount,
    totalCount,
  };
}

interface Sprite {
  key: string;
  sourceUrl: string;
  sourceType?: string;
  pixiContainer: {
    visible: boolean; worldVisible?: boolean; worldAlpha: number;
    children?: unknown[];
    getBounds(): { x: number; y: number; width: number; height: number };
  };
}

// Executed in the preview. Use only public Pixi display bounds, not texture
// pixels or a mutable reference to the game. Unknown layouts stay unverified.
export function readFigures(): Figure[] | null {
  const app = (window as Window & { PIXIapp?: {
    stageWidth: number; stageHeight: number; figureObjects: Sprite[];
  } }).PIXIapp;
  if (!app || !Array.isArray(app.figureObjects) || app.figureObjects.length > 32 ||
      !(app.stageWidth > 0 && app.stageHeight > 0)) return null;
  const figures: Figure[] = [];
  try {
    for (const obj of app.figureObjects) {
      const sprite = obj.pixiContainer;
      if (!sprite.visible || sprite.worldVisible === false || sprite.worldAlpha < 0.05) continue;
      if (!obj.key || typeof obj.key !== 'string' || obj.key.length > 128 || figures.some(f => f.id === obj.key)) {
        return null;
      }
      const sourceType = typeof obj.sourceType === 'string' ? obj.sourceType : undefined;
      const sourceUrl = typeof obj.sourceUrl === 'string' ? obj.sourceUrl : '';
      const isLive2d = sourceType === 'live2d' || (sourceType === undefined && /\.json(?:[?#]|$)/i.test(sourceUrl));
      const knownKind: FigureKind | undefined = isLive2d ? 'live2d'
        : sourceType === 'img' || sourceType === 'gif' || sourceType === 'spine' ||
          sourceType === 'character' || sourceType === 'video' ? sourceType
        : sourceType !== undefined ? 'unknown' : undefined;
      const local = /^(?:\.\/)?game\/figure\/([^?#]+)/.exec(sourceUrl);
      const asset = local ? decodeURIComponent(local[1]).slice(0, 512) : null;
      const b = sprite.getBounds();
      const validBounds = [b.x, b.y, b.width, b.height].every(Number.isFinite) && b.width > 0 && b.height > 0;
      if (isLive2d) {
        const emptyContainer = Array.isArray(sprite.children) && sprite.children.length === 0;
        if (emptyContainer || !validBounds) {
          figures.push({ id: obj.key, asset, kind: 'live2d', loaded: false, x: 0, y: 0, width: 0, height: 0 });
          continue;
        }
        figures.push({
          id: obj.key, asset, kind: 'live2d', loaded: true,
          x: (b.x + b.width / 2) / app.stageWidth, y: (b.y + b.height / 2) / app.stageHeight,
          width: b.width / app.stageWidth, height: b.height / app.stageHeight,
        });
        continue;
      }
      if (!validBounds) return null;
      const figure: Figure = {
        id: obj.key, asset,
        x: (b.x + b.width / 2) / app.stageWidth, y: (b.y + b.height / 2) / app.stageHeight,
        width: b.width / app.stageWidth, height: b.height / app.stageHeight,
      };
      if (knownKind !== undefined) figure.kind = knownKind;
      figures.push(figure);
    }
  } catch { return null; }
  return figures;
}

// Sample the upper stage instead of counting dialogue and the bottom toolbar.
export function darkFraction(png: Buffer) {
  return stagePixels(png).dark;
}

export function stagePixels(png: Buffer): StagePixels {
  const { width, height, data } = PNG.sync.read(png);
  const rgb = new Uint8Array(Math.ceil(width / 8) * Math.ceil(height * 0.68 / 8) * 3);
  let samples = 0;
  let dark = 0;
  for (let y = 0; y < height * 0.68; y += 8) {
    for (let x = 0; x < width; x += 8) {
      const i = 4 * (y * width + x);
      if (Math.max(data[i], data[i + 1], data[i + 2]) <= 12) dark++;
      rgb[samples * 3] = data[i];
      rgb[samples * 3 + 1] = data[i + 1];
      rgb[samples * 3 + 2] = data[i + 2];
      samples++;
    }
  }
  return { dark: dark / samples, rgb, width, height };
}

function rect(f: Figure) {
  const left = Math.max(0, f.x - f.width / 2);
  const right = Math.min(1, f.x + f.width / 2);
  const top = Math.max(0, f.y - f.height / 2);
  const bottom = Math.min(1, f.y + f.height / 2);
  const area = Math.max(0, right - left) * Math.max(0, bottom - top);
  return { left, right, top, bottom, area };
}

export function checkStage(
  figures: Figure[] | null,
  previous: Figure[] | null,
  dark: number,
  expected?: Expected,
  options?: CheckStageOptions,
) {
  const review: { code: string; ids: string[] }[] = [];
  const failures: { code: string; ids: string[] }[] = [];
  const black = dark >= 0.98;
  if (expected?.black !== undefined && expected.black !== black) failures.push({ code: 'BLACK_MISMATCH', ids: [] });
  if (black && expected?.black === undefined) review.push({ code: 'NEAR_BLACK', ids: [] });
  const bgm = options?.bgm ?? null;
  if (expected?.bgm !== undefined) {
    if (bgm === null) failures.push({ code: 'BGM_UNVERIFIED', ids: [] });
    else if (bgm !== expected.bgm) failures.push({ code: 'BGM_MISMATCH', ids: [] });
  }
  const vocalFields = options?.vocal !== undefined
    ? {
        vocal: options.vocal.asset,
        ...(options.vocal.carriedOver ? { vocalCarriedOver: true } : {}),
      }
    : {};
  if (expected?.vocal !== undefined) {
    if (expected.vocal === '') {
      if (!options?.vocal || options.vocal.error || options.vocal.asset === null) {
        failures.push({ code: 'VOCAL_UNVERIFIED', ids: [] });
      } else if (options.vocal.asset !== '' && !options.vocal.carriedOver) {
        failures.push({ code: 'VOCAL_MISMATCH', ids: [] });
      }
    } else if (!options?.vocal || options.vocal.asset === null || options.vocal.error) {
      failures.push({ code: 'VOCAL_UNVERIFIED', ids: [] });
    } else if (options.vocal.asset !== expected.vocal) {
      failures.push({ code: 'VOCAL_MISMATCH', ids: [] });
    }
  }
  if (!figures) {
    if (expected?.figures?.length) failures.push({ code: 'FIGURES_UNVERIFIED', ids: [] });
    return { figures, dark, bgm, ...vocalFields, review, failures };
  }
  const unloadedIds = new Set<string>();
  for (const f of figures) {
    if (f.kind === 'live2d' && f.loaded === false) {
      unloadedIds.add(f.id);
      failures.push({ code: 'LIVE2D_NOT_RENDERED', ids: [f.id] });
    }
  }
  for (const f of expected?.figures ?? []) {
    const actual = figures.find(g => g.id === f.id);
    const unloaded = actual && unloadedIds.has(actual.id);
    const visible = actual && !unloaded && rect(actual).area > 0;
    if (!unloaded && Boolean(visible) !== f.visible) failures.push({ code: 'VISIBILITY_MISMATCH', ids: [f.id] });
    if (actual && f.kind !== undefined && actual.kind !== f.kind) failures.push({ code: 'KIND_MISMATCH', ids: [f.id] });
    if (actual && visible && f.asset !== undefined && actual.asset !== f.asset) failures.push({ code: 'ASSET_MISMATCH', ids: [f.id] });
    if (actual && visible && f.x !== undefined && Math.abs(actual.x - f.x) > 0.05) failures.push({ code: 'POSITION_MISMATCH', ids: [f.id] });
  }
  for (const old of previous ?? []) {
    const now = figures.find(g => g.id === old.id);
    const wanted = expected?.figures?.find(g => g.id === old.id);
    if (!now) {
      if (!wanted) review.push({ code: 'FIGURE_EXIT', ids: [old.id] });
      continue;
    }
    if (unloadedIds.has(now.id) || (old.kind === 'live2d' && old.loaded === false)) continue;
    if (old.asset && now.asset && old.asset !== now.asset && wanted?.asset === undefined) {
      review.push({ code: 'ASSET_CHANGE', ids: [old.id] });
    }
    if (Math.abs(now.y - old.y) > 0.25 || (wanted?.x === undefined && Math.abs(now.x - old.x) > 0.25)) {
      review.push({ code: 'POSITION_JUMP', ids: [old.id] });
    }
  }
  for (const [i, f] of figures.entries()) {
    if (unloadedIds.has(f.id)) continue;
    const a = rect(f);
    if (a.area < f.width * f.height * 0.65) review.push({ code: 'OUT_OF_FRAME', ids: [f.id] });
    for (const g of figures.slice(i + 1)) {
      if (unloadedIds.has(g.id)) continue;
      const b = rect(g);
      const overlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
        * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      if (overlap > 0.65 * Math.min(a.area, b.area)) review.push({ code: 'POSSIBLE_OCCLUSION', ids: [f.id, g.id] });
    }
  }
  if (options?.bgUnverified) {
    const live2dIds = figures.filter(f => f.kind === 'live2d' && f.loaded !== false).map(f => f.id);
    if (live2dIds.length) review.push({ code: 'LIVE2D_BG_UNVERIFIED', ids: live2dIds });
  }
  return { figures, dark, bgm, ...vocalFields, review, failures };
}
