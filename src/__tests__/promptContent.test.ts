/**
 * Content QA: every seed prompt and follow-up template must render cleanly
 * through personalizeText — with real names AND with the fallbacks — leaving
 * no stray braces (malformed tokens) and no double spaces.
 *
 * The seed JSON in app/data is the canonical prompt library; the same text
 * is what seedPrompts.ts / retokenizePrompts.ts put in Firestore.
 */
import { personalizeText, hasPersonalizationTokens } from '@/utils/personalize';

/* eslint-disable @typescript-eslint/no-var-requires */
const seedV4 = require('../../data/seed-prompts-v4.json') as {
  prompts: Array<{ id: string; text: string; hint: string | null }>;
};
const seedV5 = require('../../data/seed-prompts-v5.json') as {
  prompts: Array<{
    id: string;
    text: string;
    hint: string | null;
    scale_config?: { min_label?: string; max_label?: string };
  }>;
};
const seedV6 = require('../../data/seed-prompts-v6.json') as {
  prompts: Array<{
    id: string;
    text: string;
    hint: string | null;
    scale_config?: { min_label?: string; max_label?: string };
  }>;
};
const followUpTemplates = require('../../data/follow-up-templates-v1.json') as Array<{
  id: string;
  text: string;
  closing_text?: string | null;
}>;
/* eslint-enable @typescript-eslint/no-var-requires */

interface TextField {
  id: string;
  field: string;
  value: string;
}

function collectFields(): TextField[] {
  const fields: TextField[] = [];
  for (const prompt of [...seedV4.prompts, ...seedV5.prompts, ...seedV6.prompts]) {
    fields.push({ id: prompt.id, field: 'text', value: prompt.text });
    if (typeof prompt.hint === 'string' && prompt.hint.length > 0) {
      fields.push({ id: prompt.id, field: 'hint', value: prompt.hint });
    }
  }
  for (const template of followUpTemplates) {
    fields.push({ id: template.id, field: 'text', value: template.text });
    if (typeof template.closing_text === 'string' && template.closing_text.length > 0) {
      fields.push({ id: template.id, field: 'closing_text', value: template.closing_text });
    }
  }
  return fields;
}

const NAME_SETS = [
  { label: 'real names', names: { partnerName: 'Sarah', selfName: 'Adam' } },
  { label: 'fallbacks', names: { partnerName: null, selfName: null } },
] as const;

describe('seed content personalization QA', () => {
  const fields = collectFields();

  it('covers the full library (~422 prompts, ~132 templates)', () => {
    expect(seedV4.prompts.length + seedV5.prompts.length).toBeGreaterThanOrEqual(400);
    expect(followUpTemplates.length).toBeGreaterThanOrEqual(130);
  });

  it.each(NAME_SETS)('every text field renders cleanly with $label', ({ names }) => {
    const problems: string[] = [];
    for (const { id, field, value } of fields) {
      const rendered = personalizeText(value, names);
      if (hasPersonalizationTokens(rendered)) {
        problems.push(`${id}.${field}: unreplaced token -> ${rendered}`);
      }
      if (/[{}]/.test(rendered)) {
        problems.push(`${id}.${field}: stray brace (malformed token?) -> ${rendered}`);
      }
      if (/ {2}/.test(rendered)) {
        problems.push(`${id}.${field}: double space -> ${rendered}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('never leaves a lowercase fallback opening a sentence', () => {
    const problems: string[] = [];
    for (const { id, field, value } of fields) {
      const rendered = personalizeText(value, { partnerName: null, selfName: null });
      if (/(^|[.!?]\s+)(your partner|you)\b/.test(rendered)) {
        problems.push(`${id}.${field}: uncapitalized fallback -> ${rendered}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('the library actually carries personalization tokens (guards de-tokenizing)', () => {
    const tokenizedPrompts = [...seedV4.prompts, ...seedV5.prompts].filter(
      (p) => hasPersonalizationTokens(p.text) || hasPersonalizationTokens(p.hint ?? '')
    );
    const tokenizedTemplates = followUpTemplates.filter(
      (t) => hasPersonalizationTokens(t.text) || hasPersonalizationTokens(t.closing_text ?? '')
    );
    expect(tokenizedPrompts.length).toBeGreaterThanOrEqual(1);
    expect(tokenizedTemplates.length).toBeGreaterThanOrEqual(38);
  });

  it('no raw "your partner" phrasing survives in tokenized collections', () => {
    // The retokenize pass converted every explicit partner phrase; a new
    // prompt written with the literal phrase should use {partner} instead.
    // ("your partnership" and similar words are fine — word boundary.)
    const offenders: string[] = [];
    for (const { id, field, value } of fields) {
      if (/\byour partner\b/i.test(value)) {
        offenders.push(`${id}.${field}: ${value}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Scoring direction. The slider runs Struggling → Thriving and the follow-up
// engine treats a high score as good news (both ≥9 → a celebratory deepener),
// so "How much resentment is building…" would congratulate a couple on it.
// ---------------------------------------------------------------------------

describe('scored prompts read high = good', () => {
  const scored = [...seedV5.prompts, ...seedV6.prompts];

  const BACKWARDS: RegExp[] = [
    /^how (worried|afraid|trapped|anxious|lonely|resentful|tired|exhausted|stressed)\b/i,
    /^how (much|often)\b.*\b(resentment is|worry|miss the|given up|edit yourself|exhaustion)\b/i,
    /^how (much|often)\b.*\broommates instead\b/i,
    /\bcrowds? out\b/i,
    /\bhow long does the feeling last\b/i,
  ];

  // Two questions in one, or a question with no better/worse end.
  const UNSCORABLE: RegExp[] = [
    /\band how much\b/i,
    /\bharder or easier\b/i,
    /\bchanged over time\b/i,
    /\bremind you of\b/i,
    /\btogether versus consume\b/i,
  ];

  const offenders = (patterns: RegExp[]): string[] =>
    scored.filter((p) => patterns.some((re) => re.test(p.text))).map((p) => `${p.id}: ${p.text}`);

  it('no question where a high score means something is wrong', () => {
    expect(offenders(BACKWARDS)).toEqual([]);
  });

  it('no question that cannot be answered on a 1-10 scale', () => {
    expect(offenders(UNSCORABLE)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Starter scale labels. The first-week questions keep the 1-10 scale; only
// the end labels change so the slider matches the question being asked.
// ---------------------------------------------------------------------------

describe('starter prompt scale labels', () => {
  const STARTER_LABELS: Record<string, { min: string; max: string }> = {
    'V6-FUN-05': { min: 'Not well', max: 'Very well' },
    'V5-AFF-02': { min: 'Not warm', max: 'Very warm' },
    'V6-FUT-02': { min: 'Rarely', max: 'Almost always' },
    'V6-APT-02': { min: 'Rarely', max: 'Almost always' },
    'V6-EVD-02': { min: 'Rarely', max: 'Almost always' },
    'V6-FUN-12': { min: 'Not much', max: 'A lot' },
    'V6-INT-04': { min: 'Rarely', max: 'Almost always' },
  };

  const byId = new Map(
    [...seedV5.prompts, ...seedV6.prompts].map((prompt) => [prompt.id, prompt])
  );

  it.each(Object.entries(STARTER_LABELS))(
    '%s uses the starter end labels',
    (id, labels) => {
      const prompt = byId.get(id);
      expect(prompt).toBeDefined();
      expect(prompt?.scale_config?.min_label).toBe(labels.min);
      expect(prompt?.scale_config?.max_label).toBe(labels.max);
    }
  );
});
