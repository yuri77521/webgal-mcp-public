import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  BRANCH_ANALYZE_LIMITS,
  analyzeBranchGraph,
} from '../src/branch-graph.js';
import type { ProjectConfig } from '../src/types.js';

let fixture: string;
let root: string;
let project: ProjectConfig;

beforeEach(async () => {
  fixture = await realpath(await mkdtemp(join(tmpdir(), 'webgal-branch-graph-')));
  root = join(fixture, 'project');
  await mkdir(join(root, 'game/scene'), { recursive: true });
  project = { id: 'test', root };
});

afterEach(async () => {
  await rm(fixture, { recursive: true, force: true });
});

async function writeScene(relative: string, content: string): Promise<void> {
  const fullPath = join(root, 'game/scene', relative);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, 'utf8');
}

it('analyzes multi-branch endings and computes exact minChoiceDepth (0, 1, 2)', async () => {
  await writeScene(
    'start.txt',
    [
      'setVar:hasKey=1;',
      'end -when=hasKey==0;',
      'choose:Go left:chapter/left.txt|Go right:right.txt;',
    ].join('\n'),
  );
  await writeScene(
    'chapter/left.txt',
    [
      'Alice:At the crossroads;',
      'choose:Stay:end_mid.txt|Push deeper:deep.txt;',
    ].join('\n'),
  );
  await writeScene('right.txt', 'end;\n');
  await writeScene('end_mid.txt', 'Alice:Quiet ending;\nend;\n');
  await writeScene('deep.txt', 'Alice:True ending;\nend;\n');

  const report = await analyzeBranchGraph(project);

  expect(report.complete).toBe(true);
  expect(report.stopReason).toBeNull();
  expect(report.hasDynamicTargets).toBe(false);
  expect(report.edges).toBeUndefined();
  expect(report.summary.scenes).toBe(5);
  expect(report.summary.reachableScenes).toBe(5);
  expect(report.summary.unreachableScenes).toBe(0);
  expect(report.summary.endings).toBe(4);
  expect(report.summary.reachableEndings).toBe(4);
  expect(report.summary.maxMinChoiceDepth).toBe(2);
  expect(report.summary.deadEndScenes).toBe(0);
  expect(report.summary.infiniteLoops).toBe(0);
  expect(report.summary.errors).toBe(0);
  expect(report.summary.warnings).toBe(0);

  expect(report.endings).toEqual([
    { scene: 'deep.txt', line: 2, guarded: false, reachable: true, minChoiceDepth: 2 },
    { scene: 'end_mid.txt', line: 2, guarded: false, reachable: true, minChoiceDepth: 2 },
    { scene: 'right.txt', line: 1, guarded: false, reachable: true, minChoiceDepth: 1 },
    { scene: 'start.txt', line: 2, guarded: true, reachable: true, minChoiceDepth: 0 },
  ]);
});

it('detects UNREACHABLE_SCENE and UNREACHABLE_LABEL without spamming unreachable scene labels', async () => {
  await writeScene(
    'start.txt',
    [
      'jumpLabel:live;',
      'label:dead;',
      'Alice:Never seen;',
      'end;',
      'label:live;',
      'Alice:Hello;',
      'end;',
    ].join('\n'),
  );
  await writeScene(
    'orphan.txt',
    [
      'label:insideOrphan;',
      'Alice:Orphaned;',
      'end;',
    ].join('\n'),
  );

  const report = await analyzeBranchGraph(project);
  const unreachableScenes = report.findings.filter((f) => f.code === 'UNREACHABLE_SCENE');
  const unreachableLabels = report.findings.filter((f) => f.code === 'UNREACHABLE_LABEL');

  expect(unreachableScenes).toHaveLength(1);
  expect(unreachableScenes[0].scene).toBe('orphan.txt');
  expect(unreachableScenes[0].severity).toBe('warning');

  expect(unreachableLabels).toHaveLength(1);
  expect(unreachableLabels[0].scene).toBe('start.txt');
  expect(unreachableLabels[0].target).toBe('dead');
  expect(unreachableLabels[0].line).toBe(2);
  expect(unreachableLabels[0].severity).toBe('warning');
});

