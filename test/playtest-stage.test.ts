import { expect, it } from 'vitest';
import { PNG } from 'pngjs';
import {
  checkStage, darkFraction, readFigures, sameFigures, samePixels, samePixelsMasked, stagePixels, type Figure,
} from '../src/playtest/stage.js';
import {
  expectations, isPreviewSyncWs, jumpTarget, MAX_CHOICES, MAX_DEBUG_VARS, MAX_ROUTES,
  parseChoices, parseDebugVars, parseRoutes,
} from '../src/playtest/checks.js';
import { PlaybackSources } from '../src/playtest/source.js';
import { comparePages, expectationId, priorPages } from '../src/playtest/recheck.js';
import { readBgm, readVocal } from '../src/playtest/browser.js';
import { playbackLines } from '../src/analysis.js';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const lin: Figure = { id: 'lin', asset: 'a.png', x: 0.2, y: 0.5, width: 0.3, height: 1 };
const mei = { ...lin, id: 'mei' };
const spec = expectations.parse([{ text: '雨。', figures: [{ id: 'lin', x: 0.2, asset: 'a.png' }] }]);
const wrong = { ...lin, x: 0.8, asset: 'b.png' };

it('reports visual changes separately from explicit assertions', () => {
  const observed = checkStage([wrong], [lin, mei], 1);
  expect(observed.failures).toEqual([]);
  expect(observed.review.map(f => f.code)).toEqual(['NEAR_BLACK', 'ASSET_CHANGE', 'POSITION_JUMP', 'FIGURE_EXIT']);
  const required = checkStage([wrong], [lin], 1, { ...spec[0], black: false });
  expect(required.failures.map(f => f.code)).toEqual(['BLACK_MISMATCH', 'ASSET_MISMATCH', 'POSITION_MISMATCH']);
  expect(required.review).toEqual([]);
  expect(checkStage([], [lin], 1, { text: '雨。', black: true, figures: [{ id: 'lin', visible: false }] }))
    .toMatchObject({ review: [], failures: [] });
});

it('uses clipped stage bounds for overlap and treats unknown figures conservatively', () => {
  expect(checkStage([lin, mei], null, 0).review).toEqual([{ code: 'POSSIBLE_OCCLUSION', ids: ['lin', 'mei'] }]);
  expect(checkStage([lin, { ...mei, x: 1.2 }], null, 0).review).toEqual([{ code: 'OUT_OF_FRAME', ids: ['mei'] }]);
  expect(checkStage(null, [lin], 0, spec[0])).toMatchObject({ review: [], failures: [{ code: 'FIGURES_UNVERIFIED' }] });
  expect(checkStage([{ ...lin, x: -1 }], null, 0, spec[0]).failures[0].code).toBe('VISIBILITY_MISMATCH');
  expect(expectations.safeParse([{ text: 'x', figures: [{ id: 'a' }, { id: 'a' }] }]).success).toBe(false);
});

it('samples black pixels above the dialogue bar', () => {
  const image = new PNG({ width: 80, height: 100 });
  image.data.fill(0);
  image.data.fill(255, 80 * 70 * 4);
  expect(darkFraction(PNG.sync.write(image))).toBe(1);
  image.data.fill(255);
  expect(darkFraction(PNG.sync.write(image))).toBe(0);
});

it('keeps repeated or changed loaded scenes out of unique source matches', () => {
  const sources = new PlaybackSources();
  const raw = Buffer.from('林:雨。;\n:雨。;');
  sources.add('a.txt', raw);
  expect(sources.locate('雨。').status).toBe('ambiguous');
  expect(sources.locate('雨').status).toBe('unmatched');
  sources.add('a.txt', Buffer.from(':改了。;'));
  expect(sources.locate('雨。').status).toBe('incomplete');
});

it('binds Editor drafts to the loaded BOM, CRLF, path, revision, cue and actual text', () => {
  const text = 'changeFigure:a.png -id=lin -next;\r\n林:雨。;';
  const raw = Buffer.from('\ufeff' + text);
  const scene = { text, encoding: 'utf-8-bom', bytes: raw.length, source: 'disk', path: 'start.txt',
    revision: createHash('sha256').update(raw).digest('hex') };
  const sources = new PlaybackSources();
  sources.add('start.txt', raw);
  sources.add('start.txt', raw);
  const source = sources.locate('雨。');
  expect(source).toMatchObject({ status: 'unique', candidates: [{ line: 2, revision: scene.revision,
    cues: [{ line: 1, id: 'lin' }] }] });
  const invoke = (overrides: object) => spawnSync(process.execPath, ['skills/webgal-editor/scripts/local-edit.mjs'], {
    input: JSON.stringify({ mode: 'tester-draft', scene, source, projectId: 'test', cueLine: 1,
      before: text.split('\r')[0], after: 'changeFigure:b.png -id=lin -next;', ...overrides }), encoding: 'utf8',
  });
  const draft = invoke({});
  expect(draft.status, draft.stderr).toBe(0);
  expect(JSON.parse(draft.stdout).operation).toMatchObject({ expectedRevision: scene.revision, edits: [{ start: 0 }] });
  expect(invoke({ cueLine: 9 }).status).toBe(1);
  expect(invoke({ before: 'other' }).status).toBe(1);
  expect(invoke({ scene: { ...scene, path: 'elsewhere.txt' } }).status).toBe(1);
  expect(invoke({ source: { ...source, candidates: [{ ...source.candidates[0], revision: '0'.repeat(64) }] } }).status).toBe(1);
  sources.add('other.txt', raw);
  expect(invoke({ source: sources.locate('雨。') }).status).toBe(1);
});

it('rechecks only the same assertions and never clears unseen failures', () => {
  const page = (figures: Figure[] | null) => {
    const stage = checkStage(figures, null, 0, spec[0]);
    return { page: 1, text: '雨。', speaker: '林', source: { status: 'unique', evidence: 'linear-prefix', candidates: [{path: 'start.txt', line: 3}] }, issues: stage.failures.map(f => f.code), stage };
  };
  const report = { pages: [page([wrong])], expectationId: expectationId(spec) };
  const before = priorPages(report, spec);
  expect(() => priorPages(report, [{ text: 'changed' }])).toThrow();
  expect(comparePages(before, [page([lin])]).resolved).toHaveLength(2);
  expect(comparePages(before, [page([wrong])]).remaining).toHaveLength(2);
  for (const after of [[], [page(null)], [page([])]]) {
    const result = comparePages(before, after);
    expect(result.resolved).toEqual([]);
    expect(result.unverified).toHaveLength(2);
  }
});

