import { chromium, type Page, type Request } from 'playwright-core';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { allowed, checkFrame, expectations, MAX_PAGES, previewTarget, type Frame } from './checks.js';
import { comparePages, expectationId, priorPages } from './recheck.js';
import { PlaybackSources } from './source.js';
import {
  checkStage, stagePixels, readFigures, sameFigures, samePixels, samePixelsMasked,
  type Figure, type StagePixels,
} from './stage.js';
import { nextFrame, sample, start, transitionActive } from './browser.js';

async function options(args: string[]) {
  const { values } = parseArgs({ args, options: {
    recheck: { type: 'string' }, url: { type: 'string' }, pages: { type: 'string' }, expect: { type: 'string' }, screenshots: { type: 'boolean' },
  } });
  const target = previewTarget(values.url ?? '');
  if ((values.pages === undefined) === (values.expect === undefined)) throw new Error();
  const file = values.expect;
  if (file !== undefined) {
    const info = await stat(file);
    if (!info.isFile() || info.size > 1024 * 1024) throw new Error();
  }
  const expected = file ? expectations.parse(JSON.parse(await readFile(file, 'utf8'))) : undefined;
  let before;
  if (values.recheck !== undefined) {
    const info = await stat(values.recheck);
    if (!expected || !info.isFile() || info.size > 8 * 1024 * 1024) throw new Error();
    before = priorPages(JSON.parse(await readFile(values.recheck, 'utf8')), expected);
  }
  const count = expected?.length ?? Number(values.pages);
  if (!Number.isInteger(count) || count < 1 || count > MAX_PAGES) throw new Error();
  return { target, count, expected, before, screenshots: values.screenshots };
}

const LIVE2D_CUBISM2_SDK = 'lib/live2d.min.js';
const LIVE2D_CUBISM4_SDK = 'lib/live2dcubismcore.min.js';
const LIVE2D_SDK_ASSETS = new Set([LIVE2D_CUBISM2_SDK, LIVE2D_CUBISM4_SDK]);

type MissingSdkState = 'none' | 'indirect' | 'direct';