it('detects MISSING_SCENE_TARGET, MISSING_LABEL_TARGET, and MISSING_ENTRY_SCENE', async () => {
  await writeScene(
    'start.txt',
    [
      'choose:Go Missing:nope.txt|Bad Label:noSuchLabel;',
      'callScene:missing_helper.txt;',
      'changeScene:missing_next.txt;',
      'jumpLabel:missing_jump;',
      'chooseLabel:Pick:missing_choice_lbl;',
      'end;',
    ].join('\n'),
  );

  const report = await analyzeBranchGraph(project);
  const missingScenes = report.findings.filter((f) => f.code === 'MISSING_SCENE_TARGET');
  const missingLabels = report.findings.filter((f) => f.code === 'MISSING_LABEL_TARGET');

  expect(missingScenes.map((f) => f.target).sort()).toEqual([
    'missing_helper.txt',
    'missing_next.txt',
    'nope.txt',
  ]);
  expect(missingScenes.every((f) => f.severity === 'error')).toBe(true);

  expect(missingLabels.map((f) => f.target).sort()).toEqual([
    'missing_choice_lbl',
    'missing_jump',
    'noSuchLabel',
  ]);
  expect(missingLabels.every((f) => f.severity === 'error')).toBe(true);

  const missingEntry = await analyzeBranchGraph(project, { entryScene: 'does_not_exist.txt' });
  expect(missingEntry.findings.some((f) => f.code === 'MISSING_ENTRY_SCENE' && f.severity === 'error')).toBe(true);
});

it('distinguishes DEAD_END_SCENE from valid implicit return in callScene-only helpers', async () => {
  await writeScene(
    'start.txt',
    [
      'callScene:helper.txt;',
      'changeScene:dead_end.txt;',
    ].join('\n'),
  );
  await writeScene('helper.txt', 'Alice:Subroutine with implicit EOF return;\n');
  await writeScene('dead_end.txt', 'Alice:No end command here;\n');

  const report = await analyzeBranchGraph(project);
  const deadEnds = report.findings.filter((f) => f.code === 'DEAD_END_SCENE');

  expect(deadEnds).toHaveLength(1);
  expect(deadEnds[0].scene).toBe('dead_end.txt');
  expect(deadEnds[0].severity).toBe('warning');
});

it('treats say:end as dialogue and flags EOF without real end', async () => {
  await writeScene('start.txt', 'say:end;\n');

  const report = await analyzeBranchGraph(project);
  expect(report.summary.endings).toBe(0);
  expect(report.findings.some((f) => f.code === 'DEAD_END_SCENE' && f.scene === 'start.txt')).toBe(true);
});

it('detects unconditional self-loop and 2-scene infinite cycle (even with callScene inside)', async () => {
  await writeScene(
    'start.txt',
    'choose:Self loop:self.txt|Scene cycle:a.txt;\n',
  );
  await writeScene(
    'self.txt',
    [
      'label:loop;',
      'callScene:helper.txt;',
      'jumpLabel:loop;',
    ].join('\n'),
  );
  await writeScene('helper.txt', 'Alice:Returns into the loop;\n');
  await writeScene('a.txt', 'changeScene:b.txt;\n');
  await writeScene('b.txt', 'changeScene:a.txt;\n');

  const report = await analyzeBranchGraph(project);
  const loops = report.findings.filter((f) => f.code === 'INFINITE_LOOP');

  expect(loops).toHaveLength(2);
  expect(loops.every((f) => f.severity === 'error')).toBe(true);

  const selfLoop = loops.find((f) => f.scene === 'self.txt');
  expect(selfLoop?.target).toBe('loop');
  expect(selfLoop?.cycle).toEqual(['self.txt']);

  const twoScene = loops.find((f) => (f.cycle?.length ?? 0) === 2);
  expect(twoScene?.cycle).toEqual(['a.txt', 'b.txt']);
});

it('does not report INFINITE_LOOP when loop has a choose, chooseLabel, or -when= exit', async () => {
  await writeScene(
    'start.txt',
    [
      'setVar:done=0;',
      'label:choiceLoop;',
      'choose:Again:choiceLoop|Stop:afterChoice;',
      'label:afterChoice;',
      'label:whenLoop;',
      'end -when=done==1;',
      'setVar:done=done+1;',
      'jumpLabel:whenLoop;',
    ].join('\n'),
  );

  const report = await analyzeBranchGraph(project);
  const loops = report.findings.filter((f) => f.code === 'INFINITE_LOOP');
  expect(loops).toHaveLength(0);

  // `end -when=done==1;` must be parsed as an ending, not `say`.
  expect(report.endings).toEqual([
    { scene: 'start.txt', line: 6, guarded: true, reachable: true, minChoiceDepth: 1 },
  ]);
});

it('handles return -when= inside a callScene helper without misclassifying it as say', async () => {
  await writeScene('start.txt', 'setVar:ok=1;\ncallScene:sub.txt;\nend;\n');
  await writeScene(
    'sub.txt',
    [
      'return -when=ok==1;',
      'Alice:Fallback;',
    ].join('\n'),
  );

  const report = await analyzeBranchGraph(project);
  expect(report.findings.filter((f) => f.code === 'DEAD_END_SCENE')).toHaveLength(0);
  expect(report.findings.filter((f) => f.code === 'VAR_UNDEFINED')).toHaveLength(0);
});

