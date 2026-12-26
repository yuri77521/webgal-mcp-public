import { TextDecoder } from 'node:util';
import { AppError } from '../errors.js';
import { LIMITS } from '../types.js';

export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

export interface SceneReplaceEdit {
  target: string;
  replacement: string;
  occurrence?: 'unique';
}

export interface SceneLineEdit {
  startLine: number;
  endLine: number;
  text: string;
}

export interface SceneEditResult {
  bytes: Buffer;
  encoding: 'utf-8' | 'utf-8-bom';
  newline: 'lf' | 'crlf' | 'mixed' | 'none';
  appliedEdits: TextEdit[];
}

interface LineSpan {
  start: number;
  contentEnd: number;
  end: number;
  ending: '\r\n' | '\n' | '';
}

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

function invalidEdit(message: string): never {
  throw new AppError('INVALID_ARGUMENT', message);
}

function unsupportedFormat(): never {
  throw new AppError('UNSUPPORTED_FORMAT', 'The scene is not supported UTF-8 text.');
}

function fileTooLarge(): never {
  throw new AppError('FILE_TOO_LARGE', 'The scene exceeds the configured size limit.');
}

function hasLoneSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (index + 1 >= value.length) {
        return true;
      }
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        return true;
      }
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function hasUnsupportedControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)
      || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function validateSceneText(value: string, invalid: () => never): void {
  if (typeof value !== 'string' || hasLoneSurrogate(value) || hasUnsupportedControl(value)) {
    invalid();
  }
}

function decodeScene(bytes: Uint8Array): { text: string; bom: Buffer | null } {
  if (!(bytes instanceof Uint8Array)) {
    invalidEdit('Scene bytes must be a Uint8Array.');
  }
  if (bytes.byteLength > LIMITS.textBytes) {
    fileTooLarge();
  }

  const buffer = Buffer.from(bytes);
  if (buffer.length >= 2
    && ((buffer[0] === 0xff && buffer[1] === 0xfe)
      || (buffer[0] === 0xfe && buffer[1] === 0xff))) {
    unsupportedFormat();
  }

  const hasBom = buffer.length >= 3
    && buffer[0] === 0xef
    && buffer[1] === 0xbb
    && buffer[2] === 0xbf;
  const content = hasBom ? buffer.subarray(3) : buffer;
  if (content.includes(0)) {
    unsupportedFormat();
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
  } catch {
    unsupportedFormat();
  }
  validateSceneText(text, unsupportedFormat);
  return { text, bom: hasBom ? buffer.subarray(0, 3) : null };
}

function splitsSurrogatePair(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) {
    return false;
  }
  const previous = text.charCodeAt(offset - 1);
  const current = text.charCodeAt(offset);
  return previous >= 0xd800 && previous <= 0xdbff
    && current >= 0xdc00 && current <= 0xdfff;
}

function validateEdit(edit: unknown, text: string): TextEdit {
  if (typeof edit !== 'object' || edit === null) {
    invalidEdit('Each scene edit must be an object.');
  }
  const candidate = edit as Partial<TextEdit>;
  const start = candidate.start;
  const end = candidate.end;
  const replacement = candidate.text;
  if (typeof start !== 'number'
    || typeof end !== 'number'
    || !Number.isSafeInteger(start)
    || !Number.isSafeInteger(end)
    || typeof replacement !== 'string') {
    invalidEdit('Scene edit offsets and replacement text are invalid.');
  }
  if (start < 0 || end < start || end > text.length) {
    invalidEdit('Scene edit range is outside the original text.');
  }
  if (start === end && replacement === '') {
    invalidEdit('An empty insertion is not a scene edit.');
  }
  if (splitsSurrogatePair(text, start) || splitsSurrogatePair(text, end)) {
    invalidEdit('A scene edit cannot split a surrogate pair.');
  }
  validateSceneText(replacement, () => invalidEdit('The replacement text is invalid.'));
  return { start, end, text: replacement };
}

function validateEditOrder(edits: TextEdit[]): void {
  for (let index = 1; index < edits.length; index += 1) {
    const previous = edits[index - 1] as TextEdit;
    const current = edits[index] as TextEdit;
    if (current.start < previous.start
      || current.start < previous.end
      || current.start === previous.start) {
      invalidEdit('Scene edits must be ordered and unambiguous.');
    }
  }
}

function assertProjectedSceneSize(
  text: string,
  bom: Buffer | null,
  edits: TextEdit[]
): void {
  let byteLength = bom?.byteLength ?? 0;
  let cursor = 0;
  for (const edit of edits) {
    byteLength += Buffer.byteLength(text.slice(cursor, edit.start), 'utf8');
    byteLength += Buffer.byteLength(edit.text, 'utf8');
    if (byteLength > LIMITS.textBytes) {
      fileTooLarge();
    }
    cursor = edit.end;
  }
  byteLength += Buffer.byteLength(text.slice(cursor), 'utf8');
  if (byteLength > LIMITS.textBytes) {
    fileTooLarge();
  }
}

