import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import { PNG } from 'pngjs';
import { LARGE_ASSET_LIMITS } from './changes/types.js';
import { getProject } from './config.js';
import { AppError } from './errors.js';
import { resolveSafe, validateRelativePath } from './filesystem.js';
import { ASSET_MEDIA_KINDS, type AssetMediaKind } from './references.js';
import type { AppConfig } from './types.js';

export const ASSET_INSPECT_LIMITS = Object.freeze({
  maxItems: 32,
  maxPngDecodeBytes: 16 * 1024 * 1024,
  maxPngDecodePixels: 16_777_216,
  maxHashBytes: LARGE_ASSET_LIMITS.maxFileBytes
});

export interface AssetInspectItemInput {
  kind?: AssetMediaKind;
  path: string;
}

export interface AssetInspectInput {
  projectId?: string;
  sourceId?: string;
  items: AssetInspectItemInput[];
  computeAlphaBBox?: boolean;
}

export interface ContentBBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
  heightRatio: number;
}

export interface AssetInspectItemResult {
  path: string;
  kind?: AssetMediaKind;
  exists: boolean;
  bytes: number | null;
  revision: string | null;
  format: string | null;
  width?: number | null;
  height?: number | null;
  aspectRatio?: number | null;
  contentBBox?: ContentBBox | null;
  contentBBoxSkippedReason?: string;
  durationSec?: number | null;
}

export interface AssetInspectReport {
  scope: { projectId?: string; sourceId?: string };
  items: AssetInspectItemResult[];
}

const MEDIA_KIND_SET = new Set<string>(ASSET_MEDIA_KINDS);
const KNOWN_GAME_ASSET_DIRS = new Set<string>([
  'background',
  'figure',
  'bgm',
  'vocal',
  'video',
  'animation',
  'scene',
  'tex',
]);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const VORBIS_ID_HEADER = Buffer.from('\x01vorbis', 'latin1');
const OPUS_ID_HEADER = Buffer.from('OpusHead', 'ascii');
const OGG_TAIL_SCAN_BYTES = 64 * 1024;
const HEADER_READ_BYTES = 64 * 1024;
const MP3_SCAN_BYTES = 64 * 1024;
const MAX_CHUNKS_WALK = 1024;
const MAX_JPEG_MARKERS = 4096;
const OPEN_READ_FLAGS = process.platform === 'win32'
  ? 'r'
  : (fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);

const BITRATES_MPEG1_L1 = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0];
const BITRATES_MPEG1_L2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0];
const BITRATES_MPEG1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const BITRATES_MPEG2_L1 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 0];
const BITRATES_MPEG2_L23 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];

const SAMPLE_RATES_MPEG1 = [44100, 48000, 32000, 0];
const SAMPLE_RATES_MPEG2 = [22050, 24000, 16000, 0];
const SAMPLE_RATES_MPEG25 = [11025, 12000, 8000, 0];

type FileHandle = Awaited<ReturnType<typeof open>>;

function isNodeError(error: unknown, codes: string[]): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && codes.includes(code);
}

function casefoldForPlatform(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function samePath(left: string, right: string): boolean {
  return casefoldForPlatform(path.resolve(left)) === casefoldForPlatform(path.resolve(right));
}

function isWithinRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  const comparable = casefoldForPlatform(relative);
  return comparable === ''
    || (!path.isAbsolute(relative)
      && comparable !== '..'
      && !comparable.startsWith(`..${path.sep}`));
}

function sameFileIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.birthtimeNs === right.birthtimeNs;
}

function snapshotMatches(before: BigIntStats, after: BigIntStats): boolean {
  return sameFileIdentity(before, after)
    && before.size === after.size
    && before.mtimeNs === after.mtimeNs
    && before.ctimeNs === after.ctimeNs;
}

