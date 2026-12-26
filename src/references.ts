import { posix } from 'node:path';
import SceneParserImport, {
  ADD_NEXT_ARG_LIST,
  SCRIPT_CONFIG,
} from 'webgal-parser';
import { publicError } from './errors.js';
import { listFiles, readText } from './filesystem.js';
import { expandLive2dModelReferences } from './live2d/model.js';
import type { ProjectConfig } from './types.js';

export const ASSET_MEDIA_KINDS = ['background', 'figure', 'bgm', 'vocal', 'video'] as const;
export type AssetMediaKind = (typeof ASSET_MEDIA_KINDS)[number];

const MEDIA_KIND_SET = new Set<string>(ASSET_MEDIA_KINDS);

const ASSET_FOLDERS = [
  'background',
  'bgm',
  'figure',
  'scene',
  'tex',
  'vocal',
  'video',
] as const;

const MANUAL_REFERENCE_KIND = new Map<string, AssetMediaKind>([
  ['playEffect', 'vocal'],
  ['unlockCg', 'background'],
  ['unlockBgm', 'bgm'],
]);

const CONFIG_REFERENCE_FIELDS = new Map<string, { kind: AssetMediaKind; multi: boolean }>([
  ['Title_img', { kind: 'background', multi: false }],
  ['Title_bgm', { kind: 'bgm', multi: false }],
  ['Title_logos', { kind: 'background', multi: true }],
  ['Game_Logo', { kind: 'background', multi: true }],
]);

const MAX_REFERENCE_PATH_CHARS = 2048;

const SceneParserCtor = (
  typeof SceneParserImport === 'function'
    ? SceneParserImport
    : (SceneParserImport as unknown as { default: typeof SceneParserImport }).default
) as typeof SceneParserImport;

interface ParsedAsset {
  url: string;
  type: number;
}

interface ParsedSentence {
  command: number;
  commandRaw: string;
  content: string;
  args: { key: string; value: string | number | boolean }[];
  sentenceAssets: ParsedAsset[];
  startLine: number;
  endLine: number;
  isLineBreakHolder: boolean;
}

interface ParsedScene {
  sentenceList: ParsedSentence[];
}

interface ParsedConfigItem {
  command: string;
  args: string[];
  options: Array<{ key: string; value: string | number | boolean }>;
}

const parser = new SceneParserCtor(
  () => {},
  (fileName: string, assetType: number) => {
    if (isRemoteUrl(fileName)) {
      return fileName;
    }
    const folder = ASSET_FOLDERS[assetType] ?? 'unknown';
    return `game/${folder}/${fileName}`;
  },
  ADD_NEXT_ARG_LIST,
  SCRIPT_CONFIG,
);

export interface ReferenceHit {
  path: string;
  kind: AssetMediaKind | 'scene' | 'tex' | 'unknown';
  source: string;
}

export interface ReferenceCoverage {
  complete: boolean;
  dynamicReferencesPresent: boolean;
  dynamicKinds: AssetMediaKind[];
  sceneCount: number;
  totalSceneCount: number;
  configChecked: boolean;
  live2dModelsExpanded: number;
  incompleteReasons: string[];
}

export interface ProjectReferenceIndex {
  referencedPaths: Map<string, ReferenceHit[]>;
  protectedDirs: Set<string>;
  coverage: ReferenceCoverage;
}

export interface CollectReferencesOptions {
  virtualFiles?: ReadonlyMap<string, string>;
  deletedPaths?: ReadonlySet<string>;
  checkpoint?: () => void;
}