function encodeScene(text: string, bom: Buffer | null): Buffer {
  validateSceneText(text, () => invalidEdit('The scene text is invalid.'));
  const byteLength = (bom?.byteLength ?? 0) + Buffer.byteLength(text, 'utf8');
  if (byteLength > LIMITS.textBytes) {
    fileTooLarge();
  }
  const encoded = Buffer.from(text, 'utf8');
  return bom ? Buffer.concat([bom, encoded]) : encoded;
}

export function applySceneEdits(bytes: Uint8Array, edits: TextEdit[]): Buffer {
  const decoded = decodeScene(bytes);
  if (!Array.isArray(edits) || edits.length === 0) {
    invalidEdit('At least one scene edit is required.');
  }
  const normalized = edits.map((edit) => validateEdit(edit, decoded.text));
  validateEditOrder(normalized);
  assertProjectedSceneSize(decoded.text, decoded.bom, normalized);

  let cursor = 0;
  let text = '';
  for (const edit of normalized) {
    text += decoded.text.slice(cursor, edit.start);
    text += edit.text;
    cursor = edit.end;
  }
  text += decoded.text.slice(cursor);
  return encodeScene(text, decoded.bom);
}

export function createScene(text: string): Buffer {
  return encodeScene(text, null);
}

function detectNewline(text: string): SceneEditResult['newline'] {
  let crlf = 0;
  let lf = 0;
  let cr = 0;

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0x0d) {
      if (text.charCodeAt(index + 1) === 0x0a) {
        crlf += 1;
        index += 1;
      } else {
        cr += 1;
      }
    } else if (code === 0x0a) {
      lf += 1;
    }
  }

  if (crlf === 0 && lf === 0 && cr === 0) {
    return 'none';
  }
  if (crlf > 0 && lf === 0 && cr === 0) {
    return 'crlf';
  }
  if (lf > 0 && crlf === 0 && cr === 0) {
    return 'lf';
  }
  return 'mixed';
}

function normalizeEol(value: string, eol: '\r\n' | '\n'): string {
  return value.replace(/\r\n|\r|\n/g, eol);
}

function findAllMatches(text: string, needle: string): number[] {
  const matches: number[] = [];
  let index = text.indexOf(needle, 0);
  while (index !== -1) {
    matches.push(index);
    index = text.indexOf(needle, index + 1);
  }
  return matches;
}

function splitLines(text: string): LineSpan[] {
  if (text === '') {
    return [];
  }
  const lines: LineSpan[] = [];
  let lineStart = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0x0d && text.charCodeAt(index + 1) === 0x0a) {
      lines.push({ start: lineStart, contentEnd: index, end: index + 2, ending: '\r\n' });
      lineStart = index + 2;
      index += 1;
    } else if (code === 0x0a) {
      lines.push({ start: lineStart, contentEnd: index, end: index + 1, ending: '\n' });
      lineStart = index + 1;
    }
  }
  if (lineStart < text.length) {
    lines.push({ start: lineStart, contentEnd: text.length, end: text.length, ending: '' });
  }
  return lines;
}

export function resolveSceneReplaceEdits(text: string, edits: SceneReplaceEdit[]): TextEdit[] {
  if (!Array.isArray(edits) || edits.length === 0) {
    invalidEdit('At least one replace edit is required.');
  }
  const fileNewline = detectNewline(text);
  const resolved: TextEdit[] = [];

  for (const edit of edits) {
    if (typeof edit !== 'object' || edit === null) {
      invalidEdit('Each replace edit must be an object.');
    }
    const { target, replacement, occurrence } = edit as Partial<SceneReplaceEdit>;
    if (typeof target !== 'string' || target.length === 0) {
      invalidEdit('Replace edit target must be a non-empty string.');
    }
    if (typeof replacement !== 'string') {
      invalidEdit('Replace edit replacement must be a string.');
    }
    if (occurrence !== undefined && occurrence !== 'unique') {
      invalidEdit('Replace edit occurrence must be "unique".');
    }
    validateSceneText(target, () => invalidEdit('The target text is invalid.'));
    validateSceneText(replacement, () => invalidEdit('The replacement text is invalid.'));

    let needle = target;
    let matches = findAllMatches(text, needle);
    if (matches.length === 0 && fileNewline === 'crlf' && target.includes('\n') && !target.includes('\r')) {
      needle = target.replaceAll('\n', '\r\n');
      matches = findAllMatches(text, needle);
    }
    if (matches.length === 0) {
      throw new AppError('EDIT_TARGET_NOT_FOUND', 'The replace edit target was not found in the scene.');
    }
    if (matches.length >= 2) {
      throw new AppError('EDIT_TARGET_AMBIGUOUS', 'The replace edit target matched multiple locations in the scene.');
    }

    const start = matches[0] as number;
    const end = start + needle.length;
    if (splitsSurrogatePair(text, start) || splitsSurrogatePair(text, end)) {
      invalidEdit('A scene edit cannot split a surrogate pair.');
    }

    const normalizedReplacement = fileNewline === 'crlf'
      ? normalizeEol(replacement, '\r\n')
      : fileNewline === 'lf' || fileNewline === 'none'
        ? normalizeEol(replacement, '\n')
        : replacement;

    resolved.push({ start, end, text: normalizedReplacement });
  }

  resolved.sort((left, right) => left.start - right.start || left.end - right.end);
  for (let index = 1; index < resolved.length; index += 1) {
    const previous = resolved[index - 1] as TextEdit;
    const current = resolved[index] as TextEdit;
    if (current.start < previous.end || current.start === previous.start) {
      throw new AppError('EDIT_OVERLAP', 'Scene replace edits overlap.');
    }
  }
  return resolved;
}