it('does not draft the later literal when a variable renders identical dialogue', () => {
  const text = 'setVar:weather=雨。;\n林:{weather};\n林:雨。;';
  const raw = Buffer.from(text);
  const sources = new PlaybackSources();
  sources.add('start.txt', raw);
  const source = sources.locate('雨。');
  expect.soft(source.status).not.toBe('unique');
  const scene = { text, path: 'start.txt', encoding: 'utf-8', source: 'disk', bytes: raw.length,
    revision: createHash('sha256').update(raw).digest('hex') };
  for (const candidate of [source, { status: 'unique', candidates: source.candidates }]) {
    const result = spawnSync(process.execPath, ['skills/webgal-editor/scripts/local-edit.mjs'], {
      input: JSON.stringify({ mode: 'tester-draft', projectId: 'test', scene, source: candidate,
        before: '林:雨。;', after: '林:晴。;' }), encoding: 'utf8',
    });
    expect.soft(result.status).toBe(1);
  }
});

it('requires alignment before resolving or carrying over staging failures', () => {
  const original = { page: 1, text: '雨。', speaker: '林',
    source: { status: 'unique', evidence: 'linear-prefix', candidates: [{ path: 'start.txt', line: 2 }] },
    issues: ['BLACK_MISMATCH'], stage: { failures: [{ code: 'BLACK_MISMATCH', ids: [] }] } };
  expect(comparePages([original], [{ ...original, source: { ...original.source, evidence: undefined } }]).unverified).toHaveLength(1);
  for (const change of [{ text: '插入的一页' }, { speaker: '梅' },
    { source: { status: 'unique', evidence: 'linear-prefix', candidates: [{ path: 'start.txt', line: 3 }] } },
    { source: { status: 'ambiguous', candidates: [] } }]) {
    const page = { ...original, ...change };
    const result = comparePages([original], [{ ...page, stage: { failures: [] }, issues: ['TEXT_MISMATCH'] }]);
    expect(result.resolved).toEqual([]);
    expect(result.unverified).toHaveLength(1);
    expect(result.added).toHaveLength(1);
    expect(comparePages([original], [page]).remaining).toEqual([]);
  }
});

it('requires the observed opening prefix and does not infer execution from preload order', () => {
  const sources = new PlaybackSources();
  sources.add('other.txt', Buffer.from('林:預載。;'));
  sources.add('start.txt', Buffer.from('林:甲;\n林:乙;\nchoose:跳轉:other.txt;\n林:丙;'));
  expect(sources.locate('預載。').status).toBe('unverified');
  expect(sources.locate('乙').status).toBe('unverified');
  expect(sources.locate('乙', ['甲']).status).toBe('unique');
  expect(sources.locate('乙', ['其他']).status).toBe('unverified');
  expect(sources.locate('丙', ['甲', '乙']).status).toBe('unverified');
});

it('keeps the display identity and draw order exact across subpixel bounds changes', () => {
  expect(sameFigures([lin], [{ ...lin, x: lin.x + 0.4 / 1280, height: 1 - 0.4 / 720 }])).toBe(true);
  expect(sameFigures([lin], [{ ...lin, x: lin.x + 0.6 / 1280 }])).toBe(false);
  expect(sameFigures([lin], [{ ...lin, height: 1 - 0.6 / 720 }])).toBe(false);
  expect(sameFigures([lin], [{ ...lin, asset: 'other.png' }])).toBe(false);
  expect(sameFigures([lin, mei], [mei, lin])).toBe(false);
  expect(sameFigures(null, [])).toBe(false);
});

it('detects cumulative changes that are small between adjacent frames', () => {
  const at = (level: number) => new Uint8Array(300).fill(level);
  expect(samePixels(at(0), at(2))).toBe(true);
  expect(samePixels(at(2), at(4))).toBe(true);
  expect(samePixels(at(0), at(4))).toBe(false);
});

it('associates the longest transition with its page only on a matching opening route', () => {
  const sources = new PlaybackSources();
  sources.add('other.txt', Buffer.from('changeBg:other.png -duration=90000 -next;\n:乙;'));
  sources.add('start.txt', Buffer.from(':甲;\nchangeBg:bg.png -duration=500 -enterDuration=800 -exitDuration=30000 -next;\n:乙;\n:丙;'));
  expect(sources.transitionFor('甲', [])).toBe(0);
  expect(sources.transitionFor('乙', ['甲'])).toBe(30000);
  expect(sources.transitionFor('乙', ['偏离'])).toBe(0);
  expect(sources.transitionFor('丙', ['甲', '乙'])).toBe(0);
});

it('tolerates bounded Live2D idle jitter while keeping static figures strictly R9-precise', () => {
  const model: Figure = {
    id: 'lin', asset: 'hero.model3.json', kind: 'live2d', loaded: true,
    x: 0.5, y: 0.5, width: 0.3, height: 0.8,
  };
  expect(sameFigures([model], [{ ...model, x: 0.509, y: 0.491, width: 0.319, height: 0.781 }])).toBe(true);
  expect(sameFigures([model], [{ ...model, x: 0.511 }])).toBe(false);
  expect(sameFigures([model], [{ ...model, y: 0.511 }])).toBe(false);
  expect(sameFigures([model], [{ ...model, width: 0.321 }])).toBe(false);
  expect(sameFigures([model], [{ ...model, height: 0.821 }])).toBe(false);
  expect(sameFigures([model], [{ ...model, loaded: false }])).toBe(false);
  expect(sameFigures([model], [{ ...model, kind: 'img' }])).toBe(false);
  expect(sameFigures([lin], [{ ...lin, kind: 'img' }])).toBe(false);
  expect(sameFigures([lin], [{ ...lin, x: lin.x + 0.6 / 1280 }])).toBe(false);
});

