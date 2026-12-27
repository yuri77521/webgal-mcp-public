import { chromium, type Browser, type BrowserContext, type Page, type Request } from 'playwright-core';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  allowed, checkFrame, expectations, jumpTarget, MAX_PAGES,
  parseChoices, parseDebugVars, parseRoutes, previewTarget,
  type DebugVar, type Expectation, type Frame, type JumpTarget, type RouteSpec,
} from './checks.js';
import { comparePages, expectationId, priorPages } from './recheck.js';
import { PlaybackSources, type ChoiceTaken, type TraceOrigin } from './source.js';
import {
  checkStage, stagePixels, readFigures, sameFigures, samePixels, samePixelsMasked,
  type Figure, type StagePixels,
} from './stage.js';
import { dismissJumpOverlays, nextFrame, readBgm, readChoices, readVocal, sample, start, transitionActive } from './browser.js';
import { attachPreviewSyncHost, type PreviewSyncHost } from './sync.js';

const DIRECT_JUMP_WARNING =
  'Direct jump resets prior-scene GameVar unless supplied via --vars; evidence "direct-jump" does not prove full-game reachability from start.txt.';

interface SingleRunInput {
  count: number;
  expected?: Expectation[];
  before?: ReturnType<typeof priorPages>;
  screenshots?: boolean;
  choices: number[];
  jump?: JumpTarget;
  vars?: DebugVar[];
}

type CliOptions =
  | ({ mode: 'single'; target: URL } & SingleRunInput)
  | { mode: 'routes'; target: URL; routes: RouteSpec[]; screenshots?: boolean };

async function readBoundedJson(file: string, maxBytes: number): Promise<unknown> {
  const info = await stat(file);
  if (!info.isFile() || info.size > maxBytes) throw new Error();
  return JSON.parse(await readFile(file, 'utf8'));
}

