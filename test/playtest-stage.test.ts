import { expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { checkStage, darkFraction, sameFigures, samePixels, type Figure } from '../src/playtest/stage.js';
import { expectations } from '../src/playtest/checks.js';
import { PlaybackSources } from '../src/playtest/source.js';
import { comparePages, expectationId, priorPages } from '../src/playtest/recheck.js';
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
