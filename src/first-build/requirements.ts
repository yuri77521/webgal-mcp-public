import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { resolveStateRootCandidate } from '../changes/store.js';
import { AppError } from '../errors.js';
import type { AppConfig, FirstBuildConfig } from '../types.js';
import { within } from './tree.js';

export const TEMPLATE_FILES = ['index.html', 'game/config.txt', 'game/scene/start.txt'] as const;

// Creator indexes captureTree by the exact names returned by readdir. A
// case-insensitive lookup alone would accept a key that is absent from that map.
export async function hasTemplateFile(root: string, entry: typeof TEMPLATE_FILES[number]): Promise<boolean> {
  let current = root;
  try {
    for (const name of entry.split('/')) {
      if (!(await readdir(current)).includes(name)) return false;
      current = path.join(current, name);
      const info = await lstat(current);
      if (info.isSymbolicLink() || path.relative(current, await realpath(current)) !== '') return false;
      if (info.isFile()) return current === path.join(root, entry);
      if (!info.isDirectory()) return false;
    }
  } catch {
    return false;
  }
  return false;
}

// A short Windows path or junction can alias the workspace's parent, then a
// second junction can lead back out. Neither endpoint alone reveals that walk.
async function crossesWorkspace(root: string, requested: string): Promise<boolean> {
  let parent = path.dirname(requested);
  while (parent !== path.dirname(parent)) {
    try {
      if (within(root, await realpath(parent))) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new AppError('STATE_ROOT_INVALID', 'The state root parent could not be resolved.');
      }
    }
    parent = path.dirname(parent);
  }
  return false;
}

export async function assertIsolatedRoot(config: AppConfig, location: FirstBuildConfig, stateRoot?: string) {
  const { root, templateRoot, terreGamesRoots } = location;
  const protectedRoots = [templateRoot, ...terreGamesRoots,
    ...config.projects.map(project => project.root), ...config.sources.map(source => source.root)];
  if (stateRoot !== undefined) {
    const requested = path.resolve(stateRoot);
    protectedRoots.push(requested, await resolveStateRootCandidate(requested));
  }
  if (path.relative(root, await realpath(root)) !== '' ||
      protectedRoots.some(other => within(root, other) || within(other, root)) ||
      (stateRoot !== undefined && await crossesWorkspace(root, path.resolve(stateRoot)))) {
    throw new AppError('FIRST_BUILD_ROOT_OVERLAP', '首版工作区必须与模板、素材库、Terre 工程和普通写入状态分开。');
  }
}
