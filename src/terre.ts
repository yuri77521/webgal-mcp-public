import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http';
import { isAbsolute, resolve } from 'node:path';
import { AppError } from './errors.js';
import { readText, validateRelativePath } from './filesystem.js';
import { LIMITS, type ProjectConfig } from './types.js';

const API_TEST_SIGNATURE = 'WebGAL Terre Application API Test OK';
const OPENAPI_TITLE = 'WebGAL Terre API';
const PREVIEW_SYNC_PROTOCOL = 'webgal-editor-preview-sync.v1';
const PREVIEW_SYNC_PATH = '/api/webgalsync';
const PREVIEW_SYNC_TYPE = 'preview.command.sync-scene';
const MAX_WS_MESSAGE_BYTES = 64 * 1024;
const PREVIEW_SYNC_WARNINGS = Object.freeze([
  'Terre ACK only confirms the backend accepted the command; it does not prove a preview tab is open or finished jumping.',
  'Without gameId scoping, Terre forwards to the active editor preview or broadcasts to all connected non-dedicated preview tabs.',
  'Preview sync reads saved scene files on disk and does not include unsaved Terre editor buffers.',
]);
const LOOPBACK_ROOT_URL =
  /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?\/?$/i;

export type TerreCapabilityState = 'available' | 'unavailable' | 'unknown';
export type TerreCompatibility = 'compatible' | 'incompatible' | 'unknown';
export type TerreConnectionStatus = 'not_configured' | 'no_response' | 'responded';
export type TerreMappingStatus = 'not_configured' | 'unverified' | 'mismatch' | 'verified';

export interface TerreCapabilities {
  apiTest: TerreCapabilityState;
  openApi: TerreCapabilityState;
  readGameAssets: TerreCapabilityState;
  preview: TerreCapabilityState;
  previewSync: TerreCapabilityState;
}

export interface PreviewSyncResult {
  projectId: string;
  scene: string;
  line: number;
  sentenceId: number;
  revision: string;
  dispatched: true;
  deliveryConfirmed: false;
  previewTabVerified: false;
  targetScope: 'terre-active-or-all-broadcast';
  source: 'disk';
  protocol: 'webgal-editor-preview-sync.v1';
  warnings: string[];
}

export interface TerreInspection {
  reachable: boolean;
  connectionStatus: TerreConnectionStatus;
  compatibility: TerreCompatibility;
  capabilities: TerreCapabilities;
  mappingVerified: boolean;
  mappingStatus: TerreMappingStatus;
  version: 'unknown';
}

type RequestFailureKind = 'network' | 'timeout' | 'too_large';

class TerreRequestError extends Error {
  constructor(
    readonly kind: RequestFailureKind,
    readonly responded: boolean,
  ) {
    super(kind);
    this.name = 'TerreRequestError';
  }
}

interface HttpTextResponse {
  status: number;
  body: string;
}

interface ReadGameAssetsResponse {
  readDirPath: string;
  dirPath: string;
  dirInfo: unknown[];
}

export function normalizeTerreUrl(input: string): string {
  if (
    typeof input !== 'string' ||
    input.length === 0 ||
    input !== input.trim() ||
    input.includes('\\') ||
    input.includes('%') ||
    !LOOPBACK_ROOT_URL.test(input)
  ) {
    throw invalidTerreUrl();
  }

  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw invalidTerreUrl();
  }

  if (
    parsed.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== '' ||
    parsed.pathname !== '/'
  ) {
    throw invalidTerreUrl();
  }

  return parsed.origin;
}

async function probeApi(baseUrl: string) {
  let apiTestResponse: HttpTextResponse;
  try {
    apiTestResponse = await getText(baseUrl, '/api/test');
  } catch (error) {
    const responded = error instanceof TerreRequestError && error.responded;
    return { failed: true, responded } as const;
  }

  const apiTestOk =
    apiTestResponse.status === 200 && apiTestResponse.body === API_TEST_SIGNATURE;

  let openApiOk = false;
  try {
    const openApiResponse = await getText(baseUrl, '/api-json');
    openApiOk =
      openApiResponse.status === 200 && isCompatibleOpenApi(openApiResponse.body);
  } catch {
    // A failed OpenAPI check still allows inspection of the individual mapping.
  }
  return { failed: false, apiTestOk, openApiOk } as const;
}

