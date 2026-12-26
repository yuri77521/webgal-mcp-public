import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { WRITE_LIMITS } from '../changes/types.js';
import { LIMITS, type AppConfig } from '../types.js';
import { firstBuildOperation, type WriteToolOptions } from '../write-tools.js';
import { FirstBuildService } from './service.js';

const relative = () => z.string().min(1).max(1024);
const packageRoot = () => z.string().max(1024);
const revision = () => z.string().regex(/^[a-f0-9]{64}$/);
const uuid = () => z.string().uuid();
const sourceId = () => z.string().min(1).max(64);
const targetDirectory = () => z.string().min(1).max(255);
const motionSelection = () => z.object({
  name: z.string().min(1).max(256),
  memberIndex: z.number().int().min(0).max(1024).optional(),
  outputName: z.string().min(1).max(256).optional(),
}).strict();
const expressionSelection = () => z.object({
  name: z.string().min(1).max(256),
  file: z.string().min(1).max(1024).optional(),
}).strict();
const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

export function registerFirstBuildTools(
  server: McpServer,
  config: AppConfig,
  options: WriteToolOptions,
  result: (operation: () => unknown | Promise<unknown>) => Promise<CallToolResult>,
) {
  const service = new FirstBuildService(config, config.firstBuild!, options.stateRoot!, options.coordinatorOptions);
  const close = server.server.onclose;
  server.server.onclose = () => { service.close(); close?.(); };

  server.registerTool('first_build_begin', {
    description: 'Create a new isolated Creator workspace ONLY after the user explicitly approves this first build, including the reviewed story and exact scope. Use the user’s actual current statement. Existing projects remain on the Terre handoff tools.',
    inputSchema: z.object({
      storyRevision: revision(),
      scenes: z.array(relative()).min(1).max(LIMITS.entries),
      assets: z.array(z.object({
        kind: z.enum(['background', 'figure', 'bgm', 'vocal', 'video']),
        path: relative(), sourceId: sourceId(), sourcePath: relative(), expectedSourceRevision: revision(),
      }).strict()).max(LIMITS.entries),
      configKeys: z.array(z.string().min(1).max(128)).max(64),
      live2dModels: z.array(z.object({
        sourceId: sourceId(),
        modelPath: relative(),
        rootPath: packageRoot(),
        targetDirectory: targetDirectory(),
        mode: z.enum(['curated', 'bundle']).optional(),
        expectedModelRevision: revision(),
        motions: z.array(motionSelection()).max(100).optional(),
        expressions: z.array(expressionSelection()).max(100).optional(),
        extraPaths: z.array(relative()).max(WRITE_LIMITS.maxFiles).optional(),
      }).strict()).max(32).optional(),
      statement: z.string().trim().min(1).max(2048),
    }).strict(), annotations: write
  }, ({ statement, ...scope }) => result(() => service.begin(scope, statement)));

  server.registerTool('first_build_apply', {
    description: 'Plan, apply and verify one in-scope batch under a current isolated first-build grant. Reuse an idempotency key only for the same batch. On FIRST_BUILD_CONFIRMATION_REQUIRED stop all writes for this run, inspect, then ask the user what to do.',
    inputSchema: z.object({
      runId: uuid(),
      storyRevision: revision(),
      idempotencyKey: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
      operations: z.array(firstBuildOperation).min(1).max(WRITE_LIMITS.maxFiles),
    }).strict(), annotations: { ...write, idempotentHint: true }
  }, args => result(() => service.apply(args.runId, args.storyRevision, args.idempotencyKey, args.operations)));

  server.registerTool('first_build_import_live2d', {
    description: 'Import one authorized Live2D model batch into the isolated first-build workspace. Supports single-batch bundle/curated imports and multi-batch curated continuations via batchIndex and previousPlanId. Reuse an idempotency key only for the same request.',
    inputSchema: z.object({
      runId: uuid(),
      storyRevision: revision(),
      idempotencyKey: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
      sourceId: sourceId(),
      modelPath: relative(),
      rootPath: packageRoot(),
      targetDirectory: targetDirectory(),
      mode: z.enum(['curated', 'bundle']).optional(),
      expectedModelRevision: revision(),
      motions: z.array(motionSelection()).max(100).optional(),
      expressions: z.array(expressionSelection()).max(100).optional(),
      extraPaths: z.array(relative()).max(WRITE_LIMITS.maxFiles).optional(),
      batchIndex: z.number().int().min(0).max(10_000).optional(),
      previousPlanId: uuid().optional(),
    }).strict(), annotations: { ...write, idempotentHint: true }
  }, args => result(() => service.importLive2d(args)));

  server.registerTool('first_build_inspect', {
    description: 'Read isolated build progress, verified batches, handoffs, and project diagnostics. After reconnecting, a known run ID can read the previous connection’s saved batch and handoff receipts only. Specify a scene path for its saved text and static analysis; candidateText optionally validates proposed scene text.',
    inputSchema: z.object({
      runId: uuid(),
      scenePath: relative().optional(),
      candidateText: z.string().max(LIMITS.textBytes).optional(),
    }).strict().refine(args => args.candidateText === undefined || args.scenePath !== undefined), annotations: read
  }, args => result(() => service.inspect(args.runId, args.scenePath, args.candidateText)));

  server.registerTool('first_build_preview', {
    description: 'Serve a verified snapshot with a local read-only player. To deliver, check the current candidate in Chrome, then pass its snapshotId with deliver: true. Delivery checks the required outputs, returns that same snapshot, and ends the write grant. Preview does not register anything in Terre.',
    inputSchema: z.object({ runId: uuid(), deliver: z.boolean(), snapshotId: uuid().optional() }).strict(), annotations: write
  }, args => result(() => service.preview(args.runId, args.deliver, args.snapshotId)));

  server.registerTool('first_build_handoff', {
    description: 'Copy a delivered isolated first-build snapshot into a new directory under an explicitly configured Terre games root ONLY after fresh user approval. Never overwrites existing directories or modifies config files. Returns a config snippet and optional Terre check.',
    inputSchema: z.object({
      runId: uuid(),
      snapshotId: uuid(),
      terreGamesRoot: z.string().min(1).max(4096),
      gameDir: z.string().min(1).max(255),
      statement: z.string().trim().min(1).max(2048),
      terreUrl: z.string().min(1).max(4096).optional(),
      verifyTerre: z.boolean().optional(),
      projectId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/).optional(),
      projectName: z.string().min(1).max(256).optional(),
    }).strict(), annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }, args => result(() => service.handoff(args)));

  server.registerTool('first_build_cancel', {
    description: 'Revoke this first-build grant. Keep the existing work, snapshots and receipts for inspection.',
    inputSchema: z.object({ runId: uuid() }).strict(), annotations: write
  }, args => result(() => service.cancel(args.runId)));
}