function missingSdkStateFor(unloadedFigures: Figure[], missingSdks: Set<string>): MissingSdkState {
  if (!missingSdks.size) return 'none';
  if (missingSdks.has(LIVE2D_CUBISM2_SDK) && missingSdks.has(LIVE2D_CUBISM4_SDK)) return 'direct';
  for (const f of unloadedFigures) {
    const asset = f.asset ?? '';
    if (/\.model3\.json(?:[?#]|$)/i.test(asset) && missingSdks.has(LIVE2D_CUBISM4_SDK)) return 'direct';
    if (/\.model\.json(?:[?#]|$)/i.test(asset) && missingSdks.has(LIVE2D_CUBISM2_SDK)) return 'direct';
  }
  return 'indirect';
}

// Compare against the start of a quiet window, not just the preceding
// sample. A slow cumulative fade can be invisible in any adjacent pair.
async function settledStage(
  page: Page,
  frame: Frame,
  network: { active: () => boolean; epoch: number },
  notBefore: () => number,
  live2d: { missingSdkState: (unloaded: Figure[]) => MissingSdkState; confirm: () => void },
) {
  const startedAt = Date.now();
  const deadline = startedAt + 5000;
  let anchor: { epoch: number; time: number; pixels: StagePixels; figures: Figure[] | null; black: boolean } | undefined;
  while (Date.now() < deadline) {
    const epoch = network.epoch;
    if (network.active() || Date.now() < notBefore() || await page.evaluate(transitionActive)) {
      anchor = undefined;
      await page.waitForTimeout(80);
      continue;
    }
    await page.waitForTimeout(180);
    if (network.active() || epoch !== network.epoch) continue;
    const figures = await page.evaluate(readFigures);
    const shot = await page.screenshot({ timeout: 6000 });
    const state = await page.evaluate(sample);
    if (state.choice || !state.advance || state.frame?.text !== frame.text || state.frame.speaker !== frame.speaker) {
      return 'stage_changed';
    }
    if (state.pending || await page.evaluate(transitionActive) || network.active() || epoch !== network.epoch) {
      anchor = undefined;
      continue;
    }
    const pixels = stagePixels(shot);
    const { dark } = pixels;
    if (figures?.some(f => f.kind === 'live2d')) live2d.confirm();
    const unloadedLive2d = figures?.filter(f => f.kind === 'live2d' && f.loaded === false) ?? [];
    if (unloadedLive2d.length) {
      const sdkState = live2d.missingSdkState(unloadedLive2d);
      if (sdkState === 'direct' || (sdkState === 'indirect' && Date.now() - startedAt >= 1200)) {
        return { figures, shot, dark, frame: state.frame, bgUnverified: false };
      }
      anchor = undefined;
      continue;
    }
    const time = Date.now();
    const hasLoadedLive2d = !!figures?.some(f => f.kind === 'live2d' && f.loaded !== false);
    const pixelCheck = anchor
      ? (hasLoadedLive2d
          ? samePixelsMasked(anchor.pixels, pixels, anchor.figures, figures)
          : { same: samePixels(anchor.pixels.rgb, pixels.rgb), bgUnverified: false })
      : undefined;
    if (!anchor || anchor.epoch !== epoch || anchor.black !== (dark >= 0.98) ||
        !sameFigures(anchor.figures, figures) || !pixelCheck?.same) {
      if (time >= deadline) break;
      anchor = { epoch, time, pixels, figures, black: dark >= 0.98 };
      continue;
    }
    if (time - anchor.time >= 450) {
      return { figures, shot, dark, frame: state.frame, bgUnverified: pixelCheck.bgUnverified };
    }
    if (time >= deadline) break;
  }
  return 'stage_unverified';
}

export async function playtest(args: string[]) {
  const input = await options(args).catch(() => undefined);
  if (!input) {
    process.stderr.write('Usage: webgal-mcp playtest --url <local preview> (--pages 1..50 | --expect <json> [--recheck <prior-report>]) [--screenshots]\n');
    process.exitCode = 2;
    return;
  }
  const { target, count, expected } = input;
  const sources = new PlaybackSources();
  const pages: (Frame & { page: number; issues: string[]; stage: ReturnType<typeof checkStage> })[] = [];
  const events: { page: number; code: string; asset?: string; status?: number; count: number }[] = [];
  let current = 0;
  let stop = 'browser_unavailable';
  let folder: string | undefined;
  let dropped = 0;
  let live2dConfirmed = false;
  const missingLive2dSdk = new Set<string>();
  const flushedLive2dSdk = new Set<string>();
  function record(code: string, asset?: string, status?: number, page = current) {
    const duplicate = events.find(e => e.page === page && e.code === code && e.asset === asset && e.status === status);
    if (duplicate) { duplicate.count++; return; }
    if (events.length >= 100) { dropped++; return; }
    events.push({ page, code, asset, status, count: 1 });
  }
  function flushLive2dSdk() {
    live2dConfirmed = true;
    for (const asset of missingLive2dSdk) {
      if (flushedLive2dSdk.has(asset)) continue;
      flushedLive2dSdk.add(asset);
      record('LIVE2D_SDK_MISSING', asset, 404, 0);
    }
  }
  const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true,
    args: ['--mute-audio'], timeout: 15000 }).catch(() => undefined);
  if (browser) {
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 },
        acceptDownloads: false, serviceWorkers: 'block', locale: 'zh-CN' });
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      context.on('page', popup => { record('POPUP_BLOCKED'); void popup.close().catch(() => {}); });
      await context.routeWebSocket('**/*', socket => { void socket.close(); });
      await context.route('**/*', async route => {
        const request = route.request();
        if (!request.redirectedFrom() && allowed(target, request.url(), request.method()) &&
            (!request.isNavigationRequest() || request.url() === target.href)) {
          // Never follow an unchecked redirect outside the preview.
          try {
            const response = await route.fetch({ maxRedirects: 0, timeout: 12000 });
            try {
              if (response.status() < 300 || response.status() >= 400) {
                const relative = new URL(request.url()).pathname.slice(target.pathname.length);
                if (response.status() === 200 && relative.startsWith('game/scene/') && /\.txt$/i.test(relative)) {
                  sources.add(relative.slice('game/scene/'.length), await response.body());
                }
                await route.fulfill({ response });
                return;
              }
            } finally { await response.dispose(); }
          } catch {
            if (!page.isClosed()) await route.abort().catch(() => {});
            return;
          }
        }
        record('REQUEST_BLOCKED');
        return route.abort().catch(() => {});
      });
      const pending = new Map<Request, number>();
      const network = { active: () => pending.size > 0, epoch: 0 };
      page.on('request', request => {
        if (allowed(target, request.url(), request.method())) {
          network.epoch++;
          pending.set(request, current);
        }
      });
      page.on('requestfinished', request => pending.delete(request));
      page.on('response', response => {
        const url = new URL(response.url());
        if (!url.pathname.startsWith(target.pathname) || url.origin !== target.origin) return;
        const asset = url.pathname.slice(target.pathname.length, target.pathname.length + 256);
        if (response.status() === 404 && LIVE2D_SDK_ASSETS.has(asset)) {
          missingLive2dSdk.add(asset);
          if (live2dConfirmed) flushLive2dSdk();
          return;
        }
        if (response.status() >= 400) {
          record('HTTP_ERROR', asset, response.status(), pending.get(response.request()));
        }
      });
      page.on('requestfailed', request => {
        const started = pending.get(request);
        pending.delete(request);
        if (allowed(target, request.url(), request.method()) && request.failure()?.errorText !== 'net::ERR_ABORTED') {
          record('LOAD_FAILED', new URL(request.url()).pathname.slice(target.pathname.length).slice(0, 256), undefined, started);
        }
      });
      page.on('pageerror', () => record('PAGE_ERROR'));
      stop = 'navigation_failed';
      const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 15000 });
      if (response?.ok() && page.url() === target.href) {
        stop = 'unsupported_start';
        if (input.screenshots) folder = await mkdtemp(path.join(tmpdir(), 'webgal-playtest-'));
        if (await start(page)) {
          stop = 'interrupted';
          for (current = 1; current <= count; current++) {
            const pageStart = Date.now();
            const frame = await nextFrame(page, pages.at(-1));
            if (typeof frame === 'string') { stop = frame; break; }
            if (frame.text.length > 4096 || frame.speaker.length > 256) { stop = 'frame_too_large'; break; }
            const previous = pages.map(p => p.text);
            const expectedLive2d = !!expected?.[current - 1]?.figures?.some(
              f => f.kind === 'live2d' || (f.kind === undefined && f.asset !== undefined && /\.json(?:[?#]|$)/i.test(f.asset)),
            );
            if (expectedLive2d || sources.hasLive2dOnOpening(frame.text, previous)) {
              flushLive2dSdk();
            }
            const settled = await settledStage(
              page,
              frame,
              network,
              () => pageStart + sources.transitionFor(frame.text, previous),
              {
                missingSdkState: unloaded => missingSdkStateFor(unloaded, missingLive2dSdk),
                confirm: flushLive2dSdk,
              },
            );
            if (typeof settled === 'string') { stop = settled; break; }
            if (folder) await writeFile(path.join(folder, current + '.png'), settled.shot);
            const issues = checkFrame(settled.frame, expected?.[current - 1]);
            const stage = checkStage(
              settled.figures,
              pages.at(-1)?.stage.figures ?? null,
              settled.dark,
              expected?.[current - 1],
              { bgUnverified: settled.bgUnverified },
            );
            issues.push(...stage.failures.map(failure => failure.code));
            pages.push({ page: current, ...settled.frame, issues, stage });
            if (current === count) { stop = 'limit'; break; }
            const state = await page.evaluate(sample);
            if (state.choice || !state.advance || state.frame?.text !== frame.text || state.frame.speaker !== frame.speaker) {
              stop = 'stage_changed'; break;
            }
            await page.mouse.click(640, 360);
          }
        }
        for (const [request, started] of pending) {
          record('LOAD_UNVERIFIED', new URL(request.url()).pathname.slice(target.pathname.length).slice(0, 256), undefined, started);
        }
        if (folder && stop !== 'limit') await page.screenshot({ path: path.join(folder, 'stop.png') });
      }
    } catch {
      if (stop === 'limit') stop = 'interrupted';
    }
    finally { await browser.close().catch(() => {}); }
  }
  const results = pages.map((p, i) => ({ ...p, source: sources.locate(p.text, pages.slice(0, i).map(page => page.text)) }));
  const recheck = input.before && comparePages(input.before, results);
  const ok = stop === 'limit' && !events.length && !recheck?.unverified.length && pages.every(p => !p.issues.length);
  const reviewPages = pages.filter(p => p.stage.review.length).map(p => p.page);
  const report = {
    ok, stop, requested: count, pages: results, reviewPages, events, dropped, folder,
    expectationId: expected && expectationId(expected),
    recheck,
  };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (!ok) process.exitCode = 1;
}
