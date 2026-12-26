import { afterEach, beforeEach, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import packageInfo from '../package.json' with { type: 'json' };
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const cli = path.resolve('dist/cli.js');
let dir: string;
let file: string;
const ok = { id: 'ok', root: 'game-root' };
const gone = { id: 'gone', root: 'private-missing-path' };
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'webgal-doctor-'));
  file = path.join(dir, 'config.json');
  await mkdir(path.join(dir, ok.root, 'game/scene'), { recursive: true });
  await writeFile(path.join(dir, ok.root, 'game/config.txt'), 'Game_name:Demo;');
  await writeFile(path.join(dir, ok.root, 'game/scene/start.txt'), 'Hello;');
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 10000 });
}

it('reports runtime and optional skills without requiring a server or config', () => {
  const result = run('doctor', '--skills-dir', path.resolve('skills'));
  expect(result.status).toBe(0);
  const report = JSON.parse(result.stdout);
  expect(report.runtime.version).toBe(packageInfo.version);
  expect(Object.values(report.skills)).toEqual(Array(5).fill('matches'));
  expect(report.config).toBeUndefined();
  expect(run('doctor', '--state-root', dir).status).toBe(2);
  expect(run('doctor', '--bad-arg').status).toBe(2);
});

it('reports all bad directories by field without printing paths or touching the config', async () => {
  const input = JSON.stringify({ version: 1, projects: [ok, gone], sources: [gone],
    firstBuild: { root: '.', templateRoot: gone.root, terreGamesRoots: [] } });
  await writeFile(file, input);
  const result = run('doctor', '--config', file, '--skills-dir', dir);
  expect(result.status).toBe(1);
  expect(result.stdout).not.toContain(gone.root);
  expect(result.stdout).not.toContain(path.basename(dir));
  const report = JSON.parse(result.stdout);
  expect(report.config.issues.map((i: { field: string }) => i.field)).toEqual([
    'projects[1].root', 'sources[0].root', 'firstBuild.templateRoot',
  ]);
  expect(report.config.firstBuildStatus).toBe('invalid');
  expect(report.config.projects[0]).toMatchObject({ id: 'ok', ok: true });
  expect(await readFile(file, 'utf8')).toBe(input);
  expect(run('--config', file).status).toBe(1);
});

it('distinguishes a valid setup from invalid JSON and untrusted mappings', async () => {
  await writeFile(file, JSON.stringify({ version: 1, projects: [ok], sources: [{ id: 'assets', root: '.' }] }));
  const result = run('doctor', '--config', file, '--skills-dir', dir);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout).config.firstBuildStatus).toBe('not_configured');
  expect(JSON.parse(result.stdout).config.sources).toEqual([{ id: 'assets', readable: true }]);
  for (const input of ['{private', JSON.stringify({ version: 1, projects: [gone, gone] }),
    JSON.stringify({ version: 1, projects: [{ ...gone, terreUrl: 'https://example.com', terreGameDir: 'a' }] })]) {
    await writeFile(file, input);
    const diagnostic = run('doctor', '--config', file, '--skills-dir', dir);
    expect(diagnostic.status).toBe(1);
    expect(JSON.parse(diagnostic.stdout).config.error.code).toBe('INVALID_CONFIG');
    expect(diagnostic.stdout).not.toContain('private');
    expect(run('--config', file).status).toBe(1);
  }
}, 30000);

