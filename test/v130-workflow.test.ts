import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const PROJECT_ID = 'demo';
const SOURCE_ID = 'src';

function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const response = await client.callTool({ name, arguments: args });
  const content = response.content as Array<{ type: string; text?: string }>;
  const rawText = content[0]?.text ?? '';
  let data: any;
  try {
    data = JSON.parse(rawText);
  } catch {
    data = rawText;
  }
  return { response, rawText, data };
}

async function exists(target: string): Promise<boolean> {
  try {
    await readFile(target);
    return true;
  } catch {
    return false;
  }
}

let tempDir: string;
let projectRoot: string;
let sourceRoot: string;
let stateRoot: string;
let configPath: string;
let terreServer: Server;
let client: Client;
let stderr = '';

beforeAll(async () => {
  tempDir = await realpath(await mkdtemp(path.join(tmpdir(), 'webgal-mcp-v130-')));
  projectRoot = path.join(tempDir, 'project');
  sourceRoot = path.join(tempDir, 'sources');
  stateRoot = path.join(tempDir, 'state');
  configPath = path.join(tempDir, 'config.json');

  await mkdir(path.join(projectRoot, 'game', 'scene'), { recursive: true });
  await mkdir(path.join(projectRoot, 'game', 'background'), { recursive: true });
  await mkdir(path.join(projectRoot, 'game', 'figure'), { recursive: true });
  await mkdir(path.join(projectRoot, 'game', 'bgm'), { recursive: true });
  await mkdir(path.join(projectRoot, 'game', 'vocal'), { recursive: true });
  await mkdir(path.join(projectRoot, 'game', 'video'), { recursive: true });
  await mkdir(sourceRoot, { recursive: true });

  await writeFile(
    path.join(projectRoot, 'game', 'config.txt'),
    'Game_name:v130 test;\nGame_key:v130-test;\n',
    'utf8',
  );
  await writeFile(
    path.join(projectRoot, 'game', 'scene', 'start.txt'),
    'changeBg:used.png;\n林:你好。;\n',
    'utf8',
  );
  await writeFile(path.join(projectRoot, 'game', 'background', 'used.png'), Buffer.from('bg-used-v1'));

  terreServer = createServer((req, res) => {
    if (req.url === '/api/test') {
      res.end('WebGAL Terre Application API Test OK');
      return;
    }
    if (req.url === '/api-json') {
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
    if (req.url === '/api/manageGame/readGameAssets/demo/game/scene') {
      res.end(JSON.stringify({
        readDirPath: 'demo/game/scene',
        dirPath: path.join(projectRoot, 'game', 'scene'),
        dirInfo: [],
      }));
      return;
    }
    res.writeHead(404).end();
  });
  terreServer.listen(0, '127.0.0.1');
  await once(terreServer, 'listening');
  const address = terreServer.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind mock Terre server.');
  }

  await writeFile(configPath, JSON.stringify({
    version: 1,
    projects: [{
      id: PROJECT_ID,
      root: projectRoot,
      terreUrl: `http://127.0.0.1:${address.port}`,
      terreGameDir: 'demo',
    }],
    sources: [{ id: SOURCE_ID, root: sourceRoot }],
  }), 'utf8');

  client = new Client({ name: 'v130-workflow-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, '--config', configPath, '--state-root', stateRoot],
    stderr: 'pipe',
  });
  transport.stderr?.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  await client.connect(transport);
});

