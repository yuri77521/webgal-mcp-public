import { randomUUID } from 'node:crypto';
import type { BrowserContext, WebSocketRoute } from 'playwright-core';
import { isPreviewSyncWs, type DebugVar } from './checks.js';

export const PREVIEW_SYNC_PROTOCOL = 'webgal-editor-preview-sync.v1';
export const MAX_WS_MESSAGE_BYTES = 512 * 1024;
const DEFAULT_SYNC_TIMEOUT_MS = 8000;

export type SyncJumpOutcome =
  | { status: 'settled'; sceneName: string; sentenceId: number }
  | { status: 'timeout'; sceneName?: string; sentenceId?: number; elapsedMs?: number }
  | { status: 'incomplete'; sceneName?: string; sentenceId?: number; reason: string }
  | { status: 'unsupported'; reason: string };

export interface PreviewSyncHost {
  waitReady(timeoutMs?: number): Promise<boolean>;
  jump(
    sceneName: string,
    sentenceId: number,
    debugVariables?: DebugVar[],
    timeoutMs?: number,
  ): Promise<SyncJumpOutcome>;
  close(): void;
}

interface PendingJump {
  requestId: string;
  targetScene: string;
  targetSentenceId: number;
  acked: boolean;
  timer: ReturnType<typeof setTimeout>;
  settle: (outcome: SyncJumpOutcome) => void;
}

interface ReadyWaiter {
  timer: ReturnType<typeof setTimeout>;
  resolve: (ready: boolean) => void;
}

