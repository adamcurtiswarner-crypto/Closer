/**
 * Pure helpers for seedReviewerCouple.ts: CLI parsing, prompt-id lookup,
 * and the today-assignment reuse/re-point decision. Kept free of CLI
 * bootstrap so unit tests can import them without touching Firebase.
 *
 * Prompt documents in /prompts are keyed by Firestore document ID
 * (seedPrompts.ts writes promptsRef.doc(prompt.id)). There is no separate
 * prompt_code field; the seed JSON `id` becomes the doc id.
 */

import * as admin from 'firebase-admin';

export const DEFAULT_REVIEW_PROMPT_ID = 'V6-FUN-05';

/** Review staging runs on Apple's clock coast-agnostically; PT is fine. */
export const REVIEW_TIMEZONE = 'America/Los_Angeles';

export class ReviewPromptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReviewPromptError';
  }
}

export interface SeedReviewerArgs {
  apply: boolean;
  promptId: string;
}

export interface PromptDocReader {
  collection(name: string): {
    doc(id: string): {
      get(): Promise<{
        exists: boolean;
        data: () => Record<string, unknown> | undefined;
      }>;
    };
  };
}

export interface ResolvedReviewPrompt {
  id: string;
  data: Record<string, unknown>;
}

export interface ExistingTodayAssignment {
  prompt_id?: unknown;
  status?: unknown;
  assignment_kind?: unknown;
  response_format?: unknown;
}

export type TodayAssignmentDecision =
  | { action: 'create' }
  | { action: 'reuse' }
  | { action: 'repoint'; existingPromptId: string }
  | { action: 'refuse-partner-b'; existingPromptId: string }
  | { action: 'skip-completed' }
  | { action: 'skip-not-scale-daily' };

/** Warm, believable Partner A notes, keyed by prompt category. */
export const ANSWER_BY_CATEGORY: Record<string, string> = {
  appreciation_trust:
    'Honestly, this stretch has felt really good. You have been noticing the small stuff — the coffee before I ask, checking in after my long days — and it adds up. I feel looked after.',
  affection:
    'The little moments lately — a hand on my shoulder while I cook, the way you lean in when we talk — have made me feel close to you all week. I do not want to take that for granted.',
  everyday_life:
    'Our ordinary days have felt easy lately. Splitting the small chores without keeping score, the walk after dinner — it is quiet, but it is my favorite part of us right now.',
  communication:
    'I feel like we have actually been hearing each other lately. You asked a follow-up question the other night instead of jumping in, and it changed the whole conversation.',
  fun_play:
    'We have been laughing more this month than we have in a while. The dumb kitchen dance party on Tuesday is still making me smile. More of that, please.',
};

export const ANSWER_FALLBACK =
  'This one is easy to answer well right now — things between us have felt warm and steady lately, and I can name the little moments that got us here.';

export function partnerANoteForCategory(category: string): string {
  return ANSWER_BY_CATEGORY[category] || ANSWER_FALLBACK;
}

/**
 * Parse --apply and --prompt / --prompt=ID. Default prompt is V6-FUN-05.
 * argv is typically process.argv (node + script path included).
 */
export function parseSeedReviewerArgs(argv: readonly string[]): SeedReviewerArgs {
  const apply = argv.includes('--apply');
  let promptId = DEFAULT_REVIEW_PROMPT_ID;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--prompt') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new ReviewPromptError(
          'Missing value for --prompt. Use --prompt <ID> or --prompt=<ID> (default V6-FUN-05).'
        );
      }
      promptId = value;
      i++;
      continue;
    }
    if (arg.startsWith('--prompt=')) {
      const value = arg.slice('--prompt='.length);
      if (!value) {
        throw new ReviewPromptError(
          'Missing value for --prompt. Use --prompt <ID> or --prompt=<ID> (default V6-FUN-05).'
        );
      }
      promptId = value;
    }
  }

  return { apply, promptId };
}