afterAll(async () => {
  await client?.close();
  if (terreServer?.listening) {
    terreServer.closeAllConnections();
    await new Promise<void>((resolve) => terreServer.close(() => resolve()));
  }
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe('v1.3.0 end-to-end stdio workflow', () => {
  it('1. import_asset -> replace_asset (conflict, noop, valid) -> recovery_restore exact original bytes', async () => {
    const v1Bytes = Buffer.from('PNG_V1_ORIGINAL_CONTENT');
    const v2Bytes = Buffer.from('PNG_V2_REPLACED_CONTENT_DIFF');
    const v1Hash = sha256(v1Bytes);
    const v2Hash = sha256(v2Bytes);
    const v1Src = 'replace-v1.png';
    const v2Src = 'replace-v2.png';
    await writeFile(path.join(sourceRoot, v1Src), v1Bytes);
    await writeFile(path.join(sourceRoot, v2Src), v2Bytes);

    const targetRel = 'replaced.png';
    const targetFull = `game/background/${targetRel}`;

    // Import v1
    const s1 = await call(client, 'write_session_begin', {
      projectId: PROJECT_ID,
      paths: [targetFull],
      decision: 'saved-and-editors-closed',
      statement: 'Saved and closed all editor pages for import.',
    });
    expect(s1.response.isError).not.toBe(true);
    const session1 = s1.data.sessionId as string;

    const importPlan = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      sessionId: session1,
      operations: [{
        type: 'import_asset',
        kind: 'background',
        path: targetRel,
        sourceId: SOURCE_ID,
        sourcePath: v1Src,
        expectedSourceRevision: v1Hash,
      }],
    });
    expect(importPlan.response.isError).not.toBe(true);
    expect(importPlan.data.committable).toBe(true);

    const importApply = await call(client, 'change_apply', {
      sessionId: session1,
      planId: importPlan.data.planId,
      idempotencyKey: 'v130-import-replace-1',
    });
    expect(importApply.response.isError).not.toBe(true);
    expect(importApply.data.status).toBe('complete');

    // Wrong target SHA rejected
    const badTarget = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      sessionId: session1,
      operations: [{
        type: 'replace_asset',
        kind: 'background',
        path: targetRel,
        expectedTargetRevision: '0'.repeat(64),
        sourceId: SOURCE_ID,
        sourcePath: v2Src,
        expectedSourceRevision: v2Hash,
      }],
    });
    expect(badTarget.response.isError).toBe(true);
    expect(badTarget.data.error.code).toBe('REVISION_CONFLICT');

    // Identical content returns NOOP_IDENTICAL_CONTENT with committable: false
    const noopPlan = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      sessionId: session1,
      operations: [{
        type: 'replace_asset',
        kind: 'background',
        path: targetRel,
        expectedTargetRevision: v1Hash,
        sourceId: SOURCE_ID,
        sourcePath: v1Src,
        expectedSourceRevision: v1Hash,
      }],
    });
    expect(noopPlan.response.isError).not.toBe(true);
    expect(noopPlan.data.committable).toBe(false);
    expect(noopPlan.data.planId).toBeNull();
    expect(noopPlan.data.noOp).toBe(true);
    expect(noopPlan.data.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'NOOP_IDENTICAL_CONTENT', severity: 'info' })]),
    );

    // Valid replace
    const replacePlan = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      sessionId: session1,
      operations: [{
        type: 'replace_asset',
        kind: 'background',
        path: targetRel,
        expectedTargetRevision: v1Hash,
        sourceId: SOURCE_ID,
        sourcePath: v2Src,
        expectedSourceRevision: v2Hash,
      }],
    });
    expect(replacePlan.response.isError).not.toBe(true);
    expect(replacePlan.data.committable).toBe(true);

    const replaceApply = await call(client, 'change_apply', {
      sessionId: session1,
      planId: replacePlan.data.planId,
      idempotencyKey: 'v130-replace-2',
    });
    expect(replaceApply.response.isError).not.toBe(true);
    expect(replaceApply.data.status).toBe('complete');
    expect(replaceApply.data.operations[0]).toMatchObject({
      path: targetFull,
      beforeRevision: v1Hash,
      afterRevision: v2Hash,
      backupId: `${replaceApply.data.batchId}:0`,
    });
    expect(sha256(await readFile(path.join(projectRoot, targetFull)))).toBe(v2Hash);

    await call(client, 'write_session_end', { sessionId: session1 });

    // Restore original v1 bytes via recovery_restore
    const sRestore = await call(client, 'write_session_begin', {
      projectId: PROJECT_ID,
      paths: [targetFull],
      decision: 'saved-and-editors-closed',
      statement: 'Saved and closed editors to restore replaced.png.',
    });
    const sessionRestore = sRestore.data.sessionId as string;

    const restored = await call(client, 'recovery_restore', {
      projectId: PROJECT_ID,
      sessionId: sessionRestore,
      batchId: replaceApply.data.batchId,
      selected: [{ path: targetFull, expectedRevision: v2Hash }],
      idempotencyKey: 'v130-restore-replace-1',
    });
    expect(restored.response.isError).not.toBe(true);
    expect(restored.data.status).toBe('complete');
    expect(sha256(await readFile(path.join(projectRoot, targetFull)))).toBe(v1Hash);

    await call(client, 'write_session_end', { sessionId: sessionRestore });
  });

  it('2. asset_unused + delete_asset blocks referenced, allows unref+delete in same batch, and restores deleted bytes', async () => {
    const orphanOgg = Buffer.from('OGG_ORPHAN_AUDIO_DATA');
    const orphanPng = Buffer.from('PNG_ORPHAN_IMAGE_DATA');
    const refPng = Buffer.from('PNG_REF_TO_REMOVE');
    const orphanOggPath = path.join(projectRoot, 'game', 'vocal', 'orphan.ogg');
    const orphanPngPath = path.join(projectRoot, 'game', 'background', 'orphan.png');
    const refPngPath = path.join(projectRoot, 'game', 'background', 'temp_ref.png');
    const scenePath = path.join(projectRoot, 'game', 'scene', 'del_case.txt');

    await writeFile(orphanOggPath, orphanOgg);
    await writeFile(orphanPngPath, orphanPng);
    await writeFile(refPngPath, refPng);
    const originalScene = 'changeBg:temp_ref.png;\n林:临时引用。;\n';
    await writeFile(scenePath, originalScene, 'utf8');

    const unused = await call(client, 'asset_unused', { projectId: PROJECT_ID });
    expect(unused.response.isError).not.toBe(true);
    const unusedPaths = (unused.data.unused as Array<{ path: string }>).map((item) => item.path);
    expect(unusedPaths).toContain('game/vocal/orphan.ogg');
    expect(unusedPaths).toContain('game/background/orphan.png');
    expect(unusedPaths).not.toContain('game/background/temp_ref.png');
    expect(unusedPaths).not.toContain('game/background/used.png');

    // Reject deleting referenced asset
    const blockedPlan = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      operations: [{
        type: 'delete_asset',
        kind: 'background',
        path: 'temp_ref.png',
        expectedRevision: sha256(refPng),
      }],
    });
    expect(blockedPlan.response.isError).not.toBe(true);
    expect(blockedPlan.data.committable).toBe(false);
    expect(blockedPlan.data.planId).toBeNull();
    expect(blockedPlan.data.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'ASSET_STILL_REFERENCED', severity: 'error' })]),
    );

    // Same-batch edit removes reference + deletes both temp_ref.png and orphan.ogg
    const delSession = await call(client, 'write_session_begin', {
      projectId: PROJECT_ID,
      paths: ['game/scene/del_case.txt', 'game/background/temp_ref.png', 'game/vocal/orphan.ogg'],
      decision: 'saved-and-editors-closed',
      statement: 'Saved and closed editors for delete batch.',
    });
    const sessionId = delSession.data.sessionId as string;

    const sameBatchPlan = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      sessionId,
      operations: [
        {
          type: 'edit_scene',
          path: 'del_case.txt',
          expectedRevision: sha256(originalScene),
          replaceEdits: [{ target: 'changeBg:temp_ref.png;\n', replacement: '' }],
        },
        {
          type: 'delete_asset',
          kind: 'background',
          path: 'temp_ref.png',
          expectedRevision: sha256(refPng),
        },
        {
          type: 'delete_asset',
          kind: 'vocal',
          path: 'orphan.ogg',
          expectedRevision: sha256(orphanOgg),
        },
      ],
    });
    expect(sameBatchPlan.response.isError).not.toBe(true);
    expect(sameBatchPlan.data.committable).toBe(true);

    const delApplied = await call(client, 'change_apply', {
      sessionId,
      planId: sameBatchPlan.data.planId,
      idempotencyKey: 'v130-delete-batch-1',
    });
    expect(delApplied.response.isError).not.toBe(true);
    expect(delApplied.data.status).toBe('complete');
    expect(await exists(refPngPath)).toBe(false);
    expect(await exists(orphanOggPath)).toBe(false);

    await call(client, 'write_session_end', { sessionId });

    // Restore deleted orphan.ogg with expectedRevision: null
    const restoreSession1 = await call(client, 'write_session_begin', {
      projectId: PROJECT_ID,
      paths: ['game/vocal/orphan.ogg'],
      decision: 'saved-and-editors-closed',
      statement: 'Saved and closed editors to restore deleted orphan.ogg.',
    });
    const restoredOgg = await call(client, 'recovery_restore', {
      projectId: PROJECT_ID,
      sessionId: restoreSession1.data.sessionId,
      batchId: delApplied.data.batchId,
      selected: [{ path: 'game/vocal/orphan.ogg', expectedRevision: null }],
      idempotencyKey: 'v130-restore-deleted-ogg',
    });
    expect(restoredOgg.response.isError).not.toBe(true);
    expect(restoredOgg.data.status).toBe('complete');
    expect(await readFile(orphanOggPath)).toEqual(orphanOgg);
    await call(client, 'write_session_end', { sessionId: restoreSession1.data.sessionId });

    // Refuse to restore temp_ref.png when a new file already exists at that path
    const newcomer = Buffer.from('NEW_FILE_AT_OLD_PATH');
    await writeFile(refPngPath, newcomer);
    const restoreSession2 = await call(client, 'write_session_begin', {
      projectId: PROJECT_ID,
      paths: ['game/background/temp_ref.png'],
      decision: 'saved-and-editors-closed',
      statement: 'Saved and closed editors to test conflict on restore.',
    });
    const blockedRestore = await call(client, 'recovery_restore', {
      projectId: PROJECT_ID,
      sessionId: restoreSession2.data.sessionId,
      batchId: delApplied.data.batchId,
      selected: [{ path: 'game/background/temp_ref.png', expectedRevision: null }],
      idempotencyKey: 'v130-restore-deleted-conflict',
    });
    expect(blockedRestore.response.isError).toBe(true);
    expect(blockedRestore.data.error.code).toBe('RECOVERY_CONFLICT');
    expect(await readFile(refPngPath)).toEqual(newcomer);
    await call(client, 'write_session_end', { sessionId: restoreSession2.data.sessionId });

    // Cleanup fixture files created for this test so later project_scan stays clean
    await unlink(refPngPath);
    await unlink(orphanPngPath);
    await unlink(orphanOggPath);
    await unlink(scenePath);
  });

  it('3. pathPrefixes rejects scene/config, imports 150 .ogg files across 2 batches in ONE session with compact mode', async () => {
    // Reject non-asset prefixes
    const badScene = await call(client, 'write_session_begin', {
      projectId: PROJECT_ID,
      pathPrefixes: ['game/scene/*'],
      decision: 'saved-and-editors-closed',
      statement: 'Saved and closed editors.',
    });
    expect(badScene.response.isError).toBe(true);
    expect(badScene.data.error.code).toBe('PATH_INVALID');

    const badConfig = await call(client, 'write_session_begin', {
      projectId: PROJECT_ID,
      pathPrefixes: ['game/config.txt'],
      decision: 'saved-and-editors-closed',
      statement: 'Saved and closed editors.',
    });
    expect(badConfig.response.isError).toBe(true);
    expect(badConfig.data.error.code).toBe('PATH_INVALID');

    // Create 150 small .ogg source files
    await mkdir(path.join(sourceRoot, 'vocals'), { recursive: true });
    const allOps: Array<{
      type: 'import_asset';
      kind: 'vocal';
      path: string;
      sourceId: string;
      sourcePath: string;
      expectedSourceRevision: string;
    }> = [];
    for (let i = 0; i < 150; i += 1) {
      const name = `voice_${String(i).padStart(3, '0')}.ogg`;
      const bytes = Buffer.from(`OggS-fake-voice-${i}`);
      await writeFile(path.join(sourceRoot, 'vocals', name), bytes);
      allOps.push({
        type: 'import_asset',
        kind: 'vocal',
        path: name,
        sourceId: SOURCE_ID,
        sourcePath: `vocals/${name}`,
        expectedSourceRevision: sha256(bytes),
      });
    }

    const batch1 = allOps.slice(0, 100);
    const batch2 = allOps.slice(100, 150);

    // Compare compact vs full size on draft
    const fullDraft = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      operations: batch1,
      responseMode: 'full',
    });
    const compactDraft = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      operations: batch1,
      responseMode: 'compact',
    });
    expect(fullDraft.response.isError).not.toBe(true);
    expect(compactDraft.response.isError).not.toBe(true);
    expect(compactDraft.rawText.length).toBeLessThan(fullDraft.rawText.length);
    expect(compactDraft.data.responseMode).toBe('compact');
    expect(compactDraft.data.summary).toMatchObject({
      totalOps: 100,
      byType: { import_asset: 100 },
      diagnosticCounts: { error: 0, warning: 0, info: 0 },
    });
    expect(compactDraft.data.operations[0]).toMatchObject({
      type: 'import_asset',
      path: 'game/vocal/voice_000.ogg',
      afterRevision: batch1[0]!.expectedSourceRevision,
    });

    // One session with pathPrefixes: ['game/vocal/*'] for 2 sequential batches (100 + 50)
    const session = await call(client, 'write_session_begin', {
      projectId: PROJECT_ID,
      pathPrefixes: ['game/vocal/*'],
      decision: 'saved-and-editors-closed',
      statement: 'Saved and closed editors for bulk voice import.',
    });
    expect(session.response.isError).not.toBe(true);
    const sessionId = session.data.sessionId as string;

    const plan1 = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      sessionId,
      operations: batch1,
      responseMode: 'compact',
    });
    expect(plan1.response.isError).not.toBe(true);
    expect(plan1.data.committable).toBe(true);
    const apply1 = await call(client, 'change_apply', {
      sessionId,
      planId: plan1.data.planId,
      idempotencyKey: 'v130-vocal-batch-1',
    });
    expect(apply1.response.isError).not.toBe(true);
    expect(apply1.data.status).toBe('complete');

    const plan2 = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      sessionId,
      operations: batch2,
      responseMode: 'compact',
    });
    expect(plan2.response.isError).not.toBe(true);
    expect(plan2.data.committable).toBe(true);
    const apply2 = await call(client, 'change_apply', {
      sessionId,
      planId: plan2.data.planId,
      idempotencyKey: 'v130-vocal-batch-2',
    });
    expect(apply2.response.isError).not.toBe(true);
    expect(apply2.data.status).toBe('complete');

    const ended = await call(client, 'write_session_end', { sessionId });
    expect(ended.response.isError).not.toBe(true);
    expect(ended.data.batches).toHaveLength(2);
    expect(ended.data.batches.map((b: { batchId: string }) => b.batchId)).toEqual([
      apply1.data.batchId,
      apply2.data.batchId,
    ]);

    const scan = await call(client, 'project_scan', { projectId: PROJECT_ID });
    expect(scan.response.isError).not.toBe(true);
    expect(scan.data.complete).toBe(true);
    for (const s of scan.data.scenes as Array<{ issues: Array<{ category: string }> }>) {
      expect(s.issues.filter((i) => i.category === 'missing')).toHaveLength(0);
    }
  }, 60_000);

  it('4. edit_scene supports replaceEdits and lineEdits on CRLF + CJK + emoji while rejecting bad edits', async () => {
    const fileRel = 'crlf_edit.txt';
    const fileFull = path.join(projectRoot, 'game', 'scene', fileRel);
    const initial = 'changeBg:used.png;\r\n林:你好😀;\r\n林:重复;\r\n林:重复;\r\n要删除的行;\r\n结束;\r\n';
    await writeFile(fileFull, initial, 'utf8');
    const rev = sha256(initial);

    // EDIT_TARGET_NOT_FOUND -> committable: false + error diagnostic
    const notFound = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      operations: [{
        type: 'edit_scene',
        path: fileRel,
        expectedRevision: rev,
        replaceEdits: [{ target: '不存在的句子', replacement: '新句子' }],
      }],
    });
    expect(notFound.response.isError).not.toBe(true);
    expect(notFound.data.committable).toBe(false);
    expect(notFound.data.planId).toBeNull();
    expect(notFound.data.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'EDIT_TARGET_NOT_FOUND', severity: 'error' })]),
    );

    // EDIT_TARGET_AMBIGUOUS -> committable: false + error diagnostic
    const ambiguous = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      operations: [{
        type: 'edit_scene',
        path: fileRel,
        expectedRevision: rev,
        replaceEdits: [{ target: '林:重复;', replacement: '林:唯一;' }],
      }],
    });
    expect(ambiguous.response.isError).not.toBe(true);
    expect(ambiguous.data.committable).toBe(false);
    expect(ambiguous.data.planId).toBeNull();
    expect(ambiguous.data.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'EDIT_TARGET_AMBIGUOUS', severity: 'error' })]),
    );

    // EDIT_OVERLAP -> committable: false + error diagnostic
    const overlap = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      operations: [{
        type: 'edit_scene',
        path: fileRel,
        expectedRevision: rev,
        replaceEdits: [
          { target: '林:你好', replacement: 'A' },
          { target: '你好😀;', replacement: 'B' },
        ],
      }],
    });
    expect(overlap.response.isError).not.toBe(true);
    expect(overlap.data.committable).toBe(false);
    expect(overlap.data.planId).toBeNull();
    expect(overlap.data.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'EDIT_OVERLAP', severity: 'error' })]),
    );

    // Valid replaceEdits + subsequent lineEdits deletion (no blank lines left, CRLF preserved)
    const session = await call(client, 'write_session_begin', {
      projectId: PROJECT_ID,
      paths: [`game/scene/${fileRel}`],
      decision: 'saved-and-editors-closed',
      statement: 'Saved and closed editors for CRLF scene edits.',
    });
    const sessionId = session.data.sessionId as string;

    const rPlan = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      sessionId,
      operations: [{
        type: 'edit_scene',
        path: fileRel,
        expectedRevision: rev,
        replaceEdits: [{ target: '林:你好😀;', replacement: '林:再见🎉;' }],
      }],
    });
    expect(rPlan.response.isError).not.toBe(true);
    const rApply = await call(client, 'change_apply', {
      sessionId,
      planId: rPlan.data.planId,
      idempotencyKey: 'v130-crlf-replace-1',
    });
    expect(rApply.response.isError).not.toBe(true);
    const afterReplaceRev = rApply.data.operations[0].afterRevision as string;

    const lPlan = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      sessionId,
      operations: [{
        type: 'edit_scene',
        path: fileRel,
        expectedRevision: afterReplaceRev,
        lineEdits: [{ startLine: 5, endLine: 5, text: '' }],
      }],
    });
    expect(lPlan.response.isError).not.toBe(true);
    const lApply = await call(client, 'change_apply', {
      sessionId,
      planId: lPlan.data.planId,
      idempotencyKey: 'v130-crlf-line-delete-1',
    });
    expect(lApply.response.isError).not.toBe(true);
    await call(client, 'write_session_end', { sessionId });

    const finalText = await readFile(fileFull, 'utf8');
    expect(finalText).toBe('changeBg:used.png;\r\n林:再见🎉;\r\n林:重复;\r\n林:重复;\r\n结束;\r\n');
    expect(finalText).not.toContain('\r\n\r\n');
    expect(finalText.replaceAll('\r\n', '')).not.toContain('\n');

    const scan = await call(client, 'project_scan', { projectId: PROJECT_ID });
    expect(scan.response.isError).not.toBe(true);
    expect(scan.data.complete).toBe(true);
    for (const s of scan.data.scenes as Array<{ issues: Array<{ category: string }> }>) {
      expect(s.issues.filter((i) => i.category === 'missing')).toHaveLength(0);
    }
  }, 60_000);

  it('5. backward compatibility: mixed 33-op rejected, import_asset rejects existing, UTF-16 edits work', async () => {
    // Mixed 33-op batch (32 assets + 1 scene) rejected
    const mixedOps: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 32; i += 1) {
      mixedOps.push({
        type: 'import_asset',
        kind: 'vocal',
        path: `mixed_${i}.ogg`,
        sourceId: SOURCE_ID,
        sourcePath: `vocals/voice_${String(i).padStart(3, '0')}.ogg`,
        expectedSourceRevision: 'a'.repeat(64),
      });
    }
    mixedOps.push({
      type: 'create_scene',
      path: 'extra_mixed.txt',
      text: 'hi;\n',
    });
    const mixedRes = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      operations: mixedOps,
    });
    expect(mixedRes.response.isError).toBe(true);
    expect(mixedRes.data.error.code).toBe('LIMIT_EXCEEDED');

    // import_asset still rejects existing target
    const existingBytes = await readFile(path.join(projectRoot, 'game', 'background', 'used.png'));
    await writeFile(path.join(sourceRoot, 'dup-used.png'), existingBytes);
    const dupRes = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      operations: [{
        type: 'import_asset',
        kind: 'background',
        path: 'used.png',
        sourceId: SOURCE_ID,
        sourcePath: 'dup-used.png',
        expectedSourceRevision: sha256(existingBytes),
      }],
    });
    expect(dupRes.response.isError).toBe(true);
    expect(dupRes.data.error.code).toBe('TARGET_EXISTS');

    // UTF-16 edits still work
    const startRead = await call(client, 'scene_read', { projectId: PROJECT_ID, path: 'start.txt' });
    const startText = startRead.data.text as string;
    const offset = startText.indexOf('你好。');
    const session = await call(client, 'write_session_begin', {
      projectId: PROJECT_ID,
      paths: ['game/scene/start.txt'],
      decision: 'saved-and-editors-closed',
      statement: 'Saved and closed editors for UTF-16 edit.',
    });
    const utf16Plan = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      sessionId: session.data.sessionId,
      operations: [{
        type: 'edit_scene',
        path: 'start.txt',
        expectedRevision: startRead.data.revision,
        edits: [{ start: offset, end: offset + '你好。'.length, text: '你好，1.3.0。' }],
      }],
    });
    expect(utf16Plan.response.isError).not.toBe(true);
    const utf16Apply = await call(client, 'change_apply', {
      sessionId: session.data.sessionId,
      planId: utf16Plan.data.planId,
      idempotencyKey: 'v130-utf16-compat-1',
    });
    expect(utf16Apply.response.isError).not.toBe(true);
    expect(utf16Apply.data.status).toBe('complete');
    await call(client, 'write_session_end', { sessionId: session.data.sessionId });

    expect(await readFile(path.join(projectRoot, 'game', 'scene', 'start.txt'), 'utf8')).toContain('你好，1.3.0。');
    expect(stderr).toBe('');
  });

  it('6. blocks same-batch figure manifest replace + delete_asset and enforces session scope on NOOP paths', async () => {
    // Prepare figure manifest + orphan bg
    const heroDir = path.join(projectRoot, 'game', 'figure', 'hero');
    await mkdir(heroDir, { recursive: true });
    const manifestV1 = Buffer.from(JSON.stringify({ Version: 3, FileReferences: { Moc: 'a.moc3' } }));
    const manifestV2 = Buffer.from(JSON.stringify({ Version: 3, FileReferences: { Moc: 'b.moc3' } }));
    const extraOrphan = Buffer.from('extra-orphan-png');
    await writeFile(path.join(heroDir, 'hero.model3.json'), manifestV1);
    await writeFile(path.join(projectRoot, 'game', 'background', 'extra_orphan.png'), extraOrphan);
    await writeFile(path.join(sourceRoot, 'hero-v2.model3.json'), manifestV2);

    // Same-batch replace_asset on game/figure/hero/hero.model3.json + delete_asset -> ASSET_REFERENCE_CHECK_INCOMPLETE
    const blocked = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      operations: [
        {
          type: 'replace_asset',
          kind: 'figure',
          path: 'hero/hero.model3.json',
          expectedTargetRevision: sha256(manifestV1),
          sourceId: SOURCE_ID,
          sourcePath: 'hero-v2.model3.json',
          expectedSourceRevision: sha256(manifestV2),
        },
        {
          type: 'delete_asset',
          kind: 'background',
          path: 'extra_orphan.png',
          expectedRevision: sha256(extraOrphan),
        },
      ],
    });
    expect(blocked.response.isError).not.toBe(true);
    expect(blocked.data.committable).toBe(false);
    expect(blocked.data.planId).toBeNull();
    expect(blocked.data.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'ASSET_REFERENCE_CHECK_INCOMPLETE', severity: 'error' })]),
    );

    // Mixed batch: real authorized change + unauthorized NOOP_IDENTICAL_CONTENT path -> SCOPE_MISMATCH
    const allowedNew = Buffer.from('allowed-new-bg');
    const unauthBytes = await readFile(path.join(projectRoot, 'game', 'background', 'used.png'));
    await writeFile(path.join(sourceRoot, 'allowed-new.png'), allowedNew);
    await writeFile(path.join(sourceRoot, 'unauth-same.png'), unauthBytes);

    const scopedSession = await call(client, 'write_session_begin', {
      projectId: PROJECT_ID,
      paths: ['game/background/allowed_new.png'],
      decision: 'saved-and-editors-closed',
      statement: 'Saved and closed editors for scoped noop test.',
    });
    expect(scopedSession.response.isError).not.toBe(true);
    const scopeRes = await call(client, 'change_plan', {
      projectId: PROJECT_ID,
      sessionId: scopedSession.data.sessionId,
      operations: [
        {
          type: 'import_asset',
          kind: 'background',
          path: 'allowed_new.png',
          sourceId: SOURCE_ID,
          sourcePath: 'allowed-new.png',
          expectedSourceRevision: sha256(allowedNew),
        },
        {
          type: 'replace_asset',
          kind: 'background',
          path: 'used.png',
          expectedTargetRevision: sha256(unauthBytes),
          sourceId: SOURCE_ID,
          sourcePath: 'unauth-same.png',
          expectedSourceRevision: sha256(unauthBytes),
        },
      ],
    });
    expect(scopeRes.response.isError).toBe(true);
    expect(scopeRes.data.error.code).toBe('SCOPE_MISMATCH');
    await call(client, 'write_session_end', { sessionId: scopedSession.data.sessionId });

    // Cleanup fixture files
    await unlink(path.join(projectRoot, 'game', 'background', 'extra_orphan.png'));
    await rm(heroDir, { recursive: true, force: true });
    expect(stderr).toBe('');
  });
});
