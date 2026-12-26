import { createHash } from 'node:crypto';
import { access, link, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planLive2dImport } from '../src/live2d/import.js';
import { serverInstructions } from '../src/server.js';
import type { AppConfig } from '../src/types.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const initialScene = '旁白:空白模板;\n';
const initialConfig = 'Game_name:Blank;\nGame_key:blank;\n';
const storyRevision = digest('approved live2d story');

let temporary: string;
let sandbox: string;
let template: string;
let terreGames: string;
let existing: string;
let secondProject: string;
let source: string;
let stateRoot: string;
let client: Client | undefined;

function digest(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function put(root: string, relative: string, contents: string | Buffer = relative) {
  const target = path.join(root, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents);
  return target;
}

async function connect() {
  const configPath = path.join(temporary, 'config.json');
  await writeFile(configPath, JSON.stringify({
    version: 1,
    projects: [
      { id: 'existing', root: existing },
      { id: 'second', root: secondProject },
    ],
    sources: [{ id: 'library', root: source }],
    firstBuild: { root: sandbox, templateRoot: template, terreGamesRoots: [terreGames] },
  }));
  const connection = new Client({ name: 'first-build-live2d-test', version: '1.0.0' });
  await connection.connect(new StdioClientTransport({
    command: process.execPath,
    args: [cli, '--config', configPath, '--state-root', stateRoot],
    stderr: 'inherit',
  }));
  return connection;
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const response = await client!.callTool({ name, arguments: args });
  const content = response.content as { type: string; text: string }[];
  const data = JSON.parse(content[0].text);
  return { isError: response.isError ?? false, data };
}

function draftConfig(): AppConfig {
  return {
    version: 1,
    projects: [
      { id: 'existing', root: existing },
      { id: 'second', root: secondProject },
    ],
    sources: [{ id: 'library', root: source }],
  };
}

async function draftModel(input: {
  modelPath: string;
  rootPath: string;
  targetDirectory: string;
  mode?: 'curated' | 'bundle';
  motions?: Array<{ name: string; memberIndex?: number; outputName?: string }>;
  expressions?: Array<{ name: string; file?: string }>;
  projectId?: string;
}) {
  return planLive2dImport(draftConfig(), {
    projectId: input.projectId ?? 'existing',
    sourceId: 'library',
    modelPath: input.modelPath,
    rootPath: input.rootPath,
    targetDirectory: input.targetDirectory,
    mode: input.mode ?? 'curated',
    motions: input.motions,
    expressions: input.expressions,
  }, async () => { throw new Error('draft must not persist'); });
}

function auditJsonSchemaNode(toolName: string, node: unknown, pointer = '$'): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((item, index) => auditJsonSchemaNode(toolName, item, `${pointer}[${index}]`));
    return;
  }
  const record = node as Record<string, unknown>;
  for (const forbidden of ['$ref', '$defs', '$dynamicRef', '$anchor']) {
    expect(record, `${toolName} ${pointer} must not emit ${forbidden}`).not.toHaveProperty(forbidden);
  }
  if (typeof record.pattern === 'string') {
    expect(record.pattern, `${toolName} ${pointer} pattern`).not.toMatch(/[\uD800-\uDFFF]/);
    expect(record.pattern, `${toolName} ${pointer} pattern`).not.toContain('\\u{');
    expect(() => new RegExp(record.pattern as string)).not.toThrow();
  }
  for (const [key, value] of Object.entries(record)) {
    if (key === 'required' || key === 'enum') continue;
    auditJsonSchemaNode(toolName, value, `${pointer}.${key}`);
  }
}

beforeEach(async () => {
  temporary = await realpath(await mkdtemp(path.join(tmpdir(), 'webgal-fb-live2d-')));
  sandbox = path.join(temporary, 'sandbox');
  template = path.join(temporary, 'template');
  terreGames = path.join(temporary, 'terre-games');
  existing = path.join(terreGames, 'existing');
  secondProject = path.join(terreGames, 'second');
  source = path.join(temporary, 'source');
  stateRoot = path.join(temporary, 'state');
  for (const root of [template, existing, secondProject]) {
    await mkdir(path.join(root, 'game/scene'), { recursive: true });
    await writeFile(path.join(root, 'index.html'), '<!doctype html><title>Live2D test</title>');
    await writeFile(path.join(root, 'game/config.txt'), initialConfig);
    await writeFile(path.join(root, 'game/scene/start.txt'), initialScene);
  }
  await mkdir(sandbox);
  await mkdir(source);
  client = await connect();
});

