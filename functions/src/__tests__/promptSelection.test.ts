/**
 * Daily picker rules (promptSelection.ts), exercised against the REAL scored
 * bank in app/data so a content change that breaks a rule fails here.
 */

import * as fs from 'fs';
import * as path from 'path';
import { addDays, format, parseISO } from 'date-fns';
import {
  CATEGORY_SPACING_DAYS,
  LIGHT_CATEGORIES,
  LIGHT_PER_WEEK,
  STARTER_PROMPT_IDS,
  SelectablePrompt,
  ServedPrompt,
  buildServedHistory,
  pickDailyPrompt,
} from '../promptSelection';
import { isPromptEligible } from '../prompts';
import { PULSE_WEIGHTS, TONE_WEIGHTS } from '../shared';

type SeedPrompt = SelectablePrompt & {
  text: string;
  week_restriction: number | null;
  max_per_week: number | null;
  status: string;
  response_format: string;
};

const DATA_DIR = path.join(__dirname, '../../../data');
const BANK: SeedPrompt[] = ['seed-prompts-v5.json', 'seed-prompts-v6.json'].flatMap(
  (file) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf-8')).prompts
);
const V1_CATEGORIES = new Set(BANK.map((p) => p.category as string));

const TODAY = '2026-12-10';
const daysBefore = (n: number): string => format(addDays(parseISO(TODAY), -n), 'yyyy-MM-dd');

/** Deterministic PRNG so the simulations never flake. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const prompt = (id: string, category: string, depth = 'medium'): SelectablePrompt => ({
  id,
  category,
  type: category,
  emotional_depth: depth,
});

const served = (overrides: Partial<ServedPrompt> = {}): ServedPrompt => ({
  promptId: 'old',
  category: 'family',
  date: daysBefore(20),
  track: 'daily',
  heavy: false,
  light: false,
  seen: true,
  ...overrides,
});

/** Past the starter sequence, with the lightness quota already met. */
const SETTLED: ServedPrompt[] = Array.from({ length: 7 }, (_, i) =>
  served({ promptId: `settled-${i}`, date: daysBefore(40 + i) })
);
const QUOTA_MET: ServedPrompt[] = [
  ...SETTLED,
  served({ promptId: 'l1', category: 'fun_play', date: daysBefore(5), light: true }),
  served({ promptId: 'l2', category: 'appreciation_trust', date: daysBefore(4), light: true }),
];

const pickMany = (pool: SelectablePrompt[], history: ServedPrompt[], weights = {}, n = 300) => {
  const random = seededRandom(7);
  return Array.from(
    { length: n },
    () => pickDailyPrompt({ eligible: pool, history, today: TODAY, weights, random })!.id
  );
};