function roundDecimals(value: number, decimals: number): number | null {
  if (!Number.isFinite(value)) {
    return null;
  }
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function round6(value: number): number | null {
  return roundDecimals(value, 6);
}

function round3(value: number): number | null {
  return roundDecimals(value, 3);
}

function isMediaKind(value: unknown): value is AssetMediaKind {
  return typeof value === 'string' && MEDIA_KIND_SET.has(value);
}

function findSource(config: AppConfig, sourceId: string): { id: string; root: string } {
  if (!Array.isArray(config.sources)) {
    throw new AppError('SOURCE_NOT_AUTHORIZED', 'Source is not authorized.');
  }
  const source = config.sources.find((candidate) => candidate?.id === sourceId);
  if (!source) {
    throw new AppError('SOURCE_NOT_AUTHORIZED', 'Source is not authorized.');
  }
  return source;
}

async function resolveCanonicalRoot(
  root: string,
  unauthorizedCode: 'PROJECT_NOT_AUTHORIZED' | 'SOURCE_NOT_AUTHORIZED'
): Promise<{ root: string; identity: BigIntStats }> {
  const expected = path.resolve(root);
  let resolved: string;
  try {
    resolved = await realpath(expected);
  } catch {
    throw new AppError(unauthorizedCode, 'The authorized root is unavailable.');
  }
  if (!samePath(expected, resolved)) {
    throw new AppError(unauthorizedCode, 'The authorized root is no longer canonical.');
  }
  let identity: BigIntStats;
  try {
    identity = await lstat(resolved, { bigint: true });
  } catch {
    throw new AppError(unauthorizedCode, 'The authorized root is unavailable.');
  }
  if (identity.isSymbolicLink() || !identity.isDirectory()) {
    throw new AppError(unauthorizedCode, 'The authorized root is not a valid directory.');
  }
  return { root: resolved, identity };
}

async function assertRootIdentity(
  root: string,
  expectedIdentity: BigIntStats,
  unauthorizedCode: 'PROJECT_NOT_AUTHORIZED' | 'SOURCE_NOT_AUTHORIZED'
): Promise<void> {
  let current: BigIntStats;
  try {
    current = await lstat(root, { bigint: true });
  } catch {
    throw new AppError(unauthorizedCode, 'The authorized root is unavailable.');
  }
  if (current.isSymbolicLink() || !current.isDirectory() || !sameFileIdentity(expectedIdentity, current)) {
    throw new AppError(unauthorizedCode, 'The authorized root changed during inspection.');
  }
}

async function readExactRange(
  handle: FileHandle,
  fileSize: number,
  offset: number,
  length: number
): Promise<Buffer> {
  if (offset < 0 || length <= 0 || offset >= fileSize) {
    return Buffer.alloc(0);
  }
  const toRead = Math.min(length, fileSize - offset);
  const buffer = Buffer.allocUnsafe(toRead);
  let totalRead = 0;
  while (totalRead < toRead) {
    const { bytesRead } = await handle.read(buffer, totalRead, toRead - totalRead, offset + totalRead);
    if (bytesRead === 0) {
      break;
    }
    totalRead += bytesRead;
  }
  return buffer.subarray(0, totalRead);
}

async function hashFileStreaming(handle: FileHandle, expectedSize: number): Promise<string> {
  const hash = createHash('sha256');
  const chunk = Buffer.allocUnsafe(LARGE_ASSET_LIMITS.chunkBytes);
  let offset = 0;
  while (true) {
    const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, offset);
    if (bytesRead === 0) {
      break;
    }
    offset += bytesRead;
    if (offset > ASSET_INSPECT_LIMITS.maxHashBytes) {
      throw new AppError('FILE_CHANGED', 'The asset file grew beyond the hash limit during inspection.');
    }
    hash.update(chunk.subarray(0, bytesRead));
  }
  if (offset !== expectedSize) {
    throw new AppError('FILE_CHANGED', 'The asset file changed while it was being inspected.');
  }
  return hash.digest('hex');
}

interface ParsedPngHeader {
  width: number;
  height: number;
  colorType: number;
  hasTrns: boolean;
  reachedIdat: boolean;
}

async function parsePngHeader(handle: FileHandle, fileSize: number): Promise<ParsedPngHeader | null> {
  // Signature (8) + IHDR len (4) + "IHDR" (4) + IHDR data (13) + CRC (4) = 33
  if (fileSize < 33) {
    return null;
  }
  const ihdr = await readExactRange(handle, fileSize, 0, 33);
  if (ihdr.length < 33 || !ihdr.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return null;
  }
  const ihdrLength = ihdr.readUInt32BE(8);
  const ihdrType = ihdr.toString('ascii', 12, 16);
  if (ihdrType !== 'IHDR' || ihdrLength !== 13) {
    return null;
  }
  const width = ihdr.readUInt32BE(16);
  const height = ihdr.readUInt32BE(20);
  const colorType = ihdr[25];
  if (width === 0 || height === 0 || width > 0x7fffffff || height > 0x7fffffff) {
    return null;
  }

  // Only need to scan for tRNS when colorType could otherwise be treated as opaque (0 or 2).
  let hasTrns = false;
  let reachedIdat = false;
  if (colorType === 0 || colorType === 2) {
    let offset = 33;
    for (let i = 0; i < MAX_CHUNKS_WALK && offset + 8 <= fileSize; i += 1) {
      const chunkHeader = await readExactRange(handle, fileSize, offset, 8);
      if (chunkHeader.length < 8) {
        break;
      }
      const chunkLength = chunkHeader.readUInt32BE(0);
      const chunkType = chunkHeader.toString('ascii', 4, 8);
      if (chunkType === 'tRNS') {
        hasTrns = true;
        break;
      }
      if (chunkType === 'IDAT') {
        reachedIdat = true;
        break;
      }
      if (chunkType === 'IEND') {
        break;
      }
      const next = offset + 12 + chunkLength;
      if (next <= offset || next > fileSize) {
        break;
      }
      offset = next;
    }
  }

  return { width, height, colorType, hasTrns, reachedIdat };
}