it('analyzes variable flow, typo suggestions, self-increment unused, ignores builtins/quotes/$stage/$userData, and handles complex syntax', async () => {
  await writeScene(
    'start.txt',
    [
      '; comment with {ignoredCommentVar}',
      'setVar:affinity=10;',
      'setVar:score=0;',
      'setVar:score=score+1;',
      'setVar:base=5;',
      'setVar:bonus=2;',
      'setVar:diff=base + bonus - 1 -global;',
      'setVar:labelText="hello fakeVar true false";',
      'setVar:{dynKey}=99;',
      'getUserInput:playerName -title=Name -buttonText=OK;',
      'callScene:calc.txt -writeReturnTo=calcOut -localA=1 -localB={diff};',
      'if:afinity > 5 && $stage.bgm != "" && stage.currBg != "" && $userData.flag && userData.x;',
      'setVar:mathCheck=Math.random() + parseInt("42", 10) + Number(true) + String(null) + Boolean(undefined) + parseFloat(NaN) + isNaN(Infinity);',
      'Alice:"Hello {playerName} and \\{escapedVar\\}!" -when=typeof calcOut != "undefined";',
      'choose:(localA>0)->[localB>0]->Esc \\: opt \\| pipe:next.txt|Use {mathCheck}:branchLbl;',
      'label:branchLbl;',
      'chooseLabel:(affinity>=10)->End:endLbl;',
      'label:endLbl;',
      'end;',
    ].join('\n'),
  );
  await writeScene('calc.txt', 'Alice:Calculating;\nreturn;\n');
  await writeScene('next.txt', 'Alice:Next {labelText};\nend;\n');

  const report = await analyzeBranchGraph(project);
  const undefinedVars = report.findings.filter((f) => f.code === 'VAR_UNDEFINED');
  const unusedVars = report.findings.filter((f) => f.code === 'VAR_UNUSED');

  expect(undefinedVars).toHaveLength(1);
  expect(undefinedVars[0].variable).toBe('afinity');
  expect(undefinedVars[0].suggestion).toBe('affinity');
  expect(undefinedVars[0].severity).toBe('warning');

  expect(unusedVars.map((f) => f.variable)).toEqual(['score']);
  expect(unusedVars[0].severity).toBe('info');
});

it('sets hasDynamicTargets and complete=false without false missing target errors for dynamic jumps', async () => {
  await writeScene(
    'start.txt',
    [
      'setVar:targetScene="other.txt";',
      'setVar:targetLabel="endLbl";',
      'choose:Dynamic:{targetScene}|Static:endLbl;',
      'changeScene:{targetScene};',
      'jumpLabel:{targetLabel};',
      'label:endLbl;',
      'end;',
    ].join('\n'),
  );

  const report = await analyzeBranchGraph(project);
  expect(report.hasDynamicTargets).toBe(true);
  expect(report.complete).toBe(false);
  expect(report.findings.filter((f) => f.code === 'MISSING_SCENE_TARGET')).toHaveLength(0);
  expect(report.findings.filter((f) => f.code === 'MISSING_LABEL_TARGET')).toHaveLength(0);
  expect(report.limitations.some((l) => l.toLowerCase().includes('dynamic'))).toBe(true);
});

it('returns compact scene-to-scene edges when includeGraph is true', async () => {
  await writeScene(
    'start.txt',
    [
      'setVar:ok=1;',
      'callScene:helper.txt -when=ok==1;',
      'choose:Left:left.txt|Right:right.txt;',
    ].join('\n'),
  );
  await writeScene('helper.txt', 'Alice:Hi;\n');
  await writeScene('left.txt', 'changeScene:final.txt;\n');
  await writeScene('right.txt', 'end;\n');
  await writeScene('final.txt', 'end;\n');

  const report = await analyzeBranchGraph(project, { includeGraph: true });
  expect(report.edges).toEqual([
    { from: 'left.txt', to: 'final.txt', kind: 'changeScene', line: 1, guarded: false, isChoice: false, isCall: false },
    { from: 'start.txt', to: 'helper.txt', kind: 'callScene', line: 2, guarded: true, isChoice: false, isCall: true },
    { from: 'start.txt', to: 'left.txt', kind: 'choose', line: 3, guarded: false, isChoice: true, isCall: false },
    { from: 'start.txt', to: 'right.txt', kind: 'choose', line: 3, guarded: false, isChoice: true, isCall: false },
  ]);
});

it('enforces limit and rejects invalid inputs', async () => {
  await writeScene('start.txt', 'changeScene:b.txt;\n');
  await writeScene('b.txt', 'end;\n');
  await writeScene('c.txt', 'end;\n');

  const limited = await analyzeBranchGraph(project, { limit: 1 });
  expect(limited.complete).toBe(false);
  expect(limited.stopReason).toBe('scene_limit');
  expect(limited.scope.analyzedScenes).toBe(1);
  expect(limited.scope.skippedScenes).toBe(2);
  expect(limited.findings.filter((f) => f.code === 'MISSING_SCENE_TARGET')).toHaveLength(0);

  await expect(analyzeBranchGraph(project, { entryScene: 'start.json' })).rejects.toMatchObject({
    code: 'INVALID_ARGUMENT',
  });
  await expect(analyzeBranchGraph(project, { entryScene: '../escape.txt' })).rejects.toMatchObject({
    code: 'PATH_INVALID',
  });
  await expect(analyzeBranchGraph(project, { limit: BRANCH_ANALYZE_LIMITS.scenes + 1 })).rejects.toMatchObject({
    code: 'INVALID_ARGUMENT',
  });
});

