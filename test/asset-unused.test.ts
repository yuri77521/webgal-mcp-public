import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { fileURLToPath } from 'node:url';
import { expandLive2dModelReferences } from '../src/live2d/model.js';
import { collectProjectReferences, isPathReferenced } from '../src/references.js';
import { ReadService } from '../src/service.js';
import type { AppConfig, ProjectConfig } from '../src/types.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

async function writeProjectFile(root: string, rel: string, content: string | Buffer): Promise<void> {
  const full = path.join(root, ...rel.split('/'));
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, content);
}

describe('ISSUE-01 references and asset_unused', () => {
  let tempRoot: string;
  let projectRoot: string;
  let project: ProjectConfig;
  let config: AppConfig;
  let service: ReadService;

  beforeEach(async () => {
    tempRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), 'webgal-unused-')));
    projectRoot = path.join(tempRoot, 'proj');
    await mkdir(path.join(projectRoot, 'game', 'scene'), { recursive: true });
    project = { id: 'demo', root: projectRoot };
    config = { version: 1, projects: [project], sources: [] };
    service = new ReadService(config);
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('detects orphan media files with exact bytes, revision, totals, kinds, and prefix filters', async () => {
    await writeProjectFile(projectRoot, 'game/config.txt', 'Game_name:Demo;\n');
    await writeProjectFile(projectRoot, 'game/scene/start.txt', 'changeBg:used.png;\n');
    await writeProjectFile(projectRoot, 'game/background/used.png', 'used-bg');
    await writeProjectFile(projectRoot, 'game/background/orphan.png', 'orphan-bg');
    await writeProjectFile(projectRoot, 'game/background/sub/deep.png', 'deep-bg');
    await writeProjectFile(projectRoot, 'game/vocal/orphan.ogg', 'orphan-voice');
    await writeProjectFile(projectRoot, 'game/animation/ignored.json', '{}');

    const all = await service.unusedAssets('demo');
    expect(all.totalCount).toBe(3);
    expect(all.totalBytes).toBe('orphan-bg'.length + 'deep-bg'.length + 'orphan-voice'.length);
    expect(all.unused).toEqual([
      { path: 'game/background/orphan.png', relativePath: 'orphan.png', kind: 'background', bytes: 9, revision: sha256('orphan-bg') },
      { path: 'game/background/sub/deep.png', relativePath: 'sub/deep.png', kind: 'background', bytes: 7, revision: sha256('deep-bg') },
      { path: 'game/vocal/orphan.ogg', relativePath: 'orphan.ogg', kind: 'vocal', bytes: 12, revision: sha256('orphan-voice') },
    ]);
    expect(all.coverage.complete).toBe(true);
    expect(all.coverage.dynamicReferencesPresent).toBe(false);
    expect(all.coverage.configChecked).toBe(true);
    expect(all.coverage.truncated).toBe(false);

    const onlyVocal = await service.unusedAssets('demo', { kinds: ['vocal'] });
    expect(onlyVocal.unused.map(u => u.path)).toEqual(['game/vocal/orphan.ogg']);

    const prefixed = await service.unusedAssets('demo', { kinds: ['background'], prefix: 'sub/' });
    expect(prefixed.unused.map(u => u.path)).toEqual(['game/background/sub/deep.png']);

    await expect(service.unusedAssets('demo', { prefix: '../bad' })).rejects.toMatchObject({ code: 'PATH_INVALID' });
    await expect(service.unusedAssets('demo', { prefix: '/abs' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(service.unusedAssets('demo', { prefix: 'a\\b' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(service.unusedAssets('demo', { prefix: 'a%20b' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  it('protects assets referenced across all supported scene commands and game/config.txt', async () => {
    await writeProjectFile(projectRoot, 'game/config.txt', [
      'Title_img:title.png;',
      'Title_img:title_dup.png;',
      'Title_bgm:title.ogg;',
      'Title_logos:logo1.png|logo2.png;',
      'Game_Logo:glogo1.png|glogo2.png;',
    ].join('\n'));
    await writeProjectFile(projectRoot, 'game/scene/start.txt', [
      'changeBg:bg1.png -when=flag==1;',
      'changeBg:./sub/../bg2.png;',
      'unlockCg:cg.png;',
      'changeFigure:fig.png;',
      'changeFigureDiff:fig_diff.png;',
      'miniAvatar:mini.png;',
      'bgm:bgm1.ogg;',
      'unlockBgm:bgm2.ogg;',
      'playVideo:intro.mp4;',
      'Alice:Hello -vocal=v1.ogg;',
      'Bob:Hi -v2.ogg;',
      'playEffect:se.ogg;',
    ].join('\n'));

    const protectedFiles = [
      'game/background/title.png',
      'game/background/title_dup.png',
      'game/background/logo1.png',
      'game/background/logo2.png',
      'game/background/glogo1.png',
      'game/background/glogo2.png',
      'game/background/bg1.png',
      'game/background/bg2.png',
      'game/background/cg.png',
      'game/figure/fig.png',
      'game/figure/fig_diff.png',
      'game/figure/mini.png',
      'game/bgm/title.ogg',
      'game/bgm/bgm1.ogg',
      'game/bgm/bgm2.ogg',
      'game/video/intro.mp4',
      'game/vocal/v1.ogg',
      'game/vocal/v2.ogg',
      'game/vocal/se.ogg',
    ];
    for (const file of protectedFiles) {
      await writeProjectFile(projectRoot, file, 'data');
    }
    await writeProjectFile(projectRoot, 'game/background/unused.png', 'junk');

    const report = await service.unusedAssets('demo');
    expect(report.unused.map(u => u.path)).toEqual(['game/background/unused.png']);
    expect(report.coverage.dynamicReferencesPresent).toBe(false);
    expect(report.coverage.complete).toBe(true);

    if (process.platform === 'win32') {
      const index = await collectProjectReferences(project);
      expect(isPathReferenced(index, 'GAME/BACKGROUND/BG1.PNG').referenced).toBe(true);
    }
  });

  // Writes 265+ Live2D expression files on real disk to verify uncapped expansion.
  it('expands referenced Live2D packages uncapped and flags unreferenced Live2D packages as unused', { timeout: 45_000 }, async () => {
    const expressions = Array.from({ length: 265 }, (_, i) => ({
      Name: `e${i}`,
      File: `exp/e${i}.exp3.json`,
    }));
    const modelJson = {
      Version: 3,
      FileReferences: {
        Moc: 'hero.moc3',
        Textures: ['tex/t0.png'],
        Motions: {
          Idle: [{ File: 'motions/idle.motion3.json', Sound: 'sounds/idle.ogg' }],
        },
        Expressions: expressions,
      },
    };
    await writeProjectFile(projectRoot, 'game/figure/hero/hero.model3.json', JSON.stringify(modelJson));
    await writeProjectFile(projectRoot, 'game/figure/hero/hero.moc3', 'moc');
    await writeProjectFile(projectRoot, 'game/figure/hero/tex/t0.png', 'tex');
    await writeProjectFile(projectRoot, 'game/figure/hero/motions/idle.motion3.json', '{}');
    await writeProjectFile(projectRoot, 'game/figure/hero/sounds/idle.ogg', 'snd');
    for (let i = 0; i < 265; i += 1) {
      await writeProjectFile(projectRoot, `game/figure/hero/exp/e${i}.exp3.json`, '{}');
    }
    await writeProjectFile(projectRoot, 'game/figure/hero/exp/unreg.exp3.json', '{}');

    // Unreferenced model
    await writeProjectFile(projectRoot, 'game/figure/old/old.model3.json', JSON.stringify({
      Version: 3,
      FileReferences: { Moc: 'old.moc3', Textures: ['old.png'] },
    }));
    await writeProjectFile(projectRoot, 'game/figure/old/old.moc3', 'old-moc');
    await writeProjectFile(projectRoot, 'game/figure/old/old.png', 'old-tex');

    await writeProjectFile(projectRoot, 'game/scene/start.txt', 'changeFigure:hero/hero.model3.json;\n');

    const expanded = await expandLive2dModelReferences(projectRoot, 'hero/hero.model3.json');
    expect(expanded.complete).toBe(true);
    expect(expanded.protectedPaths).toContain('game/figure/hero/exp/e264.exp3.json');
    expect(expanded.protectedPaths).toContain('game/figure/hero/exp/unreg.exp3.json');
    expect(expanded.protectedPaths).toContain('game/figure/hero/sounds/idle.ogg');
    expect(expanded.protectedPaths.length).toBeGreaterThan(268);

    const report = await service.unusedAssets('demo');
    expect(report.coverage.live2dModelsExpanded).toBe(1);
    expect(report.coverage.complete).toBe(true);
    expect(report.unused.map(u => u.path)).toEqual([
      'game/figure/old/old.moc3',
      'game/figure/old/old.model3.json',
      'game/figure/old/old.png',
    ]);
  });

  it('conservatively protects Live2D package dir when a referenced manifest is malformed', async () => {
    await writeProjectFile(projectRoot, 'game/figure/broken/broken.model3.json', '{not json');
    await writeProjectFile(projectRoot, 'game/figure/broken/mystery.png', 'keep-me');
    await writeProjectFile(projectRoot, 'game/figure/orphan.png', 'delete-me');
    await writeProjectFile(projectRoot, 'game/scene/start.txt', 'changeFigure:broken/broken.model3.json;\n');

    const report = await service.unusedAssets('demo');
    expect(report.coverage.complete).toBe(false);
    expect(report.unused.map(u => u.path)).toEqual(['game/figure/orphan.png']);
  });

  it('tracks dynamic references and virtualFiles / deletedPaths for Stage 2 reuse', async () => {
    await writeProjectFile(projectRoot, 'game/scene/start.txt', [
      'changeBg:{mood}.png;',
      'character:alice;',
    ].join('\n'));
    await writeProjectFile(projectRoot, 'game/scene/old.txt', 'bgm:old_only.ogg;\n');
    await writeProjectFile(projectRoot, 'game/bgm/old_only.ogg', 'old');
    await writeProjectFile(projectRoot, 'game/bgm/new_only.ogg', 'new');

    const index = await collectProjectReferences(project, {
      virtualFiles: new Map([['game/scene/new.txt', 'bgm:new_only.ogg;\n']]),
      deletedPaths: new Set(['game/scene/old.txt']),
    });
    expect(index.coverage.dynamicReferencesPresent).toBe(true);
    expect(index.coverage.dynamicKinds).toEqual(['background', 'figure']);
    expect(isPathReferenced(index, 'game/bgm/old_only.ogg').referenced).toBe(false);
    expect(isPathReferenced(index, 'game/bgm/new_only.ogg').referenced).toBe(true);
  });

  it('strips query/fragment suffixes, keeps %25-decoded names, and ignores vocal=none', async () => {
    await writeProjectFile(projectRoot, 'game/config.txt', 'Title_img:title.png?v=1;\n');
    await writeProjectFile(projectRoot, 'game/scene/start.txt', [
      'changeBg:bg.png?v=1;',
      'changeBg:frag.png#section;',
      'changeBg:100%25.png;',
      'Alice:Silent -vocal=none;',
    ].join('\n'));
    await writeProjectFile(projectRoot, 'game/background/title.png', 't');
    await writeProjectFile(projectRoot, 'game/background/bg.png', 'b');
    await writeProjectFile(projectRoot, 'game/background/frag.png', 'f');
    await writeProjectFile(projectRoot, 'game/background/100%.png', 'pct');
    await writeProjectFile(projectRoot, 'game/vocal/none', 'literal-none');

    const index = await collectProjectReferences(project);
    expect(isPathReferenced(index, 'game/background/title.png').referenced).toBe(true);
    expect(isPathReferenced(index, 'game/background/bg.png').referenced).toBe(true);
    expect(isPathReferenced(index, 'game/background/frag.png').referenced).toBe(true);
    expect(isPathReferenced(index, 'game/background/100%.png').referenced).toBe(true);
    expect(isPathReferenced(index, 'game/vocal/none').referenced).toBe(false);

    const report = await service.unusedAssets('demo');
    expect(report.unused.map(u => u.path)).toEqual(['game/vocal/none']);
  });

  it('resolves nested Live2D ../shared/ references within the top-level package root', async () => {
    await writeProjectFile(projectRoot, 'game/figure/hero/outfit/hero.model3.json', JSON.stringify({
      Version: 3,
      FileReferences: {
        Moc: 'hero.moc3',
        Textures: ['../shared/tex.png'],
      },
    }));
    await writeProjectFile(projectRoot, 'game/figure/hero/outfit/hero.moc3', 'moc');
    await writeProjectFile(projectRoot, 'game/figure/hero/shared/tex.png', 'shared-tex');
    await writeProjectFile(projectRoot, 'game/figure/other.png', 'other');
    await writeProjectFile(projectRoot, 'game/scene/start.txt', 'changeFigure:hero/outfit/hero.model3.json;\n');

    const expanded = await expandLive2dModelReferences(projectRoot, 'hero/outfit/hero.model3.json');
    expect(expanded.complete).toBe(true);
    expect(expanded.packageRoot).toBe('hero');
    expect(expanded.protectedPaths).toContain('game/figure/hero/shared/tex.png');

    const report = await service.unusedAssets('demo');
    expect(report.coverage.complete).toBe(true);
    expect(report.unused.map(u => u.path)).toEqual(['game/figure/other.png']);
  });

  it('protects top-level package dir when nested Live2D escapes its package root', async () => {
    await writeProjectFile(projectRoot, 'game/figure/hero/outfit/hero.model3.json', JSON.stringify({
      Version: 3,
      FileReferences: {
        Moc: 'hero.moc3',
        Textures: ['../../escape.png'],
      },
    }));
    await writeProjectFile(projectRoot, 'game/figure/hero/outfit/hero.moc3', 'moc');
    await writeProjectFile(projectRoot, 'game/figure/hero/extra.png', 'extra');
    await writeProjectFile(projectRoot, 'game/figure/unrelated.png', 'unrelated');
    await writeProjectFile(projectRoot, 'game/scene/start.txt', 'changeFigure:hero/outfit/hero.model3.json;\n');

    const expanded = await expandLive2dModelReferences(projectRoot, 'hero/outfit/hero.model3.json');
    expect(expanded.complete).toBe(false);
    expect(expanded.packageRoot).toBe('hero');
    expect(expanded.reasons).toContain('DEPENDENCY_PATH_INVALID');

    const report = await service.unusedAssets('demo');
    expect(report.coverage.complete).toBe(false);
    expect(report.unused.map(u => u.path)).toEqual(['game/figure/unrelated.png']);
  });

  it('exposes asset_unused over stdio with DSH-compliant read-only schema', async () => {
    await writeProjectFile(projectRoot, 'game/config.txt', 'Game_name:Demo;\n');
    await writeProjectFile(projectRoot, 'game/scene/start.txt', 'changeBg:keep.png;\n');
    await writeProjectFile(projectRoot, 'game/background/keep.png', 'keep');
    await writeProjectFile(projectRoot, 'game/background/drop.png', 'drop');
    const cfgPath = path.join(tempRoot, 'config.json');
    await writeFile(cfgPath, JSON.stringify({ version: 1, projects: [project], sources: [] }));

    const client = new Client({ name: 'asset-unused-test', version: '1.0.0' });
    const transport = new StdioClientTransport({ command: process.execPath, args: [cli, '--config', cfgPath], stderr: 'pipe' });
    await client.connect(transport);
    try {
      const tools = (await client.listTools()).tools;
      const tool = tools.find(t => t.name === 'asset_unused');
      expect(tool).toBeDefined();
      expect(tool!.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(tool!.inputSchema).toMatchObject({
        type: 'object',
        additionalProperties: false,
      });
      const schemaText = JSON.stringify(tool!.inputSchema);
      expect(Buffer.byteLength(schemaText, 'utf8')).toBeLessThan(8192);
      for (const forbidden of ['$ref', '$defs', '$dynamicRef', '$anchor']) {
        expect(schemaText).not.toContain(`"${forbidden}"`);
      }

      const res = await client.callTool({ name: 'asset_unused', arguments: { projectId: 'demo' } });
      expect(res.isError).not.toBe(true);
      const data = JSON.parse((res.content as Array<{ type: string; text: string }>)[0].text);
      expect(data.unused.map((u: { path: string }) => u.path)).toEqual(['game/background/drop.png']);
      expect(data.unused.map((u: { relativePath: string }) => u.relativePath)).toEqual(['drop.png']);
    } finally {
      await client.close();
    }
  });

  it('returns relativePath from asset_list and paginates >100 orphan files in asset_unused with revisions', async () => {
    await writeProjectFile(projectRoot, 'game/config.txt', 'Game_name:Demo;\n');
    await writeProjectFile(projectRoot, 'game/scene/start.txt', 'Alice:Empty;\n');
    await writeProjectFile(projectRoot, 'game/figure/hero/stand.png', 'fig-data');

    const listed = await service.assets('demo', 'figure', {});
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      path: 'game/figure/hero/stand.png',
      relativePath: 'hero/stand.png',
      kind: 'figure',
    });

    // Create 105 orphan backgrounds (> maxItems = 100)
    const expectedTotalBytes = [];
    for (let i = 0; i < 105; i += 1) {
      const name = `bg_${String(i).padStart(3, '0')}.png`;
      const body = `orphan-${i}`;
      expectedTotalBytes.push(body.length);
      await writeProjectFile(projectRoot, `game/background/${name}`, body);
    }
    const sumBytes = expectedTotalBytes.reduce((a, b) => a + b, 0);

    const page1 = await service.unusedAssets('demo', { kinds: ['background'] });
    expect(page1.totalCount).toBe(105);
    expect(page1.totalBytes).toBe(sumBytes);
    expect(page1.unused).toHaveLength(100);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeDefined();
    expect(page1.coverage.truncated).toBe(false);
    expect(page1.unused[0]).toEqual({
      path: 'game/background/bg_000.png',
      relativePath: 'bg_000.png',
      kind: 'background',
      bytes: 'orphan-0'.length,
      revision: sha256('orphan-0'),
    });

    const page2 = await service.unusedAssets('demo', {
      kinds: ['background'],
      cursor: page1.nextCursor,
    });
    expect(page2.totalCount).toBe(105);
    expect(page2.totalBytes).toBe(sumBytes);
    expect(page2.unused).toHaveLength(5);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeUndefined();
    expect(page2.coverage.truncated).toBe(false);
    expect(page2.unused[4]).toEqual({
      path: 'game/background/bg_104.png',
      relativePath: 'bg_104.png',
      kind: 'background',
      bytes: 'orphan-104'.length,
      revision: sha256('orphan-104'),
    });

    // Small custom limit
    const small = await service.unusedAssets('demo', { kinds: ['background'], limit: 2 });
    expect(small.unused).toHaveLength(2);
    expect(small.hasMore).toBe(true);
    expect(small.nextCursor).toBeDefined();
    expect(small.coverage.truncated).toBe(false);
    const smallNext = await service.unusedAssets('demo', {
      kinds: ['background'],
      limit: 2,
      cursor: small.nextCursor,
    });
    expect(smallNext.unused.map(u => u.relativePath)).toEqual(['bg_002.png', 'bg_003.png']);

    // Stale cursor rejection when an unused file is added or deleted between pages
    await writeProjectFile(projectRoot, 'game/background/bg_extra.png', 'extra');
    await expect(service.unusedAssets('demo', {
      kinds: ['background'],
      limit: 2,
      cursor: small.nextCursor,
    })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await rm(path.join(projectRoot, 'game', 'background', 'bg_extra.png'));
    const smallRetry = await service.unusedAssets('demo', {
      kinds: ['background'],
      limit: 2,
      cursor: small.nextCursor,
    });
    expect(smallRetry.unused.map(u => u.relativePath)).toEqual(['bg_002.png', 'bg_003.png']);

    await rm(path.join(projectRoot, 'game', 'background', 'bg_000.png'));
    await expect(service.unusedAssets('demo', {
      kinds: ['background'],
      limit: 2,
      cursor: small.nextCursor,
    })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });

    // Malformed / mismatched / invalid limit / out-of-range cursor must throw INVALID_ARGUMENT
    await expect(service.unusedAssets('demo', { kinds: ['background'], cursor: 'not-valid-cursor!' }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(service.unusedAssets('demo', { kinds: ['background'], cursor: Buffer.from('{"bad":1}').toString('base64url') }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(service.unusedAssets('demo', { kinds: ['figure'], cursor: page1.nextCursor }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(service.unusedAssets('demo', { kinds: ['background'], limit: 0 }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(service.unusedAssets('demo', { kinds: ['background'], limit: 101 }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });
});
