import { format, parseISO, subDays } from 'date-fns';

// ============================================
// DAILY PICKER — pure rules, no Firestore (unit tested directly)
//
// Eligibility (prompts.ts isPromptEligible) decides what a couple MAY be
// asked. This module decides what they SHOULD be asked next. Every rule is a
// preference that narrows the pool: when a rule would leave nothing, it is
// skipped, so a question always goes out.
// ============================================

/**
 * A new couple's first seven questions, in order. Light, answerable without
 * history, and never money, family or conflict: the first week builds the
 * habit. Ids refer to app/data/seed-prompts-v5.json and v6.json.
 */
export const STARTER_PROMPT_IDS: readonly string[] = [
  'V6-FUN-05', // what makes your partner laugh right now
  'V5-AFF-02', // hellos and goodbyes
  'V6-FUT-02', // daydreaming about what comes next
  'V6-APT-02', // noticing something good and saying it
  'V6-EVD-02', // a meal without distractions
  'V6-FUN-12', // inside jokes
  'V6-INT-04', // choosing the same room
];

/** A category stays off for this many days after it is served. */
export const CATEGORY_SPACING_DAYS = 3;

/** Categories that count toward the weekly lightness floor (deep ones do not). */
export const LIGHT_CATEGORIES: readonly string[] = [
  'fun_play',
  'appreciation_trust',
  'affection',
];

/**
 * Minimum light questions in any seven SERVED days. Counted in served days,
 * not calendar days: a weekends-only couple has two a week, and a calendar
 * window would force every one of them to be light.
 */
export const LIGHT_PER_WEEK = 2;

/** Once everything has been seen, draw from this oldest share of the pool. */
const STALEST_SHARE = 0.25;

export interface SelectablePrompt {
  id: string;
  type?: string | null;
  category?: string | null;
  emotional_depth?: string | null;
}

export interface ServedPrompt {
  promptId: string;
  category: string | null;
  /** yyyy-MM-dd, couple-local */
  date: string;
  track: 'daily' | 'follow_up' | 'explore';
  /** a deep question, or a repair/divergence follow-up */
  heavy: boolean;
  light: boolean;
  /** false when the question expired without either partner answering */
  seen: boolean;
}

export interface PickContext<T extends SelectablePrompt> {
  eligible: readonly T[];
  history: readonly ServedPrompt[];
  /** yyyy-MM-dd, couple-local */
  today: string;
  /** multiplier per category; missing means 1 */
  weights: Readonly<Record<string, number>>;
  random?: () => number;
}

const categoryOf = (p: SelectablePrompt): string => p.category || p.type || 'uncategorized';

const isDeep = (p: SelectablePrompt): boolean => p.emotional_depth === 'deep';

const isLight = (p: SelectablePrompt): boolean =>
  LIGHT_CATEGORIES.includes(categoryOf(p)) && !isDeep(p);

const daysBefore = (today: string, days: number): string =>
  format(subDays(parseISO(today), days), 'yyyy-MM-dd');

/** Apply a preference only when something survives it. */
function prefer<T>(pool: readonly T[], keep: (item: T) => boolean): readonly T[] {
  const kept = pool.filter(keep);
  return kept.length > 0 ? kept : pool;
}

function trackOf(source: unknown): ServedPrompt['track'] {
  return source === 'explore' || source === 'follow_up' ? source : 'daily';
}

/**
 * Turns a couple's assignment docs into picker history. Depth lives on the
 * prompt, not the assignment, so it is looked up in the active bank; a retired
 * prompt simply reads as not deep.
 */
export function buildServedHistory(
  assignments: ReadonlyArray<Record<string, unknown>>,
  promptsById: ReadonlyMap<string, SelectablePrompt>,
  today: string
): ServedPrompt[] {
  return assignments.flatMap((a): ServedPrompt[] => {
    const { prompt_id: promptId, assigned_date: date, status } = a;
    if (typeof promptId !== 'string' || typeof date !== 'string') return [];
    if (status === 'scheduled' || date > today) return [];

    const prompt = promptsById.get(promptId);
    const branch = (a.follow_up as { branch?: string } | null | undefined)?.branch;
    return [
      {
        promptId,
        category: (a.category as string | null) || (prompt ? categoryOf(prompt) : null),
        date,
        track: trackOf(a.source),
        heavy: (prompt ? isDeep(prompt) : false) || branch === 'repair' || branch === 'divergence',
        light: prompt ? isLight(prompt) : false,
        seen: !(status === 'expired' && !a.response_count),
      },
    ];
  });
}