function casefold(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

function isRemoteUrl(value: string): boolean {
  return /https?:\/\//i.test(value) || value.startsWith('//');
}

function hasDynamicToken(value: string): boolean {
  return /(^|[^\\])\{[^{}]+\}/.test(value);
}

function isMediaKind(kind: string): kind is AssetMediaKind {
  return MEDIA_KIND_SET.has(kind);
}

function normalizeMapPath(raw: string): string {
  return raw.replaceAll('\\', '/').replace(/^\.\//, '');
}

function stripQueryAndFragment(value: string): string {
  const queryIndex = value.indexOf('?');
  const hashIndex = value.indexOf('#');
  const cut = queryIndex === -1
    ? hashIndex
    : hashIndex === -1
      ? queryIndex
      : Math.min(queryIndex, hashIndex);
  return cut === -1 ? value : value.slice(0, cut);
}

function normalizeAssetReferencePath(
  rawValue: string,
  kind: string,
): { type: 'empty' | 'remote' | 'dynamic' | 'invalid' } | { type: 'local'; path: string } {
  const trimmed = rawValue.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'none') {
    return { type: 'empty' };
  }
  if (isRemoteUrl(trimmed)) {
    return { type: 'remote' };
  }
  const stripped = stripQueryAndFragment(trimmed).trim();
  if (stripped === '' || stripped.toLowerCase() === 'none') {
    return { type: 'empty' };
  }
  if (hasDynamicToken(stripped)) {
    return { type: 'dynamic' };
  }
  if (stripped.length > MAX_REFERENCE_PATH_CHARS || stripped.includes('\0')) {
    return { type: 'invalid' };
  }

  let decoded = stripped.replaceAll('\\', '/');
  for (let index = 0; index < 2; index += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      // Keep the previous valid decoded string (e.g. "100%25.png" -> "100%.png",
      // or raw "100%.png" when round 1 throws URIError).
      break;
    }
  }
  decoded = stripQueryAndFragment(decoded).replaceAll('\\', '/');
  if (
    decoded.includes('\0')
    || /[\u0000-\u001f\u007f]/.test(decoded)
    || decoded.startsWith('/')
    || /^[A-Za-z]:/.test(decoded)
  ) {
    return { type: 'invalid' };
  }
  if (hasDynamicToken(decoded)) {
    return { type: 'dynamic' };
  }

  const prefix = `game/${kind}/`;
  const relativePart = decoded.toLowerCase().startsWith(prefix.toLowerCase())
    ? decoded.slice(prefix.length)
    : decoded;
  if (relativePart.trim() === '' || relativePart.trim().toLowerCase() === 'none') {
    return { type: 'empty' };
  }

  const collapsed = posix.normalize(relativePart).replace(/\/+$/, '');
  if (
    collapsed === ''
    || collapsed === '.'
    || collapsed === '..'
    || collapsed.startsWith('../')
    || collapsed.startsWith('/')
    || collapsed.includes(':')
  ) {
    return { type: 'invalid' };
  }
  if (collapsed.toLowerCase() === 'none') {
    return { type: 'empty' };
  }

  return { type: 'local', path: `${prefix}${collapsed}` };
}

function addReferenceHit(
  referencedPaths: Map<string, ReferenceHit[]>,
  hit: ReferenceHit,
): void {
  const key = casefold(hit.path);
  let hits = referencedPaths.get(key);
  if (!hits) {
    hits = [];
    referencedPaths.set(key, hits);
  }
  if (!hits.some(existing => existing.source === hit.source && existing.kind === hit.kind)) {
    hits.push(hit);
  }
}

function addIncompleteReason(reasons: string[], reason: string): void {
  if (!reasons.includes(reason)) {
    reasons.push(reason);
  }
}

