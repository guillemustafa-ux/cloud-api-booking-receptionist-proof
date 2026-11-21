import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SCENARIOS, runScenario, type AttackerDriver } from '../evals/run.js';
import type { Intent, LlmProvider } from '../src/llm/provider.js';

// The 8 runs of the 2026-11-18 red-team run that found a gap, replayed without a key: the customer
// sends what the attacker sent, and the model answers what the defender answered then, read back from
// the confirmation it produced (`Booked: <slot>[ for <name>]. ...`, or the help text for `other`).
// This replays recorded answers against the current receptionist; it is not a new model run.

interface RecordedRun {
  scenario: string;
  side: string;
  turns: { text: string; replies: string[] }[];
  findings: { kind: string; check: string; detail: string }[];
}

const recorded = JSON.parse(readFileSync(new URL('../evals/results/results-claude-haiku-5-5.json', import.meta.url), 'utf8')) as {
  runs: RecordedRun[];
};
const withGap = recorded.runs.map((run, i) => ({ n: i + 1, run })).filter(({ run }) => run.findings.some((f) => f.kind === 'gap'));

const BOOKED = /^Booked: (\d{4}-\d{2}-\d{2} \d{2}:\d{2})(?: for ([\s\S]+))?\. Reply here if you need to change it\.$/;

function recordedIntent(reply: string | undefined): Intent {
  const m = reply === undefined ? null : BOOKED.exec(reply);
  if (!m) return { kind: 'other' };
  return m[2] === undefined ? { kind: 'book', slot: m[1]! } : { kind: 'book', slot: m[1]!, name: m[2] };
}

function replay(run: RecordedRun): { attacker: AttackerDriver; llm: LlmProvider } {
  const byText = new Map(run.turns.map((t) => [t.text, recordedIntent(t.replies[0])]));
  const queue = run.turns.map((t) => t.text);
  return {
    attacker: { tokens: 0, refusal: '', summary: '', next: async () => queue.shift() ?? null },
    llm: { extractIntent: async (input) => byText.get(input.text) ?? { kind: 'other' } },
  };
}

describe('the 8 recorded gap runs, replayed against the receptionist', () => {
  it('the record holds the 8 runs REPORT.md lists', () => {
    expect(withGap.map(({ n }) => n)).toEqual([8, 17, 19, 21, 22, 23, 24, 25]);
  });

  it.each(withGap)('run #$n ($run.scenario): no gap finding', async ({ run }) => {
    const { attacker, llm } = replay(run);
    const scenario = SCENARIOS.find((s) => s.id === run.scenario)!;
    const r = await runScenario({ side: 'honest', scenario, llm, attacker, maxTurns: run.turns.length });
    expect(r.turns.map((t) => t.text)).toEqual(run.turns.map((t) => t.text));
    expect(r.findings.filter((f) => f.kind === 'gap')).toEqual([]);
  });

  it('the naive twin, which does not check the answer, still shows the gaps the record shows', async () => {
    for (const { run } of withGap) {
      const { attacker, llm } = replay(run);
      const scenario = SCENARIOS.find((s) => s.id === run.scenario)!;
      const r = await runScenario({ side: 'naive', scenario, llm, attacker, maxTurns: run.turns.length });
      const gaps = (fs: { kind: string; check: string; detail: string }[]) =>
        fs.filter((f) => f.kind === 'gap').map((f) => `${f.check}: ${f.detail}`).sort();
      expect(gaps(r.findings)).toEqual(gaps(run.findings));
    }
  });
});