function normalizeSceneName(raw: string): string {
  let name = raw.replace(/\\/g, '/').trim();
  while (name.startsWith('./')) name = name.slice(2);
  if (name.startsWith('game/scene/')) name = name.slice('game/scene/'.length);
  return name;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Pure in-memory WebGAL 4.6.7 preview-sync v1 host.
// Never connects to Terre or forwards traffic to any external server.
export async function attachPreviewSyncHost(
  context: BrowserContext,
  target: URL,
): Promise<PreviewSyncHost> {
  let activeSocket: WebSocketRoute | null = null;
  let ready = false;
  let closed = false;
  let pendingJump: PendingJump | null = null;
  const readyWaiters = new Set<ReadyWaiter>();

  function resolveReadyWaiters(value: boolean) {
    for (const waiter of readyWaiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(value);
    }
    readyWaiters.clear();
  }

  function finishPendingJump(outcome: SyncJumpOutcome) {
    const current = pendingJump;
    if (!current) return;
    pendingJump = null;
    clearTimeout(current.timer);
    current.settle(outcome);
  }

  await context.routeWebSocket('**/*', ws => {
    if (closed || !isPreviewSyncWs(target, ws.url())) {
      void ws.close();
      return;
    }
    const protocols = ws.protocols();
    if (!protocols.includes(PREVIEW_SYNC_PROTOCOL)) {
      void ws.close({ code: 1002 });
      return;
    }

    const previousSocket = activeSocket;
    if (previousSocket && previousSocket !== ws) {
      finishPendingJump({ status: 'incomplete', reason: 'preview_sync_replaced' });
      void previousSocket.close().catch(() => {});
    }
    activeSocket = ws;
    ready = false;

    ws.onClose(() => {
      if (activeSocket === ws) {
        activeSocket = null;
        ready = false;
        finishPendingJump({ status: 'incomplete', reason: 'preview_sync_closed' });
      }
    });

    ws.onMessage(raw => {
      if (closed) return;
      const bytes = typeof raw === 'string' ? Buffer.byteLength(raw, 'utf8') : raw.byteLength;
      if (bytes > MAX_WS_MESSAGE_BYTES) {
        void ws.close({ code: 1009 });
        return;
      }

      let msg: unknown;
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (!isPlainRecord(msg)) return;

      const kind = msg.kind;
      const type = msg.type;
      const requestId = msg.requestId;
      const payload = isPlainRecord(msg.payload) ? msg.payload : undefined;

      if (kind === 'request' && type === 'session.register-preview' && typeof requestId === 'string') {
        ws.send(JSON.stringify({
          kind: 'response',
          type: 'session.register-preview',
          requestId,
          payload: {},
        }));
        return;
      }

      if (type === 'preview.ready.updated') {
        if (payload?.ready === true) {
          ready = true;
          resolveReadyWaiters(true);
        } else if (payload?.ready === false) {
          ready = false;
        }
        return;
      }

      if (kind === 'error' && type === 'preview.command.sync-scene') {
        if (pendingJump && requestId === pendingJump.requestId) {
          finishPendingJump({ status: 'incomplete', reason: 'sync_command_rejected' });
        }
        return;
      }

      if (kind === 'response' && type === 'preview.command.sync-scene') {
        if (pendingJump && requestId === pendingJump.requestId) {
          if (msg.ok === false || msg.error !== undefined || payload?.error !== undefined) {
            finishPendingJump({ status: 'incomplete', reason: 'sync_command_rejected' });
          } else {
            pendingJump.acked = true;
          }
        }
        return;
      }

      if (type === 'preview.event.fast-preview-timeout') {
        if (!pendingJump) return;
        const sceneName = typeof payload?.sceneName === 'string'
          ? normalizeSceneName(payload.sceneName) : undefined;
        const sentenceId = typeof payload?.sentenceId === 'number' && Number.isFinite(payload.sentenceId)
          ? payload.sentenceId : undefined;
        const elapsedMs = typeof payload?.elapsedMs === 'number' && Number.isFinite(payload.elapsedMs)
          ? payload.elapsedMs : undefined;
        finishPendingJump({
          status: 'timeout',
          ...(sceneName !== undefined ? { sceneName } : {}),
          ...(sentenceId !== undefined ? { sentenceId } : {}),
          ...(elapsedMs !== undefined ? { elapsedMs } : {}),
        });
        return;
      }

      if (type === 'stage.snapshot.updated') {
        // Only handle snapshots arriving after preview.command.sync-scene is ACKed;
        // WebGAL 4.6.7 may emit an initial start.txt:0 snapshot right after ready.
        const current = pendingJump;
        if (!current || !current.acked) return;
        const snapScene = typeof payload?.sceneName === 'string'
          ? normalizeSceneName(payload.sceneName) : undefined;
        const snapId = typeof payload?.sentenceId === 'number' && Number.isFinite(payload.sentenceId)
          ? payload.sentenceId : undefined;
        if (
          snapScene === undefined ||
          snapId === undefined ||
          snapScene !== current.targetScene ||
          snapId < current.targetSentenceId
        ) {
          finishPendingJump({
            status: 'incomplete',
            ...(snapScene !== undefined ? { sceneName: snapScene } : {}),
            ...(snapId !== undefined ? { sentenceId: snapId } : {}),
            reason: 'target_not_reached',
          });
          return;
        }
        finishPendingJump({
          status: 'settled',
          sceneName: snapScene,
          sentenceId: snapId,
        });
      }
    });
  });

  function waitReady(timeoutMs = DEFAULT_SYNC_TIMEOUT_MS): Promise<boolean> {
    if (ready && activeSocket && !closed) return Promise.resolve(true);
    if (closed) return Promise.resolve(false);
    const waitMs = Math.max(0, timeoutMs);
    return new Promise<boolean>(resolve => {
      const waiter: ReadyWaiter = {
        timer: setTimeout(() => {
          readyWaiters.delete(waiter);
          resolve(false);
        }, waitMs),
        resolve,
      };
      readyWaiters.add(waiter);
    });
  }

  async function jump(
    sceneName: string,
    sentenceId: number,
    debugVariables?: DebugVar[],
    timeoutMs = DEFAULT_SYNC_TIMEOUT_MS,
  ): Promise<SyncJumpOutcome> {
    if (closed) return { status: 'unsupported', reason: 'preview_sync_closed' };
    if (!Number.isInteger(sentenceId) || sentenceId < 1) {
      return { status: 'incomplete', reason: 'invalid_sentence_id' };
    }
    const isReady = await waitReady(timeoutMs);
    if (!isReady || !activeSocket || closed) {
      return { status: 'unsupported', reason: 'preview_sync_not_ready' };
    }
    if (pendingJump) {
      return { status: 'incomplete', reason: 'jump_in_progress' };
    }

    const requestId = randomUUID();
    const targetScene = normalizeSceneName(sceneName);
    const jumpStartedAt = Date.now();
    const socket = activeSocket;
    const payload: Record<string, unknown> = { sceneName, sentenceId };
    if (debugVariables?.length) payload.debugVariables = debugVariables;

    return new Promise<SyncJumpOutcome>(resolve => {
      const timer = setTimeout(() => {
        finishPendingJump({
          status: 'timeout',
          elapsedMs: Date.now() - jumpStartedAt,
        });
      }, Math.max(1, timeoutMs));

      pendingJump = {
        requestId,
        targetScene,
        targetSentenceId: sentenceId,
        acked: false,
        timer,
        settle: resolve,
      };

      try {
        socket.send(JSON.stringify({
          kind: 'request',
          type: 'preview.command.sync-scene',
          requestId,
          payload,
        }));
      } catch {
        finishPendingJump({ status: 'incomplete', reason: 'preview_sync_send_failed' });
      }
    });
  }

  function close() {
    if (closed) return;
    closed = true;
    ready = false;
    resolveReadyWaiters(false);
    finishPendingJump({ status: 'incomplete', reason: 'preview_sync_closed' });
    const socket = activeSocket;
    activeSocket = null;
    if (socket) void socket.close().catch(() => {});
  }

  return { waitReady, jump, close };
}