it('masks live pixel churn inside Live2D bounds while catching unmasked slow fades and full-screen coverage', () => {
  const makeStage = (bg: number, fg: number, fgRect?: { x0: number; x1: number; y0: number; y1: number }) => {
    const img = new PNG({ width: 160, height: 100 });
    for (let y = 0; y < 100; y++) {
      for (let x = 0; x < 160; x++) {
        const inside = fgRect && x >= fgRect.x0 && x <= fgRect.x1 && y >= fgRect.y0 && y <= fgRect.y1;
        const v = inside ? fg : bg;
        const i = 4 * (y * 160 + x);
        img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v; img.data[i + 3] = 255;
      }
    }
    return stagePixels(PNG.sync.write(img));
  };
  const live2d: Figure = {
    id: 'lin', asset: 'hero.model3.json', kind: 'live2d', loaded: true,
    x: 0.5, y: 0.35, width: 0.25, height: 0.7,
  };
  // Churn strictly inside the Live2D bounds passes.
  const a = makeStage(200, 10, { x0: 60, x1: 100, y0: 0, y1: 70 });
  const b = makeStage(200, 240, { x0: 60, x1: 100, y0: 0, y1: 70 });
  const masked = samePixelsMasked(a, b, [live2d], [live2d]);
  expect(masked.same).toBe(true);
  expect(masked.bgUnverified).toBe(false);
  expect(masked.unmaskedCount).toBeGreaterThan(masked.totalCount * 0.5);

  // Slow cumulative background fade outside Live2D bounds still fails (R8).
  const f0 = makeStage(0, 10, { x0: 60, x1: 100, y0: 0, y1: 70 });
  const f2 = makeStage(2, 200, { x0: 60, x1: 100, y0: 0, y1: 70 });
  const f4 = makeStage(4, 50, { x0: 60, x1: 100, y0: 0, y1: 70 });
  expect(samePixelsMasked(f0, f2, [live2d], [live2d]).same).toBe(true);
  expect(samePixelsMasked(f2, f4, [live2d], [live2d]).same).toBe(true);
  expect(samePixelsMasked(f0, f4, [live2d], [live2d]).same).toBe(false);

  // Full-screen Live2D leaving <10% unmasked upper stage flags bgUnverified.
  const full: Figure = { ...live2d, x: 0.5, y: 0.5, width: 0.98, height: 1 };
  const fullCheck = samePixelsMasked(a, b, [full], [full]);
  expect(fullCheck.same).toBe(true);
  expect(fullCheck.bgUnverified).toBe(true);
  expect(fullCheck.unmaskedCount).toBeLessThan(fullCheck.totalCount * 0.1);
});

it('validates kind expectations, unloaded Live2D figures, and LIVE2D_BG_UNVERIFIED review items', () => {
  expect(expectations.safeParse([{
    text: '你好',
    figures: [{ id: 'lin', kind: 'live2d', asset: 'hero.model3.json', x: 0.5 }],
  }]).success).toBe(true);
  expect(expectations.safeParse([{
    text: '你好',
    figures: [{ id: 'lin', visible: false, kind: 'live2d' }],
  }]).success).toBe(false);
  expect(expectations.safeParse([{
    text: '你好',
    figures: [{ id: 'lin', kind: 'invalid' }],
  }]).success).toBe(false);

  const loaded: Figure = {
    id: 'lin', asset: 'hero.model3.json', kind: 'live2d', loaded: true,
    x: 0.5, y: 0.5, width: 0.95, height: 1,
  };
  const unloaded: Figure = {
    id: 'lin', asset: 'hero.model3.json', kind: 'live2d', loaded: false,
    x: 0, y: 0, width: 0, height: 0,
  };
  const expected = expectations.parse([{
    text: '你好',
    figures: [{ id: 'lin', kind: 'live2d', asset: 'hero.model3.json' }],
  }])[0];

  const badKind = checkStage([{ ...lin, kind: 'img' }], null, 0, expected);
  expect(badKind.failures).toContainEqual({ code: 'KIND_MISMATCH', ids: ['lin'] });

  const notRendered = checkStage([unloaded], [loaded], 0, expected);
  expect(notRendered.failures).toEqual([{ code: 'LIVE2D_NOT_RENDERED', ids: ['lin'] }]);
  expect(notRendered.review).toEqual([]);

  const unverifiedBg = checkStage([loaded], null, 0, expected, { bgUnverified: true });
  expect(unverifiedBg.failures).toEqual([]);
  expect(unverifiedBg.review).toContainEqual({ code: 'LIVE2D_BG_UNVERIFIED', ids: ['lin'] });
});

it('tracks Live2D usage only on the aligned linear opening path', () => {
  const sources = new PlaybackSources();
  sources.add('branch.txt', Buffer.from('changeFigure:branch.model3.json -id=lin -next;\n林:分支。;'));
  sources.add('start.txt', Buffer.from(
    '林:開場;\nchangeFigure:hero.json -id=spine -next;\nchangeFigure:other.model3.json?type=spine -id=s2 -next;\n林:骨骼;\nchangeFigure:hero.model3.json?v=1 -id=lin -next;\n林:第二句;\nchoose:去分支:branch.txt;\nchangeFigure:after.model3.json -id=mei -next;\n林:分支後;',
  ));
  expect(sources.hasLive2dOnOpening('開場', [])).toBe(false);
  expect(sources.hasLive2dOnOpening('骨骼', ['開場'])).toBe(false);
  expect(sources.hasLive2dOnOpening('第二句', ['開場', '骨骼'])).toBe(true);
  expect(sources.hasLive2dOnOpening('第二句', ['偏離'])).toBe(false);
  expect(sources.hasLive2dOnOpening('分支。', [])).toBe(false);
  expect(sources.hasLive2dOnOpening('分支後', ['開場', '骨骼', '第二句'])).toBe(false);

  const cubism2 = new PlaybackSources();
  cubism2.add('start.txt', Buffer.from('changeFigure:classic.model.json -id=c2 -next;\n林:舊版;'));
  expect(cubism2.hasLive2dOnOpening('舊版', [])).toBe(true);
});

it('honors explicit non-Live2D sourceType for .json figures and keeps strict R9 bounds', () => {
  const prev = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    PIXIapp: {
      stageWidth: 1280,
      stageHeight: 720,
      figureObjects: [
        {
          key: 'spine',
          sourceType: 'spine',
          sourceUrl: './game/figure/hero.json',
          pixiContainer: { visible: true, worldAlpha: 1, getBounds: () => ({ x: 100, y: 0, width: 200, height: 600 }) },
        },
        {
          key: 'l2d',
          sourceUrl: './game/figure/hero.model3.json',
          pixiContainer: { visible: true, worldAlpha: 1, children: [{}], getBounds: () => ({ x: 400, y: 0, width: 200, height: 600 }) },
        },
      ],
    },
  };
  try {
    const figures = readFigures();
    expect(figures).not.toBeNull();
    expect(figures![0]).toMatchObject({ id: 'spine', asset: 'hero.json', kind: 'spine' });
    expect(figures![1]).toMatchObject({ id: 'l2d', asset: 'hero.model3.json', kind: 'live2d', loaded: true });
    // Spine stays under strict R9 tolerance (0.6px shift rejected).
    expect(sameFigures([figures![0]], [{ ...figures![0], x: figures![0].x + 0.6 / 1280 }])).toBe(false);
    expect(sameFigures([figures![0]], [{ ...figures![0], x: figures![0].x + 0.4 / 1280 }])).toBe(true);
  } finally {
    if (prev === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prev;
  }
});

