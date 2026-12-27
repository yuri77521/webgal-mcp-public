import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import packageInfo from '../package.json' with { type: 'json' };
import { publicError, AppError } from './errors.js';
import type { RootIssue } from './config.js';
import { ReadService, ASSET_DIRS, UNUSED_ASSET_LIMITS } from './service.js';
import { ASSET_INSPECT_LIMITS } from './asset-inspect.js';
import { ASSET_MEDIA_KINDS } from './references.js';
import { PROJECT_SCAN_LIMITS } from './project-scan.js';
import { BRANCH_ANALYZE_LIMITS } from './branch-graph.js';
import { LIMITS, type AppConfig } from './types.js';
import { registerWriteTools, type WriteToolOptions } from './write-tools.js';
import { registerFirstBuildTools } from './first-build/tools.js';
import { discoverLive2dModels } from './live2d/discover.js';
import { inspectLive2dModel, listLive2dModelEntries } from './live2d/model.js';

const projectId = z.string().min(1).max(64);
const relativePath = z.string().min(1).max(1024);
const paging = { cursor: z.string().max(1024).optional(), limit: z.number().int().min(1).max(LIMITS.pageSize).optional() };
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export function serverInstructions(writeToolsEnabled: boolean, firstBuildEnabled = false): string {
  if (!writeToolsEnabled) {
    return [
      'webgal-mcp 当前为只读模式（不开放文件写入工具；preview_sync 仅同步本机 Terre 预览画面，不修改磁盘文件）。',
      '- 排查连接、工程文件或 Terre 映射时先调用 webgal_status；不要臆测未读取的场景、配置或素材内容。',
      '- 读取结果为磁盘上已保存内容，不代表 WebGAL Terre 中未保存的编辑器缓冲。',
      '- scene_validate、project_scan、branch_analyze、live2d_model_discover、live2d_model_inspect、live2d_model_entries 仅为静态检查，不运行游戏、不访问外部 URL，动态引用需由用户在 Terre 预览确认。',
      '- 如需受控写入，须在 MCP 启动参数中配置位于所有工程和素材目录之外的 --state-root 并重启连接。',
    ].join('\n');
  }
  return [
    '以下人工交接流程用于本机配置已登记的 Terre 工程：',
    ...(firstBuildEnabled ? [
      '- Creator 的隔离首版使用独立的 first_build_* 工具。只有用户审核本次新工程范围并明确授权后才调用 first_build_begin；Live2D 模型包通过 first_build_import_live2d 分批导入；交付后向 Terre 工程库交接须另行取得用户明确确认并调用 first_build_handoff。遇到 FIRST_BUILD_CONFIRMATION_REQUIRED 时暂停并请求用户决定，不复用原授权或改用普通写入工具。'
    ] : []),
    '1. 排查连接与映射先调用 webgal_status；不要臆测未读取的内容，磁盘读取不代表 Terre 未保存缓冲。',
    '2. 修改或导入前，先用 change_plan 或 live2d_import_plan（不传 sessionId）生成只读草案给用户审阅。',
    '3. 真正写入前，必须等待用户明确回复确认已在 WebGAL Terre 中成功保存并关闭该工程的全部编辑页；随后用用户本次原话调用 write_session_begin，绝不伪造、推断或复用旧回复。',
    '4. 交接后重新生成可应用计划并让用户再次确认；记录 planId 后调用 change_apply，完成后调用 write_session_end 交回编辑权。',
    '5. 遇到冲突、failed、partial、uncertain 或回执丢失时，禁止自动重试覆盖，必须先调用 recovery_inspect 核对磁盘与批次状态。',
  ].join('\n');
}