it('parses WebGAL 4.6.7 callScene -writeReturnTo and -<param>=<val> without false literal reads', async () => {
  await writeScene(
    'start.txt',
    [
      'setVar:playerHp=100;',
      'callScene:battle.txt -enemy=Slime -hp={playerHp} -writeReturnTo=result -concat=true -continue=true;',
      'Alice:Result is {result};',
      'end;',
    ].join('\n'),
  );
  await writeScene(
    'battle.txt',
    [
      'Alice:Fighting {enemy} with {hp} HP;',
      'return;',
    ].join('\n'),
  );

  const report = await analyzeBranchGraph(project);
  expect(report.findings.filter((f) => f.code === 'VAR_UNDEFINED')).toHaveLength(0);
  expect(report.findings.filter((f) => f.code === 'VAR_UNUSED')).toHaveLength(0);
  expect(report.summary.definedVars).toBe(4);
});

it('parses canonical combined choice condition syntax (show)[enable]-> without mis-splitting colons', async () => {
  await writeScene(
    'start.txt',
    [
      'setVar:showVar=2;',
      'setVar:enableVar=3;',
      'choose:(showVar>1)[enableVar>2]->Choice:target.txt;',
    ].join('\n'),
  );
  await writeScene('target.txt', 'end;\n');

  const report = await analyzeBranchGraph(project, { includeGraph: true });
  expect(report.findings.filter((f) => f.code === 'VAR_UNDEFINED')).toHaveLength(0);
  expect(report.findings.filter((f) => f.code === 'VAR_UNUSED')).toHaveLength(0);
  expect(report.findings.filter((f) => f.code === 'MISSING_SCENE_TARGET')).toHaveLength(0);
  expect(report.edges).toEqual([
    {
      from: 'start.txt',
      to: 'target.txt',
      kind: 'choose',
      line: 3,
      guarded: true,
      isChoice: true,
      isCall: false,
    },
  ]);
});

it('does not misclassify bare prose starting with end or return as control-flow terminators', async () => {
  await writeScene(
    'start.txt',
    [
      'end of the story;',
      'return to town;',
      'label:after;',
      'Alice:Still going;',
      'end;',
    ].join('\n'),
  );

  const report = await analyzeBranchGraph(project);
  expect(report.summary.endings).toBe(1);
  expect(report.endings).toEqual([
    { scene: 'start.txt', line: 5, guarded: false, reachable: true, minChoiceDepth: 0 },
  ]);
  expect(report.findings.filter((f) => f.code === 'UNREACHABLE_LABEL')).toHaveLength(0);
});

it('suppresses false UNREACHABLE_SCENE and UNREACHABLE_LABEL on truncated or dynamic graphs', async () => {
  // Case 1: scene limit hides intermediate hub between start and end.
  await writeScene('start.txt', 'changeScene:z_hub.txt;\n');
  await writeScene('end.txt', 'label:insideEnd;\nend;\n');
  await writeScene('z_hub.txt', 'changeScene:end.txt;\n');

  const truncated = await analyzeBranchGraph(project, { limit: 2 });
  expect(truncated.stopReason).toBe('scene_limit');
  expect(truncated.findings.filter((f) => f.code === 'UNREACHABLE_SCENE')).toHaveLength(0);
  expect(truncated.findings.filter((f) => f.code === 'UNREACHABLE_LABEL')).toHaveLength(0);
  expect(truncated.limitations.some((l) => l.includes('Unreachable scene detection was skipped'))).toBe(true);
  expect(truncated.limitations.some((l) => l.includes('Unreachable label detection was skipped'))).toBe(true);

  // Case 2: dynamic changeScene suppresses UNREACHABLE_SCENE.
  await rm(join(root, 'game/scene/z_hub.txt'));
  await writeScene(
    'start.txt',
    [
      'setVar:nextScene="other.txt";',
      'changeScene:{nextScene};',
    ].join('\n'),
  );
  await writeScene('other.txt', 'end;\n');

  const dynScene = await analyzeBranchGraph(project);
  expect(dynScene.hasDynamicTargets).toBe(true);
  expect(dynScene.findings.filter((f) => f.code === 'UNREACHABLE_SCENE')).toHaveLength(0);
  expect(dynScene.limitations.some((l) => l.includes('Unreachable scene detection was skipped'))).toBe(true);

  // Case 3: dynamic jumpLabel suppresses UNREACHABLE_LABEL in that scene only.
  await writeScene(
    'start.txt',
    [
      'setVar:lbl="maybeTarget";',
      'jumpLabel:{lbl};',
      'label:maybeTarget;',
      'end;',
    ].join('\n'),
  );
  await rm(join(root, 'game/scene/end.txt'));
  await rm(join(root, 'game/scene/other.txt'));

  const dynLabel = await analyzeBranchGraph(project);
  expect(dynLabel.findings.filter((f) => f.code === 'UNREACHABLE_LABEL')).toHaveLength(0);
  expect(dynLabel.limitations.some((l) => l.includes('dynamic jump targets'))).toBe(true);
});