it('keeps prior figure failures unverified when a Live2D figure is not rendered', () => {
  const modelSpec = expectations.parse([{
    text: '雨。',
    figures: [{ id: 'lin', kind: 'live2d', asset: 'hero.model3.json', x: 0.2 }],
  }]);
  const wrongModel: Figure = {
    id: 'lin', asset: 'other.png', kind: 'img', loaded: true,
    x: 0.8, y: 0.5, width: 0.3, height: 1,
  };
  const unloadedModel: Figure = {
    id: 'lin', asset: 'hero.model3.json', kind: 'live2d', loaded: false,
    x: 0, y: 0, width: 0, height: 0,
  };
  const makePage = (figures: Figure[]) => {
    const stage = checkStage(figures, null, 0, modelSpec[0]);
    return {
      page: 1, text: '雨。', speaker: '林',
      source: { status: 'unique', evidence: 'linear-prefix', candidates: [{ path: 'start.txt', line: 2 }] },
      issues: stage.failures.map(f => f.code),
      stage,
    };
  };
  const before = priorPages({ pages: [makePage([wrongModel])], expectationId: expectationId(modelSpec) }, modelSpec);
  const after = [makePage([unloadedModel])];
  const result = comparePages(before, after);
  expect(result.resolved).toEqual([]);
  expect(result.unverified.map(f => f.code)).toEqual(['KIND_MISMATCH', 'ASSET_MISMATCH', 'POSITION_MISMATCH']);
  expect(result.added).toContainEqual({ page: 1, code: 'LIVE2D_NOT_RENDERED', ids: ['lin'] });
});

it('validates parseChoices strictly', () => {
  expect(parseChoices(undefined)).toEqual([]);
  expect(parseChoices('1')).toEqual([1]);
  expect(parseChoices('1,2,100')).toEqual([1, 2, 100]);
  expect(parseChoices(Array(MAX_CHOICES).fill('1').join(','))).toHaveLength(MAX_CHOICES);
  for (const bad of ['', '0', '1,0', '01', '1,,2', '1, 2', '101', '-1', 'abc',
    Array(MAX_CHOICES + 1).fill('1').join(',')]) {
    expect(() => parseChoices(bad), bad).toThrow();
  }
});

it('traces changeScene, callScene/return, jumpLabel, choose without folding bgm -enter= into visual transitionMs', () => {
  const sources = new PlaybackSources();
  sources.add('start.txt', Buffer.from(
    '林:開場;\nsetVar:flag=1;\ncallScene:helper.txt;\n林:回來;\njumpLabel:After;\n林:跳過;\nlabel:After;\nchoose:路線甲:routeA.txt|路線乙:routeB.txt;\n',
  ));
  sources.add('helper.txt', Buffer.from('bgm:theme.mp3 -enter=6000 -next;\n林:子場景;\nreturn;\n'));
  sources.add('routeA.txt', Buffer.from('林:甲線;\n'));
  sources.add('routeB.txt', Buffer.from('changeBg:night.png -next;\n林:乙線;\n'));

  expect(sources.locate('開場', [])).toMatchObject({ status: 'unique', evidence: 'linear-prefix' });
  expect(sources.locate('子場景', ['開場'])).toMatchObject({
    status: 'unique', evidence: 'traced-route', candidates: [{ path: 'helper.txt', line: 2 }],
  });
  expect(sources.transitionFor('子場景', ['開場'])).toBe(0);
  expect(sources.locate('回來', ['開場', '子場景'])).toMatchObject({
    status: 'unique', evidence: 'traced-route', candidates: [{ path: 'start.txt', line: 4 }],
  });
  expect(sources.locate('跳過', ['開場', '子場景', '回來']).status).toBe('unverified');

  const choices = [{ afterPage: 3, index: 2, text: '路線乙', optionCount: 2 }];
  expect(sources.locate('乙線', ['開場', '子場景', '回來'], choices)).toMatchObject({
    status: 'unique', evidence: 'traced-route', candidates: [{ path: 'routeB.txt', line: 2 }],
  });
  expect(sources.locate('乙線', ['開場', '子場景', '回來'], []).status).toBe('unverified');
  // Mismatched choice text or optionCount fails verification.
  expect(sources.locate('乙線', ['開場', '子場景', '回來'], [{ afterPage: 3, index: 2, text: '錯字', optionCount: 2 }]).status).toBe('unverified');
  expect(sources.locate('乙線', ['開場', '子場景', '回來'], [{ afterPage: 3, index: 2, text: '路線乙', optionCount: 3 }]).status).toBe('unverified');

  // Intra-scene label target in choose.
  const labelChoice = new PlaybackSources();
  labelChoice.add('start.txt', Buffer.from('林:頭;\nchoose:去甲:L1|去乙:L2;\nlabel:L1;\n林:一;\nend;\nlabel:L2;\n林:二;\n'));
  expect(labelChoice.locate('二', ['頭'], [{ afterPage: 1, index: 2, text: '去乙', optionCount: 2 }])).toMatchObject({
    status: 'unique', evidence: 'traced-route', candidates: [{ path: 'start.txt', line: 7 }],
  });
});

