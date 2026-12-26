export const WRITE_LIMITS = Object.freeze({ maxFiles: 32, maxFileBytes: 1024 * 1024, maxBatchBytes: 4 * 1024 * 1024, maxRecordBytes: 8 * 1024 * 1024, sessionTtlMs: 300000, maxSessionTtlMs: 900000 });
export const ASSET_BATCH_LIMITS = Object.freeze({ maxFiles: 128 });
export const LARGE_ASSET_LIMITS = Object.freeze({ maxFileBytes: 100 * 1024 * 1024, maxBatchBytes: 128 * 1024 * 1024, chunkBytes: 64 * 1024 });
export interface Attestation { source: 'user-message'; statement: string }
export interface WriteSession {
  id: string;
  ownerId: string;
  projectId: string;
  paths: string[];
  pathPrefixes?: string[];
  createdAt: number;
  expiresAt: number;
  state: 'active' | 'paused' | 'closed';
  attestation: Readonly<Attestation>;
  userAttested: true;
  automaticDirtyCheck: false;
}
export interface WriteSessionInput {
  ownerId: string;
  projectId: string;
  attestation: Attestation;
  paths?: string[];
  pathPrefixes?: string[];
  ttlMs?: number;
}
export type WriteAction = 'create' | 'replace' | 'delete';
export interface BackupSource {
  batchId: string;
  index: number;
  bytes: number;
  revision: string;
}
export interface RestoreSelection {
  path: string;
  expectedRevision: string | null;
}
export interface ChangeInput { path: string; expectedRevision: string | null; bytes: Uint8Array }
export interface SourceRevision { sourceId: string; path: string; revision: string; rootKey: string }
export interface StreamedAssetSource extends SourceRevision { bytes: number }
export type CoordinatorChange =
  | ChangeInput
  | { path: string; expectedRevision: string | null; source: StreamedAssetSource; action?: 'create' | 'replace' }
  | { path: string; expectedRevision: string | null; backupSource: BackupSource; action: 'create' | 'replace' }
  | { path: string; expectedRevision: string; action: 'delete' };
export type PlannedChange = { path: string } & (
  | { action?: 'create' | 'replace'; expectedRevision: string | null; newRevision: string; data: string; source?: never; backupSource?: never }
  | { action?: 'create' | 'replace'; expectedRevision: string | null; newRevision: string; source: StreamedAssetSource; data?: never; backupSource?: never }
  | { action: 'create' | 'replace'; expectedRevision: string | null; newRevision: string; backupSource: BackupSource; data?: never; source?: never }
  | { action: 'delete'; expectedRevision: string; newRevision: null; data?: never; source?: never; backupSource?: never }
);
export type WriteRecordVersion = 1 | 2 | 3 | 4 | 5;
export interface ModelDirectoryExpectation {
  path: string;
  state: 'create' | 'existing';
  identity?: string;
}
export interface ModelSourceMapping {
  targetRelativePath: string;
  sourceRelativePath: string;
}
export interface ModelDependencyRevision {
  path: string;
  revision: string;
}
export interface ModelBundle {
  directory: string;
  modelPath: string;
  mode?: 'create' | 'update';
  directories?: ModelDirectoryExpectation[];
  sourceId?: string;
  sourceRootPath?: string;
  bundleRevision?: string;
  batchIndex?: number;
  batchCount?: number;
  skippedBatchIndices?: number[];
  previousPlanId?: string;
  entryIncluded?: boolean;
  sourceMappings?: ModelSourceMapping[];
  dependencies?: ModelDependencyRevision[];
  targetEntryRevision?: string;
  targetReferences?: ModelDependencyRevision[];
}
export interface ModelBundleDirectory { path: string; phase: 'pending' | 'intent' | 'created'; identity?: string }
export interface WritePlan { version: WriteRecordVersion; id: string; projectId: string; projectKey: string; ownerId: string; sessionId: string; createdAt: number; expiresAt: number; operations: PlannedChange[]; digest: string; restoresBatchId?: string; sources?: SourceRevision[]; modelBundle?: ModelBundle }
export interface OperationRecord { path: string; action?: WriteAction; expectedRevision: string | null; newRevision: string | null; backup?: string; backupBytes?: number; sourceBytes?: number; phase: 'pending' | 'intent' | 'applied'; }
export interface BatchRecord { version: WriteRecordVersion; id: string; projectId: string; projectKey: string; ownerId: string; planId: string; planDigest: string; keyHash: string; status: 'preparing' | 'applying' | 'complete' | 'failed' | 'partial' | 'uncertain'; operations: OperationRecord[]; errorCode?: string; createdAt: number; restoresBatchId?: string; directories?: ModelBundleDirectory[] }
export interface ApplyResult { batchId: string; status: BatchRecord['status']; operations: OperationRecord[]; errorCode?: string; replayed: boolean; warnings?: string[] }
export type FaultPoint = 'after-lock' | 'after-preflight' | 'before-backup' | 'after-backups' | 'before-model-directory' | 'before-model-directory-publish' | 'after-model-directory' | 'before-write' | 'after-stream-chunk' | 'after-write' | 'after-record' | 'before-complete';
export type FaultHook = (point: FaultPoint, index?: number) => void | Promise<void>;
