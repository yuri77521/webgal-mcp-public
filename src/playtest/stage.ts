import { PNG } from 'pngjs';
import type { Expected } from './checks.js';

export interface Figure {
  id: string;
  asset: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

// Bounds are normalized to the stage; tolerate up to half a CSS pixel at
// the fixed 1280 x 720 test viewport. Keep identity and draw order exact.
export function sameFigures(a: Figure[] | null, b: Figure[] | null) {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((f, i) => {
    const g = b[i];
    return f.id === g.id && f.asset === g.asset &&
      Math.abs(f.x - g.x) <= 0.5 / 1280 && Math.abs(f.width - g.width) <= 0.5 / 1280 &&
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

interface Sprite {
  key: string;
  sourceUrl: string;
  pixiContainer: {
    visible: boolean; worldVisible?: boolean; worldAlpha: number;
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
      const b = sprite.getBounds();
      if (!obj.key || typeof obj.key !== 'string' || obj.key.length > 128 || figures.some(f => f.id === obj.key) ||
          ![b.x, b.y, b.width, b.height].every(Number.isFinite) || b.width <= 0 || b.height <= 0) return null;
      const local = /^(?:\.\/)?game\/figure\/([^?#]+)/.exec(obj.sourceUrl);
      figures.push({ id: obj.key, asset: local ? decodeURIComponent(local[1]).slice(0, 512) : null,
        x: (b.x + b.width / 2) / app.stageWidth, y: (b.y + b.height / 2) / app.stageHeight,
        width: b.width / app.stageWidth, height: b.height / app.stageHeight });
    }
  } catch { return null; }
  return figures;
}

// Sample the upper stage instead of counting dialogue and the bottom toolbar.
export function darkFraction(png: Buffer) {
  return stagePixels(png).dark;
}

export function stagePixels(png: Buffer) {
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
  return { dark: dark / samples, rgb };
}

function rect(f: Figure) {
  const left = Math.max(0, f.x - f.width / 2);
  const right = Math.min(1, f.x + f.width / 2);
  const top = Math.max(0, f.y - f.height / 2);
  const bottom = Math.min(1, f.y + f.height / 2);
  const area = Math.max(0, right - left) * Math.max(0, bottom - top);
  return { left, right, top, bottom, area };
}

export function checkStage(figures: Figure[] | null, previous: Figure[] | null, dark: number, expected?: Expected) {
  const review: { code: string; ids: string[] }[] = [];
  const failures: { code: string; ids: string[] }[] = [];
  const black = dark >= 0.98;
  if (expected?.black !== undefined && expected.black !== black) failures.push({ code: 'BLACK_MISMATCH', ids: [] });
  if (black && expected?.black === undefined) review.push({ code: 'NEAR_BLACK', ids: [] });
  if (!figures) {
    if (expected?.figures?.length) failures.push({ code: 'FIGURES_UNVERIFIED', ids: [] });
    return { figures, dark, review, failures };
  }
  for (const f of expected?.figures ?? []) {
    const actual = figures.find(g => g.id === f.id);
    const visible = actual && rect(actual).area > 0;
    if (Boolean(visible) !== f.visible) failures.push({ code: 'VISIBILITY_MISMATCH', ids: [f.id] });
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
    if (old.asset && now.asset && old.asset !== now.asset && wanted?.asset === undefined) {
      review.push({ code: 'ASSET_CHANGE', ids: [old.id] });
    }
    if (Math.abs(now.y - old.y) > 0.25 || (wanted?.x === undefined && Math.abs(now.x - old.x) > 0.25)) {
      review.push({ code: 'POSITION_JUMP', ids: [old.id] });
    }
  }
  for (const [i, f] of figures.entries()) {
    const a = rect(f);
    if (a.area < f.width * f.height * 0.65) review.push({ code: 'OUT_OF_FRAME', ids: [f.id] });
    for (const g of figures.slice(i + 1)) {
      const b = rect(g);
      const overlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
        * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      if (overlap > 0.65 * Math.min(a.area, b.area)) review.push({ code: 'POSSIBLE_OCCLUSION', ids: [f.id, g.id] });
    }
  }
  return { figures, dark, review, failures };
}