it('bails out conservatively on conditional choose, -when=, callScene args, duplicate labels, and ambiguous text', () => {
  const condChoose = new PlaybackSources();
  condChoose.add('start.txt', Buffer.from('choose:(flag)->甲:a.txt|乙:b.txt;\n'));
  condChoose.add('a.txt', Buffer.from('林:甲句;\n'));
  expect(condChoose.locate('甲句', [], [{ afterPage: 0, index: 1, text: '甲', optionCount: 2 }]).status).toBe('unverified');

  const whenChoose = new PlaybackSources();
  whenChoose.add('start.txt', Buffer.from('choose:甲:a.txt -when=flag;\n'));
  whenChoose.add('a.txt', Buffer.from('林:甲句;\n'));
  expect(whenChoose.locate('甲句', [], [{ afterPage: 0, index: 1, text: '甲', optionCount: 1 }]).status).toBe('unverified');

  const callArgs = new PlaybackSources();
  callArgs.add('start.txt', Buffer.from('callScene:sub.txt -writeReturnTo=ret;\n'));
  callArgs.add('sub.txt', Buffer.from('林:子句;\n'));
  expect(callArgs.locate('子句', []).status).toBe('unverified');

  const dupLabel = new PlaybackSources();
  dupLabel.add('start.txt', Buffer.from('jumpLabel:L;\nlabel:L;\n林:句;\nlabel:L;\n'));
  expect(dupLabel.locate('句', []).status).toBe('unverified');

  const ambig = new PlaybackSources();
  ambig.add('start.txt', Buffer.from('changeScene:b.txt;\n林:重複;\n'));
  ambig.add('b.txt', Buffer.from('林:重複;\n'));
  expect(ambig.locate('重複', []).status).toBe('ambiguous');
});

it('allows tester-draft on traced-route sources', () => {
  const text = 'changeBg:old.png -next;\n林:乙線;';
  const raw = Buffer.from(text);
  const revision = createHash('sha256').update(raw).digest('hex');
  const sources = new PlaybackSources();
  sources.add('start.txt', Buffer.from('choose:甲:a.txt|乙:routeB.txt;\n'));
  sources.add('a.txt', Buffer.from('林:甲線;\n'));
  sources.add('routeB.txt', raw);
  const source = sources.locate('乙線', [], [{ afterPage: 0, index: 2, text: '乙', optionCount: 2 }]);
  expect(source).toMatchObject({ status: 'unique', evidence: 'traced-route', candidates: [{ path: 'routeB.txt', revision }] });
  const scene = { text, encoding: 'utf-8', bytes: raw.length, source: 'disk', path: 'routeB.txt', revision };
  const draft = spawnSync(process.execPath, ['skills/webgal-editor/scripts/local-edit.mjs'], {
    input: JSON.stringify({
      mode: 'tester-draft', scene, source, projectId: 'test', cueLine: 1,
      before: 'changeBg:old.png -next;', after: 'changeBg:new.png -next;',
    }),
    encoding: 'utf8',
  });
  expect(draft.status, draft.stderr).toBe(0);
  expect(JSON.parse(draft.stdout).operation).toMatchObject({ path: 'routeB.txt', expectedRevision: revision });
});

it('keeps expectationId unchanged without choices, separates routes, and checks BGM assertions', () => {
  const bgmSpec = expectations.parse([{ text: '雨。', bgm: 'rain.mp3' }]);
  const silentSpec = expectations.parse([{ text: '雨。', bgm: '' }]);
  expect(expectationId(bgmSpec)).toBe(createHash('sha256').update(JSON.stringify(bgmSpec)).digest('hex'));
  expect(expectationId(bgmSpec, [])).toBe(expectationId(bgmSpec));
  expect(expectationId(bgmSpec, [2])).not.toBe(expectationId(bgmSpec));
  expect(expectationId(bgmSpec, [2])).not.toBe(expectationId(bgmSpec, [1]));
  expect(() => priorPages({ pages: [], expectationId: expectationId(bgmSpec, [1]) }, bgmSpec, [2])).toThrow();

  expect(checkStage([], null, 0, bgmSpec[0], { bgm: 'rain.mp3' })).toMatchObject({ bgm: 'rain.mp3', failures: [], review: [] });
  expect(checkStage([], null, 0, bgmSpec[0], { bgm: 'sunny.mp3' }).failures).toEqual([{ code: 'BGM_MISMATCH', ids: [] }]);
  expect(checkStage([], null, 0, bgmSpec[0], { bgm: null }).failures).toEqual([{ code: 'BGM_UNVERIFIED', ids: [] }]);
  expect(checkStage([], null, 0, silentSpec[0], { bgm: '' })).toMatchObject({ bgm: '', failures: [], review: [] });
  expect(checkStage([], null, 0, silentSpec[0], { bgm: 'rain.mp3' }).failures).toEqual([{ code: 'BGM_MISMATCH', ids: [] }]);
  // No noisy BGM_CHANGE review item when BGM is unasserted.
  expect(checkStage([], null, 0, { text: '雨。' }, { bgm: 'rain.mp3' })).toMatchObject({ bgm: 'rain.mp3', failures: [], review: [] });

  const makePage = (evidence: string, bgm: string | null) => {
    const stage = checkStage([], null, 0, bgmSpec[0], { bgm });
    return {
      page: 1, text: '雨。', speaker: '林',
      source: { status: 'unique', evidence, candidates: [{ path: 'routeB.txt', line: 2 }] },
      issues: stage.failures.map(f => f.code),
      stage,
    };
  };
  const before = priorPages({ pages: [makePage('traced-route', 'other.mp3')], expectationId: expectationId(bgmSpec, [2]) }, bgmSpec, [2]);
  expect(comparePages(before, [makePage('traced-route', 'rain.mp3')]).resolved).toHaveLength(1);
  expect(comparePages(before, [makePage('traced-route', null)]).unverified).toHaveLength(1);
  expect(comparePages(before, [makePage('linear-prefix', 'rain.mp3')]).unverified).toHaveLength(1);
});

it('resets transitionMs across control flow commands', () => {
  const check = (start: string, extra: Record<string, string> = {}, choices: { afterPage: number; index: number; text: string; optionCount: number }[] = []) => {
    const sources = new PlaybackSources();
    sources.add('start.txt', Buffer.from(start));
    for (const [k, v] of Object.entries(extra)) sources.add(k, Buffer.from(v));
    const trace = sources.trace(choices);
    expect(trace.steps.length).toBeGreaterThan(0);
    return trace.steps[0].transitionMs;
  };
  expect(check('changeBg:a.png -duration=4000 -next;\nchangeScene:b.txt;\n', { 'b.txt': '林:目標;\n' })).toBe(0);
  expect(check('changeBg:a.png -duration=4000 -next;\ncallScene:b.txt;\n', { 'b.txt': '林:目標;\n' })).toBe(0);
  expect(check('callScene:b.txt;\n林:返回;\n', { 'b.txt': 'changeBg:a.png -duration=4000 -next;\nreturn;\n' })).toBe(0);
  expect(check('changeBg:a.png -duration=4000 -next;\njumpLabel:L;\nlabel:L;\n林:目標;\n')).toBe(0);
  expect(check('changeBg:a.png -duration=4000 -next;\nchoose:走:b.txt;\n', { 'b.txt': '林:目標;\n' }, [{ afterPage: 0, index: 1, text: '走', optionCount: 1 }])).toBe(0);
  expect(check('changeBg:a.png -duration=4000 -next;\nlabel:L;\n林:目標;\n')).toBe(0);
});

