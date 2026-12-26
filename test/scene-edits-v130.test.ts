import { describe, expect, it } from 'vitest';
import { AppError } from '../src/errors.js';
import {
  applySceneOperationEdits,
  resolveSceneLineEdits,
  resolveSceneReplaceEdits,
} from '../src/edits/scenes.js';
import { LIMITS } from '../src/types.js';

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

function expectAppError(operation: () => unknown, code: string): void {
  try {
    operation();
    throw new Error(`Expected AppError ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
  }
}

describe('ISSUE-03 replaceEdits', () => {
  it('replaces a unique target on LF preserving encoding and newline', () => {
    const raw = Buffer.from('changeBg:old.png;\nAlice:你好;\n', 'utf8');
    const result = applySceneOperationEdits(raw, {
      replaceEdits: [{ target: 'Alice:你好;', replacement: 'Alice:您好;', occurrence: 'unique' }],
    });
    expect(result.encoding).toBe('utf-8');
    expect(result.newline).toBe('lf');
    expect(result.bytes.toString('utf8')).toBe('changeBg:old.png;\nAlice:您好;\n');
    expect(result.appliedEdits).toHaveLength(1);
  });

  it('matches LF target against CRLF file and preserves CRLF and UTF-8 BOM', () => {
    const originalText = 'changeBg:a.png;\r\nAlice:第一句;\r\nAlice:第二句;\r\n';
    const raw = Buffer.concat([BOM, Buffer.from(originalText, 'utf8')]);
    const result = applySceneOperationEdits(raw, {
      replaceEdits: [{
        target: 'Alice:第一句;\nAlice:第二句;',
        replacement: 'Alice:改写1;\nAlice:改写2;',
      }],
    });
    expect(result.encoding).toBe('utf-8-bom');
    expect(result.newline).toBe('crlf');
    const expected = 'changeBg:a.png;\r\nAlice:改写1;\r\nAlice:改写2;\r\n';
    expect(result.bytes).toEqual(Buffer.concat([BOM, Buffer.from(expected, 'utf8')]));
  });

  it('normalizes CRLF replacement down to LF on LF files and leaves mixed files untouched', () => {
    const lfRaw = Buffer.from('line1\nline2\n', 'utf8');
    const lfResult = applySceneOperationEdits(lfRaw, {
      replaceEdits: [{ target: 'line1', replacement: 'x\r\ny' }],
    });
    expect(lfResult.newline).toBe('lf');
    expect(lfResult.bytes.toString('utf8')).toBe('x\ny\nline2\n');

    const mixedRaw = Buffer.from('a\r\nb\nc', 'utf8');
    const mixedResult = applySceneOperationEdits(mixedRaw, {
      replaceEdits: [{ target: 'b', replacement: 'B1\nB2\r\nB3' }],
    });
    expect(mixedResult.newline).toBe('mixed');
    expect(mixedResult.bytes.toString('utf8')).toBe('a\r\nB1\nB2\r\nB3\nc');
  });

  it('normalizes bare CR in replaceEdits and lineEdits without turning files mixed', () => {
    const lfRaw = Buffer.from('a\nb\n', 'utf8');
    const lfReplace = applySceneOperationEdits(lfRaw, {
      replaceEdits: [{ target: 'a', replacement: 'x\ry' }],
    });
    expect(lfReplace.newline).toBe('lf');
    expect(lfReplace.bytes.toString('utf8')).toBe('x\ny\nb\n');

    const crlfRaw = Buffer.from('a\r\nb\r\n', 'utf8');
    const crlfLine = applySceneOperationEdits(crlfRaw, {
      lineEdits: [{ startLine: 2, endLine: 2, text: 'p\rq' }],
    });
    expect(crlfLine.newline).toBe('crlf');
    expect(crlfLine.bytes.toString('utf8')).toBe('a\r\np\r\nq\r\n');
  });

  it('handles CJK and emoji UTF-16 pairs accurately', () => {
    const raw = Buffer.concat([BOM, Buffer.from('旁白:😀你好🚀;\n', 'utf8')]);
    const result = applySceneOperationEdits(raw, {
      replaceEdits: [{ target: '😀你好', replacement: '🐱世界' }],
    });
    expect(result.encoding).toBe('utf-8-bom');
    expect(result.bytes).toEqual(Buffer.concat([BOM, Buffer.from('旁白:🐱世界🚀;\n', 'utf8')]));
  });

  it('applies multiple non-overlapping replaceEdits regardless of input order', () => {
    const raw = Buffer.from('first second third\n', 'utf8');
    const result = applySceneOperationEdits(raw, {
      replaceEdits: [
        { target: 'third', replacement: '3' },
        { target: 'first', replacement: '1' },
      ],
    });
    expect(result.bytes.toString('utf8')).toBe('1 second 3\n');
    expect(result.appliedEdits.map(e => e.text)).toEqual(['1', '3']);
  });

  it('rejects missing targets with EDIT_TARGET_NOT_FOUND', () => {
    expectAppError(
      () => resolveSceneReplaceEdits('Alice:Hi;\n', [{ target: 'Bob:Hi;', replacement: 'x' }]),
      'EDIT_TARGET_NOT_FOUND',
    );
  });

  it('rejects duplicate and overlapping duplicate matches with EDIT_TARGET_AMBIGUOUS', () => {
    expectAppError(
      () => resolveSceneReplaceEdits('hi hi\n', [{ target: 'hi', replacement: 'yo' }]),
      'EDIT_TARGET_AMBIGUOUS',
    );
    expectAppError(
      () => resolveSceneReplaceEdits('aaa', [{ target: 'aa', replacement: 'b' }]),
      'EDIT_TARGET_AMBIGUOUS',
    );
  });

  it('rejects overlapping replaceEdits with EDIT_OVERLAP', () => {
    expectAppError(
      () => resolveSceneReplaceEdits('abcde', [
        { target: 'abc', replacement: 'X' },
        { target: 'cde', replacement: 'Y' },
      ]),
      'EDIT_OVERLAP',
    );
    expectAppError(
      () => resolveSceneReplaceEdits('abcde', [
        { target: 'bc', replacement: 'X' },
        { target: 'bc', replacement: 'Y' },
      ]),
      'EDIT_OVERLAP',
    );
  });

  it('rejects empty target, invalid occurrence, and invalid characters', () => {
    expectAppError(
      () => resolveSceneReplaceEdits('abc', [{ target: '', replacement: 'x' }]),
      'INVALID_ARGUMENT',
    );
    expectAppError(
      () => resolveSceneReplaceEdits('abc', [
        { target: 'a', replacement: 'x', occurrence: 'all' as 'unique' },
      ]),
      'INVALID_ARGUMENT',
    );
    expectAppError(
      () => resolveSceneReplaceEdits('abc', [{ target: 'a', replacement: '\ud800' }]),
      'INVALID_ARGUMENT',
    );
  });
});

describe('ISSUE-03 lineEdits', () => {
  it('replaces single and multiple lines without doubling trailing newlines', () => {
    const raw = Buffer.from('L1\nL2\nL3\nL4\n', 'utf8');
    const single = applySceneOperationEdits(raw, {
      lineEdits: [{ startLine: 2, endLine: 2, text: 'L2-new' }],
    });
    expect(single.bytes.toString('utf8')).toBe('L1\nL2-new\nL3\nL4\n');

    const multi = applySceneOperationEdits(raw, {
      lineEdits: [{ startLine: 2, endLine: 3, text: 'A\nB\nC' }],
    });
    expect(multi.bytes.toString('utf8')).toBe('L1\nA\nB\nC\nL4\n');
  });

  it('deletes lines cleanly without leaving blank lines', () => {
    const lf = Buffer.from('L1\nL2\nL3\n', 'utf8');
    expect(applySceneOperationEdits(lf, {
      lineEdits: [{ startLine: 2, endLine: 2, text: '' }],
    }).bytes.toString('utf8')).toBe('L1\nL3\n');

    const crlf = Buffer.concat([BOM, Buffer.from('L1\r\nL2\r\nL3\r\n', 'utf8')]);
    const deletedCrlf = applySceneOperationEdits(crlf, {
      lineEdits: [{ startLine: 1, endLine: 2, text: '' }],
    });
    expect(deletedCrlf.encoding).toBe('utf-8-bom');
    expect(deletedCrlf.newline).toBe('crlf');
    expect(deletedCrlf.bytes).toEqual(Buffer.concat([BOM, Buffer.from('L3\r\n', 'utf8')]));

    const noTrailing = Buffer.from('L1\nL2', 'utf8');
    expect(applySceneOperationEdits(noTrailing, {
      lineEdits: [{ startLine: 2, endLine: 2, text: '' }],
    }).bytes.toString('utf8')).toBe('L1\n');
  });

  it('preserves CRLF and BOM when inserting multiple lines', () => {
    const raw = Buffer.concat([BOM, Buffer.from('L1\r\nL2\r\n', 'utf8')]);
    const result = applySceneOperationEdits(raw, {
      lineEdits: [{ startLine: 2, endLine: 2, text: 'L2a\nL2b' }],
    });
    expect(result.encoding).toBe('utf-8-bom');
    expect(result.newline).toBe('crlf');
    expect(result.bytes).toEqual(Buffer.concat([BOM, Buffer.from('L1\r\nL2a\r\nL2b\r\n', 'utf8')]));
  });

  it('supports inserting into an empty file and rejects out-of-range empty file edits', () => {
    const inserted = applySceneOperationEdits(Buffer.alloc(0), {
      lineEdits: [{ startLine: 1, endLine: 1, text: 'first\nsecond\n' }],
    });
    expect(inserted.bytes.toString('utf8')).toBe('first\nsecond\n');

    expectAppError(
      () => resolveSceneLineEdits('', [{ startLine: 1, endLine: 1, text: '' }]),
      'INVALID_ARGUMENT',
    );
    expectAppError(
      () => resolveSceneLineEdits('', [{ startLine: 2, endLine: 2, text: 'x' }]),
      'INVALID_ARGUMENT',
    );
  });

  it('rejects phantom trailing-newline line, out-of-range bounds, and overlapping lineEdits', () => {
    // "a\nb\n" has exactly 2 lines, NOT 3
    expectAppError(
      () => resolveSceneLineEdits('a\nb\n', [{ startLine: 3, endLine: 3, text: 'x' }]),
      'INVALID_ARGUMENT',
    );
    expectAppError(
      () => resolveSceneLineEdits('a\nb\n', [{ startLine: 0, endLine: 1, text: 'x' }]),
      'INVALID_ARGUMENT',
    );
    expectAppError(
      () => resolveSceneLineEdits('a\nb\n', [{ startLine: 2, endLine: 1, text: 'x' }]),
      'INVALID_ARGUMENT',
    );
    expectAppError(
      () => resolveSceneLineEdits('a\nb\nc\n', [
        { startLine: 1, endLine: 2, text: 'x' },
        { startLine: 2, endLine: 3, text: 'y' },
      ]),
      'EDIT_OVERLAP',
    );
  });
});

describe('ISSUE-03 mutual exclusion and size limits', () => {
  it('requires strictly one of edits, replaceEdits, or lineEdits', () => {
    const raw = Buffer.from('a\nb\n', 'utf8');
    expectAppError(() => applySceneOperationEdits(raw, {}), 'INVALID_ARGUMENT');
    expectAppError(
      () => applySceneOperationEdits(raw, {
        edits: [{ start: 0, end: 1, text: 'A' }],
        replaceEdits: [{ target: 'b', replacement: 'B' }],
      }),
      'INVALID_ARGUMENT',
    );
    expectAppError(
      () => applySceneOperationEdits(raw, {
        replaceEdits: [{ target: 'a', replacement: 'A' }],
        lineEdits: [{ startLine: 2, endLine: 2, text: 'B' }],
      }),
      'INVALID_ARGUMENT',
    );
  });

  it('supports raw edits mode and enforces the 1 MiB limit', () => {
    const raw = Buffer.from('hello\n', 'utf8');
    const result = applySceneOperationEdits(raw, {
      edits: [{ start: 0, end: 5, text: 'world' }],
    });
    expect(result.bytes.toString('utf8')).toBe('world\n');

    expectAppError(
      () => applySceneOperationEdits(raw, {
        replaceEdits: [{ target: 'hello', replacement: 'x'.repeat(LIMITS.textBytes) }],
      }),
      'FILE_TOO_LARGE',
    );
  });
});
