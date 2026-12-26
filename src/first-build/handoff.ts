import { constants } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { resolveStateRootCandidate } from '../changes/store.js';
import { publishDirectoryNoReplace } from '../changes/targets.js';
import { AppError } from '../errors.js';
import { validateRelativePath } from '../filesystem.js';
import { inspectTerre, normalizeTerreUrl, type TerreInspection } from '../terre.js';
import type { AppConfig, FirstBuildConfig } from '../types.js';
import { assertIsolatedRoot } from './requirements.js';
import { captureTree, normalizeExtendedPath, sameContents, treeDifference, within, type Tree } from './tree.js';

const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const TERRE_UNSAFE_NAME_PATTERN = / -|[*#%&?@"<>|:]/;

export interface HandoffConfigSnippet {
  configModified: false;
  project: {
    id: string;
    name?: string;
    root: string;
    terreUrl?: string;
    terreGameDir?: string;
  };
}

export type HandoffTerreCheck =
  | { checked: false; status: 'skipped' }
  | {
    checked: true;
    status: 'available' | 'unavailable';
    inspection?: TerreInspection;
  };

export interface HandoffReceipt {
  handoffId: string;
  runId: string;
  snapshotId: string;
  terreGamesRoot: string;
  gameDir: string;
  targetPath: string;
  createdAt: number;
  configModified: false;
  verified: true;
  fileCount: number;
  statement: string;
  configSnippet: HandoffConfigSnippet;
  terre?: HandoffTerreCheck;
}

export interface CopySnapshotOptions {
  snapshotPath: string;
  snapshotTree: Tree;
  terreGamesRoot: string;
  gameDir: string;
  handoffId: string;
  copyHook?: (stage: 'before-copy-file' | 'before-publish', relative?: string) => void | Promise<void>;
}

function casefoldForPlatform(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function samePath(left: string, right: string): boolean {
  return casefoldForPlatform(path.resolve(normalizeExtendedPath(left)))
    === casefoldForPlatform(path.resolve(normalizeExtendedPath(right)));
}

function sameFileIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.birthtimeNs === right.birthtimeNs;
}

function isNodeError(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === code;
}

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function validateGameDir(gameDir: string): string {
  if (typeof gameDir !== 'string' || gameDir.length < 1 || gameDir.length > 255) {
    throw new AppError('PATH_INVALID', 'The target game directory name must be 1 to 255 characters.');
  }
  const validated = validateRelativePath(gameDir);
  if (validated !== gameDir || validated.includes('/') || validated.startsWith('.')) {
    throw new AppError('PATH_INVALID', 'The target game directory must be a single non-hidden directory name.');
  }
  if (TERRE_UNSAFE_NAME_PATTERN.test(validated)) {
    throw new AppError('TARGET_NAME_UNSUPPORTED', 'The target game directory name cannot be referenced safely by Terre. Choose another name.');
  }
  return validated;
}

export async function resolveAllowedTerreRoot(
  config: AppConfig,
  location: FirstBuildConfig,
  terreGamesRoot: string,
  stateRoot?: string,
): Promise<string> {
  if (!location.terreGamesRoots.length) {
    throw new AppError('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED', 'No Terre games roots are configured for handoff.');
  }
  if (typeof terreGamesRoot !== 'string' || terreGamesRoot.trim() === '' || !path.isAbsolute(terreGamesRoot)) {
    throw new AppError('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED', 'The Terre games root must be an absolute configured directory.');
  }

  await assertIsolatedRoot(config, location, stateRoot);

  let rootStat: BigIntStats;
  try {
    rootStat = await lstat(terreGamesRoot, { bigint: true });
  } catch {
    throw new AppError('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED', 'The Terre games root could not be inspected.');
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new AppError('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED', 'The Terre games root must be a real directory, not a symbolic link or junction.');
  }

  let canonical: string;
  try {
    canonical = await realpath(terreGamesRoot);
  } catch {
    throw new AppError('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED', 'The Terre games root could not be resolved.');
  }
  if (!samePath(canonical, path.resolve(terreGamesRoot))) {
    throw new AppError('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED', 'The Terre games root path must not traverse symbolic links or junctions.');
  }

  let matched = false;
  for (const allowed of location.terreGamesRoots) {
    try {
      const allowedStat = await lstat(allowed, { bigint: true });
      if (allowedStat.isSymbolicLink() || !allowedStat.isDirectory()) continue;
      const allowedCanonical = await realpath(allowed);
      if (samePath(canonical, allowedCanonical)) {
        matched = true;
        break;
      }
    } catch {
      continue;
    }
  }
  if (!matched) {
    throw new AppError('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED', 'The requested Terre games root is not in firstBuild.terreGamesRoots.');
  }

  const strictlyIsolatedRoots = [
    location.root,
    location.templateRoot,
    ...config.sources.map(source => source.root),
  ];
  if (stateRoot !== undefined) {
    const requested = path.resolve(stateRoot);
    strictlyIsolatedRoots.push(requested, await resolveStateRootCandidate(requested));
  }
  if (strictlyIsolatedRoots.some(other => within(canonical, other) || within(other, canonical))) {
    throw new AppError('FIRST_BUILD_ROOT_OVERLAP', 'The Terre games root overlaps a workspace, template, source, or state root.');
  }
  // A Terre games root legitimately contains existing registered projects,
  // but must never equal or reside inside any registered project root.
  if (config.projects.some(project => within(project.root, canonical))) {
    throw new AppError('FIRST_BUILD_ROOT_OVERLAP', 'The Terre games root overlaps an existing registered project.');
  }

  return canonical;
}

export function assertCleanSnapshot(tree: Tree): void {
  for (const name of tree.keys()) {
    if (name === '') continue;
    const segments = name.split('/');
    const lowerSegments = segments.map(segment => segment.toLowerCase());
    const base = lowerSegments[lowerSegments.length - 1];
    if (
      lowerSegments[0] === 'state'
      || lowerSegments.some(segment => segment.startsWith('.wgmcp-'))
      || base === 'authorization.json'
      || base.endsWith('.pending.json')
      || base.endsWith('.result.json')
      || /^handoff-.*\.json$/.test(base)
    ) {
      throw new AppError('FIRST_BUILD_METADATA_DETECTED', `Snapshot contains internal metadata path: ${name}.`);
    }
  }
}

async function assertTargetAbsent(terreGamesRoot: string, gameDir: string): Promise<void> {
  const targetPath = path.join(terreGamesRoot, gameDir);
  const folded = gameDir.toLowerCase();
  const entries = await readdir(terreGamesRoot);
  if (entries.some(entry => entry.toLowerCase() === folded)) {
    throw new AppError('TARGET_EXISTS', 'A target with the same name (case-insensitive) already exists in the Terre games directory.');
  }
  try {
    await lstat(targetPath, { bigint: true });
  } catch (error) {
    if (isNodeError(error, 'ENOENT')) return;
    throw new AppError('FIRST_BUILD_HANDOFF_FAILED', 'The handoff target path could not be inspected.');
  }
  throw new AppError('TARGET_EXISTS', 'The handoff target already exists.');
}

async function cleanupStagedIfOwned(
  staged: string,
  expectedIdentity: BigIntStats,
): Promise<'removed' | 'missing' | 'not-owned' | 'failed'> {
  let current: BigIntStats;
  try {
    current = await lstat(staged, { bigint: true });
  } catch (error) {
    return isNodeError(error, 'ENOENT') ? 'missing' : 'not-owned';
  }
  if (current.isSymbolicLink() || !current.isDirectory() || !sameFileIdentity(current, expectedIdentity)) {
    return 'not-owned';
  }
  try {
    await rm(staged, { recursive: true, force: false });
    return 'removed';
  } catch {
    return 'failed';
  }
}

export async function copySnapshotToTarget(options: CopySnapshotOptions): Promise<{ targetPath: string; fileCount: number }> {
  const gameDir = validateGameDir(options.gameDir);
  const { snapshotPath, snapshotTree, terreGamesRoot, handoffId, copyHook } = options;
  assertCleanSnapshot(snapshotTree);

  const rootStat = await lstat(terreGamesRoot, { bigint: true });
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new AppError('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED', 'The Terre games root is not a real directory.');
  }

  const targetPath = path.join(terreGamesRoot, gameDir);
  await assertTargetAbsent(terreGamesRoot, gameDir);

  const staged = path.join(terreGamesRoot, `.wgmcp-handoff-${handoffId}.tmp`);
  try {
    await mkdir(staged, { mode: 0o700 });
  } catch (error) {
    if (isNodeError(error, 'EEXIST')) {
      throw new AppError('TARGET_EXISTS', 'The handoff staging directory already exists.');
    }
    throw new AppError('FIRST_BUILD_HANDOFF_FAILED', 'Could not create the handoff staging directory.');
  }

  const stagedIdentity = await lstat(staged, { bigint: true });
  if (stagedIdentity.isSymbolicLink() || !stagedIdentity.isDirectory()) {
    throw new AppError('FIRST_BUILD_HANDOFF_UNCERTAIN', 'The handoff staging directory identity could not be verified.');
  }

  let publishing = false;
  let published = false;
  let fileCount = 0;

  try {
    const dirs: string[] = [];
    const files: string[] = [];
    for (const [relative, entry] of snapshotTree) {
      if (relative === '') continue;
      if (entry.revision === null) dirs.push(relative);
      else files.push(relative);
    }
    dirs.sort((a, b) => a.length - b.length || compareCodePoints(a, b));
    files.sort(compareCodePoints);

    for (const relative of dirs) {
      await mkdir(path.join(staged, ...relative.split('/')));
    }
    for (const relative of files) {
      await copyHook?.('before-copy-file', relative);
      await copyFile(
        path.join(snapshotPath, ...relative.split('/')),
        path.join(staged, ...relative.split('/')),
        constants.COPYFILE_EXCL,
      );
      fileCount += 1;
    }

    const stagedTree = await captureTree(staged);
    if (!sameContents(snapshotTree, stagedTree)) {
      throw new AppError('FIRST_BUILD_TREE_CHANGED', 'The staged handoff copy does not match the verified snapshot.');
    }

    await copyHook?.('before-publish');

    let currentSnapshot: Tree;
    try {
      currentSnapshot = await captureTree(snapshotPath);
    } catch {
      throw new AppError('FIRST_BUILD_PREVIEW_REQUIRED', 'The snapshot changed or became unreadable before handoff publication.');
    }
    if (treeDifference(snapshotTree, currentSnapshot) !== undefined
      || [...snapshotTree].some(([name, entry]) => currentSnapshot.get(name)?.fingerprint !== entry.fingerprint)) {
      throw new AppError('FIRST_BUILD_PREVIEW_REQUIRED', 'The snapshot changed before handoff publication.');
    }

    let currentCanonicalRoot: string;
    try {
      currentCanonicalRoot = await realpath(terreGamesRoot);
    } catch {
      throw new AppError('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED', 'The Terre games root could not be resolved before publication.');
    }
    if (!samePath(currentCanonicalRoot, path.resolve(terreGamesRoot))) {
      throw new AppError('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED', 'The Terre games root path changed before handoff publication.');
    }

    const currentRootStat = await lstat(terreGamesRoot, { bigint: true });
    if (currentRootStat.isSymbolicLink() || !currentRootStat.isDirectory() || !sameFileIdentity(rootStat, currentRootStat)) {
      throw new AppError('FIRST_BUILD_TERRE_ROOT_NOT_ALLOWED', 'The Terre games root changed before handoff publication.');
    }

    const currentStagedStat = await lstat(staged, { bigint: true });
    if (currentStagedStat.isSymbolicLink() || !currentStagedStat.isDirectory() || !sameFileIdentity(stagedIdentity, currentStagedStat)) {
      throw new AppError('FIRST_BUILD_HANDOFF_UNCERTAIN', 'The handoff staging directory changed before publication.');
    }

    await assertTargetAbsent(terreGamesRoot, gameDir);

    publishing = true;
    await publishDirectoryNoReplace(staged, targetPath);
    published = true;

    const targetStat = await lstat(targetPath, { bigint: true });
    if (targetStat.isSymbolicLink() || !targetStat.isDirectory() || !sameFileIdentity(targetStat, stagedIdentity)) {
      throw new AppError('FIRST_BUILD_HANDOFF_UNCERTAIN', 'The published target directory identity could not be confirmed.');
    }
    const targetTree = await captureTree(targetPath);
    if (!sameContents(snapshotTree, targetTree)) {
      throw new AppError('FIRST_BUILD_HANDOFF_UNCERTAIN', 'The published target contents could not be confirmed.');
    }

    return { targetPath, fileCount };
  } catch (error) {
    if (published) {
      if (error instanceof AppError && error.code === 'FIRST_BUILD_HANDOFF_UNCERTAIN') {
        throw error;
      }
      throw new AppError('FIRST_BUILD_HANDOFF_UNCERTAIN', 'The handoff directory was published, but final verification failed.');
    }

    if (publishing) {
      let targetStat: BigIntStats | undefined;
      try {
        targetStat = await lstat(targetPath, { bigint: true });
      } catch (statError) {
        if (!isNodeError(statError, 'ENOENT')) {
          throw new AppError('FIRST_BUILD_HANDOFF_UNCERTAIN', 'Handoff publication failed and the target state could not be verified.');
        }
      }

      if (targetStat) {
        if (sameFileIdentity(targetStat, stagedIdentity)) {
          throw new AppError('FIRST_BUILD_HANDOFF_UNCERTAIN', 'Handoff publication reported an error, but the staged directory appears at the target path.');
        }
        const cleanup = await cleanupStagedIfOwned(staged, stagedIdentity);
        if (cleanup !== 'removed' && cleanup !== 'missing') {
          throw new AppError('FIRST_BUILD_HANDOFF_UNCERTAIN', 'The target exists and the staging directory could not be safely cleaned up.');
        }
        throw new AppError('TARGET_EXISTS', 'The handoff target already exists.');
      }

      const cleanup = await cleanupStagedIfOwned(staged, stagedIdentity);
      if (cleanup !== 'removed' && cleanup !== 'missing') {
        throw new AppError('FIRST_BUILD_HANDOFF_UNCERTAIN', 'Handoff publication failed and the staging directory could not be safely cleaned up.');
      }
      if (error instanceof AppError) throw error;
      throw new AppError('FIRST_BUILD_HANDOFF_FAILED', 'Handoff publication failed.');
    }

    const cleanup = await cleanupStagedIfOwned(staged, stagedIdentity);
    if (cleanup !== 'removed' && cleanup !== 'missing') {
      throw new AppError('FIRST_BUILD_HANDOFF_UNCERTAIN', 'Handoff staging failed and the staging directory could not be safely cleaned up.');
    }
    if (error instanceof AppError) throw error;
    throw new AppError('FIRST_BUILD_HANDOFF_FAILED', 'Failed to copy snapshot to the Terre games staging directory.');
  }
}