it('clears callStack on changeScene and scene-target choose', () => {
  const viaChangeScene = new PlaybackSources();
  viaChangeScene.add('start.txt', Buffer.from('callScene:sub.txt;\n林:不應返回;\n'));
  viaChangeScene.add('sub.txt', Buffer.from('changeScene:other.txt;\n'));
  viaChangeScene.add('other.txt', Buffer.from('林:他處;\nreturn;\n'));
  const t1 = viaChangeScene.trace();
  expect(t1.safe).toBe(false);
  expect(t1.steps.map(s => s.text)).toEqual(['他處']);
  expect(viaChangeScene.locate('不應返回', ['他處']).status).toBe('unverified');

  const viaChoose = new PlaybackSources();
  viaChoose.add('start.txt', Buffer.from('callScene:sub.txt;\n林:不應返回;\n'));
  viaChoose.add('sub.txt', Buffer.from('choose:跳走:other.txt;\n'));
  viaChoose.add('other.txt', Buffer.from('林:選後;\nreturn;\n'));
  const t2 = viaChoose.trace([{ afterPage: 0, index: 1, text: '跳走', optionCount: 1 }]);
  expect(t2.safe).toBe(false);
  expect(t2.steps.map(s => s.text)).toEqual(['選後']);
  expect(viaChoose.locate('不應返回', ['選後'], [{ afterPage: 0, index: 1, text: '跳走', optionCount: 1 }]).status).toBe('unverified');
});

it('marks say -notend as dynamic and handles escaped backslashes before {var}', () => {
  const notend = new PlaybackSources();
  notend.add('start.txt', Buffer.from('林:你好 -notend;\n'));
  expect(notend.locate('你好', []).status).toBe('unverified');
  expect(playbackLines('林:你好 -notend;', 'start.txt')[0].dynamic).toBe(true);

  expect(playbackLines('林:{var};', 'start.txt')[0].dynamic).toBe(true);
  expect(playbackLines('林:\\{var};', 'start.txt')[0].dynamic).toBe(false);
  expect(playbackLines('林:\\\\{var};', 'start.txt')[0].dynamic).toBe(true);
  expect(playbackLines('林:\\\\\\{var};', 'start.txt')[0].dynamic).toBe(false);
});

it('normalizes same-origin BGM URLs and rejects cross-origin or broken audio', () => {
  class MockAudio {
    constructor(public raw: string | null, public error: object | null = null) {}
    getAttribute(name: string) { return name === 'src' ? this.raw : null; }
  }
  const g = globalThis as { document?: unknown; HTMLAudioElement?: unknown; location?: unknown };
  const prevDoc = g.document;
  const prevAudio = g.HTMLAudioElement;
  const prevLoc = g.location;
  g.HTMLAudioElement = MockAudio;
  g.location = { href: 'http://127.0.0.1:3001/games/demo/', origin: 'http://127.0.0.1:3001' };
  const evalBgm = (raw: string | null, error: object | null = null) => {
    const el = new MockAudio(raw, error);
    g.document = { getElementById: (id: string) => id === 'currentBgm' ? el : null };
    return readBgm();
  };
  try {
    expect(evalBgm('http://127.0.0.1:3001/game/bgm/track.mp3')).toBe('track.mp3');
    expect(evalBgm('/game/bgm/sub/theme%201.mp3')).toBe('sub/theme 1.mp3');
    expect(evalBgm('/games/demo/game/bgm/a.mp3')).toBe('a.mp3');
    expect(evalBgm('./game/bgm/a.mp3')).toBe('a.mp3');
    expect(evalBgm('game/bgm/a.mp3')).toBe('a.mp3');
    expect(evalBgm('')).toBe('');
    expect(evalBgm('   ')).toBe('');
    expect(evalBgm(null)).toBe('');
    expect(evalBgm('https://evil.example/game/bgm/track.mp3')).toBeNull();
    expect(evalBgm('http://127.0.0.1:3001/other/track.mp3')).toBeNull();
    expect(evalBgm('/game/bgm/track.mp3', { code: 4 })).toBeNull();
  } finally {
    if (prevDoc === undefined) delete g.document; else g.document = prevDoc;
    if (prevAudio === undefined) delete g.HTMLAudioElement; else g.HTMLAudioElement = prevAudio;
    if (prevLoc === undefined) delete g.location; else g.location = prevLoc;
  }
});