function computePngAlphaBBoxFromBuffer(
  buffer: Buffer,
  expectedWidth: number,
  expectedHeight: number
): { contentBBox: ContentBBox | null; skippedReason?: string } {
  let decoded: PNG;
  try {
    decoded = PNG.sync.read(buffer);
  } catch {
    return { contentBBox: null, skippedReason: 'DECODE_FAILED' };
  }
  if (
    decoded.width !== expectedWidth
    || decoded.height !== expectedHeight
    || decoded.data.length < expectedWidth * expectedHeight * 4
  ) {
    return { contentBBox: null, skippedReason: 'DECODE_FAILED' };
  }

  const data = decoded.data;
  let minX = expectedWidth;
  let minY = expectedHeight;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < expectedHeight; y += 1) {
    const rowOffset = y * expectedWidth * 4;
    for (let x = 0; x < expectedWidth; x += 1) {
      if (data[rowOffset + x * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { contentBBox: null };
  }

  const bottom = maxY + 1;
  const right = maxX + 1;
  const heightRatio = round6((bottom - minY) / expectedHeight) ?? 0;
  return {
    contentBBox: {
      top: minY,
      bottom,
      left: minX,
      right,
      heightRatio
    }
  };
}

async function parseJpegDimensions(
  handle: FileHandle,
  fileSize: number,
  header: Buffer
): Promise<{ width: number; height: number } | null> {
  if (fileSize < 4 || header.length < 2 || header[0] !== 0xff || header[1] !== 0xd8) {
    return null;
  }

  let offset = 2;
  for (let i = 0; i < MAX_JPEG_MARKERS && offset + 2 <= fileSize; i += 1) {
    // Read a byte window starting at offset (reuse header buffer if within range).
    const getByte = async (pos: number): Promise<number | null> => {
      if (pos >= fileSize) return null;
      if (pos < header.length) return header[pos];
      const b = await readExactRange(handle, fileSize, pos, 1);
      return b.length === 1 ? b[0] : null;
    };

    const prefix = await getByte(offset);
    if (prefix !== 0xff) {
      return null;
    }

    // Skip 0xFF fill bytes.
    let markerPos = offset + 1;
    let marker: number | null = null;
    while (markerPos < fileSize && markerPos - offset <= 64) {
      const b = await getByte(markerPos);
      if (b === null) return null;
      if (b !== 0xff) {
        marker = b;
        break;
      }
      markerPos += 1;
    }
    if (marker === null || marker === 0x00) {
      return null;
    }

    // End of image or start of scan: stop searching.
    if (marker === 0xd9 || marker === 0xda) {
      return null;
    }

    // Standalone markers with no length field.
    if (marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset = markerPos + 1;
      continue;
    }

    const lengthOffset = markerPos + 1;
    if (lengthOffset + 2 > fileSize) {
      return null;
    }
    const lenBuf = lengthOffset + 2 <= header.length
      ? header.subarray(lengthOffset, lengthOffset + 2)
      : await readExactRange(handle, fileSize, lengthOffset, 2);
    if (lenBuf.length < 2) {
      return null;
    }
    const segmentLength = lenBuf.readUInt16BE(0);
    if (segmentLength < 2) {
      return null;
    }

    // SOF0 (C0), SOF1 (C1), SOF2 (C2)
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (segmentLength < 7 || lengthOffset + 7 > fileSize) {
        return null;
      }
      const sofBuf = lengthOffset + 7 <= header.length
        ? header.subarray(lengthOffset, lengthOffset + 7)
        : await readExactRange(handle, fileSize, lengthOffset, 7);
      if (sofBuf.length < 7) {
        return null;
      }
      const height = sofBuf.readUInt16BE(3);
      const width = sofBuf.readUInt16BE(5);
      if (width === 0 || height === 0) {
        return null;
      }
      return { width, height };
    }

    const next = lengthOffset + segmentLength;
    if (next <= offset || next > fileSize) {
      return null;
    }
    offset = next;
  }

  return null;
}

function parseWebpDimensions(header: Buffer): { width: number; height: number } | null {
  if (header.length < 20) {
    return null;
  }
  const chunkType = header.toString('ascii', 12, 16);
  const payload = header.subarray(20);

  if (chunkType === 'VP8 ') {
    if (payload.length < 10) return null;
    if (payload[3] !== 0x9d || payload[4] !== 0x01 || payload[5] !== 0x2a) {
      return null;
    }
    const width = payload.readUInt16LE(6) & 0x3fff;
    const height = payload.readUInt16LE(8) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (chunkType === 'VP8L') {
    if (payload.length < 5 || payload[0] !== 0x2f) {
      return null;
    }
    const bits = payload.readUInt32LE(1);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (chunkType === 'VP8X') {
    if (payload.length < 10) {
      return null;
    }
    const width = payload.readUIntLE(4, 3) + 1;
    const height = payload.readUIntLE(7, 3) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }

  return null;
}

async function parseWavDuration(handle: FileHandle, fileSize: number): Promise<number | null> {
  if (fileSize < 12) {
    return null;
  }
  let offset = 12;
  let byteRate: number | null = null;
  let dataSize: number | null = null;
  let dataOffset: number | null = null;

  for (let i = 0; i < MAX_CHUNKS_WALK && offset + 8 <= fileSize; i += 1) {
    const chunkHeader = await readExactRange(handle, fileSize, offset, 8);
    if (chunkHeader.length < 8) {
      break;
    }
    const chunkId = chunkHeader.toString('ascii', 0, 4);
    const chunkSize = chunkHeader.readUInt32LE(4);
    const payloadOffset = offset + 8;

    if (chunkId === 'fmt ') {
      if (chunkSize >= 16 && payloadOffset + 12 <= fileSize) {
        const fmt = await readExactRange(handle, fileSize, payloadOffset, 12);
        if (fmt.length >= 12) {
          const parsedByteRate = fmt.readUInt32LE(8);
          if (parsedByteRate > 0) {
            byteRate = parsedByteRate;
          }
        }
      }
    } else if (chunkId === 'data') {
      if (payloadOffset + chunkSize > fileSize) {
        // Truncated data chunk
        return null;
      }
      dataSize = chunkSize;
      dataOffset = payloadOffset;
    }

    if (byteRate !== null && dataSize !== null && dataOffset !== null) {
      return round3(dataSize / byteRate);
    }

    const paddedSize = chunkSize + (chunkSize & 1);
    const next = payloadOffset + paddedSize;
    if (next <= offset || next > fileSize) {
      break;
    }
    offset = next;
  }

  return null;
}

async function parseOgg(
  handle: FileHandle,
  fileSize: number,
  header: Buffer
): Promise<{ format: 'ogg-vorbis' | 'ogg-opus' | 'ogg'; durationSec: number | null }> {
  if (header.length < 27 || header[4] !== 0) {
    return { format: 'ogg', durationSec: null };
  }
  const pageSegments = header[26];
  const segmentTableEnd = 27 + pageSegments;
  if (segmentTableEnd > header.length) {
    return { format: 'ogg', durationSec: null };
  }

  let firstPacketLength = 0;
  for (let i = 0; i < pageSegments; i += 1) {
    const seg = header[27 + i];
    firstPacketLength += seg;
    if (seg < 255) {
      break;
    }
  }

  const bosSerial = header.readUInt32LE(14);
  const payload = header.subarray(segmentTableEnd, Math.min(header.length, segmentTableEnd + firstPacketLength));
  let format: 'ogg-vorbis' | 'ogg-opus' | 'ogg' = 'ogg';
  let clockRate = 0;
  let preSkip = 0;

  if (payload.length >= 16 && payload.subarray(0, 7).equals(VORBIS_ID_HEADER)) {
    format = 'ogg-vorbis';
    clockRate = payload.readUInt32LE(12);
    preSkip = 0;
  } else if (payload.length >= 19 && payload.subarray(0, 8).equals(OPUS_ID_HEADER)) {
    format = 'ogg-opus';
    clockRate = 48000;
    preSkip = payload.readUInt16LE(10);
  }

  if (format === 'ogg' || clockRate <= 0) {
    return { format, durationSec: null };
  }

  const tailSize = Math.min(fileSize, OGG_TAIL_SCAN_BYTES);
  const tailOffset = fileSize - tailSize;
  const tail = await readExactRange(handle, fileSize, tailOffset, tailSize);

  for (let i = tail.length - 27; i >= 0; i -= 1) {
    if (
      tail[i] !== 0x4f // 'O'
      || tail[i + 1] !== 0x67 // 'g'
      || tail[i + 2] !== 0x67 // 'g'
      || tail[i + 3] !== 0x53 // 'S'
    ) {
      continue;
    }
    if (tail[i + 4] !== 0) {
      continue;
    }
    const headerType = tail[i + 5];
    if ((headerType & 0xf8) !== 0) {
      continue;
    }
    if (tail.readUInt32LE(i + 14) !== bosSerial) {
      continue;
    }
    const segCount = tail[i + 26];
    const segEnd = i + 27 + segCount;
    if (segEnd > tail.length) {
      continue;
    }
    let bodySize = 0;
    for (let s = 0; s < segCount; s += 1) {
      bodySize += tail[i + 27 + s];
    }
    if (segEnd + bodySize > tail.length) {
      continue;
    }

    const granule = tail.readBigInt64LE(i + 6);
    const isEos = (headerType & 0x04) !== 0;
    // Skip negative granule positions and non-EOS pages with granule <= 0 (e.g. header-truncated files).
    if (granule < 0n || (!isEos && granule === 0n)) {
      continue;
    }

    const adjusted = granule - BigInt(preSkip);
    const samples = adjusted > 0n ? Number(adjusted) : 0;
    return { format, durationSec: round3(samples / clockRate) };
  }

  return { format, durationSec: null };
}

function parseFlacDuration(header: Buffer): number | null {
  // "fLaC" (4) + block header (4) + STREAMINFO (34) = 42
  if (header.length < 42) {
    return null;
  }
  const blockType = header[4] & 0x7f;
  const blockLength = header.readUIntBE(5, 3);
  if (blockType !== 0 || blockLength !== 34) {
    return null;
  }
  const packed = header.readBigUInt64BE(8 + 10);
  const sampleRate = Number(packed >> 44n);
  const totalSamples = packed & 0xfffffffffn;
  if (sampleRate === 0 || totalSamples === 0n) {
    return null;
  }
  return round3(Number(totalSamples) / sampleRate);
}

interface MpegFrameHeader {
  mpegVersion: 1 | 2 | 2.5;
  layer: 1 | 2 | 3;
  hasCrc: boolean;
  bitrateKbps: number;
  sampleRate: number;
  samplesPerFrame: number;
  frameLength: number;
  channelMode: number;
}

function parseMpegFrameHeader(buf: Buffer, offset: number): MpegFrameHeader | null {
  if (offset + 4 > buf.length) {
    return null;
  }
  const b0 = buf[offset];
  const b1 = buf[offset + 1];
  const b2 = buf[offset + 2];
  const b3 = buf[offset + 3];

  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) {
    return null;
  }

  const versionBits = (b1 >> 3) & 0x03;
  let mpegVersion: 1 | 2 | 2.5;
  let sampleRateTable: number[];
  if (versionBits === 0b11) {
    mpegVersion = 1;
    sampleRateTable = SAMPLE_RATES_MPEG1;
  } else if (versionBits === 0b10) {
    mpegVersion = 2;
    sampleRateTable = SAMPLE_RATES_MPEG2;
  } else if (versionBits === 0b00) {
    mpegVersion = 2.5;
    sampleRateTable = SAMPLE_RATES_MPEG25;
  } else {
    return null;
  }

  const layerBits = (b1 >> 1) & 0x03;
  let layer: 1 | 2 | 3;
  let bitrateTable: number[];
  let samplesPerFrame: number;
  if (layerBits === 0b11) {
    layer = 1;
    bitrateTable = mpegVersion === 1 ? BITRATES_MPEG1_L1 : BITRATES_MPEG2_L1;
    samplesPerFrame = 384;
  } else if (layerBits === 0b10) {
    layer = 2;
    bitrateTable = mpegVersion === 1 ? BITRATES_MPEG1_L2 : BITRATES_MPEG2_L23;
    samplesPerFrame = 1152;
  } else if (layerBits === 0b01) {
    layer = 3;
    bitrateTable = mpegVersion === 1 ? BITRATES_MPEG1_L3 : BITRATES_MPEG2_L23;
    samplesPerFrame = mpegVersion === 1 ? 1152 : 576;
  } else {
    return null;
  }

  const bitrateIdx = (b2 >> 4) & 0x0f;
  const sampleRateIdx = (b2 >> 2) & 0x03;
  if (bitrateIdx === 0 || bitrateIdx === 15 || sampleRateIdx === 3) {
    return null;
  }

  const bitrateKbps = bitrateTable[bitrateIdx];
  const sampleRate = sampleRateTable[sampleRateIdx];
  if (bitrateKbps <= 0 || sampleRate <= 0) {
    return null;
  }

  const channelMode = (b3 >> 6) & 0x03;
  const hasCrc = (b1 & 0x01) === 0;
  const padding = (b2 >> 1) & 0x01;
  let frameLength: number;
  if (layer === 1) {
    frameLength = Math.floor(((12 * bitrateKbps * 1000) / sampleRate + padding) * 4);
  } else if (layer === 2 || mpegVersion === 1) {
    frameLength = Math.floor((144 * bitrateKbps * 1000) / sampleRate + padding);
  } else {
    frameLength = Math.floor((72 * bitrateKbps * 1000) / sampleRate + padding);
  }
  return { mpegVersion, layer, hasCrc, bitrateKbps, sampleRate, samplesPerFrame, frameLength, channelMode };
}

function getId3v2Size(header: Buffer): number | null {
  if (header.length < 10) {
    return null;
  }
  if (header[0] !== 0x49 || header[1] !== 0x44 || header[2] !== 0x33) {
    return null;
  }
  if (header[3] === 0xff || header[4] === 0xff) {
    return null;
  }
  const s0 = header[6];
  const s1 = header[7];
  const s2 = header[8];
  const s3 = header[9];
  if ((s0 & 0x80) !== 0 || (s1 & 0x80) !== 0 || (s2 & 0x80) !== 0 || (s3 & 0x80) !== 0) {
    return null;
  }
  const tagSize = (s0 << 21) | (s1 << 14) | (s2 << 7) | s3;
  const hasFooter = (header[5] & 0x10) !== 0;
  return 10 + tagSize + (hasFooter ? 10 : 0);
}

function readVbrDuration(scanBuf: Buffer, relOffset: number, frame: MpegFrameHeader): number | null {
  // Check Xing/Info VBR header (Layer III). Add 2 bytes when CRC protection bit is clear.
  if (frame.layer === 3) {
    const isMono = frame.channelMode === 3;
    const sideInfoSize = frame.mpegVersion === 1
      ? (isMono ? 17 : 32)
      : (isMono ? 9 : 17);
    const xingRel = relOffset + 4 + (frame.hasCrc ? 2 : 0) + sideInfoSize;
    if (xingRel + 12 <= scanBuf.length) {
      const tag = scanBuf.toString('ascii', xingRel, xingRel + 4);
      if (tag === 'Xing' || tag === 'Info') {
        const flags = scanBuf.readUInt32BE(xingRel + 4);
        if ((flags & 0x01) !== 0) {
          const frames = scanBuf.readUInt32BE(xingRel + 8);
          if (frames > 0) {
            return round3((frames * frame.samplesPerFrame) / frame.sampleRate);
          }
        }
      }
    }
  }

  // Check VBRI VBR header (always at frameOffset + 36).
  const vbriRel = relOffset + 36;
  if (vbriRel + 18 <= scanBuf.length) {
    const tag = scanBuf.toString('ascii', vbriRel, vbriRel + 4);
    if (tag === 'VBRI') {
      const frames = scanBuf.readUInt32BE(vbriRel + 14);
      if (frames > 0) {
        return round3((frames * frame.samplesPerFrame) / frame.sampleRate);
      }
    }
  }

  return null;
}

async function parseMp3(
  handle: FileHandle,
  fileSize: number,
  header: Buffer,
  displayPath: string
): Promise<{ found: boolean; durationSec: number | null }> {
  const id3Size = getId3v2Size(header);
  const hasId3v2 = id3Size !== null;
  if (!hasId3v2 && !displayPath.toLowerCase().endsWith('.mp3')) {
    return { found: false, durationSec: null };
  }

  const audioStart = id3Size ?? 0;
  if (audioStart >= fileSize) {
    return { found: false, durationSec: null };
  }

  // Determine trailing ID3v1 boundary up front for frame-end checks and CBR duration.
  let audioEnd = fileSize;
  if (fileSize - audioStart >= 128) {
    const id3v1 = await readExactRange(handle, fileSize, fileSize - 128, 3);
    if (id3v1.length === 3 && id3v1.toString('ascii', 0, 3) === 'TAG') {
      audioEnd = fileSize - 128;
    }
  }

  const scanBuf = audioStart + MP3_SCAN_BYTES <= header.length
    ? header.subarray(audioStart, audioStart + MP3_SCAN_BYTES)
    : await readExactRange(handle, fileSize, audioStart, MP3_SCAN_BYTES);

  for (let i = 0; i <= scanBuf.length - 4; i += 1) {
    const candidate = parseMpegFrameHeader(scanBuf, i);
    if (!candidate) {
      continue;
    }

    const frameOffset = audioStart + i;
    const vbrDuration = readVbrDuration(scanBuf, i, candidate);
    if (vbrDuration !== null) {
      return { found: true, durationSec: vbrDuration };
    }

    if (!hasId3v2) {
      const nextFrameOffset = frameOffset + candidate.frameLength;
      if (nextFrameOffset !== audioEnd) {
        if (nextFrameOffset + 4 > audioEnd) {
          continue;
        }
        const nextHeaderBuf = i + candidate.frameLength + 4 <= scanBuf.length
          ? scanBuf.subarray(i + candidate.frameLength, i + candidate.frameLength + 4)
          : await readExactRange(handle, fileSize, nextFrameOffset, 4);
        const nextFrame = parseMpegFrameHeader(nextHeaderBuf, 0);
        if (
          !nextFrame
          || nextFrame.mpegVersion !== candidate.mpegVersion
          || nextFrame.layer !== candidate.layer
        ) {
          continue;
        }
      }
    }

    // CBR fallback.
    const audioBytes = Math.max(0, audioEnd - frameOffset);
    return {
      found: true,
      durationSec: round3((audioBytes * 8) / (candidate.bitrateKbps * 1000))
    };
  }

  return { found: false, durationSec: null };
}

async function inspectOpenedFile(
  handle: FileHandle,
  fileSize: number,
  displayPath: string,
  computeAlphaBBox: boolean
): Promise<Omit<AssetInspectItemResult, 'path' | 'kind' | 'exists' | 'bytes' | 'revision'>> {
  const header = await readExactRange(handle, fileSize, 0, HEADER_READ_BYTES);

  // PNG
  if (header.length >= 8 && header.subarray(0, 8).equals(PNG_SIGNATURE)) {
    const parsed = await parsePngHeader(handle, fileSize);
    if (!parsed) {
      return {
        format: 'png',
        width: null,
        height: null,
        aspectRatio: null,
        ...(computeAlphaBBox ? { contentBBox: null } : {})
      };
    }

    const { width, height, colorType, hasTrns, reachedIdat } = parsed;
    const aspectRatio = round6(width / height);
    if (!computeAlphaBBox) {
      return { format: 'png', width, height, aspectRatio };
    }

    // Opaque fast path: grayscale (0) or RGB (2) confirmed to have no tRNS chunk before IDAT.
    if ((colorType === 0 || colorType === 2) && !hasTrns && reachedIdat) {
      return {
        format: 'png',
        width,
        height,
        aspectRatio,
        contentBBox: {
          top: 0,
          bottom: height,
          left: 0,
          right: width,
          heightRatio: 1
        }
      };
    }

    const pixelCount = width * height;
    if (
      fileSize > ASSET_INSPECT_LIMITS.maxPngDecodeBytes
      || pixelCount > ASSET_INSPECT_LIMITS.maxPngDecodePixels
    ) {
      return {
        format: 'png',
        width,
        height,
        aspectRatio,
        contentBBox: null,
        contentBBoxSkippedReason: 'TOO_LARGE_FOR_ALPHA_DECODE'
      };
    }

    const fullBuffer = await readExactRange(handle, fileSize, 0, fileSize);
    if (fullBuffer.length !== fileSize) {
      throw new AppError('FILE_CHANGED', 'The asset file changed while it was being inspected.');
    }
    const { contentBBox, skippedReason } = computePngAlphaBBoxFromBuffer(fullBuffer, width, height);
    return {
      format: 'png',
      width,
      height,
      aspectRatio,
      contentBBox,
      ...(skippedReason !== undefined ? { contentBBoxSkippedReason: skippedReason } : {})
    };
  }

  // JPEG
  if (header.length >= 2 && header[0] === 0xff && header[1] === 0xd8) {
    const dims = await parseJpegDimensions(handle, fileSize, header);
    return {
      format: 'jpeg',
      width: dims?.width ?? null,
      height: dims?.height ?? null,
      aspectRatio: dims ? round6(dims.width / dims.height) : null
    };
  }

  // RIFF containers: WebP & WAV
  if (header.length >= 12 && header.toString('ascii', 0, 4) === 'RIFF') {
    const formType = header.toString('ascii', 8, 12);
    if (formType === 'WEBP') {
      const dims = parseWebpDimensions(header);
      return {
        format: 'webp',
        width: dims?.width ?? null,
        height: dims?.height ?? null,
        aspectRatio: dims ? round6(dims.width / dims.height) : null
      };
    }
    if (formType === 'WAVE') {
      const durationSec = await parseWavDuration(handle, fileSize);
      return { format: 'wav', durationSec };
    }
  }

  // OGG (Vorbis / Opus)
  if (header.length >= 4 && header.toString('ascii', 0, 4) === 'OggS') {
    const { format, durationSec } = await parseOgg(handle, fileSize, header);
    return { format, durationSec };
  }

  // FLAC
  if (header.length >= 4 && header.toString('ascii', 0, 4) === 'fLaC') {
    const durationSec = parseFlacDuration(header);
    return { format: 'flac', durationSec };
  }

  // MP3 (with optional ID3v2 tag)
  const mp3 = await parseMp3(handle, fileSize, header, displayPath);
  if (mp3.found) {
    return { format: 'mp3', durationSec: mp3.durationSec };
  }
  if (
    getId3v2Size(header) !== null
    && displayPath.toLowerCase().endsWith('.mp3')
  ) {
    return { format: 'mp3', durationSec: null };
  }

  return { format: 'unknown' };
}

async function openRegularAssetOrMissing(
  root: string,
  rootIdentity: BigIntStats,
  unauthorizedCode: 'PROJECT_NOT_AUTHORIZED' | 'SOURCE_NOT_AUTHORIZED',
  relativePath: string
): Promise<{ handle: FileHandle; before: BigIntStats } | null> {
  await assertRootIdentity(root, rootIdentity, unauthorizedCode);

  const segments = relativePath.split('/');
  let current = root;
  let targetBefore: BigIntStats | undefined;

  for (let i = 0; i < segments.length; i += 1) {
    current = path.join(current, segments[i] as string);
    let entryStat: BigIntStats;
    try {
      entryStat = await lstat(current, { bigint: true });
    } catch (error) {
      if (isNodeError(error, ['ENOENT'])) {
        return null;
      }
      if (isNodeError(error, ['ELOOP'])) {
        throw new AppError('PATH_INVALID', 'Symbolic links are not allowed in requested paths.');
      }
      if (isNodeError(error, ['ENOTDIR'])) {
        throw new AppError('PATH_INVALID', 'A path component is not a directory.');
      }
      if (isNodeError(error, ['EACCES', 'EPERM'])) {
        throw new AppError('FILE_NOT_READABLE', 'The requested asset path could not be read.');
      }
      throw new AppError('FILE_READ_FAILED', 'The requested asset could not be read.');
    }

    if (entryStat.isSymbolicLink()) {
      throw new AppError('PATH_INVALID', 'Symbolic links are not allowed in requested paths.');
    }
    if (i < segments.length - 1) {
      if (!entryStat.isDirectory()) {
        throw new AppError('PATH_INVALID', 'A path component is not a directory.');
      }
    } else {
      if (!entryStat.isFile()) {
        throw new AppError('PATH_INVALID', 'The requested asset target is not a regular file.');
      }
      targetBefore = entryStat;
    }
  }

  if (!targetBefore) {
    return null;
  }

  let resolvedTarget: string;
  try {
    resolvedTarget = await resolveSafe(root, relativePath);
  } catch (error) {
    if (error instanceof AppError && error.code === 'FILE_NOT_FOUND') {
      return null;
    }
    throw error;
  }

  let handle: FileHandle | undefined;
  try {
    handle = await open(resolvedTarget, OPEN_READ_FLAGS);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || !sameFileIdentity(targetBefore, before)) {
      throw new AppError('FILE_CHANGED', 'The requested asset changed before it could be read.');
    }

    const afterOpenPath = await realpath(resolvedTarget);
    if (!samePath(resolvedTarget, afterOpenPath) || !isWithinRoot(root, afterOpenPath)) {
      throw new AppError('PATH_OUTSIDE_PROJECT', 'The requested path is outside the authorized root.');
    }

    await assertRootIdentity(root, rootIdentity, unauthorizedCode);
    const returned = handle;
    handle = undefined;
    return { handle: returned, before };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (isNodeError(error, ['ENOENT'])) {
      return null;
    }
    if (isNodeError(error, ['ELOOP'])) {
      throw new AppError('PATH_INVALID', 'Symbolic links are not allowed in requested paths.');
    }
    if (isNodeError(error, ['EACCES', 'EPERM'])) {
      throw new AppError('FILE_NOT_READABLE', 'The requested asset could not be read.');
    }
    throw new AppError('FILE_READ_FAILED', 'The requested asset could not be read.');
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function inspectAssets(
  config: AppConfig,
  input: AssetInspectInput
): Promise<AssetInspectReport> {
  if (typeof input !== 'object' || input === null) {
    throw new AppError('INVALID_ARGUMENT', 'Inspection input must be an object.');
  }

  const hasProject = input.projectId !== undefined;
  const hasSource = input.sourceId !== undefined;
  if (hasProject === hasSource) {
    throw new AppError('INVALID_ARGUMENT', 'Provide exactly one of projectId or sourceId.');
  }

  if (input.computeAlphaBBox !== undefined && typeof input.computeAlphaBBox !== 'boolean') {
    throw new AppError('INVALID_ARGUMENT', 'computeAlphaBBox must be a boolean.');
  }
  const computeAlphaBBox = input.computeAlphaBBox ?? true;

  if (
    !Array.isArray(input.items)
    || input.items.length < 1
    || input.items.length > ASSET_INSPECT_LIMITS.maxItems
  ) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `items must contain between 1 and ${ASSET_INSPECT_LIMITS.maxItems} entries.`
    );
  }

  let authorizedRoot: string;
  let rootIdentity: BigIntStats;
  let unauthorizedCode: 'PROJECT_NOT_AUTHORIZED' | 'SOURCE_NOT_AUTHORIZED';
  let scope: { projectId?: string; sourceId?: string };

  if (hasProject) {
    if (typeof input.projectId !== 'string' || input.projectId === '') {
      throw new AppError('INVALID_ARGUMENT', 'projectId must be a non-empty string.');
    }
    const project = getProject(config, input.projectId);
    unauthorizedCode = 'PROJECT_NOT_AUTHORIZED';
    const canonical = await resolveCanonicalRoot(project.root, unauthorizedCode);
    authorizedRoot = canonical.root;
    rootIdentity = canonical.identity;
    scope = { projectId: input.projectId };
  } else {
    if (typeof input.sourceId !== 'string' || input.sourceId === '') {
      throw new AppError('INVALID_ARGUMENT', 'sourceId must be a non-empty string.');
    }
    const source = findSource(config, input.sourceId);
    unauthorizedCode = 'SOURCE_NOT_AUTHORIZED';
    const canonical = await resolveCanonicalRoot(source.root, unauthorizedCode);
    authorizedRoot = canonical.root;
    rootIdentity = canonical.identity;
    scope = { sourceId: input.sourceId };
  }

  const results: AssetInspectItemResult[] = [];

  for (const item of input.items) {
    if (typeof item !== 'object' || item === null) {
      throw new AppError('INVALID_ARGUMENT', 'Each item must be an object.');
    }
    if (typeof item.path !== 'string' || item.path === '') {
      throw new AppError('PATH_INVALID', 'Each item path must be a non-empty relative path.');
    }
    let relativePath: string;
    let echoedKind: AssetMediaKind | undefined;

    if (hasProject) {
      if (!isMediaKind(item.kind)) {
        throw new AppError('INVALID_ARGUMENT', 'kind is required and must be a valid media kind in project mode.');
      }
      let normalizedInput = item.path.replaceAll('\\', '/');
      while (normalizedInput.startsWith('./')) {
        normalizedInput = normalizedInput.slice(2);
      }
      if (normalizedInput === '') {
        throw new AppError('PATH_INVALID', 'Each item path must be a non-empty relative path.');
      }
      const validatedItemPath = validateRelativePath(normalizedInput);
      const segments = validatedItemPath.split('/');
      let assetRelativePath = validatedItemPath;
      const seg0 = casefoldForPlatform(segments[0]);
      const seg1 = segments.length >= 2 ? casefoldForPlatform(segments[1]) : '';
      if (segments.length >= 2 && seg0 === 'game' && KNOWN_GAME_ASSET_DIRS.has(seg1)) {
        if (seg1 === casefoldForPlatform(item.kind)) {
          if (segments.length < 3) {
            throw new AppError(
              'INVALID_ARGUMENT',
              `Asset path "${validatedItemPath}" is missing a file name after game/${item.kind}/.`
            );
          }
          assetRelativePath = segments.slice(2).join('/');
        } else {
          throw new AppError(
            'INVALID_ARGUMENT',
            `Asset path "${validatedItemPath}" belongs to game/${segments[1]}/, which does not match kind "${item.kind}".`
          );
        }
      }
      echoedKind = item.kind;
      relativePath = `game/${item.kind}/${assetRelativePath}`;
    } else {
      const validatedItemPath = validateRelativePath(item.path);
      if (item.kind !== undefined) {
        if (!isMediaKind(item.kind)) {
          throw new AppError('INVALID_ARGUMENT', 'kind must be a valid media kind when provided.');
        }
        echoedKind = item.kind;
      }
      relativePath = validatedItemPath;
    }

    const opened = await openRegularAssetOrMissing(
      authorizedRoot,
      rootIdentity,
      unauthorizedCode,
      relativePath
    );

    if (!opened) {
      results.push({
        path: relativePath,
        ...(echoedKind !== undefined ? { kind: echoedKind } : {}),
        exists: false,
        bytes: null,
        revision: null,
        format: null
      });
      continue;
    }

    const { handle, before } = opened;
    try {
      const sizeBig = before.size;
      const size = Number(sizeBig);
      const revision = sizeBig <= BigInt(ASSET_INSPECT_LIMITS.maxHashBytes)
        ? await hashFileStreaming(handle, size)
        : null;
      const metadata = await inspectOpenedFile(handle, size, relativePath, computeAlphaBBox);

      const after = await handle.stat({ bigint: true });
      if (!snapshotMatches(before, after)) {
        throw new AppError('FILE_CHANGED', 'The asset file changed while it was being inspected.');
      }

      results.push({
        path: relativePath,
        ...(echoedKind !== undefined ? { kind: echoedKind } : {}),
        exists: true,
        bytes: size,
        revision,
        ...metadata
      });
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  return { scope, items: results };
}