export function validateResolvedReviewPrompt(
  promptId: string,
  exists: boolean,
  data: Record<string, unknown> | undefined
): void {
  if (!exists || !data) {
    throw new ReviewPromptError(
      `Prompt '${promptId}' was not found. Looked up /prompts by Firestore document ID ` +
        '(seed prompts are stored as doc(prompt.id), e.g. V6-FUN-05). ' +
        'Not falling back to category picking.'
    );
  }
  if (data.status !== 'active') {
    throw new ReviewPromptError(
      `Prompt '${promptId}' is not active (status: ${String(data.status ?? 'missing')}). ` +
        'Not falling back to category picking.'
    );
  }
  if (data.response_format !== 'scale') {
    throw new ReviewPromptError(
      `Prompt '${promptId}' is not a scored (scale) prompt ` +
        `(response_format: ${String(data.response_format ?? 'missing')}). ` +
        'Not falling back to category picking.'
    );
  }
}

/** Resolve a review prompt by Firestore document ID. Never substitutes another prompt. */
export async function loadReviewPrompt(
  db: PromptDocReader,
  promptId: string
): Promise<ResolvedReviewPrompt> {
  const snap = await db.collection('prompts').doc(promptId).get();
  const data = snap.exists ? snap.data() : undefined;
  validateResolvedReviewPrompt(promptId, snap.exists, data);
  return { id: promptId, data: data as Record<string, unknown> };
}

export function assignmentFieldsFromPrompt(
  promptId: string,
  prompt: Record<string, unknown>
): Record<string, unknown> {
  return {
    prompt_id: promptId,
    prompt_text: prompt.text,
    prompt_hint: prompt.hint ?? null,
    prompt_type: prompt.type,
    requires_conversation: prompt.requires_conversation ?? false,
    category: prompt.category || null,
    response_format: 'scale',
    scale_config: prompt.scale_config || {
      min: 1,
      max: 10,
      low_threshold: 4,
      high_threshold: 9,
      divergence_gap: 4,
      min_label: 'Struggling',
      max_label: 'Thriving',
    },
  };
}

/** Mirrors the assignment shape deliverPromptToCouple writes (prompts.ts). */
export function buildAssignmentDoc(
  coupleId: string,
  promptId: string,
  prompt: Record<string, unknown>,
  today: string
): Record<string, unknown> {
  return {
    couple_id: coupleId,
    ...assignmentFieldsFromPrompt(promptId, prompt),
    assignment_kind: 'daily',
    assigned_date: today,
    source: 'daily',
    delivered_at: admin.firestore.FieldValue.serverTimestamp(),
    delivery_timezone: REVIEW_TIMEZONE,
    status: 'delivered',
    completed_at: null,
    response_count: 0,
    first_response_at: null,
    second_response_at: null,
    created_at: admin.firestore.FieldValue.serverTimestamp(),
    updated_at: admin.firestore.FieldValue.serverTimestamp(),
  };
}

function existingPromptId(existing: ExistingTodayAssignment): string {
  return typeof existing.prompt_id === 'string' ? existing.prompt_id : '';
}

/**
 * Decide what to do with today's reviewer-couple daily assignment.
 *
 * Reuse path: if today's assignment already uses the requested prompt, keep
 * it. If it uses a different prompt, re-point that assignment (reviewer
 * couple only) so a re-run stages the screenshot question. If Partner B has
 * already answered a different prompt, refuse — changing the question under
 * a submitted reviewer answer would corrupt the demo.
 */
export function decideTodayAssignmentAction(input: {
  existing: ExistingTodayAssignment | null;
  requestedPromptId: string;
  partnerBResponded: boolean;
}): TodayAssignmentDecision {
  const { existing, requestedPromptId, partnerBResponded } = input;
  if (!existing) return { action: 'create' };

  if (existing.status === 'completed') return { action: 'skip-completed' };

  if (existing.assignment_kind !== 'daily' || existing.response_format !== 'scale') {
    return { action: 'skip-not-scale-daily' };
  }

  const currentId = existingPromptId(existing);
  if (currentId === requestedPromptId) return { action: 'reuse' };

  if (partnerBResponded) {
    return { action: 'refuse-partner-b', existingPromptId: currentId };
  }

  return { action: 'repoint', existingPromptId: currentId };
}

export function repointMismatchMessage(
  assignmentId: string,
  existingPromptIdValue: string,
  requestedPromptId: string
): string {
  return (
    `Today's assignment ${assignmentId} uses prompt '${existingPromptIdValue}', ` +
    `but --prompt requested '${requestedPromptId}'. Partner B has already answered, ` +
    'so the question cannot be swapped. Clear or expire that assignment (and its ' +
    'responses) for the reviewer couple, then re-run.'
  );
}
