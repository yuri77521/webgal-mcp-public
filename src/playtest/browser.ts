/// <reference lib="dom" />
import type { Page } from 'playwright-core';
import type { Frame } from './checks.js';

// WebGAL 4.6.7 draws strokes with extra nested copies of each glyph.
// Read only the direct text of the layout span, including punctuation groups.
export function sample() {
  const box = document.getElementById('textBoxMain');
  const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  const advance = !!hit?.closest('#FullScreenClick');
  // WebGAL 4.6.7's unmountPerform("choose") leaves an empty <div></div> inside #chooseContainer.
  // Treat #chooseContainer as active only when it has a visible interactive/text child.
  const choice = Boolean(
    document.querySelector('#chooseContainer input#user-input') ||
    Array.from(document.querySelectorAll('#chooseContainer button, #chooseContainer [class*="Choose_item_outer"] > *, #chooseContainer > div > div > div')).some(el => {
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && (el.tagName === 'BUTTON' || (el.textContent ?? '').trim().length > 0);
    }),
  );
  if (!box || !advance || choice) return { choice, advance, frame: null, pending: false };
  const parts = Array.from(box.children) as HTMLElement[];
  const body = parts.find(el => el.querySelector('span[id]'));
  if (!body) return { choice, advance, frame: null, pending: false };
  let uncertain = false;
  function visible(el: Element) {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    let left = Math.max(0, r.left), right = Math.min(innerWidth, r.right);
    let top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom);
    let opacity = 1;
    for (let layer: Element | null = el; layer; layer = layer.parentElement) {
      const style = getComputedStyle(layer);
      opacity *= Number(style.opacity);
      for (const match of style.filter.matchAll(/opacity\(([\d.]+)(%?)\)/g)) {
        opacity *= Number(match[1]) / (match[2] ? 100 : 1);
      }
      if (opacity < 1 / 255) return false;
      const bounds = layer.getBoundingClientRect();
      if (style.clipPath !== 'none') {
        // Use the intersection of axis-aligned insets. Other shapes cannot
        // establish visibility from layout rectangles alone.
        const inset = /^inset\(([^)]+)\)$/.exec(style.clipPath);
        if (!inset) { uncertain = true; return false; }
        const values = inset[1].split(' ');
        if (!values.every(v => /^-?[\d.]+(?:px|%)$/.test(v))) { uncertain = true; return false; }
        const [t, x = t, y = t, l = x] = values;
        const edge = (v: string, size: number) => parseFloat(v) * (v.endsWith('%') ? size / 100 : 1);
        left = Math.max(left, bounds.left + edge(l, bounds.width));
        right = Math.min(right, bounds.right - edge(x, bounds.width));
        top = Math.max(top, bounds.top + edge(t, bounds.height));
        bottom = Math.min(bottom, bounds.bottom - edge(y, bounds.height));
      }
      if (style.overflowX !== 'visible') {
        left = Math.max(left, bounds.left);
        right = Math.min(right, bounds.right);
      }
      if (style.overflowY !== 'visible') {
        top = Math.max(top, bounds.top);
        bottom = Math.min(bottom, bounds.bottom);
      }
    }
    return right > left && bottom > top;
  }
  function painted(el: Element) {
    const style = getComputedStyle(el);
    function hasColor(color: string) {
      if (!color || color === 'transparent') return false;
      const alpha = /(?:rgba\([^)]*, |\/ )([\d.]+)(%?)\)$/.exec(color);
      return !alpha || Number(alpha[1]) / (alpha[2] ? 100 : 1) >= 1 / 255;
    }
    if (hasColor(style.webkitTextFillColor || style.color) ||
        (parseFloat(style.webkitTextStrokeWidth) > 0 && hasColor(style.webkitTextStrokeColor))) return true;
    if (style.backgroundClip !== 'text') return false;
    if (hasColor(style.backgroundColor)) return true;
    const image = style.backgroundImage;
    if (image === 'none') return false;
    // Chrome serializes ordinary gradient stops as rgb/rgba. A background
    // image alone does not prove any text was painted.
    const stops = image.match(/rgba?\([^()]*\)/g) ?? [];
    if (!/^(?:repeating-)?(?:linear|radial|conic)-gradient\(/.test(image) ||
        stops.length < 2 || /(?:url|image-set|color|oklch|oklab|lab|lch)\(/.test(image)) {
      uncertain = true;
      return false;
    }
    return stops.some(hasColor);
  }
  function read(el: Element) {
    if (!visible(el)) return '';
    return Array.from(el.querySelectorAll('span[class*="_zhanwei_"]'), span => {
      const value = Array.from(span.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join('');
      if (!value || !visible(span)) return '';
      // WebGAL's layout glyph is transparent. Its identical children paint
      // the fill and outline, but together represent a single character.
      return painted(span) || Array.from(span.children).some(child =>
        child.textContent === value && visible(child) && painted(child)) ? value : '';
    }).join('').trim();
  }
  const names = new Set(parts.filter(el => el !== body && el.id !== 'miniAvatar' &&
    el.querySelector('[class*="showname"]')).map(read).filter(Boolean));
  if (names.size > 1) return { choice, advance, frame: null, pending: true };
  const speaker = names.values().next().value ?? '';
  const text = read(body);
  if (uncertain) return { choice, advance, frame: null, pending: true };
  const overflow = body.scrollHeight > body.clientHeight + 2 || body.scrollWidth > body.clientWidth + 2;
  const pending = body.getAnimations({ subtree: true }).some(a =>
    a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity);
  return { choice, advance, frame: text ? { text, speaker, overflow } : null, pending };
}

export async function start(page: Page) {
  // Only click recognized controls. Never click choices or resume an old save.
  const enter = page.locator('.title-enter-container__center-text').first();
  const language = page.getByText('简体中文', { exact: true }).first();
  const begin = page.locator('span:text-is("开始游戏")').last();
  const deadline = Date.now() + 12000;
  const clicked = new Set();
  while (Date.now() < deadline) {
    const state = await page.evaluate(sample);
    if (state.advance || state.choice) return true;
    for (const control of [enter, language, begin]) {
      if (clicked.has(control) || !(await control.isVisible())) continue;
      // Locator.click scrolls the scaled WebGAL root. Only click an exposed
      // button at its current position, never a hidden title layer.
      const point = await control.evaluate(el => {
        const r = el.getBoundingClientRect();
        const x = r.x + r.width / 2, y = r.y + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        return hit && (el.contains(hit) || el.parentElement === hit.parentElement) ? { x, y } : null;
      });
      if (!point) continue;
      await page.mouse.click(point.x, point.y);
      clicked.add(control);
      break;
    }
    await page.waitForTimeout(100);
  }
  return false;
}

// Direct sync-scene jumps bypass the Title screen, but a fresh browser context
// in WebGAL 4.6.7 can still show the first-run language picker overlay on top
// of #FullScreenClick. Dismiss only that recognized overlay if present.
export async function dismissJumpOverlays(page: Page) {
  const language = page.locator(
    '[class*="langSelect"] :text-is("简体中文"), [class*="langWrapper"] :text-is("简体中文")',
  ).first();
  const deadline = Date.now() + 3000;
  let clicked = false;
  while (Date.now() < deadline) {
    const state = await page.evaluate(sample);
    if (state.advance || state.choice) return true;
    if (!clicked && await language.isVisible().catch(() => false)) {
      const point = await language.evaluate(el => {
        const r = el.getBoundingClientRect();
        const x = r.x + r.width / 2, y = r.y + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        return hit && (el.contains(hit) || el.parentElement === hit.parentElement) ? { x, y } : null;
      });
      if (point) {
        await page.mouse.click(point.x, point.y);
        clicked = true;
      }
    }
    await page.waitForTimeout(80);
  }
  const state = await page.evaluate(sample);
  return state.advance || state.choice;
}

export async function nextFrame(page: Page, previous?: Frame) {
  let key = '';
  let since = Date.now();
  const deadline = since + 8500;
  while (Date.now() < deadline) {
    const { frame, pending, choice } = await page.evaluate(sample);
    if (choice) return 'choice';
    const current = JSON.stringify(frame);
    if (current !== key || pending) { key = current; since = Date.now(); }
    if (frame && Date.now() - since >= 350 &&
        (!previous || frame.text !== previous.text || frame.speaker !== previous.speaker)) return frame;
    await page.waitForTimeout(100);
  }
  return 'no_observable_progress';
}

// Evaluate in Chrome. Finite Web Animations include their scheduled delay.
// Infinite decorative CSS loops are assessed by the visual samples instead.
export function transitionActive() {
  const app = (window as Window & { PIXIapp?: { stageAnimations?: unknown[] } }).PIXIapp;
  if (app?.stageAnimations?.length) return true;
  return document.getAnimations().some(animation =>
    (animation.pending || animation.playState === 'running') &&
    animation.effect?.getTiming().iterations !== Infinity);
}

// Evaluate in Chrome. Detect WebGAL 4.6.7 choice items (or button fallbacks)
// and distinguish getUserInput, which shares #chooseContainer.
export function readChoices() {
  if (document.querySelector('#chooseContainer input#user-input')) {
    return { kind: 'input' as const, items: [] as { text: string; disabled: boolean; point: { x: number; y: number } | null }[] };
  }
  let nodes = Array.from(document.querySelectorAll('#chooseContainer [class*="Choose_item_outer"] > [class*="Choose_item"]'));
  if (!nodes.length) {
    nodes = Array.from(document.querySelectorAll('#chooseContainer [class*="Choose_item_outer"] > div'));
  }
  if (!nodes.length) {
    nodes = Array.from(document.querySelectorAll('#chooseContainer button'));
  }
  if (!nodes.length) {
    // WebGAL 4.6.7 template themes compile choose.scss with Emotion (css-* classes)
    // while keeping the 3-level structure: Choose_Main > Choose_item_outer > Choose_item.
    nodes = Array.from(document.querySelectorAll('#chooseContainer > div > div > div'));
  }
  const isDisabled = (node: Element | null) => {
    if (!node) return false;
    const className = typeof node.className === 'string' ? node.className : '';
    const style = getComputedStyle(node);
    return /disabled/i.test(className) ||
      style.cursor === 'not-allowed' ||
      style.pointerEvents === 'none' ||
      node.getAttribute('aria-disabled') === 'true' ||
      node.hasAttribute('disabled');
  };
  const items = nodes.filter(el => {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }).map(el => {
    const disabled = isDisabled(el) || isDisabled(el.parentElement);
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2;
    const y = r.y + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    const point = hit && el.contains(hit) ? { x, y } : null;
    return { text: (el.textContent ?? '').trim(), disabled, point };
  });
  return { kind: 'choose' as const, items };
}

// Evaluate in Chrome. Read the raw src attribute so "" is not resolved to document.baseURI.
// Normalize same-origin http(s) URLs and game/bgm relative paths; cross-origin URLs and broken audio return null.
export function readBgm(): string | null {
  const el = document.getElementById('currentBgm');
  if (!(el instanceof HTMLAudioElement)) return null;
  const raw = el.getAttribute('src');
  if (raw === null || raw.trim() === '') return '';
  if (el.error !== null) return null;
  let url: URL;
  try { url = new URL(raw, location.href); } catch { return null; }
  if (!/^https?:$/i.test(url.protocol) || url.origin !== location.origin) return null;
  const match = /(?:^|\/)game\/bgm\/([^?#]+)/.exec(url.pathname);
  if (!match) return null;
  try { return decodeURIComponent(match[1]).slice(0, 512); } catch { return null; }
}

// Evaluate in Chrome. Read #currentVocal raw src so "" is not resolved to document.baseURI.
// Check empty BEFORE el.error because real Chrome sets MediaError(4) on empty src="".
export function readVocal(): { asset: string | null; raw: string | null; error: boolean } {
  const el = document.getElementById('currentVocal');
  if (!el) return { asset: null, raw: null, error: false };
  const raw = el.getAttribute('src');
  if (raw === null || raw.trim() === '') return { asset: '', raw: raw ?? '', error: false };
  const mediaError = (el as HTMLMediaElement).error;
  if (mediaError !== null && mediaError !== undefined) return { asset: null, raw, error: true };
  let url: URL;
  try { url = new URL(raw, location.href); } catch { return { asset: null, raw, error: false }; }
  if (!/^https?:$/i.test(url.protocol) || url.origin !== location.origin) return { asset: null, raw, error: false };
  const match = /(?:^|\/)game\/vocal\/([^?#]+)/.exec(url.pathname);
  if (!match) return { asset: null, raw, error: false };
  try { return { asset: decodeURIComponent(match[1]).slice(0, 512), raw, error: false }; } catch { return { asset: null, raw, error: false }; }
}