it('validates jumpTarget, parseDebugVars, parseRoutes, and isPreviewSyncWs', () => {
  expect(jumpTarget(undefined, undefined)).toBeUndefined();
  expect(jumpTarget('ch2.txt', '4')).toEqual({ scene: 'ch2.txt', line: 4 });
  expect(jumpTarget('sub/ch2.txt', 12)).toEqual({ scene: 'sub/ch2.txt', line: 12 });
  expect(() => jumpTarget('ch2.txt', undefined)).toThrow();
  expect(() => jumpTarget(undefined, '4')).toThrow();
  for (const badScene of ['', 'ch2.json', '../ch2.txt', 'http://127.0.0.1/a.txt', 'ch2.txt?x=1', 'a%20b.txt', 'ch2.txt\n']) {
    expect(() => jumpTarget(badScene, 1), badScene).toThrow();
  }
  for (const badLine of ['', '0', '01', '-1', 0, 1.5, 1_000_001]) {
    expect(() => jumpTarget('ch2.txt', badLine), String(badLine)).toThrow();
  }

  expect(parseDebugVars({ b: 2, a: 'hi', flag: true })).toEqual([
    { key: 'a', value: 'hi' },
    { key: 'b', value: 2 },
    { key: 'flag', value: true },
  ]);
  expect(parseDebugVars([
    { key: 'score', value: 10 },
    { key: 'score', value: 20, isGlobal: true },
  ])).toEqual([
    { key: 'score', value: 10 },
    { key: 'score', value: 20, isGlobal: true },
  ]);
  expect(parseDebugVars([
    { key: 'z', value: 1, isGlobal: true },
    { key: 'b', value: 2, isGlobal: false },
    { key: 'a', value: 3, isGlobal: true },
    { key: 'a', value: 4 },
  ])).toEqual([
    { key: 'a', value: 4 },
    { key: 'b', value: 2 },
    { key: 'a', value: 3, isGlobal: true },
    { key: 'z', value: 1, isGlobal: true },
  ]);
  expect(() => parseDebugVars('not-object')).toThrow();
  expect(() => parseDebugVars([{ key: 'a', value: 1 }, { key: 'a', value: 2 }])).toThrow();
  expect(() => parseDebugVars([{ key: 'a', value: 1 }, { key: 'a', value: 2, isGlobal: false }])).toThrow();
  expect(() => parseDebugVars([{ key: '1bad', value: 1 }])).toThrow();
  expect(() => parseDebugVars([{ key: 'a', value: Number.POSITIVE_INFINITY }])).toThrow();
  expect(() => parseDebugVars([{ key: 'a', value: 'x'.repeat(1025) }])).toThrow();
  expect(() => parseDebugVars([{ key: 'a', value: 1, extra: true }])).toThrow();
  expect(() => parseDebugVars(
    Array.from({ length: MAX_DEBUG_VARS + 1 }, (_, i) => ({ key: `v${i}`, value: i })),
  )).toThrow();

  const parsedRoutes = parseRoutes([
    { name: 'r1', pages: 2, choices: [1] },
    { name: 'r2', expect: [{ text: 'hi', vocal: 'v1.mp3' }], jump: { scene: 'ch2.txt', line: 4 }, vars: { hp: 3 } },
  ]);
  expect(parsedRoutes).toHaveLength(2);
  expect(parsedRoutes[1]).toMatchObject({
    name: 'r2',
    choices: [],
    jump: { scene: 'ch2.txt', line: 4 },
    vars: [{ key: 'hp', value: 3 }],
  });
  expect(() => parseRoutes([])).toThrow();
  expect(() => parseRoutes(Array.from({ length: MAX_ROUTES + 1 }, () => ({ pages: 1 })))).toThrow();
  expect(() => parseRoutes([{ pages: 1, expect: [{ text: 'hi' }] }])).toThrow();
  expect(() => parseRoutes([{}])).toThrow();
  expect(() => parseRoutes([{ pages: 1, unknown: true }])).toThrow();
  expect(() => parseRoutes([{ pages: 1, jump: { scene: 'ch2.txt' } }])).toThrow();
  expect(() => parseRoutes([{ pages: 1, vars: { hp: 3 } }])).toThrow();
  expect(() => parseRoutes([{ pages: 1, vars: [] }])).toThrow();

  const target = new URL('http://127.0.0.1:3001/games/demo/');
  expect(isPreviewSyncWs(target, 'ws://127.0.0.1:3001/api/webgalsync')).toBe(true);
  expect(isPreviewSyncWs(target, 'wss://127.0.0.1:3001/api/webgalsync')).toBe(false);
  expect(isPreviewSyncWs(target, 'ws://127.0.0.1:3002/api/webgalsync')).toBe(false);
  expect(isPreviewSyncWs(target, 'ws://127.0.0.1:3001/other')).toBe(false);
  expect(isPreviewSyncWs(target, 'ws://127.0.0.1:3001/api/webgalsync?x=1')).toBe(false);
  expect(isPreviewSyncWs(target, 'ws://127.0.0.1:3001/api/webgalsync#h')).toBe(false);
  expect(isPreviewSyncWs(target, 'ws://u:p@127.0.0.1:3001/api/webgalsync')).toBe(false);
  expect(isPreviewSyncWs(target, 'not-a-url')).toBe(false);
});

it('traces direct-jump origins, scans pre-jump Live2D, checks sceneLineCount, and fails closed', () => {
  const sources = new PlaybackSources();
  sources.add('ch2.txt', Buffer.from(
    'changeFigure:hero.model3.json -id=lin -next;\n林:跳前;\nchangeBg:hall.png -next;\n林:到達;\n林:下一句;\n',
  ));
  expect(sources.sceneLineCount('ch2.txt')).toBe(6);
  expect(sources.sceneLineCount('missing.txt')).toBeUndefined();
  expect(sources.sceneLineCount('../escape.txt')).toBeUndefined();

  const origin = { scene: 'ch2.txt', line: 4, settledLine: 4 };
  expect(sources.hasLive2dOnOpening('到達', [], [], origin)).toBe(true);
  expect(sources.locate('到達', [], [], origin)).toMatchObject({
    status: 'unique',
    evidence: 'direct-jump',
    candidates: [{ path: 'ch2.txt', line: 4 }],
  });
  expect(sources.locate('下一句', ['到達'], [], origin)).toMatchObject({
    status: 'unique',
    evidence: 'direct-jump',
    candidates: [{ path: 'ch2.txt', line: 5 }],
  });
  // Out-of-range line fails closed.
  expect(sources.locate('到達', [], [], { scene: 'ch2.txt', line: 99 }).status).toBe('unverified');

  // Dynamic/unsafe command between origin.line and origin.settledLine fails closed.
  const unsafe = new PlaybackSources();
  unsafe.add('ch2.txt', Buffer.from('林:前;\nif:flag==1 -next;\n林:後;\n'));
  expect(unsafe.locate('後', [], [], { scene: 'ch2.txt', line: 2, settledLine: 3 }).status).toBe('unverified');

  // Safe -next cue between origin.line and origin.settledLine preserves transitionMs and cues.
  const nextCue = new PlaybackSources();
  nextCue.add('ch2.txt', Buffer.from('林:前;\nchangeBg:bg.png -duration=4000 -next;\n林:到達;\n'));
  const cueOrigin = { scene: 'ch2.txt', line: 2, settledLine: 3 };
  expect(nextCue.transitionFor('到達', [], [], cueOrigin)).toBe(4000);
  const cueTrace = nextCue.trace([], 5, cueOrigin);
  expect(cueTrace.safe).toBe(true);
  expect(cueTrace.steps[0]).toMatchObject({
    path: 'ch2.txt',
    line: 3,
    text: '到達',
    transitionMs: 4000,
    cues: [{ line: 2, endLine: 2, command: 'changeBg' }],
    evidence: 'direct-jump',
  });

  // Label in [origin.line, startLine) resets accumulated transitionMs and cues.
  const labelReset = new PlaybackSources();
  labelReset.add('ch2.txt', Buffer.from('林:前;\nchangeBg:bg.png -duration=4000 -next;\nlabel:L;\n林:到達;\n'));
  const resetOrigin = { scene: 'ch2.txt', line: 2, settledLine: 4 };
  expect(labelReset.transitionFor('到達', [], [], resetOrigin)).toBe(0);
  expect(labelReset.trace([], 5, resetOrigin).steps[0].cues).toEqual([]);
});

