import { opendir, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import packageInfo from '../package.json' with { type: 'json' };
import { inspectConfig, InvalidFirstBuildConfig } from './config.js';
import { publicError } from './errors.js';
import { assertIsolatedRoot, hasTemplateFile, TEMPLATE_FILES } from './first-build/requirements.js';
import { createTerreBatchInspector } from './terre.js';
import { ReadService } from './service.js';
import { LIMITS } from './types.js';

const skills = ['webgal-creator', 'webgal-editor', 'webgal-librarian', 'webgal-live2d', 'webgal-staging', 'webgal-tester'];

async function compareSkill(base: string, name: string) {
  const bundled = path.resolve(import.meta.dirname, '../skills', name);
  const installed = path.join(base, name);
  try {
    await stat(path.join(installed, 'SKILL.md'));
    const files = await readdir(bundled, { recursive: true, withFileTypes: true });
    for (const file of files) {
      if (!file.isFile() || !/\.(md|py|mjs|yaml)$/.test(file.name)) continue;
      const from = path.join(file.parentPath, file.name);
      const to = path.join(installed, path.relative(bundled, from));
      const info = await stat(to);
      if (!info.isFile() || info.size > LIMITS.textBytes ||
        (await readFile(from, 'utf8')).replaceAll('\r\n', '\n') !==
        (await readFile(to, 'utf8')).replaceAll('\r\n', '\n')) return 'different';
    }
    return 'matches';
  } catch {
    return 'missing_or_unreadable';
  }
}

async function mapProjects<T, R>(items: T[], check: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await check(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
  return results;
}

async function checkConfig(file: string, stateRoot?: string) {
  const { config, issues } = await inspectConfig(file, 'doctor');
  const service = new ReadService(config);
  const inspect = createTerreBatchInspector();
  const projects = await mapProjects(config.projects, async project => {
    const result = await service.status(project.id, inspect);
    if (!('projectFiles' in result)) throw new Error('Missing project status');
    const { projectFiles, terre, nextSteps } = result;
    return { id: project.id, projectFiles, terre, nextSteps,
      ok: projectFiles.readable && (!project.terreUrl || (terre.mappingVerified && terre.compatibility !== 'incompatible')) };
  });
  const sources = [];
  for (const source of config.sources) {
    try {
      const dir = await opendir(source.root);
      await dir.close();
      sources.push({ id: source.id, readable: true });
    } catch {
      sources.push({ id: source.id, readable: false });
    }
  }
  const nextSteps = [];
  if (issues.length) nextSteps.push('核对所列字段的目录，修复路径或移除失效登记后重启 MCP。');
  if (sources.some(s => !s.readable)) nextSteps.push('检查素材目录的读取权限。');
  const firstBuildIssues: { code: string; field: string }[] = [];
  if (config.firstBuild) {
    const { templateRoot } = config.firstBuild;
    try {
      await assertIsolatedRoot(config, config.firstBuild, stateRoot);
    } catch (error) {
      const { code } = publicError(error);
      const invalidState = code === 'STATE_ROOT_INVALID';
      firstBuildIssues.push({ code, field: invalidState ? '--state-root' : 'firstBuild.root' });
      nextSteps.push(invalidState ? '检查 --state-root 的父目录和链接目标是否可用。'
        : '检查 firstBuild.root 是否可访问，并与模板、工程、素材库和写入状态目录分开。');
    }
    for (const entry of TEMPLATE_FILES) {
      if (!await hasTemplateFile(templateRoot, entry)) {
        firstBuildIssues.push({ code: 'FIRST_BUILD_TEMPLATE_INVALID', field: 'firstBuild.templateRoot' });
        nextSteps.push('检查 firstBuild.templateRoot 中的 ' + entry);
      }
    }
  }
  // Missing protected roots prevent checking isolation and disable first-build tools.
  const invalid = firstBuildIssues.length > 0 || (issues.length > 0 && Boolean(config.firstBuild)) ||
    issues.some(issue => issue.field.startsWith('firstBuild.'));
  const firstBuildStatus = invalid ? 'invalid' : config.firstBuild ? 'ready' : 'not_configured';
  const allIssues = [...issues, ...firstBuildIssues];
  return { ok: !nextSteps.length && projects.every(p => p.ok), issues: allIssues, projects, sources,
    firstBuildStatus, stateRootChecked: Boolean(config.firstBuild && stateRoot), nextSteps };
}

export async function doctor(args: string[]) {
  let values;
  try {
    values = parseArgs({ args, options: { config: { type: 'string' }, 'skills-dir': { type: 'string' }, 'state-root': { type: 'string' } } }).values;
    if (values.config === '' || values['skills-dir'] === '' || values['state-root'] === '' ||
        (values['state-root'] && !values.config)) throw new Error();
  } catch {
    process.stderr.write('Usage: webgal-mcp doctor [--config <file>] [--skills-dir <directory>] [--state-root <directory>]\n');
    process.exitCode = 2;
    return;
  }
  const base = values['skills-dir'] ?? path.join(homedir(), '.codex', 'skills');
  const installed = Object.fromEntries(await Promise.all(skills.map(async name => [name, await compareSkill(base, name)])));
  const config = values.config === undefined ? undefined : await checkConfig(values.config, values['state-root']).catch(error => ({
    ok: false, error: publicError(error),
    ...(error instanceof InvalidFirstBuildConfig ? { firstBuildStatus: 'invalid' } : {}),
    nextSteps: ['检查配置文件是否可读、UTF-8 JSON 格式、version、唯一 ID 和本机 Terre 映射。'],
  }));
  const runtime = { version: packageInfo.version, node: process.version, supported: process.versions.node.split('.')[0] === '24' };
  const nextSteps = [];
  if (!runtime.supported) nextSteps.push('请使用 Node.js 24。');
  if (!config) nextSteps.push('添加 --config <file> 检查工程、素材目录和 Terre。');
  if (Object.values(installed).some(value => value !== 'matches')) {
    nextSteps.push('用 --skills-dir 指定实际安装目录。按需安装 Skills，更新前请先核对本机自定义修改。');
  }
  const ok = runtime.supported && (config?.ok ?? true);
  process.stdout.write(JSON.stringify({ ok, runtime, skills: installed, config, nextSteps }, null, 2) + '\n');
  if (!ok) process.exitCode = 1;
}
