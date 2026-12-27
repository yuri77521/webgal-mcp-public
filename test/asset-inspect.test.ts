import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ASSET_INSPECT_LIMITS,
  inspectAssets
} from '../src/asset-inspect.js';
import { AppError } from '../src/errors.js';
import type { AppConfig } from '../src/types.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makePngWithBox(
  width: number,
  height: number,
  box: { left: number; top: number; right: number; bottom: number } | null
): Buffer {
  const png = new PNG({ width, height, colorType: 6 });
  png.data.fill(0);
  if (box) {
    for (let y = box.top; y < box.bottom; y += 1) {
      for (let x = box.left; x < box.right; x += 1) {
        const idx = (y * width + x) * 4;
        png.data[idx] = 200;
        png.data[idx + 1] = 100;
        png.data[idx + 2] = 50;
        png.data[idx + 3] = 255;
      }
    }
  }
  return PNG.sync.write(png, { colorType: 6 });
}

function makeOpaqueRgbPng(width: number, height: number): Buffer {
  const png = new PNG({ width, height, colorType: 2, inputHasAlpha: false });
  for (let i = 0; i < width * height; i += 1) {
    png.data[i * 4] = 12;
    png.data[i * 4 + 1] = 34;
    png.data[i * 4 + 2] = 56;
    png.data[i * 4 + 3] = 255;
  }
  return PNG.sync.write(png, { colorType: 2 });
}

function makeSyntheticJpegSof0(width: number, height: number): Buffer {
  // SOI + APP0 (length 16) + fill bytes + SOF0 (length 11: 1 prec + 2 h + 2 w + 1 comp + 3 comp info) + EOI
  const app0Payload = Buffer.alloc(14, 0);
  const app0 = Buffer.concat([Buffer.from([0xff, 0xe0, 0x00, 0x10]), app0Payload]);
  const sof0 = Buffer.alloc(13);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(11, 2);
  sof0[4] = 8;
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 1; // 1 component
  sof0[10] = 1;
  sof0[11] = 0x11;
  sof0[12] = 0;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    app0,
    Buffer.from([0xff, 0xff]), // fill byte + marker prefix test
    sof0.subarray(1),
    Buffer.from([0xff, 0xd9])
  ]);
}

function makeSyntheticJpegSof2(width: number, height: number): Buffer {
  const sof2 = Buffer.alloc(13);
  sof2[0] = 0xff;
  sof2[1] = 0xc2;
  sof2.writeUInt16BE(11, 2);
  sof2[4] = 8;
  sof2.writeUInt16BE(height, 5);
  sof2.writeUInt16BE(width, 7);
  sof2[9] = 1;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof2, Buffer.from([0xff, 0xd9])]);
}

function makeSyntheticWebpVp8l(width: number, height: number): Buffer {
  const payload = Buffer.alloc(8);
  payload[0] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  payload.writeUInt32LE(bits >>> 0, 1);

  const riff = Buffer.alloc(12 + 8 + payload.length);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(riff.length - 8, 4);
  riff.write('WEBP', 8, 'ascii');
  riff.write('VP8L', 12, 'ascii');
  riff.writeUInt32LE(payload.length, 16);
  payload.copy(riff, 20);
  return riff;
}

function makeSyntheticWebpVp8x(width: number, height: number): Buffer {
  const payload = Buffer.alloc(10);
  payload.writeUInt32LE(0x00000010, 0); // alpha flag
  payload.writeUIntLE(width - 1, 4, 3);
  payload.writeUIntLE(height - 1, 7, 3);

  const riff = Buffer.alloc(12 + 8 + payload.length);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(riff.length - 8, 4);
  riff.write('WEBP', 8, 'ascii');
  riff.write('VP8X', 12, 'ascii');
  riff.writeUInt32LE(payload.length, 16);
  payload.copy(riff, 20);
  return riff;
}

function makeSyntheticWebpVp8Lossy(width: number, height: number): Buffer {
  const payload = Buffer.alloc(12);
  payload[0] = 0x00; // keyframe
  payload[3] = 0x9d;
  payload[4] = 0x01;
  payload[5] = 0x2a;
  payload.writeUInt16LE(width & 0x3fff, 6);
  payload.writeUInt16LE(height & 0x3fff, 8);

  const riff = Buffer.alloc(12 + 8 + payload.length);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(riff.length - 8, 4);
  riff.write('WEBP', 8, 'ascii');
  riff.write('VP8 ', 12, 'ascii');
  riff.writeUInt32LE(payload.length, 16);
  payload.copy(riff, 20);
  return riff;
}