export function buildConfigSnippet(input: {
  runId: string;
  targetPath: string;
  gameDir: string;
  terreUrl?: string;
  projectId?: string;
  projectName?: string;
  existingProjectIds?: Iterable<string>;
}): HandoffConfigSnippet {
  const taken = new Set(input.existingProjectIds ?? []);
  let id: string;
  if (input.projectId !== undefined) {
    if (!PROJECT_ID_PATTERN.test(input.projectId)) {
      throw new AppError('INVALID_ARGUMENT', 'Invalid projectId for config snippet.');
    }
    if (taken.has(input.projectId)) {
      throw new AppError('TARGET_CONFLICT', 'The requested projectId already exists in config.projects.');
    }
    id = input.projectId;
  } else if (PROJECT_ID_PATTERN.test(input.gameDir) && !taken.has(input.gameDir)) {
    id = input.gameDir;
  } else {
    const base = 'first-build-' + input.runId.slice(0, 8);
    id = base;
    let suffix = 2;
    while (taken.has(id)) {
      id = `${base}-${suffix}`;
      suffix += 1;
    }
  }

  const normalizedTerreUrl = input.terreUrl !== undefined ? normalizeTerreUrl(input.terreUrl) : undefined;
  return {
    configModified: false,
    project: {
      id,
      ...(input.projectName !== undefined ? { name: input.projectName } : {}),
      root: input.targetPath,
      ...(normalizedTerreUrl !== undefined
        ? { terreUrl: normalizedTerreUrl, terreGameDir: input.gameDir }
        : {}),
    },
  };
}

export async function runOptionalTerreCheck(input: {
  projectId: string;
  targetPath: string;
  gameDir: string;
  terreUrl?: string;
  verifyTerre?: boolean;
}): Promise<HandoffTerreCheck | undefined> {
  if (input.terreUrl === undefined) return undefined;
  if (input.verifyTerre === false) return { checked: false, status: 'skipped' };
  const normalizedUrl = normalizeTerreUrl(input.terreUrl);
  try {
    const inspection = await inspectTerre({
      id: input.projectId,
      root: input.targetPath,
      terreUrl: normalizedUrl,
      terreGameDir: input.gameDir,
    });
    return {
      checked: true,
      status: inspection.reachable ? 'available' : 'unavailable',
      inspection,
    };
  } catch {
    return { checked: true, status: 'unavailable' };
  }
}