describe('pickDailyPrompt — individual rules', () => {
  it('returns null for an empty pool', () => {
    expect(pickDailyPrompt({ eligible: [], history: [], today: TODAY, weights: {} })).toBeNull();
  });

  it('serves unseen questions before any the couple has already had', () => {
    const history = [...QUOTA_MET, served({ promptId: 'seen', date: daysBefore(90) })];
    const picks = pickMany([prompt('seen', 'money'), prompt('new', 'friends')], history);
    expect(new Set(picks)).toEqual(new Set(['new']));
  });

  it('once everything is seen, prefers the ones seen longest ago', () => {
    const pool = ['a', 'b', 'c', 'd'].map((id) => prompt(id, 'money'));
    const history = [
      ...QUOTA_MET,
      ...pool.map((p, i) => served({ promptId: p.id, date: daysBefore(200 - i * 40) })),
    ];
    expect(new Set(pickMany(pool, history))).toEqual(new Set(['a']));
  });

  it('never follows a deep day with another deep question', () => {
    const history = [...QUOTA_MET, served({ promptId: 'd', date: daysBefore(1), heavy: true })];
    const picks = pickMany([prompt('deep', 'money', 'deep'), prompt('mid', 'friends')], history);
    expect(new Set(picks)).toEqual(new Set(['mid']));
  });

  it('looks at the last day served, not just yesterday (weekend-only couples)', () => {
    const history = [...QUOTA_MET, served({ promptId: 'd', date: daysBefore(3), heavy: true })];
    const picks = pickMany([prompt('deep', 'money', 'deep'), prompt('mid', 'friends')], history);
    expect(new Set(picks)).toEqual(new Set(['mid']));
  });

  it('ignores explore questions when deciding whether the last day was deep', () => {
    const history = [
      ...QUOTA_MET,
      served({ promptId: 'e', date: daysBefore(1), heavy: true, track: 'explore' }),
    ];
    const picks = pickMany([prompt('deep', 'money', 'deep'), prompt('mid', 'friends')], history);
    expect(new Set(picks)).toEqual(new Set(['deep', 'mid']));
  });

  it(`keeps a category off for ${CATEGORY_SPACING_DAYS} days, then lets it back`, () => {
    const pool = [prompt('m', 'money'), prompt('f', 'friends')];
    const withMoneyAt = (n: number) => [
      ...QUOTA_MET,
      served({ promptId: 'x', category: 'money', date: daysBefore(n) }),
    ];
    expect(new Set(pickMany(pool, withMoneyAt(CATEGORY_SPACING_DAYS)))).toEqual(new Set(['f']));
    expect(new Set(pickMany(pool, withMoneyAt(CATEGORY_SPACING_DAYS + 1)))).toEqual(
      new Set(['m', 'f'])
    );
  });

  it('forces a light question when the week is running short', () => {
    const history = [
      ...SETTLED,
      served({ promptId: 'l1', category: 'fun_play', date: daysBefore(6), light: true }),
    ];
    const pool = [
      prompt('fun', 'fun_play'),
      prompt('thanks', 'appreciation_trust'),
      prompt('deepfun', 'fun_play', 'deep'),
      prompt('money', 'money'),
    ];
    expect(new Set(pickMany(pool, history))).toEqual(new Set(['fun', 'thanks']));
  });

  it('a deep question never takes the last free light category', () => {
    const history = [
      ...QUOTA_MET,
      served({ promptId: 'a', category: 'fun_play', date: daysBefore(2), light: true }),
      served({ promptId: 'b', category: 'affection', date: daysBefore(1), light: true }),
    ];
    const pool = [prompt('deep', 'appreciation_trust', 'deep'), prompt('mid', 'friends')];
    expect(new Set(pickMany(pool, history))).toEqual(new Set(['mid']));
  });

  it('rules bend rather than serve nothing', () => {
    const history = [
      ...QUOTA_MET,
      served({ promptId: 'd', category: 'money', date: daysBefore(1), heavy: true }),
    ];
    expect(new Set(pickMany([prompt('only', 'money', 'deep')], history, {}, 5))).toEqual(
      new Set(['only'])
    );
  });

  it('a big category gets no more airtime than a small one', () => {
    const pool = [
      ...Array.from({ length: 9 }, (_, i) => prompt(`m${i}`, 'money')),
      prompt('f', 'friends'),
    ];
    const share = pickMany(pool, QUOTA_MET, {}, 4000).filter((id) => id === 'f').length / 4000;
    expect(share).toBeGreaterThan(0.45);
    expect(share).toBeLessThan(0.55);
  });

  it('category weights tilt the draw', () => {
    const pool = [prompt('m', 'money'), prompt('f', 'friends')];
    const share =
      pickMany(pool, QUOTA_MET, { friends: 3 }, 4000).filter((id) => id === 'f').length / 4000;
    expect(share).toBeGreaterThan(0.7);
    expect(share).toBeLessThan(0.8);
  });
});