function makeSyntheticWav(sampleRate: number, channels: number, bitsPerSample: number, durationSec: number): Buffer {
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const dataSize = Math.round(byteRate * durationSec);
  // Insert an odd-sized LIST/JUNK chunk to verify word-alignment padding!
  const junkData = Buffer.from('ABC', 'ascii'); // 3 bytes -> padded to 4 bytes
  const buf = Buffer.alloc(12 + (8 + 16) + (8 + 4) + (8 + dataSize));
  let off = 0;
  buf.write('RIFF', off, 'ascii'); off += 4;
  buf.writeUInt32LE(buf.length - 8, off); off += 4;
  buf.write('WAVE', off, 'ascii'); off += 4;

  buf.write('fmt ', off, 'ascii'); off += 4;
  buf.writeUInt32LE(16, off); off += 4;
  buf.writeUInt16LE(1, off); off += 2; // PCM
  buf.writeUInt16LE(channels, off); off += 2;
  buf.writeUInt32LE(sampleRate, off); off += 4;
  buf.writeUInt32LE(byteRate, off); off += 4;
  buf.writeUInt16LE(blockAlign, off); off += 2;
  buf.writeUInt16LE(bitsPerSample, off); off += 2;

  buf.write('JUNK', off, 'ascii'); off += 4;
  buf.writeUInt32LE(junkData.length, off); off += 4;
  junkData.copy(buf, off); off += 4; // 3 + 1 pad

  buf.write('data', off, 'ascii'); off += 4;
  buf.writeUInt32LE(dataSize, off); off += 4;
  return buf;
}

function makeSyntheticFlac(sampleRate: number, totalSamples: bigint): Buffer {
  const streamInfo = Buffer.alloc(34);
  streamInfo.writeUInt16BE(4096, 0);
  streamInfo.writeUInt16BE(4096, 2);
  // channels=2 (encoded as 1), bitsPerSample=16 (encoded as 15)
  const packed = (BigInt(sampleRate) << 44n)
    | (1n << 41n)
    | (15n << 36n)
    | (totalSamples & 0xfffffffffn);
  streamInfo.writeBigUInt64BE(packed, 10);

  const header = Buffer.alloc(8);
  header.write('fLaC', 0, 'ascii');
  header[4] = 0x80 | 0; // last metadata block = true, type = STREAMINFO (0)
  header.writeUIntBE(34, 5, 3);
  return Buffer.concat([header, streamInfo]);
}

function makeOggPage(
  payload: Buffer,
  granulePosition: bigint,
  headerType: number,
  serial: number,
  sequence: number
): Buffer {
  const segments: number[] = [];
  let remaining = payload.length;
  do {
    const chunk = Math.min(255, remaining);
    segments.push(chunk);
    remaining -= chunk;
  } while (remaining > 0);
  const page = Buffer.alloc(27 + segments.length + payload.length);
  page.write('OggS', 0, 'ascii');
  page[4] = 0; // version
  page[5] = headerType;
  page.writeBigInt64LE(granulePosition, 6);
  page.writeUInt32LE(serial, 14);
  page.writeUInt32LE(sequence, 18);
  page.writeUInt32LE(0, 22); // CRC placeholder
  page[26] = segments.length;
  segments.forEach((value, idx) => { page[27 + idx] = value; });
  payload.copy(page, 27 + segments.length);
  return page;
}

function makeSyntheticOggVorbis(sampleRate: number, totalSamples: bigint): Buffer {
  const idPacket = Buffer.alloc(30);
  idPacket.write('\x01vorbis', 0, 'latin1');
  idPacket.writeUInt32LE(0, 7); // version
  idPacket[11] = 2; // channels
  idPacket.writeUInt32LE(sampleRate, 12);

  const bos = makeOggPage(idPacket, 0n, 0x02, 1234, 0);
  const middle = makeOggPage(Buffer.alloc(32, 0xaa), -1n, 0x00, 1234, 1);
  const eos = makeOggPage(Buffer.alloc(16, 0xbb), totalSamples, 0x04, 1234, 2);
  // Trailing page with granule = -1 to ensure parser skips -1n and picks previous valid granule
  const trailingInvalid = makeOggPage(Buffer.alloc(8, 0xcc), -1n, 0x04, 1234, 3);
  return Buffer.concat([bos, middle, eos, trailingInvalid]);
}