async function options(args: string[]): Promise<CliOptions> {
  const { values } = parseArgs({ args, options: {
    recheck: { type: 'string' }, url: { type: 'string' }, pages: { type: 'string' },
    expect: { type: 'string' }, screenshots: { type: 'boolean' }, choices: { type: 'string' },
    scene: { type: 'string' }, line: { type: 'string' }, vars: { type: 'string' },
    routes: { type: 'string' },
  } });
  const target = previewTarget(values.url ?? '');
  if (values.routes !== undefined) {
    if (
      values.pages !== undefined || values.expect !== undefined || values.recheck !== undefined ||
      values.choices !== undefined || values.scene !== undefined || values.line !== undefined ||
      values.vars !== undefined
    ) {
      throw new Error();
    }
    const routes = parseRoutes(await readBoundedJson(values.routes, 256 * 1024));
    if (routes.some(route => route.vars !== undefined && !route.jump)) throw new Error();
    return { mode: 'routes', target, routes, screenshots: values.screenshots };
  }
  const choices = parseChoices(values.choices);
  const jump = jumpTarget(values.scene, values.line);
  if (values.vars !== undefined && !jump) throw new Error();
  const vars = values.vars !== undefined
    ? parseDebugVars(await readBoundedJson(values.vars, 64 * 1024))
    : undefined;
  if ((values.pages === undefined) === (values.expect === undefined)) throw new Error();
  const expected = values.expect !== undefined
    ? expectations.parse(await readBoundedJson(values.expect, 1024 * 1024))
    : undefined;
  let before;
  if (values.recheck !== undefined) {
    if (!expected) throw new Error();
    before = priorPages(await readBoundedJson(values.recheck, 8 * 1024 * 1024), expected, choices, jump, vars);
  }
  const count = expected?.length ?? Number(values.pages);
  if (!Number.isInteger(count) || count < 1 || count > MAX_PAGES) throw new Error();
  return { mode: 'single', target, count, expected, before, screenshots: values.screenshots, choices, jump, vars };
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

async function waitForChoices(page: Page, network: { active: () => boolean; epoch: number }) {
  const deadline = Date.now() + 3000;
  let anchor: { epoch: number; count: number; time: number } | undefined;
  while (Date.now() < deadline) {
    const epoch = network.epoch;
    if (network.active() || await page.evaluate(transitionActive)) {
      anchor = undefined;
      await page.waitForTimeout(80);
      continue;
    }
    const read = await page.evaluate(readChoices);
    if (read.kind === 'input') return { status: 'choice' as const };
    const time = Date.now();
    if (!read.items.length) {
      anchor = undefined;
      await page.waitForTimeout(80);
      continue;
    }
    if (!anchor || anchor.epoch !== epoch || anchor.count !== read.items.length) {
      anchor = { epoch, count: read.items.length, time };
      await page.waitForTimeout(80);
      continue;
    }
    if (time - anchor.time >= 150) return { status: 'ready' as const, items: read.items };
    await page.waitForTimeout(80);
  }
  return { status: 'stage_unverified' as const };
}

async function snapshotChoiceState(page: Page) {
  const handle = await page.evaluateHandle(() => document.querySelector('#chooseContainer > *'));
  const read = await page.evaluate(readChoices);
  const signature = JSON.stringify(read.items.map(item => [item.text, item.disabled]));
  return { handle, signature };
}

async function waitForChoiceClear(
  page: Page,
  before: { handle: Awaited<ReturnType<Page['evaluateHandle']>>; signature: string },
) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const current = await page.evaluate(readChoices);
    if (current.kind === 'input') return true;
    if (!current.items.length) return true;
    const replaced = await page.evaluate(prevEl => {
      const first = document.querySelector('#chooseContainer > *');
      return !first || (prevEl !== null && first !== prevEl);
    }, before.handle);
    if (replaced) return true;
    const signature = JSON.stringify(current.items.map(item => [item.text, item.disabled]));
    if (signature !== before.signature) return true;
    await page.waitForTimeout(60);
  }
  return false;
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
  let anchor: {
    epoch: number;
    time: number;
    pixels: StagePixels;
    figures: Figure[] | null;
    black: boolean;
    bgm: string | null;
    vocalRaw: string | null;
    vocalError: boolean;
  } | undefined;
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
    const bgm = await page.evaluate(readBgm);
    const vocal = await page.evaluate(readVocal);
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
        return { figures, shot, dark, bgm, vocal, frame: state.frame, bgUnverified: false };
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
    if (
      !anchor ||
      anchor.epoch !== epoch ||
      anchor.black !== (dark >= 0.98) ||
      anchor.bgm !== bgm ||
      anchor.vocalRaw !== vocal.raw ||
      anchor.vocalError !== vocal.error ||
      !sameFigures(anchor.figures, figures) ||
      !pixelCheck?.same
    ) {
      if (time >= deadline) break;
      anchor = {
        epoch,
        time,
        pixels,
        figures,
        black: dark >= 0.98,
        bgm,
        vocalRaw: vocal.raw,
        vocalError: vocal.error,
      };
      continue;
    }
    if (time - anchor.time >= 450) {
      return { figures, shot, dark, bgm, vocal, frame: state.frame, bgUnverified: pixelCheck.bgUnverified };
    }
    if (time >= deadline) break;
  }
  return 'stage_unverified';
}

function buildReport(
  runInput: SingleRunInput,
  sources: PlaybackSources,
  pages: (Frame & { page: number; issues: string[]; stage: ReturnType<typeof checkStage> })[],
  choicesTaken: ChoiceTaken[],
  events: { page: number; code: string; asset?: string; status?: number; count: number }[],
  stop: string,
  dropped: number,
  folder: string | undefined,
  origin: TraceOrigin | undefined,
  jumpMeta: { scene: string; line: number; settledScene?: string; settledLine?: number } | undefined,
) {
  const { count, expected, choices, jump, vars, before } = runInput;
  const results = pages.map((p, i) => ({
    ...p,
    source: sources.locate(p.text, pages.slice(0, i).map(page => page.text), choicesTaken, origin),
  }));
  const recheck = before && comparePages(before, results);
  const ok = stop === 'limit' && !events.length && !recheck?.unverified.length && pages.every(p => !p.issues.length);
  const reviewPages = pages.filter(p => p.stage.review.length).map(p => p.page);
  return {
    ok, stop, requested: count, pages: results, reviewPages, events, dropped, folder,
    choicesTaken,
    ...(choices.length ? { choices } : {}),
    ...(jump ? {
      jump: jumpMeta ?? { scene: jump.scene, line: jump.line },
      warnings: [DIRECT_JUMP_WARNING],
    } : {}),
    expectationId: expected && expectationId(expected, choices, jump, vars),
    recheck,
  };
}