it('strips -defaultChoose from choose options cleanly', async () => {
  await writeScene('start.txt', 'choose:A:a.txt|B:b.txt -defaultChoose=1;\n');
  await writeScene('a.txt', 'end;\n');
  await writeScene('b.txt', 'end;\n');

  const report = await analyzeBranchGraph(project);
  expect(report.findings.filter((f) => f.code === 'MISSING_SCENE_TARGET')).toHaveLength(0);
  expect(report.findings.filter((f) => f.code === 'MISSING_LABEL_TARGET')).toHaveLength(0);
  expect(report.summary.reachableScenes).toBe(3);
});

it('handles getUserInput validation flags without polluting the variable name', async () => {
  await writeScene(
    'start.txt',
    [
      'getUserInput:playerName -rule=^[A-Za-z]+$ -ruleFlag=i -ruleText=Bad -ruleButtonText=Fix;',
      'Alice:Hello {playerName};',
      'end;',
    ].join('\n'),
  );

  const report = await analyzeBranchGraph(project);
  expect(report.findings.filter((f) => f.code === 'VAR_UNDEFINED')).toHaveLength(0);
  expect(report.findings.filter((f) => f.code === 'VAR_UNUSED')).toHaveLength(0);
  expect(report.summary.definedVars).toBe(1);
});

it('reads variables from return:<expr>; and suggests typos', async () => {
  await writeScene(
    'start.txt',
    [
      'callScene:sub_ok.txt;',
      'callScene:sub_typo.txt;',
      'end;',
    ].join('\n'),
  );
  await writeScene('sub_ok.txt', 'setVar:total=42;\nreturn:total + 1;\n');
  await writeScene('sub_typo.txt', 'return:totl + 1;\n');

  const report = await analyzeBranchGraph(project);
  expect(report.findings.filter((f) => f.code === 'VAR_UNUSED')).toHaveLength(0);
  const undef = report.findings.filter((f) => f.code === 'VAR_UNDEFINED');
  expect(undef).toHaveLength(1);
  expect(undef[0].variable).toBe('totl');
  expect(undef[0].suggestion).toBe('total');
});

it('ignores numeric literal suffixes and Date/JSON/Array/Object globals in expressions', async () => {
  await writeScene(
    'start.txt',
    [
      'setVar:x=1e5;',
      'setVar:y=0xff;',
      'setVar:z=0b101;',
      'setVar:w=0o77;',
      'setVar:t=Date.now() + JSON.stringify(x).length + (Array.isArray(y) ? 1 : 0) + Object.keys(z).length + w;',
      'Alice:{t};',
      'end;',
    ].join('\n'),
  );

  const report = await analyzeBranchGraph(project);
  expect(report.findings.filter((f) => f.code === 'VAR_UNDEFINED')).toHaveLength(0);
  expect(report.findings.filter((f) => f.code === 'VAR_UNUSED')).toHaveLength(0);
});

it('ignores structured object option values and brace objects in extractInterpolatedVars', async () => {
  await writeScene(
    'start.txt',
    [
      'setVar:realVar=1;',
      'changeFigure:hero.png -transform={alpha:0.5,position:{x:100}} -bounds={x:0,y:0,w:10,h:10} -style={color:red};',
      'Alice:Meta {foo:1,bar:{baz:2}} and {realVar};',
      'end;',
    ].join('\n'),
  );

  const report = await analyzeBranchGraph(project);
  expect(report.findings.filter((f) => f.code === 'VAR_UNDEFINED')).toHaveLength(0);
  expect(report.findings.filter((f) => f.code === 'VAR_UNUSED')).toHaveLength(0);
});

it('sets hasDynamicVarWrite and complete=false for dynamic setVar keys', async () => {
  await writeScene(
    'start.txt',
    [
      'setVar:dynKey="hp";',
      'setVar:{dynKey}=99;',
      'end;',
    ].join('\n'),
  );

  const report = await analyzeBranchGraph(project);
  expect(report.hasDynamicVarWrite).toBe(true);
  expect(report.complete).toBe(false);
  expect(report.limitations.some((l) => l.includes('Dynamic variable names'))).toBe(true);
});