// One cache per diagnostic run. Share in-flight probes, never project mappings.
export function createTerreBatchInspector() {
  const probes = new Map<string, ReturnType<typeof probeApi>>();
  return (project: ProjectConfig) => inspectTerre(project, baseUrl => {
    const existing = probes.get(baseUrl);
    if (existing) return existing;
    const pending = probeApi(baseUrl);
    probes.set(baseUrl, pending);
    return pending;
  });
}

export async function inspectTerre(project: ProjectConfig, probe = probeApi): Promise<TerreInspection> {
  const hasMapping = Boolean(project.terreGameDir?.trim());
  const capabilities = initialCapabilities(hasMapping);
  let mappingStatus: TerreMappingStatus = hasMapping ? 'unverified' : 'not_configured';

  if (!project.terreUrl?.trim()) {
    capabilities.previewSync = 'unavailable';
    return inspectionResult('not_configured', capabilities, mappingStatus);
  }

  const baseUrl = normalizeTerreUrl(project.terreUrl);

  const health = await probe(baseUrl);
  if (health.failed) {
    capabilities.apiTest = 'unavailable';
    if (!health.responded) {
      capabilities.previewSync = 'unavailable';
    }
    return inspectionResult(health.responded ? 'responded' : 'no_response', capabilities,
      mappingStatus, health.responded ? 'incompatible' : 'unknown');
  }
  const { apiTestOk, openApiOk } = health;
  capabilities.apiTest = apiTestOk ? 'available' : 'unavailable';
  capabilities.openApi = openApiOk ? 'available' : 'unavailable';

  if (hasMapping) {
    const encodedGameDir = encodeURIComponent(project.terreGameDir!);
    try {
      const response = await getText(
        baseUrl,
        `/api/manageGame/readGameAssets/${encodedGameDir}/game/scene`,
      );
      const listing =
        response.status === 200 ? parseReadGameAssets(response.body) : undefined;

      if (!listing) {
        capabilities.readGameAssets = 'unavailable';
      } else {
        capabilities.readGameAssets = 'available';
        mappingStatus = await checkSceneMapping(project, listing);
      }
    } catch {
      capabilities.readGameAssets = 'unavailable';
    }
  }

  const requiredApisOk = apiTestOk && openApiOk;
  const readAssetsOk =
    !hasMapping || capabilities.readGameAssets === 'available';
  const compatibility =
    requiredApisOk && readAssetsOk ? 'unknown' : 'incompatible';

  return inspectionResult(
    'responded',
    capabilities,
    mappingStatus,
    compatibility,
  );
}

export function previewUrl(project: ProjectConfig): string {
  if (!project.terreUrl?.trim() || !project.terreGameDir?.trim()) {
    throw new AppError(
      'CONFIG_REQUIRED',
      'Terre URL and game directory mapping are required.',
    );
  }

  const baseUrl = normalizeTerreUrl(project.terreUrl);
  return `${baseUrl}/games/${encodeURIComponent(project.terreGameDir)}/`;
}

export async function syncTerrePreview(
  project: ProjectConfig,
  scene: string,
  line: number,
): Promise<PreviewSyncResult> {
  if (!project.terreUrl?.trim() || !project.terreGameDir?.trim()) {
    throw new AppError(
      'CONFIG_REQUIRED',
      'Terre URL and game directory mapping are required.',
    );
  }

  const baseUrl = normalizeTerreUrl(project.terreUrl);
  const validatedScene = validateRelativePath(scene);
  if (!validatedScene || !validatedScene.toLowerCase().endsWith('.txt')) {
    throw new AppError(
      'INVALID_ARGUMENT',
      'Scene paths must end with .txt and be relative to game/scene.',
    );
  }

  const doc = await readText(project.root, `game/scene/${validatedScene}`);
  const lineCount = countSceneLines(doc.text);
  if (lineCount === 0) {
    throw new AppError(
      'INVALID_ARGUMENT',
      'Scene file is empty and has no valid lines.',
    );
  }
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1 || line > lineCount) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `Line must be a safe integer between 1 and ${lineCount}.`,
    );
  }

  const inspection = await inspectTerre(project);
  if (!inspection.mappingVerified) {
    throw new AppError(
      'TERRE_MAPPING_UNVERIFIED',
      `Terre mapping is not verified (${inspection.mappingStatus}).`,
    );
  }
  if (
    inspection.compatibility === 'incompatible' ||
    inspection.capabilities.apiTest !== 'available' ||
    inspection.capabilities.openApi !== 'available' ||
    inspection.capabilities.readGameAssets !== 'available'
  ) {
    throw new AppError(
      'TERRE_INCOMPATIBLE',
      `Terre compatibility check failed (${inspection.compatibility}; apiTest=${inspection.capabilities.apiTest}, openApi=${inspection.capabilities.openApi}, readGameAssets=${inspection.capabilities.readGameAssets}).`,
    );
  }

  const rootVariants = await resolveRootVariants(project.root);
  const wsUrl = `${baseUrl.replace(/^http:/i, 'ws:')}${PREVIEW_SYNC_PATH}`;
  await dispatchPreviewSync(wsUrl, validatedScene, line, rootVariants);

  return {
    projectId: project.id,
    scene: validatedScene,
    line,
    sentenceId: line,
    revision: doc.revision,
    dispatched: true,
    deliveryConfirmed: false,
    previewTabVerified: false,
    targetScope: 'terre-active-or-all-broadcast',
    source: 'disk',
    protocol: PREVIEW_SYNC_PROTOCOL,
    warnings: [...PREVIEW_SYNC_WARNINGS],
  };
}