async function runSingleRoute(browser: Browser, target: URL, runInput: SingleRunInput) {
  const { count, expected, jump, vars } = runInput;
  const sources = new PlaybackSources();
  const pages: (Frame & { page: number; issues: string[]; stage: ReturnType<typeof checkStage> })[] = [];
  const choicesTaken: ChoiceTaken[] = [];
  let choiceCursor = 0;
  const events: { page: number; code: string; asset?: string; status?: number; count: number }[] = [];
  let current = 0;
  let stop = 'navigation_failed';
  let folder: string | undefined;
  let dropped = 0;
  let live2dConfirmed = false;
  let origin: TraceOrigin | undefined;
  let jumpMeta: { scene: string; line: number; settledScene?: string; settledLine?: number } | undefined;
  let lastVocalRaw: string | null = null;
  const vocalMediaRequestedOnPage = new Set<string>();
  let vocalPlaySeqAtPageStart = 0;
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
  let syncHost: PreviewSyncHost | undefined;
  let context: BrowserContext;
  try {
    context = await browser.newContext({ viewport: { width: 1280, height: 720 },
      acceptDownloads: false, serviceWorkers: 'block', locale: 'zh-CN' });
  } catch {
    return buildReport(runInput, sources, pages, choicesTaken, events, 'browser_unavailable', dropped, folder, origin, jumpMeta);
  }
  try {
    await context.addInitScript(() => {
      document.addEventListener('play', event => {
        const el = event.target as Element | null;
        if (el?.id === 'currentVocal') {
          const w = window as unknown as { __wgVocalPlaySeq?: number };
          w.__wgVocalPlaySeq = (w.__wgVocalPlaySeq ?? 0) + 1;
        }
      }, true);
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    context.on('page', popup => { record('POPUP_BLOCKED'); void popup.close().catch(() => {}); });
    if (jump) {
      syncHost = await attachPreviewSyncHost(context, target);
    } else {
      await context.routeWebSocket('**/*', socket => { void socket.close(); });
    }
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
        if (request.resourceType() === 'media') {
          const relative = new URL(request.url()).pathname.slice(target.pathname.length);
          if (relative.startsWith('game/vocal/')) {
            try {
              vocalMediaRequestedOnPage.add(decodeURIComponent(relative.slice('game/vocal/'.length)).slice(0, 512));
            } catch { /* ignore malformed percent-encoding */ }
          }
        }
      }
    });
    page.on('requestfinished', request => pending.delete(request));
    page.on('response', response => {
      const request = response.request();
      const url = new URL(response.url());
      if (!url.pathname.startsWith(target.pathname) || url.origin !== target.origin) return;
      const asset = url.pathname.slice(target.pathname.length, target.pathname.length + 256);
      if (response.status() === 404 && LIVE2D_SDK_ASSETS.has(asset)) {
        missingLive2dSdk.add(asset);
        if (live2dConfirmed) flushLive2dSdk();
        return;
      }
      if (response.status() >= 400) {
        record('HTTP_ERROR', asset, response.status(), pending.get(request));
      }
      if (request.resourceType() === 'media') {
        pending.delete(request);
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
      if (runInput.screenshots) folder = await mkdtemp(path.join(tmpdir(), 'webgal-playtest-'));
      let readyToPlay = false;
      if (jump && syncHost) {
        const ready = await syncHost.waitReady(8000);
        if (!ready) {
          stop = 'sync_unsupported';
        } else {
          const drainDeadline = Date.now() + 3000;
          while (network.active() && Date.now() < drainDeadline) {
            await page.waitForTimeout(50);
          }
          const jumpOutcome = await syncHost.jump(jump.scene, jump.line, vars, 8000);
          if (jumpOutcome.status === 'timeout') {
            stop = 'sync_timeout';
          } else if (jumpOutcome.status === 'incomplete') {
            stop = 'sync_incomplete';
          } else if (jumpOutcome.status === 'unsupported') {
            stop = 'sync_unsupported';
          } else {
            jumpMeta = {
              scene: jump.scene,
              line: jump.line,
              settledScene: jumpOutcome.sceneName,
              settledLine: jumpOutcome.sentenceId,
            };
            const lineCount = sources.sceneLineCount(jump.scene);
            if (lineCount !== undefined && jump.line > lineCount) {
              stop = 'sync_incomplete';
            } else {
              origin = { scene: jump.scene, line: jump.line, settledLine: jumpOutcome.sentenceId };
              await dismissJumpOverlays(page);
              readyToPlay = true;
            }
          }
        }
      } else {
        stop = 'unsupported_start';
        readyToPlay = await start(page);
      }
      if (readyToPlay) {
        stop = 'interrupted';
        for (current = 1; current <= count; current++) {
          const pageStart = Date.now();
          const frame = await nextFrame(page, pages.at(-1));
          if (frame === 'choice') {
            if (choiceCursor >= runInput.choices.length) { stop = 'choice'; break; }
            const choiceIndex = runInput.choices[choiceCursor];
            const choiceOutcome = await waitForChoices(page, network);
            if (choiceOutcome.status !== 'ready') { stop = choiceOutcome.status; break; }
            const { items } = choiceOutcome;
            if (choiceIndex > items.length) { stop = 'choice_out_of_range'; break; }
            const targetChoice = items[choiceIndex - 1];
            if (targetChoice.disabled) { stop = 'choice_disabled'; break; }
            if (!targetChoice.point) { stop = 'stage_unverified'; break; }
            choicesTaken.push({
              afterPage: pages.length,
              index: choiceIndex,
              text: targetChoice.text,
              optionCount: items.length,
            });
            choiceCursor++;
            const beforeChoice = await snapshotChoiceState(page);
            let cleared = false;
            try {
              vocalMediaRequestedOnPage.clear();
              vocalPlaySeqAtPageStart = await page.evaluate(() => (window as unknown as { __wgVocalPlaySeq?: number }).__wgVocalPlaySeq ?? 0);
              await page.mouse.click(targetChoice.point.x, targetChoice.point.y);
              cleared = await waitForChoiceClear(page, beforeChoice);
            } finally {
              await beforeChoice.handle.dispose().catch(() => {});
            }
            if (!cleared) { stop = 'stage_unverified'; break; }
            current--;
            continue;
          }
          if (typeof frame === 'string') { stop = frame; break; }
          if (frame.text.length > 4096 || frame.speaker.length > 256) { stop = 'frame_too_large'; break; }
          const previous = pages.map(p => p.text);
          const expectedLive2d = !!expected?.[current - 1]?.figures?.some(
            f => f.kind === 'live2d' || (f.kind === undefined && f.asset !== undefined && /\.json(?:[?#]|$)/i.test(f.asset)),
          );
          if (expectedLive2d || sources.hasLive2dOnOpening(frame.text, previous, choicesTaken, origin)) {
            flushLive2dSdk();
          }
          const settled = await settledStage(
            page,
            frame,
            network,
            () => pageStart + sources.transitionFor(frame.text, previous, choicesTaken, origin),
            {
              missingSdkState: unloaded => missingSdkStateFor(unloaded, missingLive2dSdk),
              confirm: flushLive2dSdk,
            },
          );
          if (typeof settled === 'string') { stop = settled; break; }
          if (folder) await writeFile(path.join(folder, current + '.png'), settled.shot);
          const issues = checkFrame(settled.frame, expected?.[current - 1]);
          const hasVocal = settled.vocal.raw !== null || settled.vocal.error || expected?.[current - 1]?.vocal !== undefined;
          const vocalPlaySeqNow = await page.evaluate(() => (window as unknown as { __wgVocalPlaySeq?: number }).__wgVocalPlaySeq ?? 0);
          const vocalTriggeredOnPage = vocalPlaySeqNow > vocalPlaySeqAtPageStart ||
            (settled.vocal.asset !== null && settled.vocal.asset !== '' && vocalMediaRequestedOnPage.has(settled.vocal.asset));
          const carriedOver = pages.length > 0 &&
            settled.vocal.asset !== null &&
            settled.vocal.asset !== '' &&
            settled.vocal.raw === lastVocalRaw &&
            !vocalTriggeredOnPage;
          const stage = checkStage(
            settled.figures,
            pages.at(-1)?.stage.figures ?? null,
            settled.dark,
            expected?.[current - 1],
            {
              bgUnverified: settled.bgUnverified,
              bgm: settled.bgm,
              ...(hasVocal ? { vocal: { asset: settled.vocal.asset, carriedOver, error: settled.vocal.error } } : {}),
            },
          );
          issues.push(...stage.failures.map(failure => failure.code));
          pages.push({ page: current, ...settled.frame, issues, stage });
          lastVocalRaw = settled.vocal.raw;
          if (current === count) { stop = 'limit'; break; }
          const state = await page.evaluate(sample);
          if (state.choice || !state.advance || state.frame?.text !== frame.text || state.frame.speaker !== frame.speaker) {
            stop = 'stage_changed'; break;
          }
          vocalMediaRequestedOnPage.clear();
          vocalPlaySeqAtPageStart = await page.evaluate(() => (window as unknown as { __wgVocalPlaySeq?: number }).__wgVocalPlaySeq ?? 0);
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
  } finally {
    syncHost?.close();
    await context.close().catch(() => {});
  }
  return buildReport(runInput, sources, pages, choicesTaken, events, stop, dropped, folder, origin, jumpMeta);
}

export async function playtest(args: string[]) {
  const input = await options(args).catch(() => undefined);
  if (!input) {
    process.stderr.write('Usage: webgal-mcp playtest --url <local preview> (--pages 1..50 | --expect <json> [--recheck <prior-report>]) [--choices <1,2,...>] [--scene <path> --line <1..1000000> [--vars <json>]] [--screenshots] | --url <local preview> --routes <json> [--screenshots]\n');
    process.exitCode = 2;
    return;
  }
  const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true,
    args: ['--mute-audio'], timeout: 15000 }).catch(() => undefined);

  if (input.mode === 'routes') {
    const routeReports: (ReturnType<typeof buildReport> & { index: number; name?: string })[] = [];
    try {
      for (let i = 0; i < input.routes.length; i++) {
        const route = input.routes[i];
        const runInput: SingleRunInput = {
          count: route.expect?.length ?? route.pages!,
          expected: route.expect,
          screenshots: input.screenshots,
          choices: route.choices,
          jump: route.jump,
          vars: route.vars,
        };
        const report = browser
          ? await runSingleRoute(browser, input.target, runInput)
          : buildReport(runInput, new PlaybackSources(), [], [], [], 'browser_unavailable', 0, undefined, undefined, undefined);
        routeReports.push({
          index: i + 1,
          ...(route.name !== undefined ? { name: route.name } : {}),
          ...report,
        });
      }
    } finally {
      await browser?.close().catch(() => {});
    }
    const passed = routeReports.filter(r => r.ok).length;
    const failed = routeReports.length - passed;
    const allOk = failed === 0;
    const batchReport = {
      ok: allOk,
      summary: { total: routeReports.length, passed, failed },
      routes: routeReports,
    };
    process.stdout.write(JSON.stringify(batchReport, null, 2) + '\n');
    if (!allOk) process.exitCode = 1;
    return;
  }

  let report: ReturnType<typeof buildReport>;
  if (browser) {
    try {
      report = await runSingleRoute(browser, input.target, input);
    } finally {
      await browser.close().catch(() => {});
    }
  } else {
    report = buildReport(input, new PlaybackSources(), [], [], [], 'browser_unavailable', 0, undefined, undefined, undefined);
  }
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (!report.ok) process.exitCode = 1;
}