it('keeps valid projects readable but withholds every write tool until restart', async () => {
  const state = path.join(dir, 'state');
  for (const degraded of [true, false]) {
    await writeFile(file, JSON.stringify({ version: 1, projects: degraded ? [gone, ok] : [ok] }));
    const client = new Client({ name: 'doctor-test', version: '1' });
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath,
        args: [cli, '--config', file, '--state-root', state], stderr: 'pipe' }));
      const response = await client.callTool({ name: 'webgal_status', arguments: {} });
      const { data: status } = response.structuredContent as { data: Record<string, unknown> };
      expect(status).toMatchObject({ projectCount: 1, writeToolsEnabled: !degraded });
      const tools = (await client.listTools()).tools;
      expect(tools.some(t => t.name === 'change_apply')).toBe(!degraded);
      if (degraded) {
        expect(tools.every(t => t.annotations?.readOnlyHint)).toBe(true);
        expect(status.issues).toEqual([{ field: 'projects[0].root', code: 'ROOT_MISSING' }]);
        expect(JSON.stringify(status)).not.toContain(gone.root);
        const denied = await client.callTool({ name: 'project_inspect', arguments: { projectId: gone.id } });
        expect(denied.isError).toBe(true);
        const scene = await client.callTool({ name: 'scene_read', arguments: { projectId: ok.id, path: 'start.txt' } });
        expect(JSON.stringify(scene.structuredContent)).toContain('Hello');
      }
    } finally { await client.close(); }
  }
}, 20000);

it('distinguishes a missing workspace, incomplete template and ready first build', async () => {
  const firstBuild = { root: 'out', templateRoot: ok.root, terreGamesRoots: [] };
  await writeFile(file, JSON.stringify({ version: 1, projects: [], firstBuild }));
  const inspect = (code: number) => {
    const result = run('doctor', '--config', file, '--skills-dir', dir);
    expect(result.status).toBe(code);
    return JSON.parse(result.stdout).config;
  };
  expect(inspect(1)).toMatchObject({ firstBuildStatus: 'invalid',
    issues: [{ field: 'firstBuild.root', code: 'ROOT_MISSING' }] });
  await mkdir(path.join(dir, 'out'));
  const template = path.join(dir, ok.root);
  await writeFile(path.join(template, 'index.html'), 'WebGAL');
  await rm(path.join(template, 'game/config.txt'));
  const invalid = inspect(1);
  expect(invalid).toMatchObject({ firstBuildStatus: 'invalid',
    issues: [{ field: 'firstBuild.templateRoot', code: 'FIRST_BUILD_TEMPLATE_INVALID' }] });
  expect(invalid.nextSteps.join(' ')).toContain('game/config.txt');
  await writeFile(path.join(template, 'game/config.txt'), 'Game_name:Demo;');
  expect(inspect(0)).toMatchObject({ firstBuildStatus: 'ready', stateRootChecked: false, issues: [] });
  await writeFile(file, JSON.stringify({ version: 1, projects: [gone], firstBuild }));
  expect(inspect(1).firstBuildStatus).toBe('invalid');
  await writeFile(file, JSON.stringify({ version: 1, projects: [], firstBuild: { root: 'out' } }));
  expect(inspect(1)).toMatchObject({ firstBuildStatus: 'invalid', error: { code: 'INVALID_CONFIG' } });
}, 30000);

it('rejects first-build overlap in either direction without creating state directories', async () => {
  await writeFile(path.join(dir, ok.root, 'index.html'), 'WebGAL');
  await mkdir(path.join(dir, 'out', 'nested'), { recursive: true });
  for (const kind of ['template', 'project', 'source', 'terre', 'state']) {
    const firstBuild = { root: kind === 'template' ? ok.root : 'out', templateRoot: ok.root,
      terreGamesRoots: kind === 'terre' ? ['out/nested'] : [] };
    await writeFile(file, JSON.stringify({ version: 1, firstBuild,
      projects: kind === 'project' ? [{ id: 'parent', root: '.' }] : [],
      sources: kind === 'source' ? [{ id: 'child', root: 'out/nested' }] : [] }));
    const state = path.join(dir, 'out', 'state');
    const result = run('doctor', '--config', file, '--skills-dir', dir,
      ...(kind === 'state' ? ['--state-root', state] : []));
    expect(result.status, kind).toBe(1);
    expect(JSON.parse(result.stdout).config).toMatchObject({ firstBuildStatus: 'invalid',
      issues: [{ field: 'firstBuild.root', code: 'FIRST_BUILD_ROOT_OVERLAP' }] });
    await expect(readFile(state)).rejects.toMatchObject({ code: 'ENOENT' });
  }
}, 30000);

async function prepareFirstBuild() {
  await writeFile(path.join(dir, ok.root, 'index.html'), 'WebGAL');
  await mkdir(path.join(dir, 'out'));
  await writeFile(file, JSON.stringify({ version: 1, projects: [],
    firstBuild: { root: 'out', templateRoot: ok.root, terreGamesRoots: [] } }));
}

