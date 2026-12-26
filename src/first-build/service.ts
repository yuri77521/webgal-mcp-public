import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BusinessWriteService, targetPath, type BusinessApplyResult, type BusinessAssetKind, type BusinessOperation } from '../changes/business.js';
import { WriteCoordinator, type CoordinatorOptions } from '../changes/coordinator.js';
import { assertWritePath, checkedModelDirectory } from '../changes/targets.js';
import { WRITE_LIMITS, type ModelBundle, type WritePlan } from '../changes/types.js';
import { AppError, publicError } from '../errors.js';
import { validateRelativePath } from '../filesystem.js';
import { planLive2dImport, type ImportReview } from '../live2d/import.js';
import type { ExpressionImportSelection, MotionImportSelection } from '../live2d/import-selection.js';
import { ReadService } from '../service.js';
import { normalizeTerreUrl } from '../terre.js';
import type { AppConfig, FirstBuildConfig } from '../types.js';
import { assertIsolatedRoot, TEMPLATE_FILES } from './requirements.js';
import { openPreview, type LocalPreview } from './preview.js';
import { inspectArchivedBuild } from './archive.js';
import {
  assertCleanSnapshot,
  buildConfigSnippet,
  copySnapshotToTarget,
  resolveAllowedTerreRoot,
  runOptionalTerreCheck,
  validateGameDir,
  type HandoffReceipt,
} from './handoff.js';
import { captureTree, sameContents, treeDifference, within, type Tree } from './tree.js';

export interface FirstBuildAsset {
  kind: BusinessAssetKind;
  path: string;
  sourceId: string;
  sourcePath: string;
  expectedSourceRevision: string;
}

export interface FirstBuildLive2dModel {
  sourceId: string;
  modelPath: string;
  rootPath: string;
  targetDirectory: string;
  mode?: 'curated' | 'bundle';
  expectedModelRevision: string;
  motions?: MotionImportSelection[];
  expressions?: ExpressionImportSelection[];
  extraPaths?: string[];
}

export interface FirstBuildScope {
  storyRevision: string;
  scenes: string[];
  assets: FirstBuildAsset[];
  configKeys: string[];
  live2dModels?: FirstBuildLive2dModel[];
}

export interface FirstBuildHandoffInput {
  runId: string;
  snapshotId: string;
  terreGamesRoot: string;
  gameDir: string;
  statement: string;
  terreUrl?: string;
  verifyTerre?: boolean;
  projectId?: string;
  projectName?: string;
}

export interface FirstBuildLive2dImportInput {
  runId: string;
  storyRevision: string;
  idempotencyKey: string;
  sourceId: string;
  modelPath: string;
  rootPath: string;
  targetDirectory: string;
  mode?: 'curated' | 'bundle';
  expectedModelRevision: string;
  motions?: MotionImportSelection[];
  expressions?: ExpressionImportSelection[];
  extraPaths?: string[];
  batchIndex?: number;
  previousPlanId?: string;
}

interface Live2dReceiptMeta {
  modelTargetPath: string | null;
  modelRevision: string | null;
  batch: ImportReview['batch'];
  motions: ImportReview['motions'];
  expressions: ImportReview['expressions'];
}

interface Receipt {
  digest: string;
  planId: string;
  outcome?: BusinessApplyResult;
  live2d?: Live2dReceiptMeta;
}

interface Live2dTrackState {
  model: FirstBuildLive2dModel;
  directory: string;
  modelTargetPath?: string;
  entryIncluded: boolean;
  appliedFiles: Map<string, string>;
  planIds: Set<string>;
}

interface BuildPreview extends LocalPreview {
  snapshotId: string;
  snapshotPath: string;
  snapshotTree: Tree;
  projectTree: Tree;
}

interface Build {
  id: string;
  directory: string;
  project: string;
  runConfig: AppConfig;
  scope: FirstBuildScope;
  statement: string;
  expiresAt: number;
  state: 'active' | 'paused' | 'delivered' | 'cancelled';
  reason?: string;
  busy: boolean;
  baseline: Tree;
  requiredTargets: Map<string, string | null>;
  live2dState: Map<string, Live2dTrackState>;
  receipts: Map<string, Receipt>;
  handoffs: HandoffReceipt[];
  coordinator: WriteCoordinator;
  writer: BusinessWriteService;
  reader: ReadService;
  preview?: BuildPreview;
}

const ttlMs = 4 * 60 * 60 * 1000;
const REVISION_PATTERN = /^[a-f0-9]{64}$/;

function confirmation(message: string): never {
  throw new AppError('FIRST_BUILD_CONFIRMATION_REQUIRED', message + ' 已暂停自动写入。请向用户说明情况并等待新的明确决定。');
}