function countSceneLines(text: string): number {
  if (text.length === 0) return 0;
  const lines = text.split(/\r\n|\n|\r/);
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.length;
}

const PRE_OPEN_WS_ERROR_MESSAGE =
  'WebSocket upgrade to Terre preview sync failed: connection dropped, endpoint unavailable, or preview sync V1 subprotocol not negotiated.';

function dispatchPreviewSync(
  wsUrl: string,
  sceneName: string,
  sentenceId: number,
  rootVariants: string[],
): Promise<void> {
  const requestId = randomUUID();

  return new Promise<void>((resolvePromise, rejectPromise) => {
    let ws: WebSocket | undefined;
    let opened = false;
    let settled = false;

    const cleanup = (): void => {
      clearTimeout(timer);
      if (!ws) return;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      } catch {
        // Best-effort cleanup.
      }
    };

    const resolveOnce = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise();
    };

    const rejectOnce = (error: AppError): void => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(error);
    };

    const timer = setTimeout(() => {
      rejectOnce(
        new AppError(
          'PREVIEW_SYNC_FAILED',
          'Timed out waiting for Terre preview sync acknowledgement.',
        ),
      );
    }, LIMITS.timeoutMs);

    try {
      ws = new WebSocket(wsUrl, PREVIEW_SYNC_PROTOCOL);
    } catch {
      rejectOnce(
        new AppError(
          'PREVIEW_SYNC_FAILED',
          'Failed to open WebSocket connection to Terre.',
        ),
      );
      return;
    }

    ws.onopen = () => {
      if (settled || !ws) return;
      opened = true;
      if (ws.protocol !== PREVIEW_SYNC_PROTOCOL) {
        rejectOnce(
          new AppError(
            'PREVIEW_SYNC_UNSUPPORTED',
            'Terre server did not negotiate the preview sync V1 subprotocol.',
          ),
        );
        return;
      }
      try {
        ws.send(
          JSON.stringify({
            kind: 'request',
            type: PREVIEW_SYNC_TYPE,
            requestId,
            payload: {
              sceneName,
              sentenceId,
            },
          }),
        );
      } catch {
        rejectOnce(
          new AppError(
            'PREVIEW_SYNC_FAILED',
            'Failed to send preview sync command to Terre.',
          ),
        );
      }
    };

    ws.onmessage = (event: MessageEvent) => {
      if (settled) return;
      const data: unknown = event.data;
      if (typeof data !== 'string') {
        const size =
          data instanceof ArrayBuffer
            ? data.byteLength
            : ArrayBuffer.isView(data)
              ? data.byteLength
              : typeof Blob !== 'undefined' && data instanceof Blob
                ? data.size
                : 0;
        if (size > MAX_WS_MESSAGE_BYTES) {
          rejectOnce(
            new AppError(
              'PREVIEW_SYNC_FAILED',
              'Received oversized WebSocket message from Terre.',
            ),
          );
        }
        return;
      }
      if (Buffer.byteLength(data, 'utf8') > MAX_WS_MESSAGE_BYTES) {
        rejectOnce(
          new AppError(
            'PREVIEW_SYNC_FAILED',
            'Received oversized WebSocket message from Terre.',
          ),
        );
        return;
      }

      const message = parseJson(data);
      if (!isRecord(message) || message.requestId !== requestId) {
        return;
      }

      if (message.kind === 'response' && message.type === PREVIEW_SYNC_TYPE) {
        resolveOnce();
        return;
      }

      if (
        message.kind === 'error' &&
        (message.type === undefined || message.type === PREVIEW_SYNC_TYPE)
      ) {
        rejectOnce(
          new AppError(
            'PREVIEW_SYNC_FAILED',
            sanitizeRemoteErrorMessage(message, rootVariants),
          ),
        );
      }
    };

    ws.onerror = () => {
      if (!opened) {
        rejectOnce(
          new AppError(
            'PREVIEW_SYNC_UNSUPPORTED',
            PRE_OPEN_WS_ERROR_MESSAGE,
          ),
        );
        return;
      }
      rejectOnce(
        new AppError(
          'PREVIEW_SYNC_FAILED',
          'WebSocket error occurred while waiting for Terre preview sync.',
        ),
      );
    };

    ws.onclose = () => {
      if (!opened) {
        rejectOnce(
          new AppError(
            'PREVIEW_SYNC_UNSUPPORTED',
            PRE_OPEN_WS_ERROR_MESSAGE,
          ),
        );
        return;
      }
      rejectOnce(
        new AppError(
          'PREVIEW_SYNC_FAILED',
          'WebSocket connection closed before Terre acknowledged preview sync.',
        ),
      );
    };
  });
}