async function checkBoth(state: string, expected: string, workspace = path.join(dir, 'out')) {
  const before = await readdir(workspace);
  const result = run('doctor', '--config', file, '--skills-dir', dir, '--state-root', state);
  const report = JSON.parse(result.stdout).config;
  const client = new Client({ name: 'first-build-regression', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [cli, '--config', file, '--state-root', state], stderr: 'pipe' }));
    const reply = await client.callTool({ name: 'first_build_begin', arguments: {
      storyRevision: 'a'.repeat(64), scenes: ['start.txt'], assets: [], configKeys: [],
      statement: 'Isolated test fixture only',
    } });
    expect.soft(reply.structuredContent).toMatchObject({ error: { code: expected } });
    expect.soft(result.status).toBe(1);
    expect.soft(report).toMatchObject({ firstBuildStatus: 'invalid', issues: [{ code: expected }] });
    expect(await readdir(workspace)).toEqual(before);
  } finally {
    await client.close();
  }
}

it.each(['', 'new/nested'])('rejects state via junction with suffix "%s" before any build', async suffix => {
  await prepareFirstBuild();
  const alias = path.join(dir, 'alias');
  await symlink(path.join(dir, 'out'), alias, 'junction');
  await checkBoth(path.join(alias, suffix), 'FIRST_BUILD_ROOT_OVERLAP');
});

it.each([['game/config.txt', 'game/CONFIG.TXT'], ['game/scene', 'game/SCENE']])(
  'matches Creator when template entry %s has different casing', async (original, changed) => {
    await prepareFirstBuild();
    const template = path.join(dir, ok.root);
    await rename(path.join(template, original), path.join(template, 'intermediate'));
    await rename(path.join(template, 'intermediate'), path.join(template, changed));
    await checkBoth(path.join(dir, 'state'), 'FIRST_BUILD_TEMPLATE_INVALID');
  });

it('rejects a lexical overlap even if a junction points outside the workspace', async () => {
  await prepareFirstBuild();
  const outside = path.join(dir, 'outside');
  await mkdir(outside);
  const alias = path.join(dir, 'out', 'escape');
  await symlink(outside, alias, 'junction');
  await checkBoth(path.join(alias, 'state'), 'FIRST_BUILD_ROOT_OVERLAP');
  expect(await readdir(outside)).toEqual([]);
});

it('rejects traversal through the workspace even when both its parent and child are aliases', async () => {
  await prepareFirstBuild();
  const outside = path.join(dir, 'outside');
  const parent = path.join(dir, 'parent');
  await mkdir(outside);
  await mkdir(parent);
  await rename(path.join(dir, 'out'), path.join(parent, 'out'));
  await symlink(parent, path.join(dir, 'parent-alias'), 'junction');
  await symlink(outside, path.join(parent, 'out', 'escape'), 'junction');
  await writeFile(file, JSON.stringify({ version: 1, projects: [],
    firstBuild: { root: 'parent/out', templateRoot: ok.root, terreGamesRoots: [] } }));
  await checkBoth(path.join(dir, 'parent-alias', 'out', 'escape', 'state'), 'FIRST_BUILD_ROOT_OVERLAP',
    path.join(parent, 'out'));
  expect(await readdir(outside)).toEqual([]);
});

it('distinguishes a safe missing suffix from a dangling state link without creating it', async () => {
  await prepareFirstBuild();
  const outside = path.join(dir, 'outside');
  const alias = path.join(dir, 'safe');
  await mkdir(outside);
  await symlink(outside, alias, 'junction');
  const state = path.join(alias, 'new', 'state');
  const result = run('doctor', '--config', file, '--skills-dir', dir, '--state-root', state);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout).config).toMatchObject({ firstBuildStatus: 'ready', stateRootChecked: true });
  expect(await readdir(outside)).toEqual([]);
  await rename(outside, path.join(dir, 'moved'));
  await checkBoth(state, 'STATE_ROOT_INVALID');
});