afterEach(async () => {
  await client?.close();
  client = undefined;
  await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
});

describe('Live2D import inside isolated first build', () => {
  it('computes a project-independent modelRevision while keeping bundleRevision project-scoped', async () => {
    await put(source, 'hero/hero.model3.json', JSON.stringify({
      Version: 3,
      FileReferences: { Moc: 'hero.moc3', Textures: ['tex.png'] },
    }));
    await put(source, 'hero/hero.moc3', Buffer.from('MOC3'));
    await put(source, 'hero/tex.png', Buffer.from('PNG'));

    const d1 = await draftModel({ modelPath: 'hero/hero.model3.json', rootPath: 'hero', targetDirectory: 'hero', projectId: 'existing' });
    const d2 = await draftModel({ modelPath: 'hero/hero.model3.json', rootPath: 'hero', targetDirectory: 'hero', projectId: 'second' });
    expect(d1.blockingIssues).toEqual([]);
    expect(d2.blockingIssues).toEqual([]);
    expect(d1.modelRevision).toMatch(/^[a-f0-9]{64}$/);
    expect(d1.modelRevision).toBe(d2.modelRevision);
    expect(d1.bundleRevision).not.toBe(d2.bundleRevision);
  });

  // Exercises full real stdio MCP + isolated disk template copy + Live2D import + HTTP preview.
  it('imports a curated Live2D model in one batch, validates scene usage, and serves proper MIME types on preview', { timeout: 45_000 }, async () => {
    await put(source, 'cubism/sakiko.model3.json', JSON.stringify({
      Version: 3,
      FileReferences: {
        Moc: '.chara/sakiko.moc3',
        Textures: ['.chara/tex0.png'],
        Motions: {
          Idle: [{ File: 'motions/idle.mtn' }],
        },
      },
    }));
    await put(source, 'cubism/.chara/sakiko.moc3', Buffer.from('MOC3-BINARY'));
    await put(source, 'cubism/.chara/tex0.png', Buffer.from('PNG-BYTES'));
    await put(source, 'cubism/motions/idle.mtn', '$fps=30\n');

    const draft = await draftModel({
      modelPath: 'cubism/sakiko.model3.json',
      rootPath: 'cubism',
      targetDirectory: 'sakiko',
      mode: 'curated',
      motions: [{ name: 'Idle', memberIndex: 0 }],
    });
    expect(draft.blockingIssues).toEqual([]);

    const modelScope = {
      sourceId: 'library',
      modelPath: 'cubism/sakiko.model3.json',
      rootPath: 'cubism',
      targetDirectory: 'sakiko',
      mode: 'curated',
      expectedModelRevision: draft.modelRevision!,
      motions: [{ name: 'Idle', memberIndex: 0 }],
    };

    const begin = await call('first_build_begin', {
      storyRevision,
      scenes: ['start.txt'],
      assets: [],
      configKeys: [],
      live2dModels: [modelScope],
      statement: '授权在隔离首版中导入 Sakiko Live2D 模型。',
    });
    expect(begin.isError, JSON.stringify(begin.data)).toBe(false);
    const runId = begin.data.runId as string;

    // Target dir must NOT be pre-created before importLive2d runs.
    await expect(access(path.join(sandbox, runId, 'project', 'game/figure/sakiko'))).rejects.toMatchObject({ code: 'ENOENT' });

    const imported = await call('first_build_import_live2d', {
      runId,
      storyRevision,
      idempotencyKey: 'sakiko-single',
      ...modelScope,
    });
    expect(imported.isError, JSON.stringify(imported.data)).toBe(false);
    expect(imported.data).toMatchObject({
      status: 'complete',
      replayed: false,
      modelTargetPath: 'game/figure/sakiko/sakiko.model3.json',
      modelRevision: draft.modelRevision,
      batch: { index: 0, total: 1, entryIncluded: true, nextBatchIndex: null },
    });

    const startText = 'changeFigure:sakiko/sakiko.model3.json -next;\n旁白:Sakiko 登场;\n';
    const applied = await call('first_build_apply', {
      runId,
      storyRevision,
      idempotencyKey: 'scene-start',
      operations: [{
        type: 'edit_scene',
        path: 'start.txt',
        expectedRevision: digest(initialScene),
        edits: [{ start: 0, end: initialScene.length, text: startText }],
      }],
    });
    expect(applied.data.status).toBe('complete');

    const sceneInspect = await call('first_build_inspect', { runId, scenePath: 'start.txt' });
    expect(sceneInspect.isError, JSON.stringify(sceneInspect.data)).toBe(false);
    expect(sceneInspect.data.scene.text).toBe(startText);

    const preview = await call('first_build_preview', { runId, deliver: false });
    const delivery = await call('first_build_preview', { runId, deliver: true, snapshotId: preview.data.snapshotId });
    expect(delivery.data.state).toBe('delivered');

    const jsonRes = await fetch(new URL('game/figure/sakiko/sakiko.model3.json', delivery.data.previewUrl));
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get('content-type')).toBe('application/json');

    const mocRes = await fetch(new URL('game/figure/sakiko/_chara/sakiko.moc3', delivery.data.previewUrl));
    expect(mocRes.status).toBe(200);
    expect(mocRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(Buffer.from(await mocRes.arrayBuffer())).toEqual(Buffer.from('MOC3-BINARY'));

    const mtnRes = await fetch(new URL('game/figure/sakiko/motions/idle.mtn', delivery.data.previewUrl));
    expect(mtnRes.status).toBe(200);
    expect(mtnRes.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  });

  it('supports multi-batch >32 file curated imports with previousPlanId, replay, incomplete gate, and archive read', { timeout: 45_000 }, async () => {
    const textureCount = 34;
    const textures = Array.from({ length: textureCount }, (_, index) => `textures/texture_${index}.png`);
    await put(source, 'batch/model.json', JSON.stringify({
      version: 'Sample 1.0.0',
      layout: {},
      hit_areas_custom: {},
      model: 'model.moc',
      textures,
    }));
    await put(source, 'batch/model.moc', Buffer.from('MOC2'));
    await Promise.all(textures.map((tex, index) => put(source, `batch/${tex}`, Buffer.from(`png-${index}`))));

    const draft = await draftModel({
      modelPath: 'batch/model.json',
      rootPath: 'batch',
      targetDirectory: 'batchhero',
      mode: 'curated',
    });
    expect(draft.blockingIssues).toEqual([]);
    expect(draft.batch.total).toBe(2);
    expect(draft.batch.entryIncluded).toBe(false);

    const modelScope = {
      sourceId: 'library',
      modelPath: 'batch/model.json',
      rootPath: 'batch',
      targetDirectory: 'batchhero',
      mode: 'curated',
      expectedModelRevision: draft.modelRevision!,
    };

    const begin = await call('first_build_begin', {
      storyRevision,
      scenes: ['start.txt'],
      assets: [],
      configKeys: [],
      live2dModels: [modelScope],
      statement: '授权多批次导入 Live2D 模型。',
    });
    const runId = begin.data.runId as string;

    const sceneApply = await call('first_build_apply', {
      runId,
      storyRevision,
      idempotencyKey: 'edit-start',
      operations: [{
        type: 'edit_scene',
        path: 'start.txt',
        expectedRevision: digest(initialScene),
        edits: [{ start: 0, end: initialScene.length, text: '旁白:多批次;\n' }],
      }],
    });
    expect(sceneApply.data.status).toBe('complete');

    // Batch 0
    const batch0 = await call('first_build_import_live2d', {
      runId,
      storyRevision,
      idempotencyKey: 'batch-0',
      ...modelScope,
      batchIndex: 0,
    });
    expect(batch0.isError, JSON.stringify(batch0.data)).toBe(false);
    expect(batch0.data).toMatchObject({
      status: 'complete',
      replayed: false,
      batch: { index: 0, total: 2, entryIncluded: false, nextBatchIndex: 1 },
    });

    // Idempotent replay of batch 0
    const replay0 = await call('first_build_import_live2d', {
      runId,
      storyRevision,
      idempotencyKey: 'batch-0',
      ...modelScope,
      batchIndex: 0,
    });
    expect(replay0.data).toMatchObject({
      planId: batch0.data.planId,
      batchId: batch0.data.batchId,
      replayed: true,
    });

    // Cannot deliver before final batch completes!
    const earlyPreview = await call('first_build_preview', { runId, deliver: false });
    const earlyDeliver = await call('first_build_preview', {
      runId,
      deliver: true,
      snapshotId: earlyPreview.data.snapshotId,
    });
    expect(earlyDeliver.data.error.code).toBe('FIRST_BUILD_INCOMPLETE');

    // Batch 1 with previousPlanId continuation
    const batch1 = await call('first_build_import_live2d', {
      runId,
      storyRevision,
      idempotencyKey: 'batch-1',
      ...modelScope,
      batchIndex: 1,
      previousPlanId: batch0.data.planId,
    });
    expect(batch1.isError, JSON.stringify(batch1.data)).toBe(false);
    expect(batch1.data).toMatchObject({
      status: 'complete',
      replayed: false,
      batch: { index: 1, total: 2, entryIncluded: true, nextBatchIndex: null },
    });

    // Now delivery succeeds.
    const finalPreview = await call('first_build_preview', { runId, deliver: false });
    const finalDeliver = await call('first_build_preview', {
      runId,
      deliver: true,
      snapshotId: finalPreview.data.snapshotId,
    });
    expect(finalDeliver.data.state).toBe('delivered');

    // Reconnect archive read shows all verified batches.
    await client!.close();
    client = await connect();
    const archive = await call('first_build_inspect', { runId });
    expect(archive.data).toMatchObject({ state: 'archived', requiresUserConfirmation: true });
    const verifiedPlans = archive.data.batches.filter((b: { verified: boolean }) => b.verified).map((b: { planId: string }) => b.planId);
    expect(verifiedPlans).toContain(batch0.data.planId);
    expect(verifiedPlans).toContain(batch1.data.planId);
  });

  it('pauses on revision/scope/source tampering, invalid previousPlanId, and cross-project hardlinks; rejects scope collisions', async () => {
    await put(source, 'tamper/m.model3.json', JSON.stringify({
      Version: 3,
      FileReferences: { Moc: 'm.moc3', Textures: ['t.png'] },
    }));
    await put(source, 'tamper/m.moc3', Buffer.from('MOC3-ORIGINAL'));
    await put(source, 'tamper/t.png', Buffer.from('PNG'));
    await put(source, 'normal.png', Buffer.from('NORMAL'));

    const draft = await draftModel({
      modelPath: 'tamper/m.model3.json',
      rootPath: 'tamper',
      targetDirectory: 'hero',
      mode: 'curated',
    });
    const modelScope = {
      sourceId: 'library',
      modelPath: 'tamper/m.model3.json',
      rootPath: 'tamper',
      targetDirectory: 'hero',
      mode: 'curated',
      expectedModelRevision: draft.modelRevision!,
    };

    // Duplicate targetDirectory (case-insensitive)
    const dupBegin = await call('first_build_begin', {
      storyRevision,
      scenes: ['start.txt'],
      assets: [],
      configKeys: [],
      live2dModels: [modelScope, { ...modelScope, targetDirectory: 'HERO' }],
      statement: '重复目录。',
    });
    expect(dupBegin.data.error.code).toBe('TARGET_COLLISION');

    // Asset collision under game/figure/<targetDirectory>/...
    const assetCollisionBegin = await call('first_build_begin', {
      storyRevision,
      scenes: ['start.txt'],
      assets: [{
        kind: 'figure',
        path: 'hero/conflict.png',
        sourceId: 'library',
        sourcePath: 'normal.png',
        expectedSourceRevision: digest('NORMAL'),
      }],
      configKeys: [],
      live2dModels: [modelScope],
      statement: '素材冲突。',
    });
    expect(assetCollisionBegin.data.error.code).toBe('TARGET_COLLISION');

    // Wrong expectedModelRevision pauses run
    const revRun = (await call('first_build_begin', {
      storyRevision,
      scenes: ['start.txt'],
      assets: [],
      configKeys: [],
      live2dModels: [modelScope],
      statement: '版本校验。',
    })).data.runId as string;
    const badRev = await call('first_build_import_live2d', {
      runId: revRun,
      storyRevision,
      idempotencyKey: 'bad-rev',
      ...modelScope,
      expectedModelRevision: digest('wrong'),
    });
    expect(badRev.data.error.code).toBe('FIRST_BUILD_CONFIRMATION_REQUIRED');

    // Invalid previousPlanId pauses run
    const prevRun = (await call('first_build_begin', {
      storyRevision,
      scenes: ['start.txt'],
      assets: [],
      configKeys: [],
      live2dModels: [modelScope],
      statement: '续传校验。',
    })).data.runId as string;
    const badPrev = await call('first_build_import_live2d', {
      runId: prevRun,
      storyRevision,
      idempotencyKey: 'bad-prev',
      ...modelScope,
      previousPlanId: '00000000-0000-4000-8000-000000000099',
    });
    expect(badPrev.data.error.code).toBe('FIRST_BUILD_CONFIRMATION_REQUIRED');

    // Source modified after begin pauses run
    const srcRun = (await call('first_build_begin', {
      storyRevision,
      scenes: ['start.txt'],
      assets: [],
      configKeys: [],
      live2dModels: [modelScope],
      statement: '源变动。',
    })).data.runId as string;
    await put(source, 'tamper/m.moc3', Buffer.from('MOC3-MODIFIED'));
    const changedSrc = await call('first_build_import_live2d', {
      runId: srcRun,
      storyRevision,
      idempotencyKey: 'changed-src',
      ...modelScope,
    });
    expect(changedSrc.data.error.code).toBe('FIRST_BUILD_CONFIRMATION_REQUIRED');

    // Cross-project hardlink safety on imported model file
    await put(source, 'tamper/m.moc3', Buffer.from('MOC3-ORIGINAL'));
    const linkRun = (await call('first_build_begin', {
      storyRevision,
      scenes: ['start.txt'],
      assets: [],
      configKeys: [],
      live2dModels: [modelScope],
      statement: '硬链接防护。',
    })).data.runId as string;
    const imported = await call('first_build_import_live2d', {
      runId: linkRun,
      storyRevision,
      idempotencyKey: 'link-import',
      ...modelScope,
    });
    expect(imported.data.status).toBe('complete');
    const mocTarget = path.join(sandbox, linkRun, 'project', 'game/figure/hero/m.moc3');
    await rm(mocTarget);
    await link(path.join(existing, 'game/scene/start.txt'), mocTarget);
    const previewAfterLink = await call('first_build_preview', { runId: linkRun, deliver: false });
    expect(previewAfterLink.data.error.code).toBe('FIRST_BUILD_CONFIRMATION_REQUIRED');
    expect(await readFile(path.join(existing, 'game/scene/start.txt'), 'utf8')).toBe(initialScene);
  });

  it('passes DSH JSON Schema audits across all first_build_* tools', async () => {
    const tools = (await client!.listTools()).tools.filter(t => t.name.startsWith('first_build_'));
    expect(tools.map(t => t.name).sort()).toEqual([
      'first_build_apply',
      'first_build_begin',
      'first_build_cancel',
      'first_build_handoff',
      'first_build_import_live2d',
      'first_build_inspect',
      'first_build_preview',
    ]);
    for (const tool of tools) {
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      const size = Buffer.byteLength(JSON.stringify(tool.inputSchema), 'utf8');
      expect(size, `${tool.name} schema size`).toBeLessThan(8_192);
      auditJsonSchemaNode(tool.name, tool.inputSchema);
    }
    const handoff = tools.find(t => t.name === 'first_build_handoff')!;
    expect(handoff.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(Buffer.byteLength(serverInstructions(true, true), 'utf8')).toBeLessThanOrEqual(2_048);
  });

  it('rejects incompatible mode: bundle inputs upfront in first_build_begin', async () => {
    const baseModel = {
      sourceId: 'library',
      modelPath: 'hero/hero.model3.json',
      rootPath: 'hero',
      targetDirectory: 'hero',
      mode: 'bundle' as const,
      expectedModelRevision: digest('model'),
    };
    const withMotions = await call('first_build_begin', {
      storyRevision,
      scenes: ['start.txt'],
      assets: [],
      configKeys: [],
      live2dModels: [{ ...baseModel, motions: [{ name: 'Idle', memberIndex: 0 }] }],
      statement: 'bundle 不支持 motions。',
    });
    expect(withMotions.data.error.code).toBe('INVALID_ARGUMENT');

    const withExpressions = await call('first_build_begin', {
      storyRevision,
      scenes: ['start.txt'],
      assets: [],
      configKeys: [],
      live2dModels: [{ ...baseModel, expressions: [{ name: 'Smile' }] }],
      statement: 'bundle 不支持 expressions。',
    });
    expect(withExpressions.data.error.code).toBe('INVALID_ARGUMENT');

    const nonModel3 = await call('first_build_begin', {
      storyRevision,
      scenes: ['start.txt'],
      assets: [],
      configKeys: [],
      live2dModels: [{ ...baseModel, modelPath: 'hero/model.json' }],
      statement: 'bundle 需要 .model3.json。',
    });
    expect(nonModel3.data.error.code).toBe('INVALID_ARGUMENT');
  });
});
