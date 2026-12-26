import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeScene, readAudioHeaderSafe, type AudioHeaderInfo } from '../src/analysis.js';

function headerOf(magic: string | number[], totalBytes = 4096): AudioHeaderInfo {
  const src = typeof magic === 'string' ? Buffer.from(magic, 'ascii') : Buffer.from(magic);
  const header = Buffer.alloc(Math.min(16, totalBytes));
  src.copy(header, 0, 0, Math.min(src.length, header.length));
  return { bytes: totalBytes, header };
}

describe('v1.3.1 ISSUE-04 static diagnostics', () => {
  describe('UNKNOWN_OPTION_FLAG', () => {
    it('flags typo option keys with closest-match suggestion', async () => {
      const text = [
        'changeBg:bg.webp -entter=fadeIn;',
        'Asahi:Hello -vocall=voice.ogg;',
      ].join('\n');

      const result = await analyzeScene(text, 'ch1.txt', async () => true);
      const flags = result.diagnostics.filter((d) => d.code === 'UNKNOWN_OPTION_FLAG');
      expect(flags).toHaveLength(2);
      expect(flags[0]).toMatchObject({ startLine: 1, severity: 'warning' });
      expect(flags[0].message).toContain('"-entter"');
      expect(flags[0].message).toContain('"-enter"');
      expect(flags[1]).toMatchObject({ startLine: 2, severity: 'warning' });
      expect(flags[1].message).toContain('"-vocall"');
      expect(flags[1].message).toContain('"-vocal"');
    });

    it('flags raw audio shorthand with or without = on say and non-say commands accurately', async () => {
      const text = [
        'changeBg:bg.webp -clip.ogg=1;',
        'changeBg:bg.webp -clip2.ogg;',
        'changeBg:bg.webp -vocal=legit.ogg;',
        'Asahi:Hello -foo.ogg=1;',
      ].join('\n');
      const result = await analyzeScene(text, 'ch1.txt', async () => true);
      const flags = result.diagnostics.filter((d) => d.code === 'UNKNOWN_OPTION_FLAG');
      expect(flags).toHaveLength(4);
      expect(flags[0]).toMatchObject({ startLine: 1, severity: 'warning' });
      expect(flags[0].message).toContain('"-clip.ogg"');
      expect(flags[0].message).not.toContain('"-vocal"');
      expect(flags[1]).toMatchObject({ startLine: 2, severity: 'warning' });
      expect(flags[1].message).toContain('"-clip2.ogg"');
      expect(flags[1].message).not.toContain('"-vocal"');
      expect(flags[2]).toMatchObject({ startLine: 3, severity: 'warning' });
      expect(flags[2].message).toContain('"-vocal"');
      expect(flags[3]).toMatchObject({ startLine: 4, severity: 'warning' });
      expect(flags[3].message).toContain('"-vocal=foo.ogg"');
    });

    it('catches raw webgal-parser bare audio shorthand on say lines (single and multiline)', async () => {
      const text = [
        'Asahi:Hello -p3_F2329_asahi.ogg;',
        'Asahi:Line1',
        '  |Line2 -p3_F2330_asahi.mp3; -ignored_in_comment.ogg',
        'Asahi:Clean -vocal=p3_F2331_asahi.ogg; -also_comment.wav',
      ].join('\n');

      const result = await analyzeScene(text, 'ch29.txt', async () => true);
      const flags = result.diagnostics.filter((d) => d.code === 'UNKNOWN_OPTION_FLAG');
      expect(flags).toHaveLength(2);
      expect(flags[0]).toMatchObject({ startLine: 1, endLine: 1, severity: 'warning' });
      expect(flags[0].message).toContain('"-p3_F2329_asahi.ogg"');
      expect(flags[0].message).toContain('"-vocal=p3_F2329_asahi.ogg"');
      expect(flags[1]).toMatchObject({ startLine: 2, endLine: 3, severity: 'warning' });
      expect(flags[1].message).toContain('"-p3_F2330_asahi.mp3"');
      expect(flags[1].message).toContain('"-vocal=p3_F2330_asahi.mp3"');
    });

    it('emits zero warnings for valid WebGAL 4.6.7 flags across known commands', async () => {
      const text = [
        'label:start -when=true -next;',
        'setVar:flag=1 -global -local -when=true -next;',
        'changeBg:bg.webp -next -when=true -transform={} -enter=fadeIn -exit=fadeOut -enterDuration=100 -exitDuration=100 -ease=linear -unlockname=bg -series=s -duration=200 -order=1 -ignoreDefault;',
        'changeFigure:a.png -id=a -left -center -right -left13 -right13 -left14 -right14 -next -when=true -transform={} -enter=fadeIn -exit=fadeOut -enterDuration=100 -exitDuration=100 -ease=linear -motion=m -expression=e -bounds=0 -zIndex=1 -blink={} -focus={} -blendMode=normal -mouthOpen=o -mouthHalfOpen=h -mouthClose=c -eyesOpen=eo -eyesClose=ec -none -duration=100 -animationFlag=true -skin=s1 -ignoreDefault -clear;',
        'changeFigureDiff:a.png -id=a -left -center -right -left13 -right13 -left14 -right14 -next -when=true -animationFlag=true -continue -mouthOpen=o -mouthHalfOpen=h -mouthClose=c -eyesOpen=eo -eyesClose=ec;',
        'setTransform:{} -target=a -duration=0 -ease=linear -keep -writeDefault -next -when=true -parallel -transformFrom={} -ignoreDefault;',
        'bgm:theme.ogg -next -when=true -volume=80 -enter=500 -unlockname=t -series=s;',
        'playEffect:se.wav -next -when=true -volume=50 -id=se1 -loop;',
        'miniAvatar:m.png -next -when=true;',
        'playVideo:v.mp4 -next -when=true -skipOff;',
        'unlockCg:cg.webp -next -when=true -name=cg -series=s -order=2;',
        'unlockBgm:b.ogg -next -when=true -name=b -series=s;',
        'Asahi:Hi -vocal=v.ogg -volume=100 -figureId=a -left -right -center -left13 -right13 -left14 -right14 -notend -concat -continue -next -when=true -clear -fontSize=default;',
        'choose:A:a.txt -when=true;',
        'callScene:a.txt -when=true -next;',
        'jumpLabel:start -when=true -next;',
        'changeScene:a.txt -when=true -next;',
      ].join('\n');

      const result = await analyzeScene(text, 'valid.txt', async () => true);
      expect(result.diagnostics.filter((d) => d.code === 'UNKNOWN_OPTION_FLAG')).toEqual([]);
    });

    it('flags options ignored by WebGAL 4.6.7 changeFigureDiff', async () => {
      const text = 'changeFigureDiff:a.png -id=a -transform={} -enter=fadeIn -exit=fadeOut -enterDuration=100 -exitDuration=100 -ease=linear -duration=100 -zIndex=1 -bounds=0;';
      const result = await analyzeScene(text, 'diff-flags.txt', async () => true);
      const flags = result.diagnostics.filter((d) => d.code === 'UNKNOWN_OPTION_FLAG');
      expect(flags).toHaveLength(9);
      expect(flags.every((d) => d.severity === 'warning')).toBe(true);
    });
  });

  describe('INVALID_AUDIO_HEADER and SUSPICIOUSLY_SMALL_AUDIO', () => {
    it('reports empty and corrupt audio headers for ogg, wav, flac, and mp3', async () => {
      const files = new Map<string, AudioHeaderInfo>([
        ['game/vocal/empty.ogg', { bytes: 0, header: Buffer.alloc(0) }],
        ['game/vocal/bad.ogg', headerOf('NOPE', 5000)],
        ['game/vocal/empty.opus', { bytes: 0, header: Buffer.alloc(0) }],
        ['game/vocal/bad.opus', headerOf('NOPE', 5000)],
        ['game/vocal/bad.wav', headerOf('RIFF0000AVI ', 5000)],
        ['game/vocal/bad.flac', headerOf('ID3x', 5000)],
        ['game/bgm/bad.mp3', headerOf([0x00, 0x00, 0x00, 0x00], 5000)],
        ['game/bgm/id3-garbage.mp3', headerOf('ID3garbage\x00\x00\x00\x00', 5000)],
        ['game/bgm/id3-bad-syncsafe.mp3', headerOf([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x80, 0x00, 0x00, 0x00], 5000)],
        ['game/bgm/all-ff.mp3', headerOf([0xff, 0xff, 0xff, 0xff], 5000)],
      ]);
      const text = [
        'Asahi:1 -vocal=empty.ogg;',
        'Asahi:2 -vocal=bad.ogg;',
        'Asahi:3 -vocal=empty.opus;',
        'Asahi:4 -vocal=bad.opus;',
        'playEffect:bad.wav;',
        'playEffect:bad.flac;',
        'bgm:bad.mp3;',
        'bgm:id3-garbage.mp3;',
        'bgm:id3-bad-syncsafe.mp3;',
        'bgm:all-ff.mp3;',
      ].join('\n');

      const result = await analyzeScene(
        text,
        'audio.txt',
        async () => true,
        { inspectAudio: async (p) => files.get(p) ?? null },
      );
      const invalid = result.diagnostics.filter((d) => d.code === 'INVALID_AUDIO_HEADER');
      expect(invalid).toHaveLength(10);
      expect(invalid.every((d) => d.severity === 'warning')).toBe(true);
      expect(invalid[0].message).toContain('0 bytes');
      expect(result.diagnostics.filter((d) => d.code === 'SUSPICIOUSLY_SMALL_AUDIO')).toEqual([]);
    });

    it('reports SUSPICIOUSLY_SMALL_AUDIO for valid ogg/opus/mp3 under 4096 bytes and ignores >= 4096 bytes', async () => {
      const files = new Map<string, AudioHeaderInfo>([
        ['game/vocal/tiny.ogg', headerOf('OggS', 3650)],
        ['game/vocal/tiny.opus', headerOf('OggS', 2500)],
        ['game/vocal/tiny.mp3', headerOf('ID3\x04', 2048)],
        ['game/vocal/ok.ogg', headerOf('OggS', 4096)],
        ['game/vocal/ok.opus', headerOf('OggS', 4096)],
        ['game/bgm/ok.mp3', headerOf([0xff, 0xfb, 0x90, 0x00], 4096)],
        ['game/vocal/short.wav', headerOf('RIFF\x24\x00\x00\x00WAVE', 1024)],
        ['game/vocal/short.flac', headerOf('fLaC', 1024)],
      ]);
      const text = [
        'Asahi:1 -vocal=tiny.ogg;',
        'Asahi:2 -vocal=tiny.opus;',
        'Asahi:3 -vocal=tiny.mp3;',
        'Asahi:4 -vocal=ok.ogg;',
        'Asahi:5 -vocal=ok.opus;',
        'bgm:ok.mp3;',
        'playEffect:short.wav;',
        'playEffect:short.flac;',
      ].join('\n');

      const result = await analyzeScene(
        text,
        'audio.txt',
        async () => true,
        { inspectAudio: async (p) => files.get(p) ?? null },
      );
      expect(result.diagnostics.filter((d) => d.code === 'INVALID_AUDIO_HEADER')).toEqual([]);
      const small = result.diagnostics.filter((d) => d.code === 'SUSPICIOUSLY_SMALL_AUDIO');
      expect(small).toHaveLength(3);
      expect(small[0].message).toContain('3650');
      expect(small[1].message).toContain('2500');
      expect(small[2].message).toContain('2048');
    });

    describe('readAudioHeaderSafe', () => {
      let fixture: string;

      beforeEach(async () => {
        fixture = await realpath(await mkdtemp(path.join(tmpdir(), 'webgal-audio-hdr-')));
        await mkdir(path.join(fixture, 'game', 'vocal'), { recursive: true });
      });

      afterEach(async () => {
        await rm(fixture, { recursive: true, force: true });
      });

      it('reads at most 16 bytes, reports full size, and rejects missing files and symlinks', async () => {
        const payload = Buffer.alloc(4096, 0x41);
        payload.write('OggS', 0, 'ascii');
        await writeFile(path.join(fixture, 'game', 'vocal', 'good.ogg'), payload);

        const outsideDir = path.join(fixture, 'outside');
        await mkdir(outsideDir, { recursive: true });
        await writeFile(path.join(outsideDir, 'secret.ogg'), payload);
        await symlink(outsideDir, path.join(fixture, 'game', 'vocal', 'linked'), 'junction');

        const info = await readAudioHeaderSafe(fixture, 'game/vocal/good.ogg');
        expect(info).not.toBeNull();
        expect(info!.bytes).toBe(4096);
        expect(info!.header.byteLength).toBe(16);
        expect(info!.header.subarray(0, 4).toString('ascii')).toBe('OggS');

        expect(await readAudioHeaderSafe(fixture, 'game/vocal/missing.ogg')).toBeNull();
        expect(await readAudioHeaderSafe(fixture, 'game/vocal/linked/secret.ogg')).toBeNull();
      });
    });
  });

  describe('FIGURE_DIFF_TRANSFORM_RESET_RISK', () => {
    it('warns when changeFigureDiff follows setTransform without matching setTransform', async () => {
      const text = [
        'setTransform:{} -target=alice -duration=0 -keep -next;',
        'changeFigureDiff:a.png -id=alice -next;',
        'setTransform:{} -duration=0 -keep -next;',
        'changeFigureDiff:c.png -next;',
        'setTransform:{} -target=fig-left -duration=0 -keep -next;',
        'changeFigureDiff:l.png -left -next;',
      ].join('\n');

      const result = await analyzeScene(text, 'fig.txt', async () => true);
      const warns = result.diagnostics.filter((d) => d.code === 'FIGURE_DIFF_TRANSFORM_RESET_RISK');
      expect(warns.map((w) => w.startLine)).toEqual([2, 4, 6]);
      expect(warns.every((w) => w.severity === 'warning')).toBe(true);
    });

    it('warns when the next setTransform targets a different figure', async () => {
      const text = [
        'setTransform:{} -target=alice -duration=0 -keep -next;',
        'changeFigureDiff:a.png -id=alice -next;',
        'setTransform:{} -target=bob -duration=0 -keep -next;',
      ].join('\n');

      const result = await analyzeScene(text, 'fig.txt', async () => true);
      const warns = result.diagnostics.filter((d) => d.code === 'FIGURE_DIFF_TRANSFORM_RESET_RISK');
      expect(warns).toHaveLength(1);
      expect(warns[0].startLine).toBe(2);
    });

    it('does not warn when paired with immediate matching setTransform (skipping comments)', async () => {
      const text = [
        'setTransform:{} -target=alice -duration=0 -keep -next;',
        'changeFigureDiff:a.png -id=alice -next;',
        '; re-apply transform right after',
        'setTransform:{} -target=alice -duration=0 -keep -next;',
      ].join('\n');

      const result = await analyzeScene(text, 'fig.txt', async () => true);
      expect(result.diagnostics.filter((d) => d.code === 'FIGURE_DIFF_TRANSFORM_RESET_RISK')).toEqual([]);
    });

    it('does not warn without prior setTransform or after changeFigure:none', async () => {
      const text = [
        'changeFigureDiff:a.png -id=alice -next;',
        'setTransform:{} -target=alice -duration=0 -keep -next;',
        'changeFigure:none -id=alice;',
        'changeFigureDiff:b.png -id=alice -next;',
      ].join('\n');

      const result = await analyzeScene(text, 'fig.txt', async () => true);
      expect(result.diagnostics.filter((d) => d.code === 'FIGURE_DIFF_TRANSFORM_RESET_RISK')).toEqual([]);
    });

    it('isolates left13/right14 slots and clears transforms on -clear or identity change', async () => {
      const text = [
        'setTransform:{} -target=fig-left13 -duration=0 -keep -next;',
        'changeFigureDiff:l14.png -right14 -next;',
        'changeFigureDiff:l13.png -left13 -next;',
        'changeFigure:a.png -left13 -clear;',
        'changeFigureDiff:l13b.png -left13 -next;',
        'changeFigure:alice.png -id=slot;',
        'setTransform:{} -target=slot -duration=0 -keep -next;',
        'changeFigure:alice.png -id=slot;',
        'changeFigureDiff:alice2.png -id=slot -next;',
        'changeFigure:bob.png -id=slot;',
        'changeFigureDiff:bob2.png -id=slot -next;',
      ].join('\n');

      const result = await analyzeScene(text, 'slots.txt', async () => true);
      const warns = result.diagnostics.filter((d) => d.code === 'FIGURE_DIFF_TRANSFORM_RESET_RISK');
      expect(warns.map((w) => w.startLine)).toEqual([3, 9]);
    });
  });

  describe('REFERENCE_NONE noise reduction', () => {
    it('hides REFERENCE_NONE by default and returns it when includeInfo is true', async () => {
      const text = [
        'changeBg:none;',
        'changeFigure:none;',
        'bgm:none;',
        'changeBg:{dyn}.png;',
        'bgm:https://example.com/a.mp3;',
      ].join('\n');

      const defaultRes = await analyzeScene(text, 'none.txt', async () => true);
      expect(defaultRes.diagnostics.some((d) => d.code === 'REFERENCE_NONE')).toBe(false);
      expect(defaultRes.diagnostics.some((d) => d.code === 'REFERENCE_DYNAMIC_NOT_CHECKED')).toBe(true);
      expect(defaultRes.diagnostics.some((d) => d.code === 'REFERENCE_REMOTE_NOT_CHECKED')).toBe(true);

      const infoRes = await analyzeScene(text, 'none.txt', async () => true, { includeInfo: true });
      expect(infoRes.diagnostics.filter((d) => d.code === 'REFERENCE_NONE')).toHaveLength(3);
    });
  });
});
