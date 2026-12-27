import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MAX_PAGES, type DebugVar, type Expected, type JumpTarget } from './checks.js';

const finding = z.object({ code: z.string().max(80), ids: z.array(z.string().max(128)).max(2) });
const page = z.object({
  page: z.number().int().min(1).max(MAX_PAGES),
  text: z.string().max(4096),
  speaker: z.string().max(256),
  source: z.object({
    status: z.string(), evidence: z.string().optional(),
    candidates: z.array(z.object({ path: z.string(), line: z.number().int().positive() })).max(5),
  }),
  issues: z.array(z.string().max(80)).max(128),
  stage: z.object({ failures: z.array(finding).max(128) }),
});
const baseline = z.object({
  expectationId: z.string().length(64),
  pages: z.array(page).max(MAX_PAGES),
});
type Observed = z.infer<typeof page>;

export function expectationId(
  expected: Expected[],
  choices: number[] = [],
  jump?: JumpTarget,
  vars?: DebugVar[],
) {
  const payload = !choices.length && !jump && (!vars || vars.length === 0)
    ? expected
    : {
        expected,
        ...(choices.length ? { choices } : {}),
        ...(jump ? { jump } : {}),
        ...(vars?.length ? { vars } : {}),
      };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function priorPages(
  input: unknown,
  expected: Expected[],
  choices: number[] = [],
  jump?: JumpTarget,
  vars?: DebugVar[],
) {
  const report = baseline.parse(input);
  if (report.expectationId !== expectationId(expected, choices, jump, vars) || report.pages.length > expected.length ||
      report.pages.some((p, i) => p.page !== i + 1)) throw new Error('Unrelated playback report');
  return report.pages;
}

// Compare page assertions only. Network events and visual review prompts
// remain separate, and unvisited pages never count as fixed.
export function comparePages(before: Observed[], after: Observed[]) {
  const findings = (pages: Observed[]) => pages.flatMap(p => [
    ...p.stage.failures,
    ...p.issues.filter(code => !p.stage.failures.some(f => f.code === code)).map(code => ({ code, ids: [] })),
  ].map(({ code, ids }) => ({ page: p.page, code, ids })));
  const old = findings(before);
  const current = findings(after);
  const has = (items: typeof old, f: typeof old[number]) =>
    items.some(o => o.page === f.page && o.code === f.code && JSON.stringify(o.ids) === JSON.stringify(f.ids));
  const validEvidence = (e?: string) => e === 'linear-prefix' || e === 'traced-route' || e === 'direct-jump';
  const unverified = old.filter(f => {
    const page = after[f.page - 1];
    if (!page) return true;
    const prior = before[f.page - 1];
    const a = prior.source, b = page.source;
    if (a.status !== 'unique' || b.status !== 'unique' ||
        !validEvidence(a.evidence) || a.evidence !== b.evidence ||
        a.candidates.length !== 1 || b.candidates.length !== 1 ||
        a.candidates[0].path !== b.candidates[0].path || a.candidates[0].line !== b.candidates[0].line) return true;
    // A text/name fix may change that field. Other assertions need the same dialogue.
    if (f.code !== 'TEXT_MISMATCH' && prior.text !== page.text) return true;
    if (f.code !== 'SPEAKER_MISMATCH' && prior.speaker !== page.speaker) return true;
    if (f.code === 'BGM_MISMATCH' && page.issues.includes('BGM_UNVERIFIED')) return true;
    if (f.code === 'VOCAL_MISMATCH' && page.issues.includes('VOCAL_UNVERIFIED')) return true;
    if (!f.ids.length) return false;
    if (page.issues.includes('FIGURES_UNVERIFIED')) return true;
    // A missing or unrendered actor provides no evidence that their costume, kind, or position was fixed.
    return page.stage.failures.some(issue =>
      ((f.code !== 'VISIBILITY_MISMATCH' && issue.code === 'VISIBILITY_MISMATCH') ||
       (f.code !== 'LIVE2D_NOT_RENDERED' && issue.code === 'LIVE2D_NOT_RENDERED')) &&
      issue.ids.some(id => f.ids.includes(id)));
  });
  const comparable = old.filter(f => !has(unverified, f));
  return {
    resolved: comparable.filter(f => !has(current, f)),
    remaining: current.filter(f => has(comparable, f)),
    added: current.filter(f => !has(comparable, f)),
    unverified,
  };
}