export function resolveSceneLineEdits(text: string, edits: SceneLineEdit[]): TextEdit[] {
  if (!Array.isArray(edits) || edits.length === 0) {
    invalidEdit('At least one line edit is required.');
  }
  const validated: SceneLineEdit[] = [];
  for (const edit of edits) {
    if (typeof edit !== 'object' || edit === null) {
      invalidEdit('Each line edit must be an object.');
    }
    const { startLine, endLine, text: lineText } = edit as Partial<SceneLineEdit>;
    if (typeof startLine !== 'number'
      || typeof endLine !== 'number'
      || !Number.isSafeInteger(startLine)
      || !Number.isSafeInteger(endLine)
      || typeof lineText !== 'string') {
      invalidEdit('Line edit bounds and text are invalid.');
    }
    validateSceneText(lineText, () => invalidEdit('The line edit text is invalid.'));
    validated.push({ startLine, endLine, text: lineText });
  }

  const lines = splitLines(text);
  if (lines.length === 0) {
    if (validated.length === 1
      && validated[0].startLine === 1
      && validated[0].endLine === 1
      && validated[0].text !== '') {
      return [{ start: 0, end: 0, text: normalizeEol(validated[0].text, '\n') }];
    }
    invalidEdit('Line edit bounds are outside the empty scene.');
  }

  for (const edit of validated) {
    if (edit.startLine < 1 || edit.endLine < edit.startLine || edit.endLine > lines.length) {
      invalidEdit('Line edit bounds are outside the scene.');
    }
  }

  validated.sort((left, right) => left.startLine - right.startLine || left.endLine - right.endLine);
  for (let index = 1; index < validated.length; index += 1) {
    const previous = validated[index - 1] as SceneLineEdit;
    const current = validated[index] as SceneLineEdit;
    if (current.startLine <= previous.endLine) {
      throw new AppError('EDIT_OVERLAP', 'Scene line edits overlap.');
    }
  }

  const fileNewline = detectNewline(text);
  return validated.map((edit) => {
    const first = lines[edit.startLine - 1] as LineSpan;
    const last = lines[edit.endLine - 1] as LineSpan;
    if (edit.text === '') {
      return { start: first.start, end: last.end, text: '' };
    }
    const eol: '\r\n' | '\n' = fileNewline === 'crlf'
      ? '\r\n'
      : fileNewline === 'lf' || fileNewline === 'none'
        ? '\n'
        : (first.ending || '\n');
    return {
      start: first.start,
      end: last.contentEnd,
      text: normalizeEol(edit.text, eol),
    };
  });
}

export function applySceneOperationEdits(
  raw: Buffer,
  input: {
    edits?: TextEdit[];
    replaceEdits?: SceneReplaceEdit[];
    lineEdits?: SceneLineEdit[];
  },
): SceneEditResult {
  const provided = Number(input.edits !== undefined)
    + Number(input.replaceEdits !== undefined)
    + Number(input.lineEdits !== undefined);
  if (provided !== 1) {
    invalidEdit('Provide exactly one of edits, replaceEdits, or lineEdits.');
  }

  const decoded = decodeScene(raw);
  let resolved: TextEdit[];
  if (input.edits !== undefined) {
    if (!Array.isArray(input.edits) || input.edits.length === 0) {
      invalidEdit('At least one scene edit is required.');
    }
    resolved = input.edits.map((edit) => validateEdit(edit, decoded.text));
    validateEditOrder(resolved);
  } else if (input.replaceEdits !== undefined) {
    resolved = resolveSceneReplaceEdits(decoded.text, input.replaceEdits);
  } else {
    resolved = resolveSceneLineEdits(decoded.text, input.lineEdits!);
  }

  assertProjectedSceneSize(decoded.text, decoded.bom, resolved);

  let cursor = 0;
  let text = '';
  for (const edit of resolved) {
    text += decoded.text.slice(cursor, edit.start);
    text += edit.text;
    cursor = edit.end;
  }
  text += decoded.text.slice(cursor);

  const bytes = encodeScene(text, decoded.bom);
  return {
    bytes,
    encoding: decoded.bom ? 'utf-8-bom' : 'utf-8',
    newline: detectNewline(text),
    appliedEdits: resolved,
  };
}