async function resolveRootVariants(projectRoot: string): Promise<string[]> {
  const resolved = resolve(projectRoot);
  const variants = new Set<string>([resolved.replaceAll('\\', '/').toLowerCase()]);
  try {
    const real = await realpath(resolved);
    variants.add(real.replaceAll('\\', '/').toLowerCase());
  } catch {
    // Best-effort realpath lookup.
  }
  return [...variants];
}

function sanitizeRemoteErrorMessage(
  value: Record<string, unknown>,
  rootVariants: string[],
): string {
  const rawCandidate =
    typeof value.message === 'string'
      ? value.message
      : isRecord(value.error) && typeof value.error.message === 'string'
        ? value.error.message
        : typeof value.error === 'string'
          ? value.error
          : '';
  const cleaned = rawCandidate.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!cleaned) {
    return 'Terre rejected the preview sync command.';
  }
  const comparable = cleaned.replaceAll('\\', '/').toLowerCase();
  if (
    rootVariants.some((variant) => comparable.includes(variant)) ||
    /[a-z]:[\\/]/i.test(cleaned) ||
    /\\\\[^\\\s]+\\/.test(cleaned) ||
    /(?:^|[\s"'`(=:])\/(?:[^\s/"'`)=]+\/)+[^\s"'`)]*/.test(cleaned) ||
    /(?:^|[\s"'`(=:])~[\\/][^\s"'`)]*/.test(cleaned) ||
    /\bbearer\s+\S+/i.test(cleaned) ||
    /[?&](?:token|key|secret|password|auth)=/i.test(cleaned)
  ) {
    return 'Terre rejected the preview sync command.';
  }
  return cleaned.length > 200
    ? `Terre rejected the preview sync command: ${cleaned.slice(0, 200)}...`
    : `Terre rejected the preview sync command: ${cleaned}`;
}

function invalidTerreUrl(): AppError {
  return new AppError(
    'CONFIG_INVALID',
    'Terre URL must be an HTTP loopback root URL without credentials, query, fragment, or encoded path.',
  );
}

function initialCapabilities(hasMapping: boolean): TerreCapabilities {
  return {
    apiTest: 'unknown',
    openApi: 'unknown',
    readGameAssets: hasMapping ? 'unknown' : 'unavailable',
    preview: hasMapping ? 'unknown' : 'unavailable',
    previewSync: hasMapping ? 'unknown' : 'unavailable',
  };
}

function inspectionResult(
  connectionStatus: TerreConnectionStatus,
  capabilities: TerreCapabilities,
  mappingStatus: TerreMappingStatus,
  compatibility: TerreCompatibility = 'unknown',
): TerreInspection {
  return {
    reachable: connectionStatus === 'responded',
    connectionStatus,
    compatibility,
    capabilities,
    mappingVerified: mappingStatus === 'verified',
    mappingStatus,
    version: 'unknown',
  };
}

function getText(baseUrl: string, path: string): Promise<HttpTextResponse> {
  const url = new URL(path, `${baseUrl}/`);

  return new Promise((resolvePromise, rejectPromise) => {
    let request: ClientRequest | undefined;
    let responded = false;
    let settled = false;

    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };

    const fail = (kind: RequestFailureKind): void => {
      finish(() => {
        rejectPromise(new TerreRequestError(kind, responded));
        request?.destroy();
      });
    };

    const timer = setTimeout(() => fail('timeout'), LIMITS.timeoutMs);

    request = httpRequest(
      url,
      {
        method: 'GET',
        agent: false,
        headers: {
          accept: '*/*',
          connection: 'close',
        },
      },
      (response: IncomingMessage) => {
        responded = true;
        const status = response.statusCode ?? 0;

        if (status < 200 || status >= 300) {
          finish(() => resolvePromise({ status, body: '' }));
          response.destroy();
          return;
        }

        const declaredLength = Number(response.headers['content-length']);
        if (
          Number.isFinite(declaredLength) &&
          declaredLength > LIMITS.responseBytes
        ) {
          fail('too_large');
          response.destroy();
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;

        response.on('data', (chunk: Buffer | string) => {
          if (settled) return;
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buffer.length;
          if (totalBytes > LIMITS.responseBytes) {
            fail('too_large');
            response.destroy();
            return;
          }
          chunks.push(buffer);
        });
        response.on('end', () => {
          finish(() =>
            resolvePromise({
              status,
              body: Buffer.concat(chunks, totalBytes).toString('utf8'),
            }),
          );
        });
        response.on('aborted', () => fail('network'));
        response.on('error', () => fail('network'));
      },
    );

    request.on('error', () => fail('network'));
    request.end();
  });
}

function isCompatibleOpenApi(body: string): boolean {
  const value = parseJson(body);
  if (!isRecord(value) || !isRecord(value.info) || !isRecord(value.paths)) {
    return false;
  }

  return (
    typeof value.openapi === 'string' &&
    value.openapi.startsWith('3.') &&
    value.info.title === OPENAPI_TITLE &&
    hasGetOperation(value.paths['/api/test']) &&
    hasGetOperation(value.paths['/api/manageGame/readGameAssets/{readDirPath}'])
  );
}

function parseReadGameAssets(body: string): ReadGameAssetsResponse | undefined {
  const value = parseJson(body);
  if (
    !isRecord(value) ||
    typeof value.readDirPath !== 'string' ||
    typeof value.dirPath !== 'string' ||
    !Array.isArray(value.dirInfo) ||
    !value.dirInfo.every(isDirInfo)
  ) {
    return undefined;
  }

  return {
    readDirPath: value.readDirPath,
    dirPath: value.dirPath,
    dirInfo: value.dirInfo,
  };
}

async function checkSceneMapping(
  project: ProjectConfig,
  listing: ReadGameAssetsResponse,
): Promise<TerreMappingStatus> {
  if (!isAbsolute(listing.dirPath) || !listing.readDirPath.trim()) {
    return 'unverified';
  }
  const expectedReadDirPath = `${project.terreGameDir}/game/scene`;
  if (listing.readDirPath.replaceAll('\\', '/') !== expectedReadDirPath.replaceAll('\\', '/')) {
    return 'mismatch';
  }

  const expectedPath = resolve(project.root, 'game', 'scene');
  try {
    const [expectedRealPath, actualRealPath] = await Promise.all([
      realpath(expectedPath),
      realpath(resolve(listing.dirPath)),
    ]);
    if (!samePath(expectedRealPath, actualRealPath)) {
      return 'mismatch';
    }
    return (await stat(expectedRealPath)).isDirectory() ? 'verified' : 'unverified';
  } catch {
    return 'unverified';
  }
}

function samePath(left: string, right: string): boolean {
  const normalizedLeft = resolve(left);
  const normalizedRight = resolve(right);
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function isDirInfo(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    typeof value.isDir === 'boolean' &&
    typeof value.extName === 'string' &&
    typeof value.path === 'string' &&
    (value.size === undefined || typeof value.size === 'number') &&
    (value.lastModified === undefined || typeof value.lastModified === 'number')
  );
}

function hasGetOperation(value: unknown): boolean {
  return isRecord(value) && isRecord(value.get);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}