export function createServer(config: AppConfig, options: WriteToolOptions & { issues?: RootIssue[] } = {}) {
  config = structuredClone(config);
  const issues = options.issues ?? [];
  const writeToolsEnabled = Boolean(options.stateRoot) && issues.length === 0;
  const firstBuildEnabled = writeToolsEnabled && Boolean(config.firstBuild);
  const instructions = issues.length
    ? '配置中有工程目录缺失。当前连接仅可读取有效工程。请先运行 webgal_status，修复配置后重启连接。'
    : serverInstructions(writeToolsEnabled, firstBuildEnabled);
  const server = new McpServer(
    { name: packageInfo.name, version: packageInfo.version },
    { instructions },
  );
  const service = new ReadService(config);
  async function result(operation: () => unknown | Promise<unknown>) {
    try {
      const data = await operation();
      const text = JSON.stringify(data);
      const businessFailure = typeof data === 'object' && data !== null && 'status' in data && ['failed', 'partial', 'uncertain'].includes(String(data.status));
      const response = { ...(businessFailure ? { isError: true } : {}), content: [{ type: 'text' as const, text }], structuredContent: { data } };
      if (Buffer.byteLength(JSON.stringify(response), 'utf8') > LIMITS.responseBytes) throw new AppError('LIMIT_EXCEEDED', 'The result exceeds the response limit. Use a smaller page or narrower query.');
      return response;
    } catch (error) {
      const detail = publicError(error);
      return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: detail }) }], structuredContent: { error: detail } };
    }
  }
  server.registerTool('webgal_status', {
    description: 'Check local project files, Terre connectivity and project mapping, and get next steps. Pass projectId for project checks. Reports write-tool availability and the manual handoff requirement.',
    inputSchema: z.object({ projectId: projectId.optional() }).strict(),
    annotations,
  }, args => result(async () => {
    const status = await service.status(args.projectId);
    if (issues.length) {
      return {
        ...status, issues, writeToolsEnabled: false, handoffRequired: true,
        nextSteps: ['工程目录缺失，当前连接只读。用 doctor --config 检查配置，修复路径或移除失效登记后重启连接。', ...status.nextSteps],
      };
    }
    const writeNextStep = writeToolsEnabled
      ? '每批写入前，请用户在 Terre 中成功保存、关闭该工程的所有编辑页，再明确确认本批交接。'
      : '如需修改文件，在 MCP 启动参数中添加 --state-root，指定与所有工程和素材目录分开的私有目录，再重启 MCP 连接。';
    return {
      ...status,
      ...(writeToolsEnabled ? { stage: 'P3', readOnly: false } : {}),
      writeToolsEnabled,
      handoffRequired: true,
      nextSteps: [...status.nextSteps, writeNextStep],
    };
  }));
  server.registerTool('project_list', { description: 'List only projects authorized in the local configuration.', inputSchema: z.object(paging).strict(), annotations }, args => result(() => service.projects(args)));
  server.registerTool('project_inspect', { description: 'Inspect an authorized WebGAL project and its configuration summary. Use webgal_status with the projectId for connection troubleshooting and next steps.', inputSchema: z.object({ projectId }).strict(), annotations }, args => result(async () => ({ ...await service.inspect(args.projectId), ...(writeToolsEnabled ? { readOnly: false, writeToolsEnabled: true, writeAuthorization: 'per-session' } : {}) })));
  server.registerTool('project_scan', {
    description: 'Report missing, suspicious, and unverified references in saved scenes of an authorized project. Read-only and bounded. Check coverage and continue with scope.nextStartAfter when present. Does not fetch URLs or run the game.',
    inputSchema: z.object({
      projectId,
      limit: z.number().int().min(1).max(PROJECT_SCAN_LIMITS.scenes).optional(),
      startAfter: z.string().min(1).max(32767).optional(),
      includeInfo: z.boolean().optional(),
    }).strict(),
    annotations,
  }, args => result(() => service.scan(args.projectId, args)));
  server.registerTool('branch_analyze', {
    description: 'Analyze scene branching, reachability, explicit endings, dead ends, unconditional infinite loops, missing scene/label targets, and variable read/write flow across saved scenes. Read-only and bounded; check complete before assuming full coverage.',
    inputSchema: z.object({
      projectId,
      entryScene: relativePath.optional().describe('Entry scene relative to game/scene (default: start.txt).'),
      limit: z.number().int().min(1).max(BRANCH_ANALYZE_LIMITS.scenes).optional(),
      includeGraph: z.boolean().optional().describe('Include compact scene-to-scene edge list (default: false).'),
      includeRoutes: z.boolean().optional().describe('Synthesize bounded deterministic choice routes to endings and dead ends (default: false).'),
    }).strict(),
    annotations,
  }, args => result(() => service.branchAnalyze(args.projectId, {
    entryScene: args.entryScene,
    limit: args.limit,
    includeGraph: args.includeGraph,
    includeRoutes: args.includeRoutes,
  })));
  server.registerTool('scene_list', { description: 'List .txt scenes recursively, with paths relative to game/scene and bounded pagination.', inputSchema: z.object({ projectId, ...paging }).strict(), annotations }, args => result(() => service.scenes(args.projectId, args)));
  server.registerTool('scene_read', { description: 'Read a UTF-8 scene from disk with raw-byte SHA-256 revision and newline metadata. It may differ from unsaved Terre content.', inputSchema: z.object({ projectId, path: relativePath }).strict(), annotations }, args => result(() => service.scene(args.projectId, args.path)));
  server.registerTool('scene_validate', { description: 'Analyze scene syntax, option flags, audio headers, and static references without executing scripts or fetching resources. Dynamic references remain unresolved.', inputSchema: z.object({ projectId, path: relativePath, candidateText: z.string().max(LIMITS.textBytes).optional(), includeInfo: z.boolean().optional() }).strict(), annotations }, args => result(() => service.validate(args.projectId, args.path, args.candidateText, args.includeInfo)));
  server.registerTool('asset_list', { description: 'List existing assets in known game asset directories; returns path, relativePath (relative to game/<kind>/), and kind. No import, overwrite or download.', inputSchema: z.object({ projectId, kind: z.enum(Object.keys(ASSET_DIRS) as [keyof typeof ASSET_DIRS, ...(keyof typeof ASSET_DIRS)[]]).optional(), ...paging }).strict(), annotations }, args => result(() => service.assets(args.projectId, args.kind, args)));
  server.registerTool('asset_inspect', {
    description: 'Inspect up to 32 local media assets from an authorized project (projectId + item kind; accepts relativePath or game/<kind>/... matching kind) or asset source (sourceId). Reports size, SHA-256, image dimensions, PNG non-transparent contentBBox/heightRatio, and audio duration without external binaries.',
    inputSchema: z.object({
      projectId: projectId.optional(),
      sourceId: projectId.optional(),
      items: z.array(z.object({
        kind: z.enum(ASSET_MEDIA_KINDS).optional(),
        path: relativePath,
      }).strict()).min(1).max(ASSET_INSPECT_LIMITS.maxItems),
      computeAlphaBBox: z.boolean().optional(),
    }).strict(),
    annotations,
  }, args => result(() => service.inspectAssets(args)));
  server.registerTool('asset_unused', {
    description: 'Report unreferenced local media assets (background, figure, bgm, vocal, video) across saved scenes, game/config.txt, and referenced Live2D packages. Read-only and bounded; check hasMore/nextCursor for pagination and coverage before deleting anything.',
    inputSchema: z.object({
      projectId,
      kinds: z.array(z.enum(ASSET_MEDIA_KINDS)).min(1).max(ASSET_MEDIA_KINDS.length).optional(),
      prefix: z.string().min(1).max(1024).optional(),
      cursor: z.string().min(1).max(1024).optional().describe('Opaque snapshot-bound pagination cursor from a previous nextCursor response.'),
      limit: z.number().int().min(1).max(UNUSED_ASSET_LIMITS.maxItems).optional().describe(`Maximum unused items to return per page (1-${UNUSED_ASSET_LIMITS.maxItems}, default: ${UNUSED_ASSET_LIMITS.maxItems}).`),
    }).strict(),
    annotations,
  }, args => result(() => service.unusedAssets(args.projectId, {
    kinds: args.kinds,
    prefix: args.prefix,
    cursor: args.cursor,
    limit: args.limit,
  })));
  server.registerTool('live2d_model_discover', {
    description: 'Discover Cubism 2 model.json and Cubism 3 .model3.json candidates in one registered source or project figure directory. Reports format, static status, and bounded item counts without loading Cubism or running the game.',
    inputSchema: z.object({
      location: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('project'), projectId }).strict(),
        z.object({ kind: z.literal('source'), sourceId: projectId }).strict(),
      ]),
      directory: z.string().max(1024).optional().describe('Relative to the registered source root or game/figure.'),
      offset: z.number().int().min(0).max(10_000).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }).strict(),
    annotations,
  }, args => result(() => discoverLive2dModels(config, args)));
  server.registerTool('live2d_model_inspect', {
    description: 'Inspect a Cubism 2 model.json or Cubism 3 .model3.json entry, its local dependencies, motion groups, registered expressions, and nearby unregistered expressions. Lists are bounded to 256 entries; use live2d_model_entries for complete paged lookup.',
    inputSchema: z.object({
      location: z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('project'),
          projectId,
          modelPath: relativePath.describe('Relative to game/figure.'),
          rootPath: z.string().max(1024).optional().describe('Optional boundary relative to game/figure.'),
        }).strict(),
        z.object({
          kind: z.literal('source'),
          sourceId: projectId,
          modelPath: relativePath.describe('Relative to the registered source.'),
          rootPath: z.string().max(1024).optional().describe('Optional boundary relative to the registered source.'),
        }).strict(),
      ]),
    }).strict(),
    annotations,
  }, args => result(() => inspectLive2dModel(config, args.location)));
  server.registerTool('live2d_model_entries', {
    description: 'Page motion, expression, or dependency entries for a Live2D model. Dependencies include resolved root-relative paths. Use expectedRevision to reject pages from a changed model entry.',
    inputSchema: z.object({
      location: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('project'), projectId, modelPath: relativePath, rootPath: z.string().max(1024).optional() }).strict(),
        z.object({ kind: z.literal('source'), sourceId: projectId, modelPath: relativePath, rootPath: z.string().max(1024).optional() }).strict(),
      ]),
      kind: z.enum(['motion', 'expression', 'dependency']).optional(),
      prefix: z.string().max(256).optional(),
      includeUnregistered: z.boolean().optional(),
      offset: z.number().int().min(0).max(10_000).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      expectedRevision: z.string().length(64).optional(),
    }).strict(),
    annotations,
  }, args => result(() => listLive2dModelEntries(config, args.location, args)));
  server.registerTool('game_config_read', { description: 'Read game/config.txt as original text with a revision and parsed configuration summary.', inputSchema: z.object({ projectId }).strict(), annotations }, args => result(() => service.gameConfig(args.projectId)));
  server.registerTool('preview_get_url', { description: 'Return the configured official Terre preview URL. Does not open a browser, execute preview commands or prove the game runs.', inputSchema: z.object({ projectId }).strict(), annotations }, args => result(() => service.preview(args.projectId)));
  if (issues.length === 0) {
    server.registerTool('preview_sync', {
      description: 'Dispatch a best-effort WebGAL 4.6.7 preview.command.sync-scene jump to a verified local loopback Terre backend for a saved scene and 1-based line. Never modifies files on disk; changes live preview playback state only and cannot confirm tab delivery or gameId isolation.',
      inputSchema: z.object({
        projectId,
        scene: relativePath.describe('Saved scene path relative to game/scene, ending with .txt.'),
        line: z.number().int().min(1).max(1_000_000).describe('1-based line number in the saved scene.'),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, args => result(() => service.previewSync(args.projectId, args.scene, args.line)));
  }
  if (writeToolsEnabled) registerWriteTools(server, config, options, result);
  if (firstBuildEnabled) registerFirstBuildTools(server, config, options, result);
  return server;
}
