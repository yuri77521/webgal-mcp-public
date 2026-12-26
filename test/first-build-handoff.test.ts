import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertCleanSnapshot, buildConfigSnippet, copySnapshotToTarget, validateGameDir } from '../src/first-build/handoff.js';
import { captureTree, within } from '../src/first-build/tree.js';
import { planLive2dImport } from '../src/live2d/import.js';
import type { AppConfig } from '../src/types.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const initialScene = '旁白:空白模板;\n';
const originalScene = '旁白:正式工程;\n';
const initialConfig = 'Game_name:Blank;\nGame_key:blank;\n';
const storyRevision = digest('approved handoff story');

let temporary: string;
let sandbox: string;
let template: string;
let terreGames: string;
let existing: string;
let source: string;
let stateRoot: string;
let client: Client | undefined;
let terreServer: Server | undefined;

function digest(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function connect(overrides: Record<string, unknown> = {}) {
  const configPath = path.join(temporary, 'config.json');
  await writeFile(configPath, JSON.stringify({
    version: 1,
    projects: [{ id: 'existing', root: existing }],
    sources: [{ id: 'library', root: source }],
    firstBuild: { root: sandbox, templateRoot: template, terreGamesRoots: [terreGames] },
    ...overrides,
  }));
  const connection = new Client({ name: 'first-build-handoff-test', version: '1.0.0' });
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

async function createDeliveredBuild(extra: { live2d?: boolean } = {}) {
  let live2dModels: unknown[] | undefined;
  let modelPayload: Record<string, unknown> | undefined;
  if (extra.live2d) {
    const modelDir = path.join(source, 'hero-model');
    await mkdir(modelDir, { recursive: true });
    await writeFile(path.join(modelDir, 'hero.model3.json'), JSON.stringify({
      Version: 3,
      FileReferences: { Moc: 'hero.moc3', Textures: ['tex.png'] },
    }));
    await writeFile(path.join(modelDir, 'hero.moc3'), Buffer.from('MOC3DATA'));
    await writeFile(path.join(modelDir, 'tex.png'), Buffer.from('PNGDATA'));
    const tempConfig: AppConfig = {
      version: 1,
      projects: [{ id: 'existing', root: existing }],
      sources: [{ id: 'library', root: source }],
    };
    const draft = await planLive2dImport(tempConfig, {
      projectId: 'existing',
      sourceId: 'library',
      modelPath: 'hero-model/hero.model3.json',
      rootPath: 'hero-model',
      targetDirectory: 'hero',
      mode: 'curated',
    }, async () => { throw new Error('draft must not persist'); });
    expect(draft.blockingIssues).toEqual([]);
    expect(draft.modelRevision).toMatch(/^[a-f0-9]{64}$/);
    modelPayload = {
      sourceId: 'library',
      modelPath: 'hero-model/hero.model3.json',
      rootPath: 'hero-model',
      targetDirectory: 'hero',
      mode: 'curated',
      expectedModelRevision: draft.modelRevision!,
    };
    live2dModels = [modelPayload];
  }

  const beginReply = await call('first_build_begin', {
    storyRevision,
    scenes: ['start.txt'],
    assets: [],
    configKeys: [],
    ...(live2dModels ? { live2dModels } : {}),
    statement: '我批准这次首版制作。',
  });
  expect(beginReply.isError, JSON.stringify(beginReply.data)).toBe(false);
  const runId = beginReply.data.runId as string;

  if (modelPayload) {
    const l2dReply = await call('first_build_import_live2d', {
      runId,
      storyRevision,
      idempotencyKey: 'hero-l2d-0',
      ...modelPayload,
    });
    expect(l2dReply.isError, JSON.stringify(l2dReply.data)).toBe(false);
    expect(l2dReply.data.status).toBe('complete');
  }

  const sceneText = extra.live2d
    ? 'changeFigure:hero/hero.model3.json -next;\n旁白:Live2D交接测试;\n'
    : '旁白:交接测试;\n';
  const applyReply = await call('first_build_apply', {
    runId,
    storyRevision,
    idempotencyKey: 'start-edit',
    operations: [{
      type: 'edit_scene',
      path: 'start.txt',
      expectedRevision: digest(initialScene),
      edits: [{ start: 0, end: initialScene.length, text: sceneText }],
    }],
  });
  expect(applyReply.isError, JSON.stringify(applyReply.data)).toBe(false);
  expect(applyReply.data.status).toBe('complete');

  const previewReply = await call('first_build_preview', { runId, deliver: false });
  expect(previewReply.isError, JSON.stringify(previewReply.data)).toBe(false);
  const deliverReply = await call('first_build_preview', {
    runId,
    deliver: true,
    snapshotId: previewReply.data.snapshotId,
  });
  expect(deliverReply.isError, JSON.stringify(deliverReply.data)).toBe(false);
  return {
    runId,
    snapshotId: deliverReply.data.snapshotId as string,
    snapshotPath: deliverReply.data.snapshotPath as string,
    sceneText,
  };
}

async function trySymlink(target: string, linkPath: string, type: 'dir' | 'file' = 'dir'): Promise<boolean> {
  try {
    await symlink(target, linkPath, process.platform === 'win32' && type === 'dir' ? 'junction' : type);
    return true;
  } catch {
    return false;
  }
}

beforeEach(async () => {
  temporary = await realpath(await mkdtemp(path.join(tmpdir(), 'webgal-fb-handoff-')));
  sandbox = path.join(temporary, 'sandbox');
  template = path.join(temporary, 'template');
  terreGames = path.join(temporary, 'terre-games');
  existing = path.join(terreGames, 'existing');
  source = path.join(temporary, 'source');
  stateRoot = path.join(temporary, 'state');
  for (const root of [template, existing]) {
    await mkdir(path.join(root, 'game/scene'), { recursive: true });
    await writeFile(path.join(root, 'index.html'), '<!doctype html><title>Handoff test</title>');
    await writeFile(path.join(root, 'game/config.txt'), initialConfig);
  }
  await mkdir(sandbox);
  await mkdir(source);
  await writeFile(path.join(template, 'game/scene/start.txt'), initialScene);
  await writeFile(path.join(existing, 'game/scene/start.txt'), originalScene);
  client = await connect();
});

afterEach(async () => {
  if (terreServer?.listening) {
    terreServer.closeAllConnections();
    await new Promise<void>(resolve => terreServer!.close(() => resolve()));
  }
  terreServer = undefined;
  await client?.close();
  client = undefined;
  await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
});

describe('first_build_handoff', () => {
  it('hands off a delivered snapshot offline, keeps config untouched, supports non-ASCII names, and preserves archive receipts', async () => {
    const build = await createDeliveredBuild();
    const reply = await call('first_build_handoff', {
      runId: build.runId,
      snapshotId: build.snapshotId,
      terreGamesRoot: terreGames,
      gameDir: '春之物语',
      statement: '我批准将已交付快照复制到 Terre games 目录。',
    });
    expect(reply.isError, JSON.stringify(reply.data)).toBe(false);
    expect(reply.data).toMatchObject({
      runId: build.runId,
      snapshotId: build.snapshotId,
      gameDir: '春之物语',
      configModified: false,
      verified: true,
      configSnippet: {
        configModified: false,
        project: {
          id: 'first-build-' + build.runId.slice(0, 8),
          root: path.join(terreGames, '春之物语'),
        },
      },
    });
    expect(reply.data.configSnippet.project).not.toHaveProperty('terreUrl');
    expect(reply.data.configSnippet.project).not.toHaveProperty('terreGameDir');
    expect(reply.data.terre).toBeUndefined();

    const targetDir = path.join(terreGames, '春之物语');
    expect(await readFile(path.join(targetDir, 'game/scene/start.txt'), 'utf8')).toBe(build.sceneText);
    const targetEntries = await readdir(targetDir);
    expect(targetEntries.some(name => name.startsWith('handoff-') || name === 'authorization.json' || name.startsWith('.wgmcp-'))).toBe(false);

    // Receipt exists in run directory, never inside target.
    const receiptPath = path.join(sandbox, build.runId, `handoff-${reply.data.handoffId}.json`);
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    expect(receipt.targetPath).toBe(targetDir);

    // Write grant remains closed after handoff.
    const postWrite = await call('first_build_apply', {
      runId: build.runId,
      storyRevision,
      idempotencyKey: 'after-handoff',
      operations: [{
        type: 'edit_scene',
        path: 'start.txt',
        expectedRevision: digest(build.sceneText),
        edits: [{ start: 0, end: build.sceneText.length, text: '旁白:不应写入;\n' }],
      }],
    });
    expect(postWrite.data.error.code).toBe('FIRST_BUILD_CONFIRMATION_REQUIRED');

    // Live inspect includes handoffs.
    const inspected = await call('first_build_inspect', { runId: build.runId });
    expect(inspected.data.handoffs).toHaveLength(1);
    expect(inspected.data.handoffs[0].handoffId).toBe(reply.data.handoffId);

    // Reconnect archive read includes handoffs without restoring write access.
    await client!.close();
    client = await connect();
    const archived = await call('first_build_inspect', { runId: build.runId });
    expect(archived.data).toMatchObject({
      state: 'archived',
      requiresUserConfirmation: true,
      handoffs: [expect.objectContaining({
        handoffId: reply.data.handoffId,
        gameDir: '春之物语',
        configModified: false,
        verified: true,
        statement: '我批准将已交付快照复制到 Terre games 目录。',
        configSnippet: {
          configModified: false,
          project: {
            id: 'first-build-' + build.runId.slice(0, 8),
            root: path.join(terreGames, '春之物语'),
          },
        },
      })],
    });
  });

  it('verifies loopback Terre when online and never fails or rolls back when Terre is offline', async () => {
    const build = await createDeliveredBuild();
    terreServer = createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (pathname === '/api/test') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('WebGAL Terre Application API Test OK');
        return;
      }
      if (pathname === '/api-json') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          openapi: '3.0.0',
          info: { title: 'WebGAL Terre API' },
          paths: {
            '/api/test': { get: {} },
            '/api/manageGame/readGameAssets/{readDirPath}': { get: {} },
          },
        }));
        return;
      }
      if (pathname === '/api/manageGame/readGameAssets/online-game/game/scene') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          readDirPath: 'online-game/game/scene',
          dirPath: path.join(terreGames, 'online-game', 'game', 'scene'),
          dirInfo: [],
        }));
        return;
      }
      res.writeHead(404).end();
    });
    terreServer.listen(0, '127.0.0.1');
    await once(terreServer, 'listening');
    const port = (terreServer.address() as { port: number }).port;
    const terreUrl = `http://127.0.0.1:${port}`;

    const online = await call('first_build_handoff', {
      runId: build.runId,
      snapshotId: build.snapshotId,
      terreGamesRoot: terreGames,
      gameDir: 'online-game',
      terreUrl,
      projectName: 'Online Game',
      statement: '批准复制到 Terre 并在线核对。',
    });
    expect(online.isError, JSON.stringify(online.data)).toBe(false);
    expect(online.data.configSnippet).toMatchObject({
      configModified: false,
      project: { id: 'online-game', name: 'Online Game', terreUrl, terreGameDir: 'online-game' },
    });
    expect(online.data.terre).toMatchObject({
      checked: true,
      status: 'available',
      inspection: { reachable: true, mappingVerified: true, mappingStatus: 'verified' },
    });

    // Shut down Terre and hand off again to verify offline Terre never fails or rolls back the copy.
    terreServer.closeAllConnections();
    await new Promise<void>(resolve => terreServer!.close(() => resolve()));
    terreServer = undefined;

    const offline = await call('first_build_handoff', {
      runId: build.runId,
      snapshotId: build.snapshotId,
      terreGamesRoot: terreGames,
      gameDir: 'offline-game',
      terreUrl,
      statement: '批准在 Terre 离线时仍复制游戏。',
    });
    expect(offline.isError, JSON.stringify(offline.data)).toBe(false);
    expect(offline.data.terre).toMatchObject({ checked: true, status: 'unavailable' });
    expect(await readFile(path.join(terreGames, 'offline-game', 'game/scene/start.txt'), 'utf8')).toBe(build.sceneText);
  });

  it('enforces delivered state, matching snapshotId, and untampered snapshot', async () => {
    const beginReply = await call('first_build_begin', {
      storyRevision,
      scenes: ['start.txt'],
      assets: [],
      configKeys: [],
      statement: '授权。',
    });
    const runId = beginReply.data.runId as string;
    const early = await call('first_build_handoff', {
      runId,
      snapshotId: '00000000-0000-4000-8000-000000000001',
      terreGamesRoot: terreGames,
      gameDir: 'too-early',
      statement: '尝试提前交接。',
    });
    expect(early.data.error.code).toBe('FIRST_BUILD_NOT_DELIVERED');

    const build = await createDeliveredBuild();
    const wrongSnap = await call('first_build_handoff', {
      runId: build.runId,
      snapshotId: '00000000-0000-4000-8000-000000000002',
      terreGamesRoot: terreGames,
      gameDir: 'wrong-snap',
      statement: '错误快照。',
    });
    expect(wrongSnap.data.error.code).toBe('FIRST_BUILD_PREVIEW_REQUIRED');

    await writeFile(path.join(build.snapshotPath, 'game/scene/start.txt'), '旁白:被篡改;\n');
    const tampered = await call('first_build_handoff', {
      runId: build.runId,
      snapshotId: build.snapshotId,
      terreGamesRoot: terreGames,
      gameDir: 'tampered',
      statement: '被篡改快照。',
    });
    expect(tampered.data.error.code).toBe('FIRST_BUILD_PREVIEW_REQUIRED');
    await expect(access(path.join(terreGames, 'tampered'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects unconfigured roots, overlapping roots, symlinks, invalid gameDirs, and target collisions without overwriting', async () => {
    const build = await createDeliveredBuild();

    const otherRoot = path.join(temporary, 'other-games');
    await mkdir(otherRoot);
    const unconfigured = await call('first_build_handoff', {
      runId: build.runId,
      snapshotId: build.snapshotId,
      terreGamesRoot: otherRoot,
      gameDir: 'unconfigured',
      statement: '未登记根目录。',
    });
    expect(unconfigured.data.error.code).toBe('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED');

    for (const badName of ['../escape', 'nested/dir', '.hidden', 'bad -name', 'bad*name']) {
      const bad = await call('first_build_handoff', {
        runId: build.runId,
        snapshotId: build.snapshotId,
        terreGamesRoot: terreGames,
        gameDir: badName,
        statement: '非法目录名。',
      });
      expect(bad.isError, badName).toBe(true);
    }

    // Existing dir + case-insensitive collision
    const existingTarget = path.join(terreGames, 'DemoGame');
    await mkdir(existingTarget);
    await writeFile(path.join(existingTarget, 'keep.txt'), 'preserve-me');
    const collision = await call('first_build_handoff', {
      runId: build.runId,
      snapshotId: build.snapshotId,
      terreGamesRoot: terreGames,
      gameDir: 'demogame',
      statement: '大小写冲突测试。',
    });
    expect(collision.data.error.code).toBe('TARGET_EXISTS');
    expect(await readFile(path.join(existingTarget, 'keep.txt'), 'utf8')).toBe('preserve-me');

    // Existing file collision
    const fileTarget = path.join(terreGames, 'file-target');
    await writeFile(fileTarget, 'not-a-dir');
    const fileCollision = await call('first_build_handoff', {
      runId: build.runId,
      snapshotId: build.snapshotId,
      terreGamesRoot: terreGames,
      gameDir: 'file-target',
      statement: '文件冲突测试。',
    });
    expect(fileCollision.data.error.code).toBe('TARGET_EXISTS');
    expect(await readFile(fileTarget, 'utf8')).toBe('not-a-dir');

    // Symlink root rejection (when OS permits)
    const linkRoot = path.join(temporary, 'link-games');
    if (await trySymlink(terreGames, linkRoot, 'dir')) {
      const linked = await call('first_build_handoff', {
        runId: build.runId,
        snapshotId: build.snapshotId,
        terreGamesRoot: linkRoot,
        gameDir: 'via-link',
        statement: '符号链接根目录。',
      });
      expect(linked.data.error.code).toBe('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED');
    }

    // Broken symlink collision (when OS permits)
    const brokenLink = path.join(terreGames, 'broken-link');
    if (await trySymlink(path.join(temporary, 'does-not-exist'), brokenLink, 'file')) {
      const brokenCollision = await call('first_build_handoff', {
        runId: build.runId,
        snapshotId: build.snapshotId,
        terreGamesRoot: terreGames,
        gameDir: 'broken-link',
        statement: '断链冲突。',
      });
      expect(brokenCollision.data.error.code).toBe('TARGET_EXISTS');
      expect((await lstat(brokenLink)).isSymbolicLink()).toBe(true);
    }

    // Explicit colliding projectId is rejected BEFORE copying anything to disk.
    const dupIdHandoff = await call('first_build_handoff', {
      runId: build.runId,
      snapshotId: build.snapshotId,
      terreGamesRoot: terreGames,
      gameDir: 'dup-id-target',
      projectId: 'existing',
      statement: '不应允许使用已登记的 projectId。',
    });
    expect(dupIdHandoff.data.error.code).toBe('TARGET_CONFLICT');
    await expect(access(path.join(terreGames, 'dup-id-target'))).rejects.toMatchObject({ code: 'ENOENT' });

    // Overlap with existing project root rejected at handoff
    await client!.close();
    client = await connect({ firstBuild: { root: sandbox, templateRoot: template, terreGamesRoots: [existing] } });
    const overlapBuild = await createDeliveredBuild();
    const overlapHandoff = await call('first_build_handoff', {
      runId: overlapBuild.runId,
      snapshotId: overlapBuild.snapshotId,
      terreGamesRoot: existing,
      gameDir: 'inside-existing',
      statement: '不应允许交接到现有工程目录内。',
    });
    expect(overlapHandoff.data.error.code).toBe('FIRST_BUILD_ROOT_OVERLAP');
  });

  it('rejects metadata files in assertCleanSnapshot, validates gameDir/snippet, and rolls back cleanly on mid-copy failure', async () => {
    expect(validateGameDir('my_game-1')).toBe('my_game-1');
    expect(validateGameDir('新游戏')).toBe('新游戏');
    expect(() => validateGameDir('bad -dir')).toThrow();
    const offlineSnippet = buildConfigSnippet({ runId: '12345678-aaaa-4bbb-8ccc-1234567890ab', targetPath: '/tmp/x', gameDir: 'game' });
    expect(offlineSnippet.configModified).toBe(false);
    expect(offlineSnippet.project.terreUrl).toBeUndefined();
    expect(offlineSnippet.project.terreGameDir).toBeUndefined();

    // projectId collision rejection & auto-ID disambiguation
    expect(() => buildConfigSnippet({
      runId: '12345678-aaaa-4bbb-8ccc-1234567890ab',
      targetPath: '/tmp/x',
      gameDir: 'new-dir',
      projectId: 'existing',
      existingProjectIds: ['existing'],
    })).toThrowError(expect.objectContaining({ code: 'TARGET_CONFLICT' }));
    expect(buildConfigSnippet({
      runId: '12345678-aaaa-4bbb-8ccc-1234567890ab',
      targetPath: '/tmp/x',
      gameDir: 'existing',
      existingProjectIds: ['existing'],
    }).project.id).toBe('first-build-12345678');
    expect(buildConfigSnippet({
      runId: '12345678-aaaa-4bbb-8ccc-1234567890ab',
      targetPath: '/tmp/x',
      gameDir: 'existing',
      existingProjectIds: ['existing', 'first-build-12345678'],
    }).project.id).toBe('first-build-12345678-2');

    // Windows extended-length \\?\ and \\?\UNC\ prefix normalization in within()
    expect(within('\\\\?\\C:\\Games', 'C:\\games\\sub\\file.txt', 'win32')).toBe(true);
    expect(within('C:\\Games', '\\\\?\\c:\\games\\sub', 'win32')).toBe(true);
    expect(within('\\\\?\\C:\\Games', '\\\\?\\C:\\GamesOther\\sub', 'win32')).toBe(false);
    expect(within('\\\\?\\UNC\\server\\share\\games', '\\\\server\\share\\games\\demo', 'win32')).toBe(true);

    const badMetaNames = [
      'authorization.json',
      'abc.pending.json',
      'abc.result.json',
      'handoff-123.json',
      '.wgmcp-stage.tmp',
      'state/journal.json',
    ];
    for (const metaName of badMetaNames) {
      const dirty = new Map([['', { identity: 'r', revision: null }], [metaName, { identity: 'f', revision: digest('x') }]]);
      expect(() => assertCleanSnapshot(dirty), metaName).toThrowError(expect.objectContaining({ code: 'FIRST_BUILD_METADATA_DETECTED' }));
    }

    const snap = path.join(temporary, 'unit-snap');
    await mkdir(path.join(snap, 'game/scene'), { recursive: true });
    await writeFile(path.join(snap, 'index.html'), '<html></html>');
    await writeFile(path.join(snap, 'game/scene/start.txt'), '旁白:rollback;\n');
    const snapTree = await captureTree(snap);

    // Mid-copy failure rolls back staging dir completely.
    let copied = 0;
    await expect(copySnapshotToTarget({
      snapshotPath: snap,
      snapshotTree: snapTree,
      terreGamesRoot: terreGames,
      gameDir: 'mid-copy-fail',
      handoffId: '11111111-1111-4111-8111-111111111111',
      copyHook: stage => {
        if (stage === 'before-copy-file') {
          copied += 1;
          if (copied === 2) throw new Error('simulated disk error');
        }
      },
    })).rejects.toThrow();
    await expect(access(path.join(terreGames, 'mid-copy-fail'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await readdir(terreGames)).filter(name => name.startsWith('.wgmcp-handoff-'))).toEqual([]);

    // Target created right before publish -> TARGET_EXISTS, never delete pre-existing target, staging cleaned up.
    await expect(copySnapshotToTarget({
      snapshotPath: snap,
      snapshotTree: snapTree,
      terreGamesRoot: terreGames,
      gameDir: 'race-target',
      handoffId: '22222222-2222-4222-8222-222222222222',
      copyHook: async stage => {
        if (stage === 'before-publish') {
          await mkdir(path.join(terreGames, 'race-target'));
          await writeFile(path.join(terreGames, 'race-target', 'owner.txt'), 'keep');
        }
      },
    })).rejects.toMatchObject({ code: 'TARGET_EXISTS' });
    expect(await readFile(path.join(terreGames, 'race-target', 'owner.txt'), 'utf8')).toBe('keep');
    expect((await readdir(terreGames)).filter(name => name.startsWith('.wgmcp-handoff-'))).toEqual([]);
  });

  it('hands off a delivered Live2D first-build snapshot cleanly', async () => {
    const build = await createDeliveredBuild({ live2d: true });
    const reply = await call('first_build_handoff', {
      runId: build.runId,
      snapshotId: build.snapshotId,
      terreGamesRoot: terreGames,
      gameDir: 'live2d-handoff-game',
      statement: '批准交接包含 Live2D 模型的首版。',
    });
    expect(reply.isError, JSON.stringify(reply.data)).toBe(false);
    const targetDir = path.join(terreGames, 'live2d-handoff-game');
    expect(await readFile(path.join(targetDir, 'game/figure/hero/hero.moc3'))).toEqual(Buffer.from('MOC3DATA'));
    expect(JSON.parse(await readFile(path.join(targetDir, 'game/figure/hero/hero.model3.json'), 'utf8'))).toMatchObject({
      Version: 3,
    });
    expect(await readFile(path.join(existing, 'game/scene/start.txt'), 'utf8')).toBe(originalScene);
  });
});
