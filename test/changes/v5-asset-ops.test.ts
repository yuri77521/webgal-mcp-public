import { createHash } from 'node:crypto';
import {
  access,
  link,
  mkdtemp,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeAssetSource } from '../../src/assets/source.js';
import { WriteCoordinator } from '../../src/changes/coordinator.js';
import { ProjectLocks } from '../../src/changes/locks.js';
import {
  deleteTarget,
  publishStreamedReplace,
  targetRevisionAndIdentity
} from '../../src/changes/targets.js';
import {
  ASSET_BATCH_LIMITS,
  LARGE_ASSET_LIMITS,
  WRITE_LIMITS,
  type Attestation,
  type CoordinatorChange
} from '../../src/changes/types.js';
import { AppError } from '../../src/errors.js';
import type { AppConfig } from '../../src/types.js';

const ownerId = 'owner-v5';
const projectId = 'proj-v5';
const sourceId = 'src-v5';
const attestation: Attestation = {
  source: 'user-message',
  statement: 'I saved and closed all editor pages for v5 asset operations.'
};

function hash(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function expectAppError(promise: Promise<unknown>, code: string): Promise<AppError> {
  try {
    await promise;
    throw new Error(`Expected AppError ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
}

async function noStagingFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.map((e) => e.name).filter((n) => n.startsWith('.wgmcp-') && n.endsWith('.tmp'));
}

describe('v5 asset write engine (replace, delete, streamed backup/restore, 128-op batch, pathPrefixes)', () => {
  let baseDir: string;
  let projectRoot: string;
  let sourceRoot: string;
  let stateRoot: string;
  let config: AppConfig;
  let coordinator: WriteCoordinator;

  beforeEach(async () => {
    baseDir = await realpath(await mkdtemp(path.join(tmpdir(), 'webgal-mcp-v5-')));
    projectRoot = path.join(baseDir, 'project');
    sourceRoot = path.join(baseDir, 'source');
    stateRoot = path.join(baseDir, 'state');

    await mkdir(path.join(projectRoot, 'game', 'scene'), { recursive: true });
    await mkdir(path.join(projectRoot, 'game', 'background'), { recursive: true });
    await mkdir(path.join(projectRoot, 'game', 'figure', 'hero'), { recursive: true });
    await mkdir(path.join(projectRoot, 'game', 'bgm'), { recursive: true });
    await mkdir(path.join(projectRoot, 'game', 'vocal'), { recursive: true });
    await mkdir(path.join(projectRoot, 'game', 'video'), { recursive: true });
    await writeFile(path.join(projectRoot, 'game', 'config.txt'), 'title=v5\n', 'utf8');
    await writeFile(path.join(projectRoot, 'game', 'scene', 'start.txt'), 'hello;\n', 'utf8');
    await mkdir(sourceRoot, { recursive: true });

    config = {
      version: 1,
      projects: [{ id: projectId, root: projectRoot, terreUrl: 'http://127.0.0.1:3001' }],
      sources: [{ id: sourceId, root: sourceRoot }],
    };
    coordinator = await WriteCoordinator.create(config, stateRoot, {
      locks: new ProjectLocks(),
      capabilityCheck: async () => true,
    });
  });

  afterEach(async () => {
    await rm(baseDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it('performs streamed and inline asset replace (>1 MiB and small) and restores exact original bytes', async () => {
    const largeOriginal = Buffer.alloc(WRITE_LIMITS.maxFileBytes + 256 * 1024, 0x11);
    const largeReplacement = Buffer.alloc(WRITE_LIMITS.maxFileBytes + 128 * 1024, 0x22);
    const smallOriginal = Buffer.from('small-original-audio');
    const smallReplacement = Buffer.from('small-replaced-audio');

    const largeTargetRel = 'game/video/intro.mp4';
    const smallTargetRel = 'game/vocal/line1.ogg';
    const largeTargetAbs = path.join(projectRoot, ...largeTargetRel.split('/'));
    const smallTargetAbs = path.join(projectRoot, ...smallTargetRel.split('/'));
    await writeFile(largeTargetAbs, largeOriginal);
    await writeFile(smallTargetAbs, smallOriginal);

    await writeFile(path.join(sourceRoot, 'new-intro.mp4'), largeReplacement);
    await writeFile(path.join(sourceRoot, 'new-line1.ogg'), smallReplacement);
    const largeDesc = await describeAssetSource(config, sourceId, 'new-intro.mp4');
    const smallDesc = await describeAssetSource(config, sourceId, 'new-line1.ogg');

    const session = coordinator.sessions.begin(ownerId, projectId, attestation, [largeTargetRel, smallTargetRel]);
    const plan = await coordinator.plan(ownerId, session.id, projectId, [
      {
        path: largeTargetRel,
        action: 'replace',
        expectedRevision: hash(largeOriginal),
        source: { sourceId, path: 'new-intro.mp4', ...largeDesc },
      },
      {
        path: smallTargetRel,
        action: 'replace',
        expectedRevision: hash(smallOriginal),
        source: { sourceId, path: 'new-line1.ogg', ...smallDesc },
      },
    ]);
    expect(plan.version).toBe(5);

    const applied = await coordinator.apply(ownerId, session.id, plan.id, 'v5-replace-1');
    expect(applied.status).toBe('complete');
    expect(applied.operations[0].backupBytes).toBe(largeOriginal.byteLength);
    expect(applied.operations[1].backupBytes).toBe(smallOriginal.byteLength);
    expect(await readFile(largeTargetAbs)).toEqual(largeReplacement);
    expect(await readFile(smallTargetAbs)).toEqual(smallReplacement);
    expect(await noStagingFiles(path.join(projectRoot, 'game', 'video'))).toEqual([]);
    expect(await noStagingFiles(path.join(projectRoot, 'game', 'vocal'))).toEqual([]);

    const report = await coordinator.inspect(projectId, applied.batchId);
    expect(report.operations.every((op) => op.diskState === 'planned' && op.backupVerified && op.canRestore)).toBe(true);

    // Restore both replaced files
    const restoreSession = coordinator.sessions.begin(ownerId, projectId, attestation, [largeTargetRel, smallTargetRel]);
    const restored = await coordinator.restore(
      ownerId,
      restoreSession.id,
      projectId,
      applied.batchId,
      [
        { path: largeTargetRel, expectedRevision: hash(largeReplacement) },
        { path: smallTargetRel, expectedRevision: hash(smallReplacement) },
      ],
      'v5-replace-restore-1',
    );
    expect(restored.status).toBe('complete');
    expect(await readFile(largeTargetAbs)).toEqual(largeOriginal);
    expect(await readFile(smallTargetAbs)).toEqual(smallOriginal);

    // Idempotent replay of restore
    const replayed = await coordinator.restore(
      ownerId,
      restoreSession.id,
      projectId,
      applied.batchId,
      [
        { path: largeTargetRel, expectedRevision: hash(largeReplacement) },
        { path: smallTargetRel, expectedRevision: hash(smallReplacement) },
      ],
      'v5-replace-restore-1',
    );
    expect(replayed.replayed).toBe(true);
    expect(replayed.batchId).toBe(restored.batchId);
  });

  it('replaces a >1 MiB asset using an inline replacement payload cleanly', async () => {
    const bigOriginal = Buffer.alloc(WRITE_LIMITS.maxFileBytes + 64 * 1024, 0x33);
    const smallNew = Buffer.from('tiny-replacement');
    const rel = 'game/background/hero.png';
    const abs = path.join(projectRoot, ...rel.split('/'));
    await writeFile(abs, bigOriginal);

    const session = coordinator.sessions.begin(ownerId, projectId, attestation, [rel]);
    const plan = await coordinator.plan(ownerId, session.id, projectId, [
      { path: rel, expectedRevision: hash(bigOriginal), bytes: smallNew },
    ]);
    expect(plan.version).toBe(5);
    const applied = await coordinator.apply(ownerId, session.id, plan.id, 'v5-inline-over-big');
    expect(applied.status).toBe('complete');
    expect(await readFile(abs)).toEqual(smallNew);

    const restoreSession = coordinator.sessions.begin(ownerId, projectId, attestation, [rel]);
    const restored = await coordinator.restore(
      ownerId,
      restoreSession.id,
      projectId,
      applied.batchId,
      [{ path: rel, expectedRevision: hash(smallNew) }],
      'v5-inline-over-big-restore',
    );
    expect(restored.status).toBe('complete');
    expect(await readFile(abs)).toEqual(bigOriginal);
  });

  it('deletes an asset, restores exact bytes when missing, and refuses to overwrite an external file', async () => {
    const original = Buffer.alloc(WRITE_LIMITS.maxFileBytes + 1024, 0x44);
    const rel = 'game/bgm/theme.ogg';
    const abs = path.join(projectRoot, ...rel.split('/'));
    await writeFile(abs, original);

    const session = coordinator.sessions.begin(ownerId, projectId, attestation, [rel]);
    const plan = await coordinator.plan(ownerId, session.id, projectId, [
      { path: rel, action: 'delete', expectedRevision: hash(original) },
    ]);
    expect(plan.version).toBe(5);
    expect(plan.operations[0].newRevision).toBeNull();

    const applied = await coordinator.apply(ownerId, session.id, plan.id, 'v5-delete-1');
    expect(applied.status).toBe('complete');
    expect(applied.operations[0].newRevision).toBeNull();
    expect(applied.operations[0].backupBytes).toBe(original.byteLength);
    expect(await exists(abs)).toBe(false);

    const reportMissing = await coordinator.inspect(projectId, applied.batchId);
    expect(reportMissing.operations[0]).toMatchObject({
      path: rel,
      action: 'delete',
      currentRevision: null,
      diskState: 'missing',
      backupVerified: true,
      canRestore: true,
    });

    // External file placed at deleted path -> restore MUST refuse and keep external file!
    const intruder = Buffer.from('external-file-must-survive');
    await writeFile(abs, intruder);
    const reportBlocked = await coordinator.inspect(projectId, applied.batchId);
    expect(reportBlocked.operations[0].diskState).toBe('changed');
    expect(reportBlocked.operations[0].canRestore).toBe(false);

    const blockedSession = coordinator.sessions.begin(ownerId, projectId, attestation, [rel]);
    await expectAppError(
      coordinator.restore(
        ownerId,
        blockedSession.id,
        projectId,
        applied.batchId,
        [{ path: rel, expectedRevision: null }],
        'v5-delete-restore-blocked',
      ),
      'RECOVERY_CONFLICT',
    );
    expect(await readFile(abs)).toEqual(intruder);

    // Also test TOCTOU create-only guarantee directly: if a file appears right after plan before apply,
    // publishStreamedAsset (link) fails with TARGET_EXISTS and NEVER overwrites!
    await rm(abs);
    const raceSession = coordinator.sessions.begin(ownerId, projectId, attestation, [rel]);
    const restorePlan = await coordinator.plan(
      ownerId,
      raceSession.id,
      projectId,
      [{
        path: rel,
        action: 'create',
        expectedRevision: null,
        backupSource: {
          batchId: applied.batchId,
          index: 0,
          bytes: original.byteLength,
          revision: hash(original),
        },
      }],
      applied.batchId,
    );
    await writeFile(abs, intruder);
    await expectAppError(
      coordinator.apply(ownerId, raceSession.id, restorePlan.id, 'v5-delete-toctou'),
      'TARGET_EXISTS',
    );
    expect(await readFile(abs)).toEqual(intruder);

    // Now remove intruder and restore cleanly
    await rm(abs);
    const cleanSession = coordinator.sessions.begin(ownerId, projectId, attestation, [rel]);
    const restored = await coordinator.restore(
      ownerId,
      cleanSession.id,
      projectId,
      applied.batchId,
      [{ path: rel, expectedRevision: null }],
      'v5-delete-restore-ok',
    );
    expect(restored.status).toBe('complete');
    expect(await readFile(abs)).toEqual(original);
  });

  it('supports 128-op pure-asset batch end-to-end (plan -> apply -> inspect -> restore) and rejects 33-op mixed batch', async () => {
    const count = ASSET_BATCH_LIMITS.maxFiles; // 128
    const originals = new Map<string, Buffer>();
    const changes: CoordinatorChange[] = [];
    const expectedAfter = new Map<string, Buffer>();

    for (let i = 0; i < count; i++) {
      const rel = `game/vocal/v${String(i).padStart(3, '0')}.ogg`;
      const abs = path.join(projectRoot, ...rel.split('/'));
      const orig = Buffer.from(`original-${i}`);
      const next = Buffer.from(`updated-${i}`);
      await writeFile(abs, orig);
      await writeFile(path.join(sourceRoot, `u${i}.ogg`), next);
      const desc = await describeAssetSource(config, sourceId, `u${i}.ogg`);
      originals.set(rel, orig);
      expectedAfter.set(rel, next);
      changes.push({
        path: rel,
        action: 'replace',
        expectedRevision: hash(orig),
        source: { sourceId, path: `u${i}.ogg`, ...desc },
      });
    }

    // Use pathPrefixes to authorize all 128 vocal files cleanly
    const session = coordinator.sessions.begin(ownerId, projectId, attestation, [], 300_000, ['game/vocal/*']);
    const plan = await coordinator.plan(ownerId, session.id, projectId, changes);
    expect(plan.version).toBe(5);
    expect(plan.operations).toHaveLength(128);

    // Verify JSON plan stays compact (< 100 KiB for 128 streamed ops!)
    const rawPlan = await readFile(path.join(stateRoot, 'plans', `${plan.id}.json`), 'utf8');
    expect(rawPlan.length).toBeLessThan(100 * 1024);

    const applied = await coordinator.apply(ownerId, session.id, plan.id, 'v5-batch-128');
    expect(applied.status).toBe('complete');
    expect(applied.operations).toHaveLength(128);
    for (const [rel, buf] of expectedAfter) {
      expect(await readFile(path.join(projectRoot, ...rel.split('/')))).toEqual(buf);
    }

    const report = await coordinator.inspect(projectId, applied.batchId);
    expect(report.operations).toHaveLength(128);
    expect(report.operations.every((op) => op.canRestore && op.backupVerified)).toBe(true);

    // Restore all 128 files in one batch
    const restoreSession = coordinator.sessions.begin(ownerId, projectId, attestation, [], 300_000, ['game/vocal/']);
    const restored = await coordinator.restore(
      ownerId,
      restoreSession.id,
      projectId,
      applied.batchId,
      [...expectedAfter.entries()].map(([p, b]) => ({ path: p, expectedRevision: hash(b) })),
      'v5-restore-128',
    );
    expect(restored.status).toBe('complete');
    for (const [rel, buf] of originals) {
      expect(await readFile(path.join(projectRoot, ...rel.split('/')))).toEqual(buf);
    }

    // Reject 33-op mixed batch (32 assets + 1 scene)
    const mixedChanges: CoordinatorChange[] = [];
    const mixedPaths: string[] = ['game/scene/extra.txt'];
    mixedChanges.push({ path: 'game/scene/extra.txt', expectedRevision: null, bytes: Buffer.from('s;\n') });
    for (let i = 0; i < 32; i++) {
      const rel = `game/vocal/m${i}.ogg`;
      mixedPaths.push(rel);
      mixedChanges.push({ path: rel, expectedRevision: null, bytes: Buffer.from(`m${i}`) });
    }
    const mixedSession = coordinator.sessions.begin(ownerId, projectId, attestation, ['game/scene/extra.txt'], 300_000, ['game/vocal/*']);
    await expectAppError(
      coordinator.plan(ownerId, mixedSession.id, projectId, mixedChanges),
      'INVALID_ARGUMENT',
    );
  // 128-file replace + 128-file restore executes 500+ fsync'd file ops on Windows NTFS CI VMs.
  }, 120_000);

  it('allows sequential multi-batch applies under pathPrefixes and enforces prefix boundaries strictly', async () => {
    await writeFile(path.join(projectRoot, 'game', 'vocal', 'a.ogg'), 'a1');
    await writeFile(path.join(projectRoot, 'game', 'vocal', 'b.ogg'), 'b1');
    await writeFile(path.join(projectRoot, 'game', 'figure', 'hero', 'idle.png'), 'hero1');

    const session = coordinator.sessions.begin(
      ownerId,
      projectId,
      attestation,
      [],
      300_000,
      ['game/vocal/*', 'game/figure/hero/'],
    );

    const plan1 = await coordinator.plan(ownerId, session.id, projectId, [
      { path: 'game/vocal/a.ogg', expectedRevision: hash('a1'), bytes: Buffer.from('a2') },
    ]);
    const res1 = await coordinator.apply(ownerId, session.id, plan1.id, 'seq-1');
    expect(res1.status).toBe('complete');

    const plan2 = await coordinator.plan(ownerId, session.id, projectId, [
      { path: 'game/vocal/b.ogg', expectedRevision: hash('b1'), bytes: Buffer.from('b2') },
      { path: 'game/figure/hero/idle.png', expectedRevision: hash('hero1'), bytes: Buffer.from('hero2') },
    ]);
    const res2 = await coordinator.apply(ownerId, session.id, plan2.id, 'seq-2');
    expect(res2.status).toBe('complete');

    // Prefix confusion at both session layer and coordinator layer:
    // 1) game/vocal2/a.ogg MUST be rejected by SessionManager even though it starts with "game/vocal"
    await expectAppError(
      Promise.resolve().then(() => coordinator.sessions.require(session.id, ownerId, projectId, ['game/vocal2/a.ogg'])),
      'SCOPE_MISMATCH',
    );
    // 2) game/figure/hero2/idle.png is a valid asset path, MUST be rejected by coordinator.plan
    await expectAppError(
      coordinator.plan(ownerId, session.id, projectId, [
        { path: 'game/figure/hero2/idle.png', expectedRevision: null, bytes: Buffer.from('nope') },
      ]),
      'SCOPE_MISMATCH',
    );
    // Scene and config MUST be rejected
    await expectAppError(
      coordinator.plan(ownerId, session.id, projectId, [
        { path: 'game/scene/other.txt', expectedRevision: null, bytes: Buffer.from('nope;\n') },
      ]),
      'SCOPE_MISMATCH',
    );
    await expectAppError(
      coordinator.plan(ownerId, session.id, projectId, [
        { path: 'game/config.txt', expectedRevision: hash('title=v5\n'), bytes: Buffer.from('title=hack\n') },
      ]),
      'SCOPE_MISMATCH',
    );

    // Invalid prefix declarations
    for (const bad of ['game/scene/*', 'game/config.txt', 'game/*', 'game/vocal/../scene/*', 'game/vocal/.secret/*', 'game/vocal']) {
      expect(() => coordinator.sessions.begin(ownerId, projectId, attestation, [], 300_000, [bad])).toThrow(AppError);
    }
  });

  it('rejects symlinks in publishStreamedReplace and deleteTarget', async () => {
    const outside = path.join(baseDir, 'outside.ogg');
    const outsideBytes = Buffer.from('outside-secret');
    await writeFile(outside, outsideBytes);

    const linkRel = 'game/vocal/link.ogg';
    const linkAbs = path.join(projectRoot, ...linkRel.split('/'));
    let symlinkCreated = false;
    try {
      await symlink(outside, linkAbs, 'file');
      symlinkCreated = true;
    } catch {
      // Unprivileged Windows environments may disallow file symlinks.
    }
    if (!symlinkCreated) {
      return;
    }

    await expectAppError(
      targetRevisionAndIdentity(projectRoot, linkRel),
      'PATH_INVALID',
    );
    await expectAppError(
      publishStreamedReplace(
        projectRoot,
        linkRel,
        hash(outsideBytes),
        { bytes: 3, revision: hash('new') },
        async (write) => { await write(Buffer.from('new')); },
        '22222222-2222-4222-8222-222222222222',
        0,
      ),
      'PATH_INVALID',
    );
    await expectAppError(
      deleteTarget(projectRoot, linkRel, hash(outsideBytes)),
      'PATH_INVALID',
    );
    expect(await readFile(outside)).toEqual(outsideBytes);
  });

  it('streams backups with verifyBackupStream and streamBackupToFile and rejects >100 MiB caps', async () => {
    const data = Buffer.alloc(2 * 1024 * 1024 + 137, 0x5a);
    const src = path.join(baseDir, 'backup-src.bin');
    const dst = path.join(baseDir, 'backup-dst.bin');
    await writeFile(src, data);
    const rev = hash(data);
    const batchId = '33333333-3333-4333-8333-333333333333';

    const written = await coordinator.store.writeBackupStream(batchId, 42, LARGE_ASSET_LIMITS.maxFileBytes, rev, src);
    expect(written.bytes).toBe(data.byteLength);
    expect(written.relative).toBe(`batches/${batchId}/backups/42.bin`);

    const okCheck = await coordinator.store.verifyBackupStream(written.relative, rev, LARGE_ASSET_LIMITS.maxFileBytes);
    expect(okCheck).toEqual({ ok: true, bytes: data.byteLength });

    const badCheck = await coordinator.store.verifyBackupStream(written.relative, '0'.repeat(64), LARGE_ASSET_LIMITS.maxFileBytes);
    expect(badCheck.ok).toBe(false);

    await coordinator.store.streamBackupToFile(written.relative, rev, data.byteLength, dst);
    expect(await readFile(dst)).toEqual(data);

    await expectAppError(
      coordinator.store.writeBackupStream(batchId, 43, data.byteLength - 1, rev, src),
      'FILE_TOO_LARGE',
    );
  });

  it('rejects scene and config delete in coordinator.plan and targets.assertWritePath', async () => {
    const sceneSession = coordinator.sessions.begin(ownerId, projectId, attestation, ['game/scene/start.txt', 'game/config.txt']);
    await expectAppError(
      coordinator.plan(ownerId, sceneSession.id, projectId, [
        { path: 'game/scene/start.txt', action: 'delete', expectedRevision: hash('hello;\n') },
      ]),
      'PATH_INVALID',
    );
    await expectAppError(
      coordinator.plan(ownerId, sceneSession.id, projectId, [
        { path: 'game/config.txt', action: 'delete', expectedRevision: hash('title=v5\n') },
      ]),
      'PATH_INVALID',
    );
  });

  it('rejects deleting or replacing a >1 MiB non-streamable figure JSON at plan()', async () => {
    const bigJson = Buffer.alloc(WRITE_LIMITS.maxFileBytes + 16, 0x20);
    bigJson[0] = 0x7b;
    bigJson[bigJson.length - 1] = 0x7d;
    const rel = 'game/figure/big.model3.json';
    const abs = path.join(projectRoot, ...rel.split('/'));
    await writeFile(abs, bigJson);
    const rev = hash(bigJson);

    const session = coordinator.sessions.begin(ownerId, projectId, attestation, [rel]);
    await expectAppError(
      coordinator.plan(ownerId, session.id, projectId, [
        { path: rel, action: 'delete', expectedRevision: rev },
      ]),
      'FILE_TOO_LARGE',
    );
    await expectAppError(
      coordinator.plan(ownerId, session.id, projectId, [
        { path: rel, expectedRevision: rev, bytes: Buffer.from('{}') },
      ]),
      'FILE_TOO_LARGE',
    );
  });

  it('rejects hardlinked targets on replace, delete, and writeBackupStream', async () => {
    const original = Buffer.from('hardlink-data');
    const rel = 'game/vocal/linked.ogg';
    const abs = path.join(projectRoot, ...rel.split('/'));
    const twin = path.join(baseDir, 'twin.ogg');
    await writeFile(twin, original);
    await link(twin, abs);
    const rev = hash(original);

    const session = coordinator.sessions.begin(ownerId, projectId, attestation, [rel]);
    await expectAppError(
      coordinator.plan(ownerId, session.id, projectId, [
        { path: rel, expectedRevision: rev, bytes: Buffer.from('new') },
      ]),
      'PATH_INVALID',
    );
    await expectAppError(
      coordinator.plan(ownerId, session.id, projectId, [
        { path: rel, action: 'delete', expectedRevision: rev },
      ]),
      'PATH_INVALID',
    );
    await expectAppError(
      publishStreamedReplace(
        projectRoot,
        rel,
        rev,
        { bytes: 3, revision: hash('new') },
        async (write) => { await write(Buffer.from('new')); },
        '44444444-4444-4444-8444-444444444444',
        0,
      ),
      'PATH_INVALID',
    );
    await expectAppError(
      deleteTarget(projectRoot, rel, rev),
      'PATH_INVALID',
    );
    await expectAppError(
      coordinator.store.writeBackupStream(
        '44444444-4444-4444-8444-444444444444',
        0,
        LARGE_ASSET_LIMITS.maxFileBytes,
        rev,
        abs,
      ),
      'PATH_INVALID',
    );
    expect(await readFile(twin)).toEqual(original);
  });

  it('rejects total backup bytes > 128 MiB upfront at plan()', async () => {
    const size = 65 * 1024 * 1024;
    const relA = 'game/video/big-a.mp4';
    const relB = 'game/video/big-b.mp4';
    const absA = path.join(projectRoot, ...relA.split('/'));
    const absB = path.join(projectRoot, ...relB.split('/'));

    for (const target of [absA, absB]) {
      const fh = await open(target, 'w');
      try {
        await fh.truncate(size);
      } finally {
        await fh.close();
      }
    }
    const revA = (await targetRevisionAndIdentity(projectRoot, relA, LARGE_ASSET_LIMITS.maxFileBytes))!.revision;
    const revB = (await targetRevisionAndIdentity(projectRoot, relB, LARGE_ASSET_LIMITS.maxFileBytes))!.revision;

    const session = coordinator.sessions.begin(ownerId, projectId, attestation, [relA, relB]);
    await expectAppError(
      coordinator.plan(ownerId, session.id, projectId, [
        { path: relA, action: 'delete', expectedRevision: revA },
        { path: relB, action: 'delete', expectedRevision: revB },
      ]),
      'LIMIT_EXCEEDED',
    );
  }, 30_000);

  it('fails readBatch/inspect with STATE_CORRUPT when a v5 delete journal omits action', async () => {
    const rel = 'game/vocal/tamper.ogg';
    const abs = path.join(projectRoot, ...rel.split('/'));
    const original = Buffer.from('tamper-me');
    await writeFile(abs, original);

    const session = coordinator.sessions.begin(ownerId, projectId, attestation, [rel]);
    const plan = await coordinator.plan(ownerId, session.id, projectId, [
      { path: rel, action: 'delete', expectedRevision: hash(original) },
    ]);
    const applied = await coordinator.apply(ownerId, session.id, plan.id, 'v5-tamper-delete');
    expect(applied.status).toBe('complete');

    const journalPath = path.join(stateRoot, 'batches', applied.batchId, 'journal.json');
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
      operations: Array<Record<string, unknown>>;
    };
    delete journal.operations[0].action;
    await writeFile(journalPath, JSON.stringify(journal), 'utf8');

    await expectAppError(
      coordinator.inspect(projectId, applied.batchId),
      'STATE_CORRUPT',
    );
  });
});