describe('starter sequence', () => {
  const byId = new Map(BANK.map((p) => [p.id, p]));

  it('is seven live, unrestricted, non-deep questions that keep three days of variety', () => {
    expect(STARTER_PROMPT_IDS).toHaveLength(7);
    expect(new Set(STARTER_PROMPT_IDS).size).toBe(7);
    const starters = STARTER_PROMPT_IDS.map((id) => byId.get(id)!);
    starters.forEach((p, i) => {
      expect(p).toBeDefined();
      expect(p.status).toBe('active');
      expect(p.week_restriction).toBeNull();
      expect(p.emotional_depth).not.toBe('deep');
      expect(['money', 'conflict_repair', 'family']).not.toContain(p.category);
      const recent = starters.slice(Math.max(0, i - CATEGORY_SPACING_DAYS), i);
      expect(recent.map((r) => r.category)).not.toContain(p.category);
    });
  });

  it('skips a starter that is retired or already seen', () => {
    const pool = BANK.filter((p) => p.id !== STARTER_PROMPT_IDS[0]);
    const history = [
      served({ promptId: STARTER_PROMPT_IDS[1], track: 'explore', date: daysBefore(1) }),
    ];
    const pick = pickDailyPrompt({ eligible: pool, history, today: TODAY, weights: {} });
    expect(pick!.id).toBe(STARTER_PROMPT_IDS[2]);
  });
});

describe('buildServedHistory', () => {
  const lookup = new Map([['P1', prompt('P1', 'fun_play')], ['P2', prompt('P2', 'money', 'deep')]]);
  const build = (docs: Record<string, unknown>[]) => buildServedHistory(docs, lookup, TODAY);

  it('derives category, depth and lightness from the bank', () => {
    const [a, b] = build([
      { prompt_id: 'P1', source: 'daily', assigned_date: daysBefore(2), status: 'completed' },
      { prompt_id: 'P2', source: 'daily', assigned_date: daysBefore(1), status: 'completed' },
    ]);
    expect(a).toMatchObject({ category: 'fun_play', light: true, heavy: false, seen: true });
    expect(b).toMatchObject({ category: 'money', light: false, heavy: true });
  });

  it('treats repair and divergence follow-ups as heavy, deepeners as not', () => {
    const heavy = ['repair', 'divergence', 'deepener'].map(
      (branch) =>
        build([
          {
            prompt_id: 'fu',
            source: 'follow_up',
            category: 'money',
            follow_up: { branch },
            assigned_date: daysBefore(1),
            status: 'completed',
          },
        ])[0].heavy
    );
    expect(heavy).toEqual([true, true, false]);
  });

  it('a question that expired with nobody answering is not burned', () => {
    const [ignored, halfAnswered] = build([
      { prompt_id: 'P1', source: 'daily', assigned_date: daysBefore(40), status: 'expired', response_count: 0 },
      { prompt_id: 'P2', source: 'daily', assigned_date: daysBefore(40), status: 'expired', response_count: 1 },
    ]);
    expect(ignored.seen).toBe(false);
    expect(halfAnswered.seen).toBe(true);
  });

  it('drops follow-ups that are scheduled or dated in the future, and malformed docs', () => {
    expect(
      build([
        { prompt_id: 'fu', source: 'follow_up', assigned_date: TODAY, status: 'scheduled' },
        { prompt_id: 'P1', source: 'daily', assigned_date: '2027-01-01', status: 'delivered' },
        { prompt_id: 'P1', source: 'daily' },
        { source: 'daily', assigned_date: TODAY },
      ])
    ).toEqual([]);
  });
});

describe('weights name categories the live bank actually uses', () => {
  it.each([
    ['tone distant', TONE_WEIGHTS.distant],
    ['tone struggling', TONE_WEIGHTS.struggling],
    ['pulse thriving', PULSE_WEIGHTS.thriving],
    ['pulse steady', PULSE_WEIGHTS.steady],
    ['pulse cooling', PULSE_WEIGHTS.cooling],
    ['pulse needs_attention', PULSE_WEIGHTS.needs_attention],
  ])('%s moves at least one live category', (_label, weights) => {
    const live = Object.entries(weights).filter(([k, w]) => V1_CATEGORIES.has(k) && w !== 1);
    expect(live.length).toBeGreaterThan(0);
  });
});