/** Next starter for a couple still inside their first seven answered days. */
function nextStarter<T extends SelectablePrompt>(
  eligible: readonly T[],
  history: readonly ServedPrompt[],
  seenIds: ReadonlySet<string>
): T | null {
  const dailySeen = history.filter((h) => h.track === 'daily' && h.seen).length;
  if (dailySeen >= STARTER_PROMPT_IDS.length) return null;
  const byId = new Map(eligible.map((p) => [p.id, p]));
  const nextId = STARTER_PROMPT_IDS.find((id) => byId.has(id) && !seenIds.has(id));
  return nextId ? byId.get(nextId)! : null;
}

/** Unseen questions, or the longest-ago quarter once there are none left. */
function freshest<T extends SelectablePrompt>(
  pool: readonly T[],
  history: readonly ServedPrompt[],
  seenIds: ReadonlySet<string>
): readonly T[] {
  const unseen = pool.filter((p) => !seenIds.has(p.id));
  if (unseen.length > 0) return unseen;

  const lastSeen = new Map<string, string>();
  for (const h of history) {
    if (h.date > (lastSeen.get(h.promptId) || '')) lastSeen.set(h.promptId, h.date);
  }
  const oldestFirst = [...pool].sort((a, b) =>
    (lastSeen.get(a.id) || '').localeCompare(lastSeen.get(b.id) || '')
  );
  return oldestFirst.slice(0, Math.max(1, Math.ceil(pool.length * STALEST_SHARE)));
}

/**
 * Weighted draw. A prompt's weight is its category's weight split across that
 * category's candidates, so a category with 45 questions gets no more airtime
 * than one with 30.
 */
function drawByCategory<T extends SelectablePrompt>(
  pool: readonly T[],
  weights: Readonly<Record<string, number>>,
  random: () => number
): T {
  const sizes = new Map<string, number>();
  for (const p of pool) sizes.set(categoryOf(p), (sizes.get(categoryOf(p)) || 0) + 1);

  const weightOf = (p: T): number => (weights[categoryOf(p)] ?? 1) / sizes.get(categoryOf(p))!;
  let remaining = random() * pool.reduce((sum, p) => sum + weightOf(p), 0);
  for (const p of pool) {
    remaining -= weightOf(p);
    if (remaining <= 0) return p;
  }
  return pool[pool.length - 1];
}

/**
 * True when all but one light category is resting. A DEEP question must not
 * take that last one: it would not count as light, and rules 2 and 3 could
 * then collide with every light category off the table.
 */
const lastLightCategoryFree = (recent: ReadonlySet<string | null>): boolean =>
  LIGHT_CATEGORIES.filter((c) => recent.has(c)).length >= LIGHT_CATEGORIES.length - 1;

/**
 * Picks today's question. Rules in priority order:
 *  0. a new couple gets the starter sequence
 *  1. never deep right after a deep or repair/divergence day
 *  2. at least LIGHT_PER_WEEK light questions in any seven served days
 *  3. no category repeated within CATEGORY_SPACING_DAYS
 *  4. unseen before seen, then longest ago
 * and a category-weighted random draw among whatever is left.
 *
 * Lightness outranks freshness on purpose: when the unseen light questions
 * run out, a months-old one is better than weeks of only heavy new ones.
 */
export function pickDailyPrompt<T extends SelectablePrompt>(ctx: PickContext<T>): T | null {
  const { eligible, history, today, weights, random = Math.random } = ctx;
  if (eligible.length === 0) return null;

  const seenIds = new Set(history.filter((h) => h.seen).map((h) => h.promptId));
  const starter = nextStarter(eligible, history, seenIds);
  if (starter) return starter;

  // Partner-sent explore questions are a parallel track: they count as seen,
  // but they do not shape the rhythm of the daily one.
  const rhythm = history.filter((h) => h.track !== 'explore' && h.date < today);
  const lastDate = rhythm.reduce((max, h) => (h.date > max ? h.date : max), '');
  const lastDayHeavy = rhythm.some((h) => h.date === lastDate && h.heavy);

  const lastSixDays = new Set([...new Set(rhythm.map((h) => h.date))].sort().slice(-6));
  const recentLight = rhythm.filter((h) => h.light && lastSixDays.has(h.date)).length;

  const spacingStart = daysBefore(today, CATEGORY_SPACING_DAYS);
  const recentCategories = new Set(
    rhythm.filter((h) => h.date >= spacingStart).map((h) => h.category)
  );

  let pool: readonly T[] = eligible;
  if (lastDayHeavy) pool = prefer(pool, (p) => !isDeep(p));
  if (recentLight < LIGHT_PER_WEEK) pool = prefer(pool, isLight);
  if (lastLightCategoryFree(recentCategories)) {
    pool = prefer(pool, (p) => isLight(p) || !LIGHT_CATEGORIES.includes(categoryOf(p)));
  }
  pool = prefer(pool, (p) => !recentCategories.has(categoryOf(p)));
  return drawByCategory(freshest(pool, history, seenIds), weights, random);
}