it('treats -when=false as guarded and flags uninitialized self-increment setVar:score=score+1;', async () => {
  await writeScene(
    'start.txt',
    [
      'end -when=false;',
      'choose:Skip:skip.txt -when=false;',
      'setVar:score=score+1;',
      'label:final;',
      'end;',
    ].join('\n'),
  );
  await writeScene('skip.txt', 'end;\n');

  const report = await analyzeBranchGraph(project);
  const firstEnd = report.endings.find((e) => e.scene === 'start.txt' && e.line === 1);
  expect(firstEnd).toEqual({
    scene: 'start.txt',
    line: 1,
    guarded: true,
    reachable: true,
    minChoiceDepth: 0,
  });
  expect(report.findings.filter((f) => f.code === 'UNREACHABLE_LABEL')).toHaveLength(0);
  const undef = report.findings.filter((f) => f.code === 'VAR_UNDEFINED');
  expect(undef).toHaveLength(1);
  expect(undef[0].variable).toBe('score');
  expect(undef[0].line).toBe(3);
});

it('omits routes and routesTruncated when includeRoutes is omitted or false', async () => {
  await writeScene('start.txt', 'choose:A:a.txt|B:b.txt;\n');
  await writeScene('a.txt', 'end;\n');
  await writeScene('b.txt', 'end;\n');

  const omitted = await analyzeBranchGraph(project);
  expect(omitted.routes).toBeUndefined();
  expect(omitted.routesTruncated).toBeUndefined();

  const disabled = await analyzeBranchGraph(project, { includeRoutes: false });
  expect(disabled.routes).toBeUndefined();
  expect(disabled.routesTruncated).toBeUndefined();
});

it('synthesizes deterministic routes for multi-ending trees and dead ends', async () => {
  await writeScene(
    'start.txt',
    'choose:Go Left:left.txt|Go Dead:dead.txt;\n',
  );
  await writeScene(
    'left.txt',
    'choose:Good End:good.txt|Bad End:bad.txt;\n',
  );
  await writeScene('good.txt', 'Alice:Happy;\nend;\n');
  await writeScene('bad.txt', 'Alice:Sad;\nend;\n');
  await writeScene('dead.txt', 'Alice:No ending command here;\n');

  const report = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(report.routesTruncated).toBe(false);
  expect(report.routes).toEqual([
    {
      target: { kind: 'dead_end', scene: 'dead.txt', line: 1 },
      choices: [2],
      steps: [
        {
          scene: 'start.txt',
          line: 1,
          index: 2,
          text: 'Go Dead',
          command: 'choose',
          guarded: false,
          indexMayShift: false,
        },
      ],
      guarded: false,
      indexMayShift: false,
      traceCompatible: true,
    },
    {
      target: { kind: 'ending', scene: 'good.txt', line: 2 },
      choices: [1, 1],
      steps: [
        {
          scene: 'start.txt',
          line: 1,
          index: 1,
          text: 'Go Left',
          command: 'choose',
          guarded: false,
          indexMayShift: false,
        },
        {
          scene: 'left.txt',
          line: 1,
          index: 1,
          text: 'Good End',
          command: 'choose',
          guarded: false,
          indexMayShift: false,
        },
      ],
      guarded: false,
      indexMayShift: false,
      traceCompatible: true,
    },
    {
      target: { kind: 'ending', scene: 'bad.txt', line: 2 },
      choices: [1, 2],
      steps: [
        {
          scene: 'start.txt',
          line: 1,
          index: 1,
          text: 'Go Left',
          command: 'choose',
          guarded: false,
          indexMayShift: false,
        },
        {
          scene: 'left.txt',
          line: 1,
          index: 2,
          text: 'Bad End',
          command: 'choose',
          guarded: false,
          indexMayShift: false,
        },
      ],
      guarded: false,
      indexMayShift: false,
      traceCompatible: true,
    },
  ]);
});

it('handles callScene + return containing choices without confusing return with dead_end', async () => {
  await writeScene(
    'start.txt',
    [
      'callScene:sub.txt;',
      'Alice:Back in start;',
      'end;',
    ].join('\n'),
  );
  await writeScene(
    'sub.txt',
    [
      'choose:Return Now:backLbl|End Early:end_sub.txt;',
      'label:backLbl;',
      'return;',
    ].join('\n'),
  );
  await writeScene('end_sub.txt', 'Alice:Sub ending;\nend;\n');

  const report = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(report.routesTruncated).toBe(false);
  expect(report.routes).toEqual([
    {
      target: { kind: 'ending', scene: 'start.txt', line: 3 },
      choices: [1],
      steps: [
        {
          scene: 'sub.txt',
          line: 1,
          index: 1,
          text: 'Return Now',
          command: 'choose',
          guarded: false,
          indexMayShift: false,
        },
      ],
      guarded: false,
      indexMayShift: false,
      traceCompatible: true,
    },
    {
      target: { kind: 'ending', scene: 'end_sub.txt', line: 2 },
      choices: [2],
      steps: [
        {
          scene: 'sub.txt',
          line: 1,
          index: 2,
          text: 'End Early',
          command: 'choose',
          guarded: false,
          indexMayShift: false,
        },
      ],
      guarded: false,
      indexMayShift: false,
      traceCompatible: true,
    },
  ]);
});