describe('simulated couples on the real bank', () => {
  interface SimOptions {
    /** 0=Sunday … 6=Saturday; which days a question goes out */
    servesOn?: (dayOfWeek: number) => boolean;
    weights?: Record<string, number>;
  }

  function simulate(days: number, seed: number, options: SimOptions = {}): SeedPrompt[] {
    const { servesOn = () => true, weights = {} } = options;
    const random = seededRandom(seed);
    const start = parseISO('2026-01-05'); // a Monday
    const lookup = new Map(BANK.map((p) => [p.id, p]));
    const docs: Array<Record<string, unknown>> = [];
    const out: SeedPrompt[] = [];
    for (let d = 0; d < days; d++) {
      if (!servesOn((d + 1) % 7)) continue;
      const today = format(addDays(start, d), 'yyyy-MM-dd');
      const monthAgo = format(addDays(start, d - 30), 'yyyy-MM-dd');
      const weekStart = format(addDays(start, d - (d % 7)), 'yyyy-MM-dd');
      const weeklyTypeCounts: Record<string, number> = {};
      for (const doc of docs.filter((x) => (x.assigned_date as string) >= weekStart)) {
        const type = lookup.get(doc.prompt_id as string)!.type as string;
        weeklyTypeCounts[type] = (weeklyTypeCounts[type] || 0) + 1;
      }
      const ctx = {
        recentPromptIds: docs
          .filter((x) => (x.assigned_date as string) >= monthAgo)
          .map((x) => x.prompt_id as string),
        weekNumber: Math.floor(d / 7) + 1,
        currentDayOfWeek: (d + 1) % 7,
        weeklyTypeCounts,
        depthProgress: {},
      };
      const pick = pickDailyPrompt({
        eligible: BANK.filter((p) => isPromptEligible(p.id, p, ctx)),
        history: buildServedHistory(docs, lookup, today),
        today,
        weights,
        random,
      })!;
      docs.push({ prompt_id: pick.id, source: 'daily', assigned_date: today, status: 'completed' });
      out.push(pick);
    }
    return out;
  }

  const RUNS = Array.from({ length: 40 }, (_, i) => simulate(120, i + 1));
  const isLight = (p: SeedPrompt) =>
    LIGHT_CATEGORIES.includes(p.category as string) && p.emotional_depth !== 'deep';

  it('opens every couple with the starter sequence', () => {
    for (const run of RUNS) expect(run.slice(0, 7).map((p) => p.id)).toEqual(STARTER_PROMPT_IDS);
  });

  it('never repeats a question in the first 120 days', () => {
    for (const run of RUNS) expect(new Set(run.map((p) => p.id)).size).toBe(run.length);
  });

  it('never serves two deep questions in a row', () => {
    for (const run of RUNS) {
      run.slice(1).forEach((p, i) => {
        expect([p.emotional_depth, run[i].emotional_depth]).not.toEqual(['deep', 'deep']);
      });
    }
  });

  it('never repeats a category within three days', () => {
    for (const run of RUNS) {
      run.forEach((p, i) => {
        const recent = run.slice(Math.max(0, i - CATEGORY_SPACING_DAYS), i).map((r) => r.category);
        expect(recent).not.toContain(p.category);
      });
    }
  });

  it('puts at least two light questions in every rolling week', () => {
    for (const run of RUNS) {
      for (let i = 0; i + 7 <= run.length; i++) {
        expect(run.slice(i, i + 7).filter(isLight).length).toBeGreaterThanOrEqual(LIGHT_PER_WEEK);
      }
    }
  });

  it('weekends-only couples still get the full range, not just light questions', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const run = simulate(365, seed, { servesOn: (day) => day === 0 || day === 6 }).slice(7);
      const lightShare = run.filter(isLight).length / run.length;
      expect(lightShare).toBeGreaterThanOrEqual(0.25);
      expect(lightShare).toBeLessThan(0.55);
      expect(new Set(run.map((p) => p.category)).size).toBeGreaterThanOrEqual(10);
      expect(run.some((p) => p.emotional_depth === 'deep')).toBe(true);
    }
  });

  it.each(Object.entries({ ...TONE_WEIGHTS, ...PULSE_WEIGHTS }))(
    'the rhythm rules hold under %s weights',
    (_name, weights) => {
      const run = simulate(120, 3, { weights });
      run.forEach((p, i) => {
        const recent = run.slice(Math.max(0, i - CATEGORY_SPACING_DAYS), i).map((q) => q.category);
        expect(recent).not.toContain(p.category);
        if (i > 0) {
          expect([p.emotional_depth, run[i - 1].emotional_depth]).not.toEqual(['deep', 'deep']);
        }
      });
    }
  );
});