function makeSyntheticOggOpus(preSkip: number, totalAudioSamples48k: bigint): Buffer {
  const opusHead = Buffer.alloc(19);
  opusHead.write('OpusHead', 0, 'ascii');
  opusHead[8] = 1; // version
  opusHead[9] = 2; // channels
  opusHead.writeUInt16LE(preSkip, 10);
  opusHead.writeUInt32LE(44100, 12); // input sample rate (must be ignored; clock rate is always 48000!)

  const bos = makeOggPage(opusHead, 0n, 0x02, 5678, 0);
  const granule = totalAudioSamples48k + BigInt(preSkip);
  const eos = makeOggPage(Buffer.alloc(24, 0x11), granule, 0x04, 5678, 1);
  return Buffer.concat([bos, eos]);
}

function makeId3v2Tag(payloadSize: number, withFooter = false): Buffer {
  const flags = withFooter ? 0x10 : 0x00;
  const header = Buffer.alloc(10);
  header.write('ID3', 0, 'ascii');
  header[3] = 4; // v2.4
  header[4] = 0;
  header[5] = flags;
  header[6] = (payloadSize >>> 21) & 0x7f;
  header[7] = (payloadSize >>> 14) & 0x7f;
  header[8] = (payloadSize >>> 7) & 0x7f;
  header[9] = payloadSize & 0x7f;
  const body = Buffer.alloc(payloadSize, 0);
  const footer = withFooter ? Buffer.from('3DI\x04\x00\x10\x00\x00\x00\x00', 'latin1') : Buffer.alloc(0);
  return Buffer.concat([header, body, footer]);
}

function makeMpeg1L3Header(bitrateIdx: number, sampleRateIdx: number, stereo = true): Buffer {
  // sync: FF FB (MPEG1, Layer III, no CRC)
  const b0 = 0xff;
  const b1 = 0xfb;
  const b2 = (bitrateIdx << 4) | (sampleRateIdx << 2);
  const b3 = stereo ? 0x00 : 0xc0; // 0 = stereo, 3 = mono
  return Buffer.from([b0, b1, b2, b3]);
}

function makeSyntheticMp3Cbr(
  bitrateIdx: number,
  bitrateKbps: number,
  durationSec: number,
  options?: { id3v2Size?: number; id3v2Footer?: boolean; id3v1?: boolean }
): Buffer {
  const audioBytes = Math.round((bitrateKbps * 1000 * durationSec) / 8);
  const audio = Buffer.alloc(audioBytes, 0);
  makeMpeg1L3Header(bitrateIdx, 0, true).copy(audio, 0); // 44100 Hz
  const prefix = options?.id3v2Size ? makeId3v2Tag(options.id3v2Size, options.id3v2Footer) : Buffer.alloc(0);
  const suffix = options?.id3v1 ? Buffer.concat([Buffer.from('TAG', 'ascii'), Buffer.alloc(125, 0)]) : Buffer.alloc(0);
  return Buffer.concat([prefix, audio, suffix]);
}

function makeSyntheticMp3Xing(frames: number, sampleRateIdx = 0, mono = false): Buffer {
  const sideInfoSize = mono ? 17 : 32;
  const frame = Buffer.alloc(4 + sideInfoSize + 12 + 200, 0);
  makeMpeg1L3Header(9, sampleRateIdx, !mono).copy(frame, 0); // 128 kbps
  const xingOffset = 4 + sideInfoSize;
  frame.write('Xing', xingOffset, 'ascii');
  frame.writeUInt32BE(0x01, xingOffset + 4); // frames flag
  frame.writeUInt32BE(frames, xingOffset + 8);
  return frame;
}

function makeSyntheticMp3Vbri(frames: number, sampleRateIdx = 0): Buffer {
  const frame = Buffer.alloc(36 + 18 + 100, 0);
  makeMpeg1L3Header(9, sampleRateIdx, true).copy(frame, 0); // 128 kbps
  const vbriOffset = 36;
  frame.write('VBRI', vbriOffset, 'ascii');
  frame.writeUInt32BE(frames, vbriOffset + 14);
  return frame;
}

async function createFixtureEnv(): Promise<{
  projectRoot: string;
  sourceRoot: string;
  config: AppConfig;
}> {
  const projectRoot = await makeTempDir('webgal-inspect-proj-');
  const sourceRoot = await makeTempDir('webgal-inspect-src-');
  await mkdir(path.join(projectRoot, 'game', 'figure'), { recursive: true });
  await mkdir(path.join(projectRoot, 'game', 'background'), { recursive: true });
  await mkdir(path.join(projectRoot, 'game', 'bgm'), { recursive: true });
  await mkdir(path.join(projectRoot, 'game', 'vocal'), { recursive: true });
  const config: AppConfig = {
    version: 1,
    projects: [{ id: 'proj1', root: projectRoot }],
    sources: [{ id: 'src1', root: sourceRoot }]
  };
  return { projectRoot, sourceRoot, config };
}