it('distinguishes (show)-> (indexMayShift=true) from [enable]-> (indexMayShift=false) and flags chooseLabel', async () => {
  await writeScene(
    'start.txt',
    [
      'setVar:flag=1;',
      'choose:(flag>0)->Hidden First:a.txt|[flag>0]->Disabled Second:b.txt|Third Plain:c.txt;',
    ].join('\n'),
  );
  await writeScene('a.txt', 'end;\n');
  await writeScene('b.txt', 'end;\n');
  await writeScene('c.txt', 'end;\n');

  const showReport = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(showReport.routes).toEqual([
    expect.objectContaining({
      target: { kind: 'ending', scene: 'a.txt', line: 1 },
      choices: [1],
      guarded: true,
      indexMayShift: false,
      traceCompatible: false,
    }),
    expect.objectContaining({
      target: { kind: 'ending', scene: 'b.txt', line: 1 },
      choices: [2],
      guarded: true,
      indexMayShift: true,
      traceCompatible: false,
    }),
    expect.objectContaining({
      target: { kind: 'ending', scene: 'c.txt', line: 1 },
      choices: [3],
      guarded: false,
      indexMayShift: true,
      traceCompatible: false,
    }),
  ]);

  // Only [enable]-> before plain option must NOT set indexMayShift!
  await writeScene(
    'start.txt',
    [
      'setVar:flag=1;',
      'choose:[flag>0]->Disabled First:a.txt|Second Plain:b.txt;',
    ].join('\n'),
  );
  const enableReport = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(enableReport.routes).toEqual([
    expect.objectContaining({
      target: { kind: 'ending', scene: 'a.txt', line: 1 },
      choices: [1],
      guarded: true,
      indexMayShift: false,
      traceCompatible: false,
    }),
    expect.objectContaining({
      target: { kind: 'ending', scene: 'b.txt', line: 1 },
      choices: [2],
      guarded: false,
      indexMayShift: false,
      traceCompatible: false,
    }),
  ]);

  // chooseLabel must set traceCompatible: false even when unguarded.
  await writeScene(
    'start.txt',
    [
      'chooseLabel:Pick Label:done;',
      'label:done;',
      'end;',
    ].join('\n'),
  );
  const labelReport = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(labelReport.routes).toEqual([
    {
      target: { kind: 'ending', scene: 'start.txt', line: 3 },
      choices: [1],
      steps: [
        {
          scene: 'start.txt',
          line: 1,
          index: 1,
          text: 'Pick Label',
          command: 'chooseLabel',
          guarded: false,
          indexMayShift: false,
        },
      ],
      guarded: false,
      indexMayShift: false,
      traceCompatible: false,
    },
  ]);
});

it('terminates cleanly on choice loops and enforces maxRoutes truncation', async () => {
  await writeScene(
    'start.txt',
    [
      'label:menu;',
      'choose:Loop Again:menu|Exit:done;',
      'label:done;',
      'end;',
    ].join('\n'),
  );

  const loopReport = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(loopReport.routesTruncated).toBe(false);
  expect(loopReport.routes).toHaveLength(1);
  expect(loopReport.routes![0].choices).toEqual([2]);
  expect(loopReport.routes![0].target).toEqual({
    kind: 'ending',
    scene: 'start.txt',
    line: 4,
  });

  // Create 35 endings (> maxRoutes = 32)
  const opts: string[] = [];
  for (let i = 1; i <= 35; i += 1) {
    const name = `end_${String(i).padStart(2, '0')}.txt`;
    opts.push(`Opt ${i}:${name}`);
    await writeScene(name, 'end;\n');
  }
  await writeScene('start.txt', `choose:${opts.join('|')};\n`);

  const truncated = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(truncated.routesTruncated).toBe(true);
  expect(truncated.routes).toHaveLength(BRANCH_ANALYZE_LIMITS.maxRoutes);
  expect(truncated.routes![0].choices).toEqual([1]);
  expect(truncated.routes![31].choices).toEqual([32]);
});