it('evaluates vocal assertions, carry-over silence, mismatch, unverified, and readVocal empty-before-error', () => {
  const voiced = expectations.parse([{ text: '甲', vocal: 'p1.mp3' }])[0];
  const silent = expectations.parse([{ text: '乙', vocal: '' }])[0];

  expect(checkStage([], null, 0, voiced, { vocal: { asset: 'p1.mp3', carriedOver: false, error: false } }))
    .toMatchObject({ vocal: 'p1.mp3', failures: [] });
  expect(checkStage([], null, 0, voiced, { vocal: { asset: 'p2.mp3', carriedOver: false, error: false } }).failures)
    .toEqual([{ code: 'VOCAL_MISMATCH', ids: [] }]);
  expect(checkStage([], null, 0, voiced, { vocal: { asset: null, carriedOver: false, error: true } }).failures)
    .toEqual([{ code: 'VOCAL_UNVERIFIED', ids: [] }]);
  expect(checkStage([], null, 0, voiced, { vocal: { asset: null, carriedOver: false, error: false } }).failures)
    .toEqual([{ code: 'VOCAL_UNVERIFIED', ids: [] }]);

  expect(checkStage([], null, 0, silent, { vocal: { asset: '', carriedOver: false, error: false } }))
    .toMatchObject({ vocal: '', failures: [] });
  expect(checkStage([], null, 0, silent, { vocal: { asset: 'p1.mp3', carriedOver: true, error: false } }))
    .toMatchObject({ vocal: 'p1.mp3', vocalCarriedOver: true, failures: [] });
  expect(checkStage([], null, 0, silent, { vocal: { asset: 'p2.mp3', carriedOver: false, error: false } }).failures)
    .toEqual([{ code: 'VOCAL_MISMATCH', ids: [] }]);
  expect(checkStage([], null, 0, silent, { vocal: { asset: null, carriedOver: false, error: true } }).failures)
    .toEqual([{ code: 'VOCAL_UNVERIFIED', ids: [] }]);

  const g = globalThis as { document?: unknown; location?: unknown };
  const prevDoc = g.document;
  const prevLoc = g.location;
  g.location = { href: 'http://127.0.0.1:3001/games/demo/', origin: 'http://127.0.0.1:3001' };
  const evalVocal = (raw: string | null, error: object | null = null, missing = false) => {
    const el = missing ? null : {
      error,
      getAttribute: (name: string) => name === 'src' ? raw : null,
    };
    g.document = { getElementById: (id: string) => id === 'currentVocal' ? el : null };
    return readVocal();
  };
  try {
    expect(evalVocal(null, null, true)).toEqual({ asset: null, raw: null, error: false });
    // Empty src checked BEFORE MediaError(4).
    expect(evalVocal('', { code: 4 })).toEqual({ asset: '', raw: '', error: false });
    expect(evalVocal('./game/vocal/p1.mp3')).toEqual({ asset: 'p1.mp3', raw: './game/vocal/p1.mp3', error: false });
    expect(evalVocal('/game/vocal/sub/line%201.ogg')).toEqual({ asset: 'sub/line 1.ogg', raw: '/game/vocal/sub/line%201.ogg', error: false });
    expect(evalVocal('/game/vocal/broken.mp3', { code: 4 })).toEqual({ asset: null, raw: '/game/vocal/broken.mp3', error: true });
    expect(evalVocal('https://evil.example/game/vocal/a.mp3')).toEqual({ asset: null, raw: 'https://evil.example/game/vocal/a.mp3', error: false });
  } finally {
    if (prevDoc === undefined) delete g.document; else g.document = prevDoc;
    if (prevLoc === undefined) delete g.location; else g.location = prevLoc;
  }
});

it('isolates jump/vars in expectationId, accepts direct-jump rechecks, and guards VOCAL_MISMATCH by VOCAL_UNVERIFIED', () => {
  const vocalSpec = expectations.parse([{ text: '雨。', vocal: 'p1.mp3' }]);
  const jump = { scene: 'ch2.txt', line: 4 };
  const vars = [{ key: 'flag', value: 1 }];

  // Backward compatibility when optional args are omitted.
  expect(expectationId(vocalSpec)).toBe(createHash('sha256').update(JSON.stringify(vocalSpec)).digest('hex'));
  expect(expectationId(vocalSpec, [], jump)).not.toBe(expectationId(vocalSpec));
  expect(expectationId(vocalSpec, [], jump, vars)).not.toBe(expectationId(vocalSpec, [], jump));
  expect(() => priorPages({ pages: [], expectationId: expectationId(vocalSpec, [], jump) }, vocalSpec, [], jump, vars)).toThrow();

  const makePage = (evidence: string, vocal: { asset: string | null; carriedOver: boolean; error: boolean }) => {
    const stage = checkStage([], null, 0, vocalSpec[0], { vocal });
    return {
      page: 1, text: '雨。', speaker: '林',
      source: { status: 'unique', evidence, candidates: [{ path: 'ch2.txt', line: 4 }] },
      issues: stage.failures.map(f => f.code),
      stage,
    };
  };
  const before = priorPages(
    { pages: [makePage('direct-jump', { asset: 'wrong.mp3', carriedOver: false, error: false })], expectationId: expectationId(vocalSpec, [], jump, vars) },
    vocalSpec, [], jump, vars,
  );
  expect(comparePages(before, [makePage('direct-jump', { asset: 'p1.mp3', carriedOver: false, error: false })]).resolved).toHaveLength(1);
  expect(comparePages(before, [makePage('linear-prefix', { asset: 'p1.mp3', carriedOver: false, error: false })]).unverified).toHaveLength(1);
  expect(comparePages(before, [makePage('direct-jump', { asset: null, carriedOver: false, error: true })]).unverified).toHaveLength(1);
});