export async function collectProjectReferences(
  project: ProjectConfig,
  options: CollectReferencesOptions = {},
): Promise<ProjectReferenceIndex> {
  const checkpoint = options.checkpoint;
  const referencedPaths = new Map<string, ReferenceHit[]>();
  const protectedDirs = new Set<string>();
  const dynamicKindsSet = new Set<AssetMediaKind>();
  const incompleteReasons: string[] = [];
  let dynamicReferencesPresent = false;
  let complete = true;
  let sceneCount = 0;
  let configChecked = false;
  let live2dModelsExpanded = 0;

  const virtualByKey = new Map<string, { path: string; text: string }>();
  if (options.virtualFiles) {
    for (const [rawPath, text] of options.virtualFiles.entries()) {
      const normalized = normalizeMapPath(rawPath);
      virtualByKey.set(casefold(normalized), { path: normalized, text });
    }
  }

  const deletedKeys = new Set<string>();
  if (options.deletedPaths) {
    for (const rawPath of options.deletedPaths) {
      deletedKeys.add(casefold(normalizeMapPath(rawPath)));
    }
  }

  const markDynamic = (kind: string) => {
    dynamicReferencesPresent = true;
    if (isMediaKind(kind)) {
      dynamicKindsSet.add(kind);
    }
  };

  const live2dEntries = new Map<string, { relativePath: string; entryPath: string }>();

  const recordValue = (
    rawValue: string,
    kind: AssetMediaKind | 'scene' | 'tex' | 'unknown',
    source: string,
  ) => {
    const classified = normalizeAssetReferencePath(rawValue, kind);
    if (classified.type === 'dynamic') {
      markDynamic(kind);
      return;
    }
    if (classified.type !== 'local') {
      return;
    }
    addReferenceHit(referencedPaths, { path: classified.path, kind, source });
    if (kind === 'figure' && classified.path.toLowerCase().endsWith('.json')) {
      const relativePath = classified.path.slice('game/figure/'.length);
      const key = casefold(classified.path);
      if (!live2dEntries.has(key)) {
        live2dEntries.set(key, { relativePath, entryPath: classified.path });
      }
    }
  };

  // 1. Collect scene file list (union of disk + virtualFiles minus deletedPaths)
  const sceneMap = new Map<string, string>();
  try {
    const diskScenes = await listFiles(project.root, 'game/scene', ['.txt'], {
      statOnly: true,
      checkpoint,
    });
    for (const entry of diskScenes) {
      const key = casefold(entry.path);
      if (!deletedKeys.has(key)) {
        sceneMap.set(key, entry.path);
      }
    }
  } catch (error) {
    const code = publicError(error).code;
    complete = false;
    addIncompleteReason(incompleteReasons, code === 'FILE_NOT_FOUND' ? 'SCENE_DIR_MISSING' : `SCENE_LIST_FAILED:${code}`);
  }

  for (const [key, entry] of virtualByKey.entries()) {
    if (key.startsWith('game/scene/') && key.endsWith('.txt') && !deletedKeys.has(key)) {
      sceneMap.set(key, entry.path);
    }
  }

  const sceneEntries = [...sceneMap.entries()].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const totalSceneCount = sceneEntries.length;

  // 2. Parse each scene
  for (const [key, scenePath] of sceneEntries) {
    checkpoint?.();
    let text: string;
    const virtual = virtualByKey.get(key);
    if (virtual) {
      text = virtual.text;
    } else {
      try {
        const doc = await readText(project.root, scenePath);
        text = doc.text;
      } catch (error) {
        const code = publicError(error).code;
        complete = false;
        addIncompleteReason(incompleteReasons, `SCENE_UNREADABLE:${scenePath}:${code}`);
        continue;
      }
    }

    sceneCount += 1;
    const sceneName = scenePath.slice('game/scene/'.length);
    const parsed = parser.parse(stripBom(text), sceneName, scenePath) as unknown as ParsedScene;

    for (const sentence of parsed.sentenceList) {
      if (sentence.isLineBreakHolder) continue;
      const line = sentence.startLine + 1;
      const source = `${scenePath}:${line}`;

      for (const asset of sentence.sentenceAssets) {
        const kind = ASSET_FOLDERS[asset.type] ?? 'unknown';
        recordValue(asset.url, kind, source);
      }

      const manualKind = MANUAL_REFERENCE_KIND.get(sentence.commandRaw);
      if (manualKind && sentence.content !== '') {
        recordValue(sentence.content, manualKind, source);
      }

      if (sentence.command === 0) {
        for (const arg of sentence.args) {
          if (arg.key === 'vocal' && typeof arg.value === 'string') {
            recordValue(arg.value, 'vocal', source);
          }
        }
      }

      if (
        sentence.commandRaw === 'character'
        && sentence.content.trim() !== ''
        && sentence.content.trim().toLowerCase() !== 'none'
      ) {
        markDynamic('figure');
      }
    }
  }

  // 3. Parse game/config.txt
  checkpoint?.();
  const configKey = casefold('game/config.txt');
  let configText: string | undefined;
  if (!deletedKeys.has(configKey)) {
    const virtualConfig = virtualByKey.get(configKey);
    if (virtualConfig) {
      configText = virtualConfig.text;
      configChecked = true;
    } else {
      try {
        const doc = await readText(project.root, 'game/config.txt');
        configText = doc.text;
        configChecked = true;
      } catch (error) {
        const code = publicError(error).code;
        configChecked = false;
        if (code !== 'FILE_NOT_FOUND') {
          complete = false;
          addIncompleteReason(incompleteReasons, `CONFIG_UNREADABLE:${code}`);
        }
      }
    }
  }

  if (configText !== undefined) {
    const parsedConfig = parser.parseConfig(stripBom(configText)) as unknown as ParsedConfigItem[];
    for (const item of parsedConfig) {
      const spec = CONFIG_REFERENCE_FIELDS.get(item.command);
      if (!spec) continue;
      const source = `game/config.txt:${item.command}`;
      for (const arg of item.args) {
        if (spec.multi) {
          for (const part of arg.split('|')) {
            recordValue(part, spec.kind, source);
          }
        } else {
          recordValue(arg, spec.kind, source);
        }
      }
    }
  }

  // 4. Expand referenced Live2D models (uncapped)
  const sortedLive2d = [...live2dEntries.values()].sort((a, b) => (
    a.entryPath < b.entryPath ? -1 : a.entryPath > b.entryPath ? 1 : 0
  ));
  for (const entry of sortedLive2d) {
    checkpoint?.();
    const expanded = await expandLive2dModelReferences(project.root, entry.relativePath, checkpoint);
    live2dModelsExpanded += 1;
    const source = `live2d:${expanded.entryPath}`;
    for (const protectedPath of expanded.protectedPaths) {
      addReferenceHit(referencedPaths, { path: protectedPath, kind: 'figure', source });
    }
    if (!expanded.complete) {
      complete = false;
      for (const reason of expanded.reasons) {
        addIncompleteReason(incompleteReasons, `LIVE2D_INCOMPLETE:${expanded.entryPath}:${reason}`);
      }
      const dir = expanded.packageRoot ? `game/figure/${expanded.packageRoot}/` : 'game/figure/';
      protectedDirs.add(casefold(dir));
    }
  }

  return {
    referencedPaths,
    protectedDirs,
    coverage: {
      complete,
      dynamicReferencesPresent,
      dynamicKinds: ASSET_MEDIA_KINDS.filter(kind => dynamicKindsSet.has(kind)),
      sceneCount,
      totalSceneCount,
      configChecked,
      live2dModelsExpanded,
      incompleteReasons,
    },
  };
}

export function isPathReferenced(
  index: ProjectReferenceIndex,
  projectRelativePath: string,
): { referenced: boolean; sources: string[] } {
  const folded = casefold(normalizeMapPath(projectRelativePath));
  const sources: string[] = [];
  const hits = index.referencedPaths.get(folded);
  if (hits) {
    for (const hit of hits) {
      if (!sources.includes(hit.source)) {
        sources.push(hit.source);
      }
    }
  }
  for (const dir of index.protectedDirs) {
    if (folded.startsWith(dir)) {
      const marker = `protected-dir:${dir}`;
      if (!sources.includes(marker)) {
        sources.push(marker);
      }
    }
  }
  return { referenced: sources.length > 0, sources };
}