describe('inspectAssets', () => {
  it('exposes the expected bounded limits', () => {
    expect(ASSET_INSPECT_LIMITS).toEqual({
      maxItems: 32,
      maxPngDecodeBytes: 16 * 1024 * 1024,
      maxPngDecodePixels: 16_777_216,
      maxHashBytes: 100 * 1024 * 1024
    });
  });

  it('inspects PNG images with alpha bbox, opaque fast path, transparent image, and computeAlphaBBox=false', async () => {
    const { projectRoot, config } = await createFixtureEnv();
    const figBox = makePngWithBox(100, 200, { left: 20, top: 40, right: 80, bottom: 160 });
    const figOpaque = makeOpaqueRgbPng(64, 32);
    const figEmpty = makePngWithBox(50, 50, null);

    await writeFile(path.join(projectRoot, 'game', 'figure', 'box.png'), figBox);
    await writeFile(path.join(projectRoot, 'game', 'figure', 'opaque.png'), figOpaque);
    await writeFile(path.join(projectRoot, 'game', 'figure', 'empty.png'), figEmpty);

    const report = await inspectAssets(config, {
      projectId: 'proj1',
      items: [
        { kind: 'figure', path: 'box.png' },
        { kind: 'figure', path: 'opaque.png' },
        { kind: 'figure', path: 'empty.png' }
      ]
    });

    expect(report.scope).toEqual({ projectId: 'proj1' });
    expect(report.items).toEqual([
      {
        path: 'game/figure/box.png',
        kind: 'figure',
        exists: true,
        bytes: figBox.length,
        revision: sha256(figBox),
        format: 'png',
        width: 100,
        height: 200,
        aspectRatio: 0.5,
        contentBBox: {
          top: 40,
          bottom: 160,
          left: 20,
          right: 80,
          heightRatio: 0.6
        }
      },
      {
        path: 'game/figure/opaque.png',
        kind: 'figure',
        exists: true,
        bytes: figOpaque.length,
        revision: sha256(figOpaque),
        format: 'png',
        width: 64,
        height: 32,
        aspectRatio: 2,
        contentBBox: {
          top: 0,
          bottom: 32,
          left: 0,
          right: 64,
          heightRatio: 1
        }
      },
      {
        path: 'game/figure/empty.png',
        kind: 'figure',
        exists: true,
        bytes: figEmpty.length,
        revision: sha256(figEmpty),
        format: 'png',
        width: 50,
        height: 50,
        aspectRatio: 1,
        contentBBox: null
      }
    ]);

    const skipped = await inspectAssets(config, {
      projectId: 'proj1',
      items: [{ kind: 'figure', path: 'box.png' }],
      computeAlphaBBox: false
    });
    expect(skipped.items[0].width).toBe(100);
    expect(skipped.items[0].height).toBe(200);
    expect(skipped.items[0].contentBBox).toBeUndefined();
    expect(skipped.items[0].contentBBoxSkippedReason).toBeUndefined();
  });

  it('skips alpha decode for PNG exceeding maxPngDecodePixels without OOM', async () => {
    const { projectRoot, config } = await createFixtureEnv();
    // Minimal header-only PNG claiming 5000 x 5000 RGBA (25M pixels > 16_777_216)
    const header = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
    header.writeUInt32BE(13, 8);
    header.write('IHDR', 12, 'ascii');
    header.writeUInt32BE(5000, 16);
    header.writeUInt32BE(5000, 20);
    header[24] = 8; // bit depth
    header[25] = 6; // RGBA
    await writeFile(path.join(projectRoot, 'game', 'background', 'huge.png'), header);

    const report = await inspectAssets(config, {
      projectId: 'proj1',
      items: [{ kind: 'background', path: 'huge.png' }]
    });
    expect(report.items[0]).toMatchObject({
      format: 'png',
      width: 5000,
      height: 5000,
      aspectRatio: 1,
      contentBBox: null,
      contentBBoxSkippedReason: 'TOO_LARGE_FOR_ALPHA_DECODE'
    });
  });

  it('parses JPEG (SOF0/SOF2) and WebP (VP8L, VP8X, VP8 lossy) dimensions accurately', async () => {
    const { sourceRoot, config } = await createFixtureEnv();
    const jpgSof0 = makeSyntheticJpegSof0(1920, 1080);
    const jpgSof2 = makeSyntheticJpegSof2(800, 600);
    const webpL = makeSyntheticWebpVp8l(1280, 720);
    const webpX = makeSyntheticWebpVp8x(2560, 1440);
    const webpLossy = makeSyntheticWebpVp8Lossy(640, 480);

    await writeFile(path.join(sourceRoot, 'a.jpg'), jpgSof0);
    await writeFile(path.join(sourceRoot, 'b.jpg'), jpgSof2);
    await writeFile(path.join(sourceRoot, 'c.webp'), webpL);
    await writeFile(path.join(sourceRoot, 'd.webp'), webpX);
    await writeFile(path.join(sourceRoot, 'e.webp'), webpLossy);

    const report = await inspectAssets(config, {
      sourceId: 'src1',
      items: [
        { path: 'a.jpg' },
        { path: 'b.jpg' },
        { path: 'c.webp' },
        { path: 'd.webp' },
        { path: 'e.webp' }
      ]
    });

    expect(report.scope).toEqual({ sourceId: 'src1' });
    expect(report.items[0]).toMatchObject({ format: 'jpeg', width: 1920, height: 1080, aspectRatio: 1.777778 });
    expect(report.items[1]).toMatchObject({ format: 'jpeg', width: 800, height: 600, aspectRatio: 1.333333 });
    expect(report.items[2]).toMatchObject({ format: 'webp', width: 1280, height: 720, aspectRatio: 1.777778 });
    expect(report.items[3]).toMatchObject({ format: 'webp', width: 2560, height: 1440, aspectRatio: 1.777778 });
    expect(report.items[4]).toMatchObject({ format: 'webp', width: 640, height: 480, aspectRatio: 1.333333 });
  });

  it('parses WAV, FLAC, OGG Vorbis, OGG Opus (48kHz + preSkip), and MP3 (CBR/Xing/VBRI/ID3) durations', async () => {
    const { projectRoot, config } = await createFixtureEnv();
    const wav = makeSyntheticWav(44100, 2, 16, 2);
    const flac = makeSyntheticFlac(48000, BigInt(Math.round(48000 * 3.5)));
    const vorbis = makeSyntheticOggVorbis(44100, BigInt(Math.round(44100 * 2.5)));
    const opus = makeSyntheticOggOpus(312, BigInt(Math.round(48000 * 1.5)));
    const mp3Cbr = makeSyntheticMp3Cbr(9, 128, 4, { id3v2Size: 128, id3v2Footer: true, id3v1: true });
    const mp3Xing = makeSyntheticMp3Xing(100, 0, false); // 100 * 1152 / 44100 = 2.612
    const mp3Vbri = makeSyntheticMp3Vbri(50, 1); // 50 * 1152 / 48000 = 1.2

    await writeFile(path.join(projectRoot, 'game', 'bgm', 'tone.wav'), wav);
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'tone.flac'), flac);
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'theme.ogg'), vorbis);
    await writeFile(path.join(projectRoot, 'game', 'vocal', 'line.opus'), opus);
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'cbr.mp3'), mp3Cbr);
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'xing.mp3'), mp3Xing);
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'vbri.mp3'), mp3Vbri);

    const report = await inspectAssets(config, {
      projectId: 'proj1',
      items: [
        { kind: 'bgm', path: 'tone.wav' },
        { kind: 'bgm', path: 'tone.flac' },
        { kind: 'bgm', path: 'theme.ogg' },
        { kind: 'vocal', path: 'line.opus' },
        { kind: 'bgm', path: 'cbr.mp3' },
        { kind: 'bgm', path: 'xing.mp3' },
        { kind: 'bgm', path: 'vbri.mp3' }
      ]
    });

    expect(report.items[0]).toMatchObject({ format: 'wav', durationSec: 2 });
    expect(report.items[1]).toMatchObject({ format: 'flac', durationSec: 3.5 });
    expect(report.items[2]).toMatchObject({ format: 'ogg-vorbis', durationSec: 2.5 });
    expect(report.items[3]).toMatchObject({ format: 'ogg-opus', durationSec: 1.5 });
    expect(report.items[4]).toMatchObject({ format: 'mp3', durationSec: 4 });
    expect(report.items[5]).toMatchObject({ format: 'mp3', durationSec: 2.612 });
    expect(report.items[6]).toMatchObject({ format: 'mp3', durationSec: 1.2 });
  });

  it('handles missing files, unknown formats, and corrupt/truncated media gracefully without throwing', async () => {
    const { projectRoot, config } = await createFixtureEnv();
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'bad.ogg'), Buffer.from('OggS\x00\x02', 'latin1'));
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'bad.wav'), Buffer.from('RIFF\x10\x00\x00\x00WAVE', 'ascii'));
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'bad.flac'), Buffer.from('fLaC\x00', 'ascii'));
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'bad.mp3'), Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00garbage', 'ascii'));
    await writeFile(path.join(projectRoot, 'game', 'background', 'bad.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    await writeFile(path.join(projectRoot, 'game', 'background', 'bad.webp'), Buffer.from('RIFF\x04\x00\x00\x00WEBP', 'ascii'));
    await writeFile(path.join(projectRoot, 'game', 'background', 'bad.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
    await writeFile(path.join(projectRoot, 'game', 'background', 'plain.bin'), Buffer.from('hello world', 'ascii'));

    const report = await inspectAssets(config, {
      projectId: 'proj1',
      items: [
        { kind: 'figure', path: 'missing.png' },
        { kind: 'bgm', path: 'bad.ogg' },
        { kind: 'bgm', path: 'bad.wav' },
        { kind: 'bgm', path: 'bad.flac' },
        { kind: 'bgm', path: 'bad.mp3' },
        { kind: 'background', path: 'bad.jpg' },
        { kind: 'background', path: 'bad.webp' },
        { kind: 'background', path: 'bad.png' },
        { kind: 'background', path: 'plain.bin' }
      ]
    });

    expect(report.items[0]).toEqual({
      path: 'game/figure/missing.png',
      kind: 'figure',
      exists: false,
      bytes: null,
      revision: null,
      format: null
    });
    expect(report.items[1]).toMatchObject({ format: 'ogg', durationSec: null });
    expect(report.items[2]).toMatchObject({ format: 'wav', durationSec: null });
    expect(report.items[3]).toMatchObject({ format: 'flac', durationSec: null });
    expect(report.items[4]).toMatchObject({ format: 'mp3', durationSec: null });
    expect(report.items[5]).toMatchObject({ format: 'jpeg', width: null, height: null, aspectRatio: null });
    expect(report.items[6]).toMatchObject({ format: 'webp', width: null, height: null, aspectRatio: null });
    expect(report.items[7]).toMatchObject({ format: 'png', width: null, height: null, aspectRatio: null, contentBBox: null });
    expect(report.items[8]).toMatchObject({ format: 'unknown' });
  });

  it('validates scope, item count limits, required kind, unauthorized sources, and traversal', async () => {
    const { projectRoot, sourceRoot, config } = await createFixtureEnv();

    await expect(inspectAssets(config, { items: [{ path: 'a.png' }] }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(inspectAssets(config, { projectId: 'proj1', sourceId: 'src1', items: [{ kind: 'figure', path: 'a.png' }] }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(inspectAssets(config, { projectId: 'proj1', items: [] }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(inspectAssets(config, {
      sourceId: 'src1',
      items: Array.from({ length: 33 }, (_, i) => ({ path: `f${i}.png` }))
    })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(inspectAssets(config, { projectId: 'proj1', items: [{ path: 'a.png' }] }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(inspectAssets(config, { sourceId: 'nope', items: [{ path: 'a.png' }] }))
      .rejects.toMatchObject({ code: 'SOURCE_NOT_AUTHORIZED' });
    await expect(inspectAssets(config, { projectId: 'proj1', items: [{ kind: 'figure', path: '../secret.png' }] }))
      .rejects.toMatchObject({ code: 'PATH_INVALID' });

    // Never leak absolute paths in error messages
    try {
      await inspectAssets(config, { projectId: 'proj1', items: [{ kind: 'figure', path: path.join(projectRoot, 'a.png') }] });
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('PATH_INVALID');
      expect((error as AppError).message).not.toContain(projectRoot);
      expect((error as AppError).message).not.toContain(sourceRoot);
    }

    // Source mode ignores kind for path resolution
    const sample = makeOpaqueRgbPng(10, 20);
    await writeFile(path.join(sourceRoot, 'custom.png'), sample);
    const srcReport = await inspectAssets(config, {
      sourceId: 'src1',
      items: [{ kind: 'figure', path: 'custom.png' }]
    });
    expect(srcReport.items[0].path).toBe('custom.png');
    expect(srcReport.items[0].kind).toBe('figure');
    expect(srcReport.items[0].exists).toBe(true);
    expect(srcReport.items[0].width).toBe(10);
    expect(srcReport.items[0].height).toBe(20);
  });

  it('rejects symlinks and non-regular files cleanly', async () => {
    const { projectRoot, sourceRoot, config } = await createFixtureEnv();
    const outsideFile = path.join(sourceRoot, 'outside.png');
    await writeFile(outsideFile, makeOpaqueRgbPng(8, 8));
    await mkdir(path.join(projectRoot, 'game', 'figure', 'subdir'), { recursive: true });

    await expect(inspectAssets(config, {
      projectId: 'proj1',
      items: [{ kind: 'figure', path: 'subdir' }]
    })).rejects.toMatchObject({ code: 'PATH_INVALID' });

    const linkPath = path.join(projectRoot, 'game', 'figure', 'linked.png');
    let symlinkCreated = false;
    try {
      await symlink(outsideFile, linkPath, 'file');
      symlinkCreated = true;
    } catch {
      // Windows without Developer Mode / symlink privilege may reject file symlink creation.
    }
    if (symlinkCreated) {
      await expect(inspectAssets(config, {
        projectId: 'proj1',
        items: [{ kind: 'figure', path: 'linked.png' }]
      })).rejects.toMatchObject({ code: 'PATH_INVALID' });
    }
  });

  it('prevents binary parser false positives and handles CRC Xing, OGG serial mismatch, header-truncated OGG, short OpusHead, and unconfirmed PNG IDAT', async () => {
    const { projectRoot, sourceRoot, config } = await createFixtureEnv();

    // 1. 64 KiB .bin with accidental FF FA 90 00 sync sequence must NOT be misclassified as mp3
    const fakeBin = Buffer.alloc(64 * 1024, 0x41);
    Buffer.from([0xff, 0xfa, 0x90, 0x00]).copy(fakeBin, 12345);
    await writeFile(path.join(sourceRoot, 'random.bin'), fakeBin);

    // 2. OGG Vorbis with embedded fake trailing OggS (wrong serial 9999, granule 999s)
    const idPacket = Buffer.alloc(30);
    idPacket.write('\x01vorbis', 0, 'latin1');
    idPacket.writeUInt32LE(0, 7);
    idPacket[11] = 2;
    idPacket.writeUInt32LE(44100, 12);
    const bos = makeOggPage(idPacket, 0n, 0x02, 1234, 0);
    const realEos = makeOggPage(Buffer.alloc(16, 0xbb), BigInt(Math.round(44100 * 2.5)), 0x04, 1234, 1);
    const spoofPage = makeOggPage(Buffer.alloc(16, 0xcc), BigInt(44100 * 999), 0x04, 9999, 1);
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'spoof.ogg'), Buffer.concat([bos, realEos, spoofPage]));

    // 3. Header-truncated OGG Vorbis (BOS + comment page with granule=0, no EOS)
    const commentPage = makeOggPage(Buffer.from('\x03vorbis\x00\x00\x00\x00\x00\x00\x00\x00', 'latin1'), 0n, 0x00, 2222, 1);
    const bos2 = makeOggPage(idPacket, 0n, 0x02, 2222, 0);
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'truncated.ogg'), Buffer.concat([bos2, commentPage]));

    // 4. MP3 with CRC protection bit clear ((b1 & 1) === 0) and Xing header shifted by +2 bytes
    const xingCrc = Buffer.alloc(4 + 2 + 32 + 12 + 100, 0);
    xingCrc[0] = 0xff;
    xingCrc[1] = 0xfa; // MPEG1 Layer III, CRC present (bit 0 = 0)
    xingCrc[2] = (9 << 4) | (0 << 2); // 128 kbps, 44100 Hz
    xingCrc[3] = 0x00; // stereo
    const xingCrcOff = 4 + 2 + 32;
    xingCrc.write('Xing', xingCrcOff, 'ascii');
    xingCrc.writeUInt32BE(0x01, xingCrcOff + 4);
    xingCrc.writeUInt32BE(100, xingCrcOff + 8); // 100 * 1152 / 44100 = 2.612
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'xing-crc.mp3'), xingCrc);

    // 5. Raw .mp3 with single fake sync inside garbage (no ID3v2, no Xing/VBRI, no second consecutive frame)
    const singleFakeSync = Buffer.alloc(2048, 0x41);
    makeMpeg1L3Header(9, 0, true).copy(singleFakeSync, 100);
    await writeFile(path.join(projectRoot, 'game', 'bgm', 'not-really.mp3'), singleFakeSync);

    // 6. Short OpusHead (< 19 bytes) must not be classified as ogg-opus
    const shortOpusHead = Buffer.alloc(12);
    shortOpusHead.write('OpusHead', 0, 'ascii');
    shortOpusHead[8] = 1;
    shortOpusHead[9] = 2;
    shortOpusHead.writeUInt16LE(312, 10);
    const shortOpusBos = makeOggPage(shortOpusHead, 0n, 0x02, 7777, 0);
    const shortOpusEos = makeOggPage(Buffer.alloc(16, 0x11), 48312n, 0x04, 7777, 1);
    await writeFile(path.join(projectRoot, 'game', 'vocal', 'short-opus.ogg'), Buffer.concat([shortOpusBos, shortOpusEos]));

    // 7. RGB PNG (colorType 2) truncated before IDAT must NOT take opaque fast path
    const rgbNoIdat = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(rgbNoIdat, 0);
    rgbNoIdat.writeUInt32BE(13, 8);
    rgbNoIdat.write('IHDR', 12, 'ascii');
    rgbNoIdat.writeUInt32BE(32, 16);
    rgbNoIdat.writeUInt32BE(32, 20);
    rgbNoIdat[24] = 8;
    rgbNoIdat[25] = 2; // RGB
    await writeFile(path.join(projectRoot, 'game', 'background', 'no-idat.png'), rgbNoIdat);

    const srcReport = await inspectAssets(config, {
      sourceId: 'src1',
      items: [{ path: 'random.bin' }]
    });
    expect(srcReport.items[0]).toMatchObject({ format: 'unknown' });

    const projReport = await inspectAssets(config, {
      projectId: 'proj1',
      items: [
        { kind: 'bgm', path: 'spoof.ogg' },
        { kind: 'bgm', path: 'truncated.ogg' },
        { kind: 'bgm', path: 'xing-crc.mp3' },
        { kind: 'bgm', path: 'not-really.mp3' },
        { kind: 'vocal', path: 'short-opus.ogg' },
        { kind: 'background', path: 'no-idat.png' }
      ]
    });

    expect(projReport.items[0]).toMatchObject({ format: 'ogg-vorbis', durationSec: 2.5 });
    expect(projReport.items[1]).toMatchObject({ format: 'ogg-vorbis', durationSec: null });
    expect(projReport.items[2]).toMatchObject({ format: 'mp3', durationSec: 2.612 });
    expect(projReport.items[3]).toMatchObject({ format: 'unknown' });
    expect(projReport.items[4]).toMatchObject({ format: 'ogg', durationSec: null });
    expect(projReport.items[5]).toMatchObject({
      format: 'png',
      width: 32,
      height: 32,
      contentBBox: null,
      contentBBoxSkippedReason: 'DECODE_FAILED'
    });
  });

  it('accepts matching game/<kind>/ prefix and normalizes ./ and backslashes in project mode, while rejecting mismatched game/<otherDir>/', async () => {
    const { projectRoot, config } = await createFixtureEnv();
    const figBytes = makeOpaqueRgbPng(12, 24);
    await writeFile(path.join(projectRoot, 'game', 'figure', 'stand.png'), figBytes);

    const report = await inspectAssets(config, {
      projectId: 'proj1',
      items: [
        { kind: 'figure', path: 'game/figure/stand.png' },
        { kind: 'figure', path: './game/figure/stand.png' },
        { kind: 'figure', path: 'game\\figure\\stand.png' },
        { kind: 'figure', path: './stand.png' },
      ]
    });

    for (const item of report.items) {
      expect(item).toMatchObject({
        path: 'game/figure/stand.png',
        kind: 'figure',
        exists: true,
        bytes: figBytes.length,
        format: 'png',
        width: 12,
        height: 24,
      });
    }

    await expect(inspectAssets(config, {
      projectId: 'proj1',
      items: [{ kind: 'figure', path: 'game/vocal/a.ogg' }]
    })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });

    await expect(inspectAssets(config, {
      projectId: 'proj1',
      items: [{ kind: 'background', path: 'game/scene/start.txt' }]
    })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });

    await expect(inspectAssets(config, {
      projectId: 'proj1',
      items: [{ kind: 'figure', path: 'game/figure' }]
    })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });

    if (process.platform === 'win32') {
      const upperReport = await inspectAssets(config, {
        projectId: 'proj1',
        items: [{ kind: 'figure', path: 'GAME/FIGURE/stand.png' }]
      });
      expect(upperReport.items[0]).toMatchObject({
        path: 'game/figure/stand.png',
        kind: 'figure',
        exists: true,
        bytes: figBytes.length,
        format: 'png',
      });

      await expect(inspectAssets(config, {
        projectId: 'proj1',
        items: [{ kind: 'figure', path: 'GAME/VOCAL/a.ogg' }]
      })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });

      await expect(inspectAssets(config, {
        projectId: 'proj1',
        items: [{ kind: 'figure', path: 'GAME/FIGURE' }]
      })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
  });
});
