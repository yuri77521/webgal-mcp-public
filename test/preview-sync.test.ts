import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '../src/errors.js';
import { syncTerrePreview } from '../src/terre.js';
import type { ProjectConfig } from '../src/types.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const V1_PROTOCOL = 'webgal-editor-preview-sync.v1';

const servers = new Set<Server>();
const sockets = new Set<Duplex>();
const tempRoots = new Set<string>();

afterEach(async () => {
  for (const socket of sockets) {
    socket.destroy();
  }
  sockets.clear();

  for (const server of servers) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  servers.clear();

  for (const root of tempRoots) {
    await rm(root, { recursive: true, force: true });
  }
  tempRoots.clear();
});

describe('syncTerrePreview', () => {
  it('negotiates V1 protocol, sends exact payload, ignores broadcasts, and returns honest result', async () => {
    const root = await createProjectRoot();
    const content = 'Intro line 1;\nIntro line 2;\n';
    const expectedRevision = await writeScene(root, 'chapter/intro.txt', content);
    const receivedMessages: unknown[] = [];

    const stub = await startTerreStub({
      root,
      gameDir: 'demo',
      onWsUpgrade: ({ socket, protocol, reqUrl }) => {
        expect(reqUrl).toBe('/api/webgalsync');
        expect(protocol).toBe(V1_PROTOCOL);
        return {
          acceptProtocol: V1_PROTOCOL,
          onTextMessage: (text) => {
            const parsed = JSON.parse(text) as Record<string, unknown>;
            receivedMessages.push(parsed);
            socket.write(
              encodeServerTextFrame(
                JSON.stringify({
                  kind: 'event',
                  type: 'preview.event.heartbeat',
                  payload: { ok: true },
                }),
              ),
            );
            socket.write(
              encodeServerTextFrame(
                JSON.stringify({
                  kind: 'response',
                  type: 'preview.command.sync-scene',
                  requestId: 'other-request-id',
                }),
              ),
            );
            socket.write(
              encodeServerTextFrame(
                JSON.stringify({
                  kind: 'response',
                  type: 'preview.command.sync-scene',
                  requestId: parsed.requestId,
                }),
              ),
            );
          },
        };
      },
    });

    const result = await syncTerrePreview(
      project(root, stub.baseUrl, 'demo'),
      'chapter/intro.txt',
      2,
    );

    expect(receivedMessages).toHaveLength(1);
    const sent = receivedMessages[0] as Record<string, unknown>;
    expect(sent).toMatchObject({
      kind: 'request',
      type: 'preview.command.sync-scene',
      payload: {
        sceneName: 'chapter/intro.txt',
        sentenceId: 2,
      },
    });
    expect(typeof sent.requestId).toBe('string');
    expect((sent.requestId as string).length).toBeGreaterThan(0);

    expect(result).toEqual({
      projectId: 'demo',
      scene: 'chapter/intro.txt',
      line: 2,
      sentenceId: 2,
      revision: expectedRevision,
      dispatched: true,
      deliveryConfirmed: false,
      previewTabVerified: false,
      targetScope: 'terre-active-or-all-broadcast',
      source: 'disk',
      protocol: V1_PROTOCOL,
      warnings: [
        'Terre ACK only confirms the backend accepted the command; it does not prove a preview tab is open or finished jumping.',
        'Without gameId scoping, Terre forwards to the active editor preview or broadcasts to all connected non-dedicated preview tabs.',
        'Preview sync reads saved scene files on disk and does not include unsaved Terre editor buffers.',
      ],
    });
    expect(JSON.stringify(result)).not.toContain(root);
    expect(stub.wsConnections).toBe(1);
  });

  it('rejects unconfigured URL/mapping, non-loopback URL, and unverified/mismatched mapping without opening WS', async () => {
    const root = await createProjectRoot();
    const otherRoot = await createProjectRoot();
    await writeScene(root, 'start.txt', 'Line 1;\n');

    await expect(
      syncTerrePreview({ id: 'demo', root, terreGameDir: 'demo' }, 'start.txt', 1),
    ).rejects.toMatchObject({ code: 'CONFIG_REQUIRED' });

    await expect(
      syncTerrePreview({ id: 'demo', root, terreUrl: 'http://127.0.0.1:3001' }, 'start.txt', 1),
    ).rejects.toMatchObject({ code: 'CONFIG_REQUIRED' });

    await expect(
      syncTerrePreview(
        { id: 'demo', root, terreUrl: 'http://example.com:3001', terreGameDir: 'demo' },
        'start.txt',
        1,
      ),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID' });

    const mismatchStub = await startTerreStub({
      root,
      gameDir: 'demo',
      mappingDirPath: join(otherRoot, 'game', 'scene'),
    });
    await expect(
      syncTerrePreview(project(root, mismatchStub.baseUrl, 'demo'), 'start.txt', 1),
    ).rejects.toMatchObject({ code: 'TERRE_MAPPING_UNVERIFIED' });
    expect(mismatchStub.wsConnections).toBe(0);

    const unverifiedStub = await startTerreStub({
      root,
      gameDir: 'demo',
      mappingDirPath: 'relative/game/scene',
    });
    await expect(
      syncTerrePreview(project(root, unverifiedStub.baseUrl, 'demo'), 'start.txt', 1),
    ).rejects.toMatchObject({ code: 'TERRE_MAPPING_UNVERIFIED' });
    expect(unverifiedStub.wsConnections).toBe(0);
  });

  it('refuses fail-closed without opening WS when /api/test and /api-json fail even if readGameAssets matches', async () => {
    const root = await createProjectRoot();
    await writeScene(root, 'start.txt', 'Line 1;\n');

    const incompatibleStub = await startTerreStub({
      root,
      gameDir: 'demo',
      apiTest: { status: 404, body: 'not found' },
      openApi: { status: 200, body: '{invalid' },
    });

    await expect(
      syncTerrePreview(project(root, incompatibleStub.baseUrl, 'demo'), 'start.txt', 1),
    ).rejects.toMatchObject({ code: 'TERRE_INCOMPATIBLE' });
    expect(incompatibleStub.wsConnections).toBe(0);
  });

  it('counts bare CR line endings accurately when validating line range', async () => {
    const root = await createProjectRoot();
    await writeScene(root, 'two-lines-cr.txt', 'a\rb\r');

    const stub = await startTerreStub({
      root,
      gameDir: 'demo',
      onWsUpgrade: ({ socket }) => ({
        acceptProtocol: V1_PROTOCOL,
        onTextMessage: (text) => {
          const parsed = JSON.parse(text) as { requestId: string };
          socket.write(
            encodeServerTextFrame(
              JSON.stringify({
                kind: 'response',
                type: 'preview.command.sync-scene',
                requestId: parsed.requestId,
              }),
            ),
          );
        },
      }),
    });
    const cfg = project(root, stub.baseUrl, 'demo');

    await expect(syncTerrePreview(cfg, 'two-lines-cr.txt', 3)).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
    expect(stub.wsConnections).toBe(0);

    const result = await syncTerrePreview(cfg, 'two-lines-cr.txt', 2);
    expect(result).toMatchObject({ dispatched: true, line: 2, sentenceId: 2 });
    expect(stub.wsConnections).toBe(1);
  });

  it('rejects invalid scene paths, missing/empty files, and out-of-range lines including trailing newline counting', async () => {
    const root = await createProjectRoot();
    await writeScene(root, 'two-lines.txt', 'a\nb\n');
    await writeScene(root, 'two-lines-crlf.txt', 'a\r\nb\r\n');
    await writeScene(root, 'empty.txt', '');

    const stub = await startTerreStub({
      root,
      gameDir: 'demo',
      onWsUpgrade: () => ({
        acceptProtocol: V1_PROTOCOL,
        onTextMessage: () => undefined,
      }),
    });
    const cfg = project(root, stub.baseUrl, 'demo');

    await expect(syncTerrePreview(cfg, '../evil.txt', 1)).rejects.toMatchObject({ code: 'PATH_INVALID' });
    await expect(syncTerrePreview(cfg, '', 1)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(syncTerrePreview(cfg, 'scene.md', 1)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(syncTerrePreview(cfg, 'missing.txt', 1)).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' });
    await expect(syncTerrePreview(cfg, 'empty.txt', 1)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(syncTerrePreview(cfg, 'two-lines.txt', 0)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(syncTerrePreview(cfg, 'two-lines.txt', -1)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(syncTerrePreview(cfg, 'two-lines.txt', 1.5)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(syncTerrePreview(cfg, 'two-lines.txt', 3)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(syncTerrePreview(cfg, 'two-lines-crlf.txt', 3)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(stub.wsConnections).toBe(0);
  });

  it.each([
    { label: 'omits subprotocol', acceptProtocol: undefined },
    { label: 'returns wrong subprotocol', acceptProtocol: 'legacy.v0' },
  ])('throws PREVIEW_SYNC_UNSUPPORTED with honest message when server $label', async ({ acceptProtocol }) => {
    const root = await createProjectRoot();
    await writeScene(root, 'start.txt', 'a\n');

    const stub = await startTerreStub({
      root,
      gameDir: 'demo',
      onWsUpgrade: () => ({
        acceptProtocol,
        onTextMessage: () => undefined,
      }),
    });

    await expect(
      syncTerrePreview(project(root, stub.baseUrl, 'demo'), 'start.txt', 1),
    ).rejects.toMatchObject({
      code: 'PREVIEW_SYNC_UNSUPPORTED',
      message: expect.stringContaining('connection dropped, endpoint unavailable, or preview sync V1 subprotocol not negotiated'),
    });
    expect(stub.wsConnections).toBe(1);
  });

  it('throws PREVIEW_SYNC_UNSUPPORTED with honest message when upgrade returns HTTP 404', async () => {
    const root = await createProjectRoot();
    await writeScene(root, 'start.txt', 'a\n');

    const stub = await startTerreStub({
      root,
      gameDir: 'demo',
      rejectUpgradeStatus: 404,
    });

    await expect(
      syncTerrePreview(project(root, stub.baseUrl, 'demo'), 'start.txt', 1),
    ).rejects.toMatchObject({
      code: 'PREVIEW_SYNC_UNSUPPORTED',
      message: expect.stringContaining('connection dropped, endpoint unavailable, or preview sync V1 subprotocol not negotiated'),
    });
    expect(stub.wsConnections).toBe(1);
  });

  it('throws PREVIEW_SYNC_FAILED and sanitizes error responses from Terre', async () => {
    const root = await createProjectRoot();
    await writeScene(root, 'start.txt', 'a\n');

    const leakingStub = await startTerreStub({
      root,
      gameDir: 'demo',
      onWsUpgrade: ({ socket }) => ({
        acceptProtocol: V1_PROTOCOL,
        onTextMessage: (text) => {
          const parsed = JSON.parse(text) as { requestId: string };
          socket.write(
            encodeServerTextFrame(
              JSON.stringify({
                kind: 'error',
                type: 'preview.command.sync-scene',
                requestId: parsed.requestId,
                message: `Cannot open ${join(root, 'game', 'scene', 'start.txt')}`,
              }),
            ),
          );
        },
      }),
    });

    let caught: unknown;
    try {
      await syncTerrePreview(project(root, leakingStub.baseUrl, 'demo'), 'start.txt', 1);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).code).toBe('PREVIEW_SYNC_FAILED');
    expect((caught as AppError).message).not.toContain(root);

    const safeErrorStub = await startTerreStub({
      root,
      gameDir: 'demo',
      onWsUpgrade: ({ socket }) => ({
        acceptProtocol: V1_PROTOCOL,
        onTextMessage: (text) => {
          const parsed = JSON.parse(text) as { requestId: string };
          socket.write(
            encodeServerTextFrame(
              JSON.stringify({
                kind: 'error',
                type: 'preview.command.sync-scene',
                requestId: parsed.requestId,
                message: 'scene busy',
              }),
            ),
          );
        },
      }),
    });

    await expect(
      syncTerrePreview(project(root, safeErrorStub.baseUrl, 'demo'), 'start.txt', 1),
    ).rejects.toMatchObject({
      code: 'PREVIEW_SYNC_FAILED',
      message: expect.stringContaining('scene busy'),
    });
  });

  it.each([
    { label: 'quoted POSIX path', raw: 'Cannot open "/Users/alice/other-game/start.txt"' },
    { label: 'equals-delimited POSIX path', raw: 'path=/home/bob/secret/file' },
    { label: 'Bearer token', raw: 'Bearer tok_secret' },
    { label: 'home path', raw: '~/secret/file' },
    { label: 'URL query secret', raw: 'request failed for /api/sync?token=abc123' },
  ])('redacts sensitive remote error message: $label', async ({ raw }) => {
    const root = await createProjectRoot();
    await writeScene(root, 'start.txt', 'a\n');

    const stub = await startTerreStub({
      root,
      gameDir: 'demo',
      onWsUpgrade: ({ socket }) => ({
        acceptProtocol: V1_PROTOCOL,
        onTextMessage: (text) => {
          const parsed = JSON.parse(text) as { requestId: string };
          socket.write(
            encodeServerTextFrame(
              JSON.stringify({
                kind: 'error',
                type: 'preview.command.sync-scene',
                requestId: parsed.requestId,
                message: raw,
              }),
            ),
          );
        },
      }),
    });

    await expect(
      syncTerrePreview(project(root, stub.baseUrl, 'demo'), 'start.txt', 1),
    ).rejects.toMatchObject({
      code: 'PREVIEW_SYNC_FAILED',
      message: 'Terre rejected the preview sync command.',
    });
  });

  it('ignores error frames whose type does not match preview sync command', async () => {
    const root = await createProjectRoot();
    await writeScene(root, 'start.txt', 'a\n');

    const stub = await startTerreStub({
      root,
      gameDir: 'demo',
      onWsUpgrade: ({ socket }) => ({
        acceptProtocol: V1_PROTOCOL,
        onTextMessage: (text) => {
          const parsed = JSON.parse(text) as { requestId: string };
          socket.write(
            encodeServerTextFrame(
              JSON.stringify({
                kind: 'error',
                type: 'other.command.unrelated',
                requestId: parsed.requestId,
                message: 'unrelated error',
              }),
            ),
          );
          socket.write(
            encodeServerTextFrame(
              JSON.stringify({
                kind: 'response',
                type: 'preview.command.sync-scene',
                requestId: parsed.requestId,
              }),
            ),
          );
        },
      }),
    });

    const result = await syncTerrePreview(project(root, stub.baseUrl, 'demo'), 'start.txt', 1);
    expect(result.dispatched).toBe(true);
  });

  it('throws PREVIEW_SYNC_FAILED on oversized binary WS frame (> 64 KiB)', async () => {
    const root = await createProjectRoot();
    await writeScene(root, 'start.txt', 'a\n');

    const stub = await startTerreStub({
      root,
      gameDir: 'demo',
      onWsUpgrade: ({ socket }) => ({
        acceptProtocol: V1_PROTOCOL,
        onTextMessage: () => {
          socket.write(encodeServerBinaryFrame(Buffer.alloc(64 * 1024 + 1, 0x42)));
        },
      }),
    });

    await expect(
      syncTerrePreview(project(root, stub.baseUrl, 'demo'), 'start.txt', 1),
    ).rejects.toMatchObject({ code: 'PREVIEW_SYNC_FAILED' });
  });

  it('throws PREVIEW_SYNC_FAILED on abrupt WS close', async () => {
    const root = await createProjectRoot();
    await writeScene(root, 'start.txt', 'a\n');

    const stub = await startTerreStub({
      root,
      gameDir: 'demo',
      onWsUpgrade: ({ socket }) => ({
        acceptProtocol: V1_PROTOCOL,
        onTextMessage: () => {
          socket.destroy();
        },
      }),
    });

    await expect(
      syncTerrePreview(project(root, stub.baseUrl, 'demo'), 'start.txt', 1),
    ).rejects.toMatchObject({ code: 'PREVIEW_SYNC_FAILED' });
  });

  it('throws PREVIEW_SYNC_FAILED on oversized WS frame (> 64 KiB)', async () => {
    const root = await createProjectRoot();
    await writeScene(root, 'start.txt', 'a\n');

    const stub = await startTerreStub({
      root,
      gameDir: 'demo',
      onWsUpgrade: ({ socket }) => ({
        acceptProtocol: V1_PROTOCOL,
        onTextMessage: (text) => {
          const parsed = JSON.parse(text) as { requestId: string };
          const payload = JSON.stringify({
            kind: 'response',
            type: 'preview.command.sync-scene',
            requestId: parsed.requestId,
            padding: 'x'.repeat(64 * 1024 + 1),
          });
          socket.write(encodeServerTextFrame(payload));
        },
      }),
    });

    await expect(
      syncTerrePreview(project(root, stub.baseUrl, 'demo'), 'start.txt', 1),
    ).rejects.toMatchObject({ code: 'PREVIEW_SYNC_FAILED' });
  });

  it('throws PREVIEW_SYNC_FAILED on timeout when server never replies', async () => {
    const root = await createProjectRoot();
    await writeScene(root, 'start.txt', 'a\n');

    const stub = await startTerreStub({
      root,
      gameDir: 'demo',
      onWsUpgrade: () => ({
        acceptProtocol: V1_PROTOCOL,
        onTextMessage: () => undefined,
      }),
    });

    await expect(
      syncTerrePreview(project(root, stub.baseUrl, 'demo'), 'start.txt', 1),
    ).rejects.toMatchObject({ code: 'PREVIEW_SYNC_FAILED' });
  }, 10000);
});

async function createProjectRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'webgal-mcp-preview-sync-')));
  tempRoots.add(root);
  await mkdir(join(root, 'game', 'scene'), { recursive: true });
  return root;
}

async function writeScene(root: string, relativeScene: string, content: string): Promise<string> {
  const fullPath = join(root, 'game', 'scene', ...relativeScene.split('/'));
  await mkdir(join(fullPath, '..'), { recursive: true });
  const bytes = Buffer.from(content, 'utf8');
  await writeFile(fullPath, bytes);
  return createHash('sha256').update(bytes).digest('hex');
}

function project(root: string, terreUrl: string, terreGameDir: string): ProjectConfig {
  return { id: 'demo', root, terreUrl, terreGameDir };
}

function compatibleOpenApi(): object {
  return {
    openapi: '3.0.0',
    info: { title: 'WebGAL Terre API', version: '1.0' },
    paths: {
      '/api/test': { get: {} },
      '/api/manageGame/readGameAssets/{readDirPath}': { get: {} },
    },
  };
}

interface WsUpgradeContext {
  socket: Duplex;
  protocol: string | undefined;
  reqUrl: string;
}

interface WsUpgradeHandler {
  acceptProtocol: string | undefined;
  onTextMessage: (text: string) => void;
}

async function startTerreStub(options: {
  root: string;
  gameDir: string;
  mappingDirPath?: string;
  apiTest?: { status: number; body: string };
  openApi?: { status: number; body: string };
  rejectUpgradeStatus?: number;
  onWsUpgrade?: (ctx: WsUpgradeContext) => WsUpgradeHandler;
}): Promise<{ baseUrl: string; get wsConnections(): number }> {
  let wsConnections = 0;

  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (pathname === '/api/test') {
      res.writeHead(options.apiTest?.status ?? 200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(options.apiTest?.body ?? 'WebGAL Terre Application API Test OK');
      return;
    }
    if (pathname === '/api-json') {
      res.writeHead(options.openApi?.status ?? 200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(options.openApi?.body ?? JSON.stringify(compatibleOpenApi()));
      return;
    }
    if (
      pathname ===
      `/api/manageGame/readGameAssets/${encodeURIComponent(options.gameDir)}/game/scene`
    ) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          readDirPath: `${options.gameDir}/game/scene`,
          dirPath: options.mappingDirPath ?? join(options.root, 'game', 'scene'),
          dirInfo: [],
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
    wsConnections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);

    if (options.rejectUpgradeStatus) {
      socket.end(`HTTP/1.1 ${options.rejectUpgradeStatus} Not Found\r\nConnection: close\r\n\r\n`);
      return;
    }

    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string') {
      socket.destroy();
      return;
    }

    const requestedProtocol = req.headers['sec-websocket-protocol'];
    const handler = options.onWsUpgrade?.({
      socket,
      protocol: typeof requestedProtocol === 'string' ? requestedProtocol : undefined,
      reqUrl: req.url ?? '',
    });

    const accept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
    const headers = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
    ];
    if (handler?.acceptProtocol) {
      headers.push(`Sec-WebSocket-Protocol: ${handler.acceptProtocol}`);
    }
    socket.write(`${headers.join('\r\n')}\r\n\r\n`);

    let buffer: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const decoded = decodeClientFrames(buffer);
      buffer = decoded.remaining;
      for (const frame of decoded.frames) {
        if (frame.opcode === 0x1) {
          handler?.onTextMessage(frame.payload.toString('utf8'));
        } else if (frame.opcode === 0x8) {
          socket.end();
        }
      }
    });
  });

  servers.add(server);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Stub server did not expose a TCP address.');
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    get wsConnections() {
      return wsConnections;
    },
  };
}