function signature(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function importOperation(asset: FirstBuildAsset): BusinessOperation {
  return { type: 'import_asset', ...asset };
}

function approvedAsset(expected: FirstBuildAsset | undefined, operation: FirstBuildAsset): boolean {
  return expected?.sourceId === operation.sourceId && expected.sourcePath === operation.sourcePath &&
    expected.expectedSourceRevision === operation.expectedSourceRevision && expected.kind === operation.kind;
}

function normalizeMotions(motions?: MotionImportSelection[]): Array<{ name: string; memberIndex?: number; outputName?: string }> {
  return (motions ?? []).map(item => ({
    name: item.name,
    ...(item.memberIndex !== undefined ? { memberIndex: item.memberIndex } : {}),
    ...(item.outputName !== undefined ? { outputName: item.outputName } : {}),
  }));
}

function normalizeExpressions(expressions?: ExpressionImportSelection[]): Array<{ name: string; file?: string }> {
  return (expressions ?? []).map(item => ({
    name: item.name,
    ...(item.file !== undefined ? { file: item.file } : {}),
  }));
}

function normalizeExtraPaths(extraPaths?: string[]): string[] {
  return [...(extraPaths ?? [])];
}

function sameLive2dAuthorization(authorized: FirstBuildLive2dModel, input: FirstBuildLive2dImportInput): boolean {
  return authorized.sourceId === input.sourceId
    && authorized.modelPath === input.modelPath
    && authorized.rootPath === input.rootPath
    && authorized.targetDirectory === input.targetDirectory
    && (authorized.mode ?? 'bundle') === (input.mode ?? 'bundle')
    && authorized.expectedModelRevision === input.expectedModelRevision
    && JSON.stringify(normalizeMotions(authorized.motions)) === JSON.stringify(normalizeMotions(input.motions))
    && JSON.stringify(normalizeExpressions(authorized.expressions)) === JSON.stringify(normalizeExpressions(input.expressions))
    && JSON.stringify(normalizeExtraPaths(authorized.extraPaths)) === JSON.stringify(normalizeExtraPaths(input.extraPaths));
}

function collectAllowedNewDirs(
  baseline: Tree,
  modelBundle: ModelBundle,
  operations: ReadonlyArray<{ path: string }>,
): Set<string> {
  const allowed = new Set<string>();
  if (modelBundle.directories) {
    for (const dir of modelBundle.directories) {
      if (dir.state === 'create') allowed.add(dir.path);
    }
    return allowed;
  }
  const rootDir = modelBundle.directory;
  if (!baseline.has(rootDir)) allowed.add(rootDir);
  for (const op of operations) {
    for (let parent = path.posix.dirname(op.path); parent !== rootDir && parent.startsWith(rootDir + '/'); parent = path.posix.dirname(parent)) {
      if (!baseline.has(parent)) allowed.add(parent);
    }
  }
  return allowed;
}

/** A run has its own config and coordinator. It is never registered in the regular project list. */
export class FirstBuildService {
  private readonly owner = randomUUID();
  private readonly runs = new Map<string, Build>();
  private closed = false;

  constructor(
    private readonly config: AppConfig,
    private readonly location: FirstBuildConfig,
    private readonly normalStateRoot: string,
    private readonly coordinatorOptions?: CoordinatorOptions,
  ) {}

  private pause(run: Build, reason: string): never {
    run.state = 'paused';
    run.reason = reason;
    confirmation(reason);
  }

  private find(runId: string): Build {
    const run = this.runs.get(runId);
    if (!run || this.closed) confirmation('此连接没有对应的首版授权。');
    return run;
  }

  private requireActive(run: Build): void {
    if (this.closed || run.state !== 'active') confirmation(run.reason ?? '此首版授权已结束。');
    if (Date.now() >= run.expiresAt) this.pause(run, '首版授权已过期。');
  }

  private async runExclusive<T>(runId: string, work: (run: Build) => Promise<T>): Promise<T> {
    const run = this.find(runId);
    this.requireActive(run);
    if (run.busy) throw new AppError('FIRST_BUILD_BUSY', '该首版批次仍在处理，请等待结果。');
    run.busy = true;
    try {
      return await work(run);
    } finally {
      run.busy = false;
    }
  }

  private async verify(
    run: Build,
    updates = new Map<string, string>(),
    allowedNewDirs?: ReadonlySet<string>,
  ): Promise<Tree> {
    let current: Tree;
    try {
      current = await captureTree(run.project);
    } catch {
      this.pause(run, '无法核对隔离工程的目录和文件状态。');
    }
    const changed = treeDifference(run.baseline, current, updates, allowedNewDirs);
    if (changed !== undefined) this.pause(run, '检测到工程状态变化：' + changed + '。');
    this.requireActive(run);
    return current;
  }

  async begin(scope: FirstBuildScope, statement: string) {
    if (this.closed) confirmation('MCP 连接已关闭。');
    await assertIsolatedRoot(this.config, this.location, this.normalStateRoot);
    const { root, templateRoot } = this.location;
    const targets = scope.scenes.map(scene => targetPath({ type: 'create_scene', path: scene, text: '' }));
    if (!targets.includes('game/scene/start.txt')) {
      throw new AppError('FIRST_BUILD_ENTRY_REQUIRED', '首版授权范围须包含入口场景 start.txt。');
    }
    targets.forEach(target => assertWritePath(target, true));
    const assetTargets: string[] = [];
    for (const asset of scope.assets) {
      if (!this.config.sources.some(source => source.id === asset.sourceId)) confirmation('素材来源未登记。');
      validateRelativePath(asset.sourcePath);
      const target = assertWritePath(targetPath(importOperation(asset)), true);
      targets.push(target);
      assetTargets.push(target);
    }
    if (new Set(targets.map(file => file.toLowerCase())).size !== targets.length) {
      throw new AppError('TARGET_COLLISION', '首版范围含有重复的工程路径。');
    }

    const live2dModels = scope.live2dModels ?? [];
    const seenLive2dDirs = new Set<string>();
    const live2dEntries: Array<{ model: FirstBuildLive2dModel; directory: string }> = [];
    for (const model of live2dModels) {
      if (!this.config.sources.some(source => source.id === model.sourceId)) confirmation('素材来源未登记。');
      const modelPath = validateRelativePath(model.modelPath);
      if (modelPath === '') throw new AppError('PATH_INVALID', 'Live2D 模型路径无效。');
      if (model.rootPath !== '') validateRelativePath(model.rootPath);
      if (!REVISION_PATTERN.test(model.expectedModelRevision)) {
        throw new AppError('INVALID_ARGUMENT', 'Live2D expectedModelRevision 须为 SHA-256 摘要。');
      }
      for (const extra of model.extraPaths ?? []) validateRelativePath(extra);
      if ((model.mode ?? 'bundle') === 'bundle') {
        if (model.motions?.length || model.expressions?.length) {
          throw new AppError('INVALID_ARGUMENT', 'Use mode "curated" for Live2D motions or expressions selections.');
        }
        if (!modelPath.toLowerCase().endsWith('.model3.json')) {
          throw new AppError('INVALID_ARGUMENT', 'Bundle mode requires a .model3.json modelPath; use mode "curated" for other Live2D entries.');
        }
      }
      const directory = checkedModelDirectory(`game/figure/${model.targetDirectory}`);
      const foldedDir = directory.toLowerCase();
      if (seenLive2dDirs.has(foldedDir)) {
        throw new AppError('TARGET_COLLISION', '首版范围含有重复的 Live2D 模型目录。');
      }
      if (assetTargets.some(target => {
        const foldedTarget = target.toLowerCase();
        return foldedTarget === foldedDir || foldedTarget.startsWith(foldedDir + '/');
      })) {
        throw new AppError('TARGET_COLLISION', '普通素材路径与授权的 Live2D 模型目录冲突。');
      }
      seenLive2dDirs.add(foldedDir);
      live2dEntries.push({ model, directory });
    }

    const template = await captureTree(templateRoot, true);
    if (!TEMPLATE_FILES.every(file => template.get(file)?.revision)) {
      throw new AppError('FIRST_BUILD_TEMPLATE_INVALID', '首版模板需要包含可播放的 WebGAL 运行时、配置和 start.txt。');
    }
    const id = randomUUID();
    const directory = path.join(root, id);
    const project = path.join(directory, 'project');
    await mkdir(directory, { mode: 0o700 });
    await cp(templateRoot, project, { recursive: true, errorOnExist: true, force: false });
    const initial = await captureTree(project);
    if (!sameContents(template, initial) || treeDifference(template, await captureTree(templateRoot, true)) !== undefined) {
      confirmation('复制期间模板或新工程发生变化。');
    }
    for (const target of targets) await mkdir(path.dirname(path.join(project, target)), { recursive: true });
    if (live2dEntries.length > 0) {
      // Ensure game/figure exists, but NEVER pre-create game/figure/<targetDirectory>.
      await mkdir(path.join(project, 'game', 'figure'), { recursive: true });
    }
    const baseline = await captureTree(project);
    // New parent directories are expected. Template files must still have their copied identities and bytes.
    if (treeDifference(initial, new Map([...baseline].filter(([name, entry]) => entry.revision !== null || initial.has(name)))) !== undefined) {
      confirmation('生成工程目录期间发现意外文件。');
    }
    if (this.closed) confirmation('MCP 连接已关闭。');
    const runConfig: AppConfig = { version: 1, projects: [{ id, root: project }], sources: this.config.sources };
    const coordinator = await WriteCoordinator.create(runConfig, path.join(directory, 'state'), {
      ...this.coordinatorOptions,
      capabilityCheck: async candidate => {
        if (candidate.id !== id || candidate.root !== project || candidate.terreUrl) return false;
        await this.verify(this.find(id));
        return true;
      }
    });
    const expiresAt = Date.now() + ttlMs;
    await writeFile(path.join(directory, 'authorization.json'), JSON.stringify({ id, scope, statement, expiresAt }), { flag: 'wx', mode: 0o600 });
    if (this.closed) confirmation('MCP 连接已关闭。');
    const live2dState = new Map<string, Live2dTrackState>(
      live2dEntries.map(({ model, directory: modelDir }) => [
        model.targetDirectory.toLowerCase(),
        { model, directory: modelDir, entryIncluded: false, appliedFiles: new Map(), planIds: new Set() },
      ]),
    );
    this.runs.set(id, {
      id, directory, project, runConfig, scope, statement, expiresAt, state: 'active', busy: false,
      baseline, requiredTargets: new Map(targets.map(target => [target, initial.get(target)?.revision ?? null])),
      live2dState, receipts: new Map(), handoffs: [], coordinator,
      writer: new BusinessWriteService(runConfig, coordinator, this.owner),
      reader: new ReadService(runConfig),
    });
    return { runId: id, storyRevision: scope.storyRevision, expiresAt, state: 'active', requiresTerreHandoff: false };
  }

  private checkScope(run: Build, storyRevision: string, operations: BusinessOperation[]): string[] {
    if (storyRevision !== run.scope.storyRevision) this.pause(run, '剧本版本超出本次授权。');
    const assets = new Map(run.scope.assets.map(asset => [targetPath(importOperation(asset)), asset]));
    const paths: string[] = [];
    for (const operation of operations) {
      let target: string;
      try {
        target = targetPath(operation);
      } catch {
        this.pause(run, '申请的写入路径不在工程范围内。');
      }
      if (operation.type === 'import_asset') {
        if (!approvedAsset(assets.get(target), operation)) this.pause(run, '素材、来源或目标超出本次授权：' + target + '。');
      } else if (operation.type === 'replace_asset' || operation.type === 'delete_asset') {
        this.pause(run, '首版写入不支持replace_asset或delete_asset操作：' + target + '。');
      } else if (operation.type === 'edit_config') {
        if (operation.updates.some(update => !run.scope.configKeys.includes(update.key))) {
          this.pause(run, '申请的设置项超出本次授权。');
        }
      } else if (!run.scope.scenes.includes(operation.path)) {
        this.pause(run, '场景超出本次授权：' + target + '。');
      }
      paths.push(target);
    }
    return paths;
  }

  async apply(runId: string, storyRevision: string, key: string, operations: BusinessOperation[]) {
    return this.runExclusive(runId, async run => {
      const paths = this.checkScope(run, storyRevision, operations);
      const digest = signature(operations);
      await this.verify(run);
      const replay = run.receipts.get(key);
      if (replay) {
        if (replay.digest !== digest || !replay.outcome) this.pause(run, '批次键已用于其他请求或缺少已核对的回执。');
        return { planId: replay.planId, ...replay.outcome, replayed: true };
      }
      const window = Math.min(WRITE_LIMITS.sessionTtlMs, run.expiresAt - Date.now());
      if (window <= 0) this.pause(run, '首版授权已过期。');
      const session = run.coordinator.sessions.begin(
        this.owner, run.id, { source: 'user-message', statement: run.statement }, paths, window
      );
      let pending = false;
      try {
        const review = await run.writer.plan(run.id, session.id, operations);
        const planId = review.planId!;
        if (review.diagnosticsTruncated || review.diagnostics.some(entry => entry.severity === 'error')) {
          throw new AppError('FIRST_BUILD_CANDIDATE_INVALID', '候选场景或配置有待修正的诊断，请检查候选后重试。');
        }
        await writeFile(path.join(run.directory, planId + '.pending.json'),
          JSON.stringify({ key, digest, planId, operations: review.operations.map(({ path, beforeRevision, afterRevision }) =>
            ({ path, beforeRevision, afterRevision })) }), { flag: 'wx', mode: 0o600 });
        const receipt: Receipt = { digest, planId };
        run.receipts.set(key, receipt);
        this.requireActive(run);
        pending = true;
        const outcome = await run.writer.apply(session.id, planId, key);
        if (outcome.status !== 'complete' || outcome.warnings?.length) this.pause(run, '写入结果需要核对，计划 ' + planId + '。');
        const afterRevisions = new Map<string, string>();
        for (const op of review.operations) {
          if (op.afterRevision === null) {
            throw new AppError('FIRST_BUILD_CANDIDATE_INVALID', 'First-build batches do not support file deletion.');
          }
          afterRevisions.set(op.path, op.afterRevision);
        }
        run.baseline = await this.verify(run, afterRevisions);
        await writeFile(path.join(run.directory, planId + '.result.json'), JSON.stringify(outcome), { flag: 'wx', mode: 0o600 });
        receipt.outcome = outcome;
        return { planId, ...outcome };
      } catch (error) {
        const { code } = publicError(error);
        if (code === 'FIRST_BUILD_CONFIRMATION_REQUIRED') throw error;
        if (pending || ['SOURCE_CHANGED', 'REVISION_CONFLICT', 'TARGET_EXISTS', 'PATH_INVALID'].includes(code)) {
          this.pause(run, '批次需要核对，原因 ' + code + '。');
        }
        throw error;
      } finally {
        run.coordinator.sessions.end(session.id, this.owner);
      }
    });
  }

  async importLive2d(input: FirstBuildLive2dImportInput) {
    return this.runExclusive(input.runId, async run => {
      if (input.storyRevision !== run.scope.storyRevision) this.pause(run, '剧本版本超出本次授权。');
      const track = run.live2dState.get(input.targetDirectory.toLowerCase());
      if (!track || !sameLive2dAuthorization(track.model, input)) {
        this.pause(run, 'Live2D 模型导入参数超出本次授权：' + input.targetDirectory + '。');
      }
      const mode = input.mode ?? 'bundle';
      const digest = signature({
        type: 'import_live2d',
        sourceId: input.sourceId,
        modelPath: input.modelPath,
        rootPath: input.rootPath,
        targetDirectory: input.targetDirectory,
        mode,
        expectedModelRevision: input.expectedModelRevision,
        motions: normalizeMotions(input.motions),
        expressions: normalizeExpressions(input.expressions),
        extraPaths: normalizeExtraPaths(input.extraPaths),
        batchIndex: input.batchIndex ?? null,
        previousPlanId: input.previousPlanId ?? null,
      });
      await this.verify(run);
      const replay = run.receipts.get(input.idempotencyKey);
      if (replay) {
        if (replay.digest !== digest || !replay.outcome || !replay.live2d) {
          this.pause(run, '批次键已用于其他请求或缺少已核对的回执。');
        }
        return { planId: replay.planId, ...replay.outcome, replayed: true, ...replay.live2d };
      }
      if (input.previousPlanId !== undefined && !track.planIds.has(input.previousPlanId)) {
        this.pause(run, 'previousPlanId 不属于此首版中该 Live2D 模型的已核对批次。');
      }

      const draftRequest = {
        projectId: run.id,
        sourceId: input.sourceId,
        modelPath: input.modelPath,
        targetDirectory: input.targetDirectory,
        mode,
        rootPath: input.rootPath,
        ...(input.motions?.length ? { motions: input.motions } : {}),
        ...(input.expressions?.length ? { expressions: input.expressions } : {}),
        ...(input.extraPaths?.length ? { extraPaths: input.extraPaths } : {}),
        ...(input.batchIndex !== undefined ? { batchIndex: input.batchIndex } : {}),
        ...(input.previousPlanId !== undefined ? { previousPlanId: input.previousPlanId } : {}),
      };

      let draft: ImportReview;
      try {
        draft = await planLive2dImport(
          run.runConfig,
          draftRequest,
          async () => { throw new AppError('FIRST_BUILD_CONFIRMATION_REQUIRED', '草稿阶段不应写入计划。'); },
        );
      } catch (error) {
        const { code } = publicError(error);
        if (code === 'FIRST_BUILD_CONFIRMATION_REQUIRED') throw error;
        if (['SOURCE_CHANGED', 'FILE_CHANGED', 'PATH_INVALID', 'TARGET_EXISTS', 'TARGET_CONFLICT'].includes(code)) {
          this.pause(run, 'Live2D 草稿检查检测到状态变化（' + code + '）。');
        }
        throw error;
      }
      if (draft.blockingIssues.length > 0) {
        const codes = draft.blockingIssues.map(issue => issue.code).join('、');
        this.pause(run, 'Live2D 导入检查未通过（' + codes + '）。');
      }
      if (draft.modelRevision === null || draft.modelRevision !== track.model.expectedModelRevision) {
        this.pause(run, 'Live2D 模型版本与授权记录不一致。');
      }
      if (draft.noOp || draft.paths.length === 0) {
        if (draft.noOp && track.entryIncluded) {
          return {
            noOp: true,
            modelTargetPath: draft.modelTargetPath,
            modelRevision: draft.modelRevision,
            batch: draft.batch,
            motions: draft.motions,
            expressions: draft.expressions,
          };
        }
        throw new AppError('FIRST_BUILD_CANDIDATE_INVALID', '没有可提交的 Live2D 批次文件。');
      }

      const window = Math.min(WRITE_LIMITS.sessionTtlMs, run.expiresAt - Date.now());
      if (window <= 0) this.pause(run, '首版授权已过期。');
      const session = run.coordinator.sessions.begin(
        this.owner, run.id, { source: 'user-message', statement: run.statement }, draft.paths, window,
      );
      let pending = false;
      try {
        let capturedModel: ModelBundle | undefined;
        let capturedPlan: WritePlan | undefined;
        const planned = await planLive2dImport(
          run.runConfig,
          { ...draftRequest, sessionId: session.id, expectedBundleRevision: draft.bundleRevision! },
          async (sessionId, files, model) => {
            capturedModel = model;
            capturedPlan = await run.coordinator.plan(this.owner, sessionId, run.id, files, undefined, undefined, model);
            return capturedPlan;
          },
        );
        if (!planned.committable || !planned.planId || !capturedModel || !capturedPlan || planned.blockingIssues.length > 0) {
          this.pause(run, 'Live2D 批次计划无法确认提交。');
        }
        if (planned.modelRevision !== track.model.expectedModelRevision) {
          this.pause(run, 'Live2D 模型版本在生成计划期间发生变化。');
        }
        const planId = planned.planId;
        await writeFile(
          path.join(run.directory, planId + '.pending.json'),
          JSON.stringify({
            key: input.idempotencyKey,
            digest,
            planId,
            operations: capturedPlan.operations.map(({ path: opPath, expectedRevision, newRevision }) => ({
              path: opPath,
              beforeRevision: expectedRevision,
              afterRevision: newRevision,
            })),
          }),
          { flag: 'wx', mode: 0o600 },
        );
        const receipt: Receipt = { digest, planId };
        run.receipts.set(input.idempotencyKey, receipt);
        this.requireActive(run);
        pending = true;
        const rawOutcome = await run.coordinator.apply(this.owner, session.id, planId, input.idempotencyKey);
        if (rawOutcome.status !== 'complete' || rawOutcome.warnings?.length) {
          this.pause(run, 'Live2D 写入结果需要核对，计划 ' + planId + '。');
        }
        const updates = new Map<string, string>();
        for (const op of rawOutcome.operations) {
          if (op.newRevision === null) {
            this.pause(run, 'Live2D 写入结果包含意外的删除操作，计划 ' + planId + '。');
          }
          updates.set(op.path, op.newRevision);
        }
        const allowedNewDirs = collectAllowedNewDirs(run.baseline, capturedModel, rawOutcome.operations);
        run.baseline = await this.verify(run, updates, allowedNewDirs);
        const outcome: BusinessApplyResult = {
          batchId: rawOutcome.batchId,
          status: rawOutcome.status,
          replayed: rawOutcome.replayed,
          ...(rawOutcome.errorCode ? { errorCode: rawOutcome.errorCode } : {}),
          ...(rawOutcome.warnings?.length ? { warnings: rawOutcome.warnings } : {}),
          operations: rawOutcome.operations.map((op, index) => ({
            path: op.path,
            beforeRevision: op.expectedRevision,
            afterRevision: op.newRevision,
            phase: op.phase,
            ...(op.backup ? { backupId: `${rawOutcome.batchId}:${index}` } : {}),
          })),
        };
        const live2dMeta: Live2dReceiptMeta = {
          modelTargetPath: planned.modelTargetPath,
          modelRevision: planned.modelRevision,
          batch: planned.batch,
          motions: planned.motions,
          expressions: planned.expressions,
        };
        await writeFile(path.join(run.directory, planId + '.result.json'), JSON.stringify(outcome), { flag: 'wx', mode: 0o600 });
        receipt.outcome = outcome;
        receipt.live2d = live2dMeta;
        track.planIds.add(planId);
        for (const op of outcome.operations) {
          if (op.afterRevision !== null) {
            track.appliedFiles.set(op.path, op.afterRevision);
          }
        }
        if (planned.batch.entryIncluded) {
          track.entryIncluded = true;
          track.modelTargetPath = planned.modelTargetPath ?? undefined;
        }
        return { planId, ...outcome, ...live2dMeta };
      } catch (error) {
        const { code } = publicError(error);
        if (code === 'FIRST_BUILD_CONFIRMATION_REQUIRED') throw error;
        if (pending || ['SOURCE_CHANGED', 'REVISION_CONFLICT', 'TARGET_EXISTS', 'TARGET_CONFLICT', 'PATH_INVALID', 'FILE_CHANGED'].includes(code)) {
          this.pause(run, 'Live2D 批次需要核对，原因 ' + code + '。');
        }
        throw error;
      } finally {
        run.coordinator.sessions.end(session.id, this.owner);
      }
    });
  }

  async inspect(runId: string, scenePath?: string, candidateText?: string): Promise<unknown> {
    const run = !this.closed ? this.runs.get(runId) : undefined;
    if (!run) {
      if (this.closed) confirmation('MCP 连接已关闭。');
      if (scenePath !== undefined) {
        throw new AppError('FIRST_BUILD_ARCHIVE_ONLY', '旧连接的首版仅支持只读查看批次回执。');
      }
      await assertIsolatedRoot(this.config, this.location, this.normalStateRoot);
      return inspectArchivedBuild(this.location.root, runId);
    }
    if (run.state === 'active' && Date.now() >= run.expiresAt) {
      run.state = 'paused';
      run.reason = '首版授权已过期。';
    }
    if (scenePath !== undefined) {
      return {
        ...(candidateText === undefined ? { scene: await run.reader.scene(run.id, scenePath) } : {}),
        analysis: await run.reader.validate(run.id, scenePath, candidateText)
      };
    }
    const batches = [...run.receipts.values()].map(({ planId, outcome }) => ({
      planId, batchId: outcome?.batchId, verified: outcome !== undefined
    }));
    return {
      state: run.state, requiresUserConfirmation: run.state !== 'active',
      reason: run.reason, expiresAt: run.expiresAt, batches, handoffs: [...run.handoffs],
      ...(run.state === 'delivered' ? { projectPath: run.project, snapshotPath: run.preview?.snapshotPath, previewUrl: run.preview?.url } : {}),
      ...(run.state === 'active' ? { project: await run.reader.inspect(run.id), scan: await run.reader.scan(run.id, {}) } : {}),
      ...(run.state === 'paused' ? {
        recovery: await run.coordinator.pending(run.id, { includeCompleted: true })
      } : {})
    };
  }

  private async deliver(run: Build, snapshotId?: string) {
    const writes = new Map<string, string>();
    for (const receipt of run.receipts.values()) {
      for (const operation of receipt.outcome?.operations ?? []) {
        if (operation.afterRevision !== null) {
          writes.set(operation.path, operation.afterRevision);
        }
      }
    }
    const missing = [...run.requiredTargets].filter(([target, original]) => {
      const saved = run.baseline.get(target)?.revision;
      return !saved || saved === original || writes.get(target) !== saved;
    }).map(([target]) => target);
    for (const track of run.live2dState.values()) {
      if (!track.entryIncluded || !track.modelTargetPath) {
        missing.push(track.directory);
        continue;
      }
      const manifestSaved = run.baseline.get(track.modelTargetPath)?.revision;
      if (!manifestSaved || manifestSaved !== track.appliedFiles.get(track.modelTargetPath)) {
        missing.push(track.modelTargetPath);
        continue;
      }
      for (const [filePath, expectedRev] of track.appliedFiles) {
        if (run.baseline.get(filePath)?.revision !== expectedRev) {
          missing.push(filePath);
        }
      }
    }
    if (missing.length) {
      const detail = missing.slice(0, 8).join('、');
      throw new AppError('FIRST_BUILD_INCOMPLETE', '仍有 ' + missing.length + ' 项必交产物未写入并读回：' + detail + '。');
    }

    const preview = run.preview;
    if (!preview || preview.snapshotId !== snapshotId || preview.projectTree !== run.baseline) {
      throw new AppError('FIRST_BUILD_PREVIEW_REQUIRED', '请先预览和核对当前工程版本，再提交该快照 ID。');
    }
    let currentSnapshot: Tree;
    try {
      currentSnapshot = await captureTree(preview.snapshotPath);
    } catch {
      throw new AppError('FIRST_BUILD_PREVIEW_REQUIRED', '播放快照不可用，请重新预览核对。');
    }
    if (treeDifference(preview.snapshotTree, currentSnapshot) !== undefined ||
      [...preview.snapshotTree].some(([target, entry]) => currentSnapshot.get(target)?.fingerprint !== entry.fingerprint)) {
      throw new AppError('FIRST_BUILD_PREVIEW_REQUIRED', '播放快照已发生变化，请重新预览核对。');
    }
    await this.verify(run);
    run.state = 'delivered';
    return {
      runId: run.id, state: run.state, snapshotId: preview.snapshotId, previewUrl: preview.url,
      projectPath: run.project, snapshotPath: preview.snapshotPath
    };
  }

  async preview(runId: string, deliver: boolean, snapshotId?: string) {
    return this.runExclusive(runId, async run => {
      await this.verify(run);
      if (deliver) return this.deliver(run, snapshotId);

      const id = randomUUID();
      const snapshotPath = path.join(run.directory, 'snapshot-' + id);
      let snapshotTree: Tree;
      try {
        await cp(run.project, snapshotPath, { recursive: true, errorOnExist: true, force: false });
        snapshotTree = await captureTree(snapshotPath);
      } catch {
        this.pause(run, '无法核对播放快照。');
      }
      if (!sameContents(run.baseline, snapshotTree)) this.pause(run, '播放快照的内容与已核对工程不一致。');
      await this.verify(run);
      const preview = await openPreview(snapshotPath, snapshotTree);
      try {
        this.requireActive(run);
      } catch (error) {
        preview.server.close();
        throw error;
      }
      run.preview?.server.close();
      run.preview = { ...preview, snapshotId: id, snapshotPath, snapshotTree, projectTree: run.baseline };
      return { runId, state: run.state, snapshotId: id, previewUrl: preview.url };
    });
  }

  async handoff(input: FirstBuildHandoffInput): Promise<HandoffReceipt> {
    const run = this.find(input.runId);
    if (run.state !== 'delivered') {
      throw new AppError('FIRST_BUILD_NOT_DELIVERED', 'Only a delivered first-build snapshot can be handed off to Terre.');
    }
    if (run.busy) {
      throw new AppError('FIRST_BUILD_BUSY', '该首版仍在处理，请等待结果。');
    }
    const statement = input.statement.trim();
    if (!statement) {
      throw new AppError('INVALID_ARGUMENT', 'A current user approval statement is required for handoff.');
    }
    const preview = run.preview;
    if (!preview || preview.snapshotId !== input.snapshotId) {
      throw new AppError('FIRST_BUILD_PREVIEW_REQUIRED', 'The handoff snapshotId does not match the delivered snapshot.');
    }
    const gameDir = validateGameDir(input.gameDir);
    if (input.terreUrl !== undefined) {
      normalizeTerreUrl(input.terreUrl);
    }

    run.busy = true;
    try {
      const canonicalTerreRoot = await resolveAllowedTerreRoot(
        this.config,
        this.location,
        input.terreGamesRoot,
        this.normalStateRoot,
      );
      const plannedTargetPath = path.join(canonicalTerreRoot, gameDir);
      if (this.config.projects.some(project => within(project.root, plannedTargetPath) || within(plannedTargetPath, project.root))) {
        throw new AppError('FIRST_BUILD_ROOT_OVERLAP', 'The handoff target overlaps an existing registered project.');
      }

      // Validate projectId syntax + collision and build snippet BEFORE copying anything.
      const configSnippet = buildConfigSnippet({
        runId: run.id,
        targetPath: plannedTargetPath,
        gameDir,
        terreUrl: input.terreUrl,
        projectId: input.projectId,
        projectName: input.projectName,
        existingProjectIds: this.config.projects.map(project => project.id),
      });

      let currentSnapshot: Tree;
      try {
        currentSnapshot = await captureTree(preview.snapshotPath);
      } catch {
        throw new AppError('FIRST_BUILD_PREVIEW_REQUIRED', 'The delivered snapshot is unavailable for handoff.');
      }
      if (treeDifference(preview.snapshotTree, currentSnapshot) !== undefined
        || [...preview.snapshotTree].some(([name, entry]) => currentSnapshot.get(name)?.fingerprint !== entry.fingerprint)) {
        throw new AppError('FIRST_BUILD_PREVIEW_REQUIRED', 'The delivered snapshot has changed since delivery.');
      }
      assertCleanSnapshot(currentSnapshot);

      const handoffId = randomUUID();
      const { targetPath: copiedPath, fileCount } = await copySnapshotToTarget({
        snapshotPath: preview.snapshotPath,
        snapshotTree: currentSnapshot,
        terreGamesRoot: canonicalTerreRoot,
        gameDir,
        handoffId,
      });

      const terre = await runOptionalTerreCheck({
        projectId: configSnippet.project.id,
        targetPath: copiedPath,
        gameDir,
        terreUrl: input.terreUrl,
        verifyTerre: input.verifyTerre,
      });

      const receipt: HandoffReceipt = {
        handoffId,
        runId: run.id,
        snapshotId: preview.snapshotId,
        terreGamesRoot: canonicalTerreRoot,
        gameDir,
        targetPath: copiedPath,
        createdAt: Date.now(),
        configModified: false,
        verified: true,
        fileCount,
        statement,
        configSnippet: { ...configSnippet, project: { ...configSnippet.project, root: copiedPath } },
        ...(terre !== undefined ? { terre } : {}),
      };
      run.handoffs.push(receipt);
      try {
        await writeFile(
          path.join(run.directory, `handoff-${handoffId}.json`),
          JSON.stringify(receipt),
          { flag: 'wx', mode: 0o600 },
        );
      } catch {
        throw new AppError(
          'FIRST_BUILD_HANDOFF_UNCERTAIN',
          `The handoff copy succeeded at ${copiedPath} (handoffId: ${handoffId}), but persisting the receipt failed.`,
        );
      }
      return receipt;
    } finally {
      run.busy = false;
    }
  }

  cancel(runId: string) {
    const run = this.find(runId);
    if (run.state === 'delivered') return { state: run.state };
    run.state = 'cancelled';
    run.coordinator.sessions.disconnect(this.owner);
    run.preview?.server.close();
    return { state: run.state };
  }

  close() {
    this.closed = true;
    for (const run of this.runs.values()) {
      run.coordinator.sessions.disconnect(this.owner);
      run.preview?.server.close();
    }
  }
}
