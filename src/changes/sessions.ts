import { randomUUID } from 'node:crypto';
import { AppError } from '../errors.js';
import { validateRelativePath } from '../filesystem.js';
import { isAssetTargetPath } from './targets.js';
import {
  ASSET_BATCH_LIMITS,
  WRITE_LIMITS,
  type Attestation,
  type WriteSession
} from './types.js';

const MAX_PATH_PREFIXES = 16;
const ASSET_PREFIX_ALLOWLIST = [
  'game/background/',
  'game/figure/',
  'game/bgm/',
  'game/vocal/',
  'game/video/'
] as const;

interface StoredSession {
  id: string;
  ownerId: string;
  projectId: string;
  paths: string[];
  pathPrefixes?: string[];
  createdAt: number;
  expiresAt: number;
  state: WriteSession['state'];
  attestation: Attestation;
}

function casefoldForPlatform(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function invalidArgument(message: string): never {
  throw new AppError('INVALID_ARGUMENT', message);
}

function pathInvalid(message: string): never {
  throw new AppError('PATH_INVALID', message);
}

function handoffRequired(): never {
  throw new AppError(
    'HANDOFF_REQUIRED',
    'An active user handoff session is required.'
  );
}

function sessionExpired(): never {
  throw new AppError('SESSION_EXPIRED', 'The write session has expired.');
}

function sessionMismatch(): never {
  throw new AppError(
    'SESSION_MISMATCH',
    'The write session does not belong to this owner and project.'
  );
}

function scopeMismatch(): never {
  throw new AppError(
    'SCOPE_MISMATCH',
    'A requested path is outside the write session scope.'
  );
}

function validateIdentifier(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 128) {
    invalidArgument(`${label} must be a non-empty string.`);
  }
}

function validateAttestation(attestation: unknown): asserts attestation is Attestation {
  if (typeof attestation !== 'object' || attestation === null) {
    handoffRequired();
  }

  const candidate = attestation as Partial<Attestation>;
  if (candidate.source !== 'user-message'
    || typeof candidate.statement !== 'string'
    || candidate.statement.trim() === '' || candidate.statement.length > 2048) {
    handoffRequired();
  }
}

function normalizePaths(paths: unknown, allowEmpty: boolean): string[] {
  if (!Array.isArray(paths)) {
    invalidArgument('Session paths must be an array.');
  }
  if (paths.length === 0) {
    if (allowEmpty) {
      return [];
    }
    invalidArgument(`A write session may cover at most ${WRITE_LIMITS.maxFiles} files.`);
  }

  const normalized = paths.map((candidate) => {
    if (typeof candidate !== 'string' || candidate === '') {
      invalidArgument('Session paths must be non-empty relative paths.');
    }
    return validateRelativePath(candidate);
  });

  const maxFiles = normalized.every((entry) => isAssetTargetPath(entry))
    ? ASSET_BATCH_LIMITS.maxFiles
    : WRITE_LIMITS.maxFiles;
  if (normalized.length > maxFiles) {
    invalidArgument(`A write session may cover at most ${maxFiles} files.`);
  }

  return normalized;
}

function normalizePathPrefixes(prefixes: unknown): string[] {
  if (prefixes === undefined) {
    return [];
  }
  if (!Array.isArray(prefixes)) {
    invalidArgument('Session pathPrefixes must be an array.');
  }
  if (prefixes.length > MAX_PATH_PREFIXES) {
    invalidArgument(`A write session may cover at most ${MAX_PATH_PREFIXES} path prefixes.`);
  }

  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const candidate of prefixes) {
    if (typeof candidate !== 'string' || candidate === '') {
      invalidArgument('Session path prefixes must be non-empty strings.');
    }
    if (candidate.includes('\0')
      || /[\u0000-\u001f\u007f]/.test(candidate)
      || candidate.includes('\\')
      || candidate.includes('%')
      || candidate.includes('?')
      || candidate.startsWith('/')) {
      pathInvalid('The session path prefix is invalid.');
    }

    let withoutWildcard = candidate;
    if (withoutWildcard.includes('*')) {
      if (!withoutWildcard.endsWith('/*')
        || withoutWildcard.indexOf('*') !== withoutWildcard.length - 1) {
        pathInvalid('Wildcards in session path prefixes are only allowed as a single trailing /*.');
      }
      withoutWildcard = withoutWildcard.slice(0, -1);
    }

    if (!withoutWildcard.endsWith('/')) {
      pathInvalid('Session path prefixes must end with / or /*.');
    }

    const base = withoutWildcard.slice(0, -1);
    if (base === '') {
      pathInvalid('The session path prefix is invalid.');
    }
    const validated = validateRelativePath(base);
    if (validated.split('/').some((segment) => segment.startsWith('.'))) {
      pathInvalid('Hidden path segments are not allowed in session path prefixes.');
    }

    const canonical = `${validated}/`;
    if (!ASSET_PREFIX_ALLOWLIST.some((allowed) => canonical.startsWith(allowed))) {
      pathInvalid('Session path prefixes are only allowed under game/{background,figure,bgm,vocal,video}/.');
    }

    const key = casefoldForPlatform(canonical);
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(canonical);
    }
  }

  return normalized;
}