function decodeClientFrames(input: Buffer): {
  frames: Array<{ opcode: number; payload: Buffer }>;
  remaining: Buffer;
} {
  const frames: Array<{ opcode: number; payload: Buffer }> = [];
  let offset = 0;

  while (offset + 2 <= input.length) {
    const first = input[offset];
    const second = input[offset + 1];
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let payloadLength = second & 0x7f;
    let headerLength = 2;

    if (payloadLength === 126) {
      if (offset + 4 > input.length) break;
      payloadLength = input.readUInt16BE(offset + 2);
      headerLength = 4;
    } else if (payloadLength === 127) {
      if (offset + 10 > input.length) break;
      const bigLen = input.readBigUInt64BE(offset + 2);
      payloadLength = Number(bigLen);
      headerLength = 10;
    }

    const maskLength = masked ? 4 : 0;
    const frameLength = headerLength + maskLength + payloadLength;
    if (offset + frameLength > input.length) break;

    const payloadStart = offset + headerLength + maskLength;
    const rawPayload = Buffer.from(input.subarray(payloadStart, payloadStart + payloadLength));
    if (masked) {
      const mask = input.subarray(offset + headerLength, offset + headerLength + 4);
      for (let i = 0; i < rawPayload.length; i += 1) {
        rawPayload[i] ^= mask[i % 4];
      }
    }

    frames.push({ opcode, payload: rawPayload });
    offset += frameLength;
  }

  return { frames, remaining: input.subarray(offset) };
}

function encodeServerFrame(opcode: number, payload: Buffer): Buffer {
  const firstByte = 0x80 | opcode;
  if (payload.length <= 125) {
    const header = Buffer.allocUnsafe(2);
    header[0] = firstByte;
    header[1] = payload.length;
    return Buffer.concat([header, payload]);
  }
  if (payload.length <= 65535) {
    const header = Buffer.allocUnsafe(4);
    header[0] = firstByte;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.allocUnsafe(10);
  header[0] = firstByte;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(payload.length), 2);
  return Buffer.concat([header, payload]);
}

function encodeServerTextFrame(text: string): Buffer {
  return encodeServerFrame(0x1, Buffer.from(text, 'utf8'));
}

function encodeServerBinaryFrame(payload: Buffer): Buffer {
  return encodeServerFrame(0x2, payload);
}