it('isolates large (>128 KiB) scenes: suppresses UNREACHABLE_SCENE globally while still reporting UNREACHABLE_LABEL in valid scenes', async () => {
  await writeScene(
    'start.txt',
    [
      'jumpLabel:live;',
      'label:dead;',
      'Alice:Unreachable label;',
      'end;',
      'label:live;',
      'Alice:Live;',
      'end;',
    ].join('\n'),
  );
  await writeScene('orphan.txt', 'Alice:Might be targeted by huge scene;\nend;\n');
  await writeScene('huge.txt', `Alice:${'x'.repeat(BRANCH_ANALYZE_LIMITS.sceneBytes + 1024)};\nend;\n`);

  const report = await analyzeBranchGraph(project);
  expect(report.complete).toBe(false);
  expect(report.scope.incompleteScenes).toBe(1);
  expect(report.findings.filter((f) => f.code === 'UNREACHABLE_SCENE')).toHaveLength(0);
  const unreachableLabels = report.findings.filter((f) => f.code === 'UNREACHABLE_LABEL');
  expect(unreachableLabels).toHaveLength(1);
  expect(unreachableLabels[0].scene).toBe('start.txt');
  expect(unreachableLabels[0].target).toBe('dead');
  expect(unreachableLabels[0].line).toBe(2);
  expect(report.limitations.some((l) => l.includes('1 incomplete scene(s)'))).toBe(true);
  expect(report.limitations.some((l) => l.includes('Variable flow (VAR_UNDEFINED / VAR_UNUSED)'))).toBe(true);
});

it('clears callStack on changeScene and scene-target choose inside a called scene', async () => {
  await writeScene('start.txt', 'callScene:sub.txt;\nend;\n');
  await writeScene('sub.txt', 'changeScene:other.txt;\n');
  await writeScene('other.txt', 'Alice:Stranded without end;\n');

  const changeReport = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(changeReport.routes).toEqual([
    expect.objectContaining({
      target: { kind: 'dead_end', scene: 'other.txt', line: 1 },
      choices: [],
      traceCompatible: true,
    }),
  ]);

  await writeScene('sub.txt', 'choose:Leave:other.txt|Return:back;\nlabel:back;\nreturn;\n');
  const chooseReport = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(chooseReport.routes).toEqual([
    expect.objectContaining({
      target: { kind: 'dead_end', scene: 'other.txt', line: 1 },
      choices: [1],
      traceCompatible: true,
    }),
    expect.objectContaining({
      target: { kind: 'ending', scene: 'start.txt', line: 2 },
      choices: [2],
      traceCompatible: true,
    }),
  ]);
});

it('marks traceCompatible=false for say -notend, getUserInput, callScene -writeReturnTo, implicit EOF return, duplicate labels, and empty-target choose options', async () => {
  // say -notend
  await writeScene('start.txt', 'Alice:Wait -notend;\nchoose:Go:a.txt;\n');
  await writeScene('a.txt', 'end;\n');
  const notendReport = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(notendReport.routes?.[0].traceCompatible).toBe(false);

  // getUserInput
  await writeScene('start.txt', 'getUserInput:playerName;\nchoose:Go:a.txt;\n');
  const inputReport = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(inputReport.routes?.[0].traceCompatible).toBe(false);

  // callScene -writeReturnTo=
  await writeScene('start.txt', 'callScene:sub.txt -writeReturnTo=res;\nchoose:Go:a.txt;\n');
  await writeScene('sub.txt', 'return;\n');
  const callArgReport = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(callArgReport.routes?.[0].traceCompatible).toBe(false);

  // implicit EOF return from callScene
  await writeScene('start.txt', 'callScene:sub.txt;\nchoose:Go:a.txt;\n');
  await writeScene('sub.txt', 'Alice:Falls off EOF without return;\n');
  const eofReturnReport = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(eofReturnReport.routes?.[0].traceCompatible).toBe(false);

  // duplicate label names in scene
  await writeScene('start.txt', 'choose:Go:a.txt;\nlabel:dup;\nAlice:One;\nlabel:dup;\nAlice:Two;\n');
  const dupLabelReport = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(dupLabelReport.routes?.[0].traceCompatible).toBe(false);

  // empty-target option before valid option
  await writeScene('start.txt', 'choose:EmptyLabel|Real:a.txt;\n');
  const emptyOptReport = await analyzeBranchGraph(project, { includeRoutes: true });
  expect(emptyOptReport.routes).toEqual([
    expect.objectContaining({
      target: { kind: 'ending', scene: 'a.txt', line: 1 },
      choices: [2],
      indexMayShift: true,
      traceCompatible: false,
    }),
  ]);
});

it('does not let an earlier unsafePath prune a clean traceCompatible route through a shared scene', async () => {
  // Choice 1 enters mid.txt via an unsafe scene at depth 1 while choice 2 enters mid.txt cleanly at depth 2.
  await writeScene('start.txt', 'choose:Unsafe:bad.txt|Clean:detour.txt;\n');
  await writeScene('bad.txt', 'if:flag>0;\nchangeScene:mid.txt;\n');
  await writeScene('detour.txt', 'choose:Continue:mid.txt;\n');
  await writeScene('mid.txt', 'end;\n');

  const report = await analyzeBranchGraph(project, { includeRoutes: true });
  const unsafeRoute = report.routes?.find((r) => r.choices.join(',') === '1');
  const cleanRoute = report.routes?.find((r) => r.choices.join(',') === '2,1');

  expect(unsafeRoute?.traceCompatible).toBe(false);
  expect(cleanRoute?.traceCompatible).toBe(true);
});