function snapshot(session: StoredSession): WriteSession {
  const paths = Object.freeze([...session.paths]) as unknown as string[];
  const record: WriteSession = {
    id: session.id,
    ownerId: session.ownerId,
    projectId: session.projectId,
    paths,
    ...(session.pathPrefixes && session.pathPrefixes.length > 0
      ? { pathPrefixes: Object.freeze([...session.pathPrefixes]) as unknown as string[] }
      : {}),
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    state: session.state,
    attestation: Object.freeze({ ...session.attestation }),
    userAttested: true,
    automaticDirtyCheck: false
  };
  return Object.freeze(record) as WriteSession;
}

export class SessionManager {
  private readonly sessions = new Map<string, StoredSession>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  begin(
    ownerId: string,
    projectId: string,
    attestation: Attestation,
    paths: string[],
    ttlMs: number = WRITE_LIMITS.sessionTtlMs,
    pathPrefixes?: string[]
  ): WriteSession {
    validateIdentifier(ownerId, 'ownerId');
    validateIdentifier(projectId, 'projectId');
    validateAttestation(attestation);
    const normalizedPrefixes = normalizePathPrefixes(pathPrefixes);
    const normalizedPaths = normalizePaths(paths, normalizedPrefixes.length > 0);
    if (normalizedPaths.length === 0 && normalizedPrefixes.length === 0) {
      invalidArgument('A write session must cover at least one path or path prefix.');
    }

    if (!Number.isSafeInteger(ttlMs)
      || ttlMs <= 0
      || ttlMs > WRITE_LIMITS.maxSessionTtlMs) {
      invalidArgument(
        `Session TTL must be a positive integer no greater than ${WRITE_LIMITS.maxSessionTtlMs}.`
      );
    }

    const createdAt = this.now();
    const session: StoredSession = {
      id: randomUUID(),
      ownerId,
      projectId,
      paths: normalizedPaths,
      ...(normalizedPrefixes.length > 0 ? { pathPrefixes: normalizedPrefixes } : {}),
      createdAt,
      expiresAt: createdAt + ttlMs,
      state: 'active',
      attestation: { source: attestation.source, statement: attestation.statement }
    };
    this.sessions.set(session.id, session);
    return snapshot(session);
  }

  require(
    id: string,
    ownerId: string,
    projectId: string,
    paths: string[],
    options: { allowPausedForReplay?: boolean } = {}
  ): WriteSession {
    const session = this.sessions.get(id);
    if (!session || (session.state !== 'active' && !(options.allowPausedForReplay && session.state === 'paused'))) {
      handoffRequired();
    }
    if (this.now() >= session.expiresAt) {
      sessionExpired();
    }
    if (session.ownerId !== ownerId || session.projectId !== projectId) {
      sessionMismatch();
    }

    const requestedPaths = normalizePaths(paths, false);
    const coversPath = (requested: string): boolean => {
      if (session.paths.includes(requested)) {
        return true;
      }
      if (!session.pathPrefixes || session.pathPrefixes.length === 0) {
        return false;
      }
      if (!isAssetTargetPath(requested)) {
        return false;
      }
      const folded = casefoldForPlatform(requested);
      return session.pathPrefixes.some((prefix) => folded.startsWith(casefoldForPlatform(prefix)));
    };
    if (requestedPaths.some((requested) => !coversPath(requested))) {
      scopeMismatch();
    }
    return snapshot(session);
  }

  end(id: string, ownerId: string): void {
    const session = this.sessions.get(id);
    if (!session) {
      handoffRequired();
    }
    if (session.ownerId !== ownerId) {
      sessionMismatch();
    }
    session.state = 'closed';
  }

  pause(id: string): void {
    const session = this.sessions.get(id);
    if (!session || session.state === 'closed') {
      // Disconnect/end already revoked access; failure recording must still finish.
      return;
    }
    session.state = 'paused';
  }

  disconnect(ownerId: string): void {
    for (const session of this.sessions.values()) {
      if (session.ownerId === ownerId) {
        session.state = 'closed';
      }
    }
  }
}
