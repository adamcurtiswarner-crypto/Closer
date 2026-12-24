import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { format, subDays } from 'date-fns';
import {
  db,
  DEPTH_THRESHOLD,
  DEEP_WEEK_FLOOR,
  DEFAULT_SCALE_CONFIG,
  initializeDepthProgress,
  sendPushNotification,
  logEvent,
  reportError,
} from './shared';
import { evaluateFollowUpOnCompletion } from './followUps';
import { computeCompletionSignal } from './hearth';
import { personalizeText } from './personalize';

// ============================================
// FIRESTORE TRIGGER: On Response Submitted
// ============================================

/**
 * True when a Firestore write failed because the document already exists
 * (DocumentReference.create() on an existing id). gRPC code 6 / ALREADY_EXISTS.
 */
function isAlreadyExistsError(err: unknown): boolean {
  const code = (err as { code?: number | string } | null)?.code;
  if (code === 6 || code === 'already-exists') return true;
  return err instanceof Error && err.message.includes('ALREADY_EXISTS');
}

/** Push bodies quote the prompt — keep them to one glanceable line. */
export function truncatePromptText(text: string, maxLength = 60): string {
  const trimmed = (text || '').trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 1).trimEnd()}…`;
}

export const onResponseSubmitted = functions.firestore
  .document('prompt_responses/{responseId}')
  .onCreate(async (snap, _context) => {
    // Observability floor: the whole handler is wrapped so ANY failure lands
    // in error_logs via reportError — and is NOT rethrown (an event retry on
    // a poisoned doc would fail identically; alerting reads error_logs).
    try {
      return await handleResponseSubmitted(snap);
    } catch (err) {
      const d = snap.data() || {};
      await reportError('onResponseSubmitted', err, {
        userId: d.user_id,
        coupleId: d.couple_id,
        extra: { assignmentId: d.assignment_id },
      });
      return null;
    }
  });

async function handleResponseSubmitted(
  snap: functions.firestore.QueryDocumentSnapshot
): Promise<null> {
    const response = snap.data();
    if (response.status !== 'submitted') return null;

    const assignmentRef = db.collection('prompt_assignments').doc(response.assignment_id);
    const assignmentDoc = await assignmentRef.get();

    // The assignment can be legitimately gone by the time this execution
    // starts: assignments get deleted (canary sweeps, account deletion)
    // while a response-create event is still in flight, and Firestore
    // triggers give no ordering guarantee. Record it for visibility and
    // exit cleanly — there is nothing to complete against a deleted
    // assignment, and crashing here is pure noise.
    if (!assignmentDoc.exists) {
      await reportError(
        'onResponseSubmitted:assignment-missing',
        new Error(
          `Assignment ${response.assignment_id} was deleted before the trigger ran`
        ),
        {
          userId: response.user_id,
          coupleId: response.couple_id,
          extra: { assignmentId: response.assignment_id },
        }
      );
      return null;
    }
    const assignment = assignmentDoc.data()!;
    const assignmentCoupleId: string | undefined = assignment.couple_id;

    // Couple identity comes from the assignment, never from the response
    // doc. A mismatched couple_id is ignored so a forged response cannot
    // complete or notify another couple.
    if (!assignmentCoupleId || response.couple_id !== assignmentCoupleId) {
      await reportError(
        'onResponseSubmitted:couple-mismatch',
        new Error(
          `Response ${snap.id} couple_id does not match assignment ${response.assignment_id}`
        ),
        {
          userId: response.user_id,
          coupleId: assignmentCoupleId || response.couple_id,
          extra: {
            assignmentId: response.assignment_id,
            responseCoupleId: response.couple_id,
          },
        }
      );
      return null;
    }

    // Canary responses (functions/src/canary.ts) exercise the REAL pipeline —
    // completion create + assignment status repair below run for them — but
    // must never touch a human: no pushes, no couple stats/streaks/Hearth
    // bookkeeping, no follow-up creation, no analytics events.
    const isCanary = assignment.source === 'canary';

    // Derive the truth from the source: the client (useSubmitResponse) creates
    // the response doc and then immediately increments the assignment's
    // response_count, while this trigger fires asynchronously — usually AFTER
    // that increment. Branching on the client-maintained snapshot therefore
    // races; count the actual response docs instead.
    const responsesSnapshot = await db
      .collection('prompt_responses')
      .where('assignment_id', '==', response.assignment_id)
      .get();
    const matchingResponseDocs = responsesSnapshot.docs.filter(
      (doc) => doc.data().couple_id === assignmentCoupleId
    );

    // Completion requires responses from DISTINCT partners. Duplicate
    // submissions from one user (client retry, offline-queue replay) used to
    // count as 2 and "complete" the prompt with one person's answer twice.
    // Dedupe to one response per user — earliest submission wins — and branch
    // on the distinct count.
    const toMillis = (value: unknown): number => {
      const t = (value as { toDate?: () => Date } | null)?.toDate?.() ?? value;
      return t instanceof Date ? t.getTime() : 0;
    };
    const responseDocByUser = new Map<string, (typeof responsesSnapshot.docs)[number]>();
    for (const doc of [...matchingResponseDocs].sort(
      (a, b) => toMillis(a.data().submitted_at) - toMillis(b.data().submitted_at)
    )) {
      const uid = doc.data().user_id;
      if (!responseDocByUser.has(uid)) responseDocByUser.set(uid, doc);
    }
    const distinctResponseDocs = [...responseDocByUser.values()];
    const distinctCount = responseDocByUser.size;

    // Check if this completes the prompt
    if (distinctCount >= 2) {
      // Both partners have responded - create completion
      const responses = distinctResponseDocs.map((doc) => ({
        user_id: doc.data().user_id,
        response_text: doc.data().response_text,
        response_score: doc.data().response_score ?? null,
        image_url: doc.data().image_url || null,
        submitted_at: doc.data().submitted_at,
      }));

      // Hearth review fields — denormalized from the assignment so the
      // client can render completions without extra reads, plus the
      // completion-time signal (same thresholds/precedence as follow-ups).
      const isScale = assignment.response_format === 'scale';
      const signal = computeCompletionSignal(
        isScale,
        responses,
        assignment.scale_config || DEFAULT_SCALE_CONFIG
      );
      // The mutual "we talked" ritual only applies to repair/divergence
      // completions — initialize the discussed map for those alone.
      const needsTending = signal === 'repair' || signal === 'divergence';

      // Calculate time between first response and completion
      const timestamps = responses
        .map((r) => r.submitted_at?.toDate?.() || r.submitted_at)
        .filter((t): t is Date => t instanceof Date)
        .sort((a, b) => a.getTime() - b.getTime());

      const timeToCompleteSeconds =
        timestamps.length >= 2
          ? Math.round((timestamps[timestamps.length - 1].getTime() - timestamps[0].getTime()) / 1000)
          : 0;

      // Idempotency: two near-simultaneous triggers (or an at-least-once
      // redelivery) can both observe >= 2 responses. create() on the
      // deterministic id is atomic — the first writer wins; the loser skips
      // the entire completion block below (completion doc, streak/stats,
      // notification, follow-up evaluation).
      let completionCreated = false;
      try {
        await db.collection('prompt_completions').doc(response.assignment_id).create({
          assignment_id: response.assignment_id,
          couple_id: assignmentCoupleId,
          prompt_id: response.prompt_id,
          category: assignment.category || null,
          prompt_text: assignment.prompt_text || null,
          is_scale: isScale,
          signal,
          ...(needsTending ? { discussed: {}, discussed_at: null } : {}),
          responses,
          time_to_complete_seconds: timeToCompleteSeconds,
          total_response_length: distinctResponseDocs.reduce(
            (sum, d) => sum + (d.data().response_length || 0),
            0
          ),
          emotional_responses: [],
          talked_about_it: false,
          week: format(new Date(), "yyyy-'W'ww"),
          is_memory_saved: false,
          completed_at: admin.firestore.FieldValue.serverTimestamp(),
          created_at: admin.firestore.FieldValue.serverTimestamp(),
        });
        completionCreated = true;
      } catch (err) {
        if (!isAlreadyExistsError(err)) throw err;
        console.log(
          `Completion already exists for assignment ${response.assignment_id}, skipping duplicate completion processing`
        );
      }

      // Finalize the assignment doc — the reveal gates on assignment status.
      // When two clients race (both read response_count 0, both write
      // 1/'partial'), the assignment strands at 'partial' forever while the
      // completion doc exists and the reveal never opens. This server-side
      // back-write is the authoritative repair. It is idempotent (skipped
      // when the pre-read status is already 'completed') and deliberately
      // runs on BOTH the create-winner and ALREADY_EXISTS paths, so an event
      // redelivery can still repair an assignment stranded by a crash between
      // the completion create and this update.
      if (assignment.status !== 'completed') {
        await assignmentRef.update({
          status: 'completed',
          response_count: distinctCount,
          completed_at: admin.firestore.FieldValue.serverTimestamp(),
          second_response_at: admin.firestore.FieldValue.serverTimestamp(),
          updated_at: admin.firestore.FieldValue.serverTimestamp(),
        });
      }

      if (completionCreated && !isCanary) {
        // Update couple stats + streaks
        const streakCoupleDoc = await db.collection('couples').doc(assignmentCoupleId).get();
        const streakCoupleData = streakCoupleDoc.data() || {};
        const today = format(new Date(), 'yyyy-MM-dd');
        const yesterday = format(subDays(new Date(), 1), 'yyyy-MM-dd');
        const lastStreakDate = streakCoupleData.last_streak_date || null;
        let currentStreak = streakCoupleData.current_streak || 0;
        let longestStreak = streakCoupleData.longest_streak || 0;

        if (lastStreakDate === today) {
          // Already counted today, no change
        } else if (lastStreakDate === yesterday) {
          currentStreak += 1;
        } else {
          currentStreak = 1;
        }
        longestStreak = Math.max(currentStreak, longestStreak);

        await db.collection('couples').doc(assignmentCoupleId).update({
          total_completions: admin.firestore.FieldValue.increment(1),
          current_week_completions: admin.firestore.FieldValue.increment(1),
          last_completion_at: admin.firestore.FieldValue.serverTimestamp(),
          current_streak: currentStreak,
          longest_streak: longestStreak,
          last_streak_date: today,
        });

        // Advance depth progression — LEGACY TEXT PROMPTS ONLY. Selection
        // (prompts.ts isPromptEligible) exempts scale prompts from depth
        // gating entirely, so recording their completions here could never
        // affect selection. Decision: skip the bookkeeping for scale prompts
        // rather than record-but-ignore — selection is the only consumer of
        // depth_progress, and skipping avoids a pointless couple-doc write
        // per completion. (Follow-up assignments already self-skip: their
        // prompt_id is a template id with no /prompts doc.)
        const promptDoc = await db.collection('prompts').doc(response.prompt_id).get();
        if (promptDoc.exists && promptDoc.data()!.response_format !== 'scale') {
          const promptData = promptDoc.data()!;
          const promptType = promptData.type;
          const promptDepth = promptData.emotional_depth || 'surface';

          const depthProgress = streakCoupleData.depth_progress || initializeDepthProgress();
          const typeProgress = depthProgress[promptType] || {
            level: 'surface',
            surface_completions: 0,
            medium_completions: 0,
          };

          if (promptDepth === 'surface') {
            typeProgress.surface_completions += 1;
          } else if (promptDepth === 'medium') {
            typeProgress.medium_completions += 1;
          }

          // Calculate week number for deep floor check
          const linkedAt = streakCoupleData.linked_at?.toDate() || new Date();
          const coupleWeekNumber = Math.floor(
            (Date.now() - linkedAt.getTime()) / (7 * 24 * 60 * 60 * 1000)
          ) + 1;

          if (typeProgress.level === 'surface' && typeProgress.surface_completions >= DEPTH_THRESHOLD) {
            typeProgress.level = 'medium';
          } else if (typeProgress.level === 'medium' && typeProgress.medium_completions >= DEPTH_THRESHOLD && coupleWeekNumber >= DEEP_WEEK_FLOOR) {
            typeProgress.level = 'deep';
          }

          depthProgress[promptType] = typeProgress;
          await db.collection('couples').doc(assignmentCoupleId).update({
            depth_progress: depthProgress,
          });
        }

        // Log event
        await logEvent('prompt_completed', response.user_id, assignmentCoupleId, {
          assignment_id: response.assignment_id,
          prompt_id: response.prompt_id,
        });

        // Notify first responder that both have answered. Explore prompts are
        // "questions you sent your partner" — the completion push says so and
        // deep-links to the explore tab (they never appear on Today). Daily
        // prompts keep their existing copy exactly.
        const firstResponderId = assignment.first_responder_id;
        if (firstResponderId && firstResponderId !== response.user_id) {
          const secondResponderDoc = await db.collection('users').doc(response.user_id).get();
          const secondResponderName = secondResponderDoc.data()?.display_name || 'Your partner';

          if (assignment.source === 'explore') {
            await sendPushNotification(firstResponderId, {
              title: secondResponderName,
              body: 'answered your question. See both answers.',
            }, {
              type: 'explore_complete',
              assignment_id: response.assignment_id,
            });
          } else {
            await sendPushNotification(firstResponderId, {
              title: secondResponderName,
              body: 'answered too. Tap to reveal both responses.',
            }, { type: 'prompt' });
          }
        }

        // Follow-up branch evaluation (v1 scored prompts).
        // Only scale-format daily assignments can score-trigger; repair step-1
        // completions chain step 2. Guards live in evaluateFollowUpOnCompletion.
        //
        // Gated behind the create-winner on purpose: createFollowUpAssignment's
        // own idempotency check (existing follow-up by parent_assignment_id +
        // step) is a non-atomic read-then-write, so two concurrent executions
        // could both pass it and create duplicate follow-ups. The atomic
        // completion create() above guarantees exactly one execution reaches
        // this call; the internal check remains as defense for event retries.
        try {
          await evaluateFollowUpOnCompletion(
            response.assignment_id,
            assignment,
            matchingResponseDocs.map((doc) => ({
              response_score: doc.data().response_score,
              // response_text feeds the safety suppression check only —
              // it is never logged or persisted by follow-up evaluation.
              response_text: doc.data().response_text,
            })),
            response.user_id
          );
        } catch (err) {
          await reportError('onResponseSubmitted.followUp', err, {
            userId: response.user_id,
            coupleId: assignmentCoupleId,
            extra: { assignmentId: response.assignment_id },
          });
        }
      }
    } else if (distinctCount === 1) {
      // Exactly one partner has responded - track first responder and repair
      // the assignment if the client's status write was lost or raced: one
      // distinct response means the assignment is at least 'partial', never
      // still 'delivered'.
      const firstResponderId = distinctResponseDocs[0].data().user_id;
      const assignmentUpdates: Record<string, unknown> = {
        first_responder_id: firstResponderId,
      };
      if (assignment.status === 'delivered') {
        assignmentUpdates.status = 'partial';
        assignmentUpdates.response_count = 1;
        assignmentUpdates.updated_at = admin.firestore.FieldValue.serverTimestamp();
      }
      await assignmentRef.update(assignmentUpdates);

      // Notify the partner only for the genuinely-first response DOC
      // (exactly one doc exists). A duplicate submission from the same user
      // (2+ docs, 1 distinct user) must not re-send the nudge; a late-firing
      // duplicate of this event after the partner responded routes to the
      // completion branch above.
      const coupleDoc = await db.collection('couples').doc(assignmentCoupleId).get();
      const coupleData = coupleDoc.data()!;
      const partnerId = coupleData.member_ids.find(
        (id: string) => id !== response.user_id
      );

      if (!isCanary && partnerId && matchingResponseDocs.length === 1) {
        // Check partner's notification preference (default true)
        const partnerDoc = await db.collection('users').doc(partnerId).get();
        const partnerData = partnerDoc.data();
        if (partnerData?.notify_partner_response !== false) {
          const responderDoc = await db.collection('users').doc(response.user_id).get();
          const responderName = responderDoc.data()?.display_name || 'Your partner';

          if (assignment.source === 'explore') {
            // Answering an explore prompt first = sending your partner a
            // question. Say that, quote it, and deep-link to the explore tab
            // (explore prompts never appear on Today).
            //
            // The quoted prompt may carry {partner}/{me} tokens — personalize
            // FOR THE RECIPIENT (the partner receiving the push): {partner} is
            // the sender, {me} is the recipient. Personalize BEFORE truncating
            // so a token never straddles the ellipsis. The assignment doc
            // itself keeps the canonical tokenized text.
            const recipientView = personalizeText(assignment.prompt_text || '', {
              partnerName: responderDoc.data()?.display_name ?? null,
              selfName: partnerData?.display_name ?? null,
            });
            await sendPushNotification(partnerId, {
              title: responderName,
              body: `sent you a question: "${truncatePromptText(recipientView)}"`,
            }, {
              type: 'explore_question',
              assignment_id: response.assignment_id,
              prompt_id: response.prompt_id,
            });
          } else {
            await sendPushNotification(partnerId, {
              title: responderName,
              body: "answered today's prompt. Your turn \u2014 takes about two minutes.",
            }, { type: 'partner_responded' });
          }

          await logEvent('partner_notified', response.user_id, assignmentCoupleId, {
            notified_user_id: partnerId,
          });
        }
      }
    }

    // Log response event
    if (!isCanary) {
      await logEvent('prompt_response_submitted', response.user_id, assignmentCoupleId, {
        assignment_id: response.assignment_id,
        prompt_id: response.prompt_id,
        response_length: response.response_length || 0,
      });
    }

    return null;
}

// ============================================
// TRIGGER: Reaction Push Notification
// ============================================

/**
 * Diff the reactions map of a completion doc — pure, unit tested. Returns
 * the user who just added/changed a reaction, or null when the update was
 * something else (an un-react writes null; other doc fields also trigger
 * onUpdate).
 */
export function findNewReaction(
  beforeReactions: Record<string, unknown>,
  afterReactions: Record<string, unknown>
): { reactorId: string; reactionValue: string } | null {
  for (const [userId, reaction] of Object.entries(afterReactions)) {
    if (
      beforeReactions[userId] !== reaction &&
      typeof reaction === 'string' &&
      reaction.length > 0
    ) {
      return { reactorId: userId, reactionValue: reaction };
    }
  }
  return null;
}

export const onReactionAdded = functions.firestore
  .document('prompt_completions/{completionId}')
  .onUpdate(async (change) => {
    const before = change.before.data();
    const after = change.after.data();

    const afterReactions = after.reactions || {};
    const newReaction = findNewReaction(before.reactions || {}, afterReactions);
    if (!newReaction) return null;
    const { reactorId, reactionValue } = newReaction;

    const coupleId = after.couple_id;
    if (typeof coupleId !== 'string' || coupleId.length === 0) return null;
    const coupleDoc = await db.collection('couples').doc(coupleId).get();
    // Couple doc can be mid-deletion (account delete / unlink) while a
    // stale completion still receives a reaction — drop quietly.
    const coupleData = coupleDoc.data();
    if (!coupleData || !Array.isArray(coupleData.member_ids)) return null;
    if (coupleData.status !== 'active') return null;
    const partnerId = coupleData.member_ids.find(
      (id: string) => id !== reactorId
    );

    if (!partnerId) return null;

    // Don't notify if partner already reacted (avoid ping-pong)
    if (afterReactions[partnerId]) return null;

    // Check recipient's notification preference (default true) \u2014 reactions
    // are the same "partner responded" family as the answer pushes.
    const recipientDoc = await db.collection('users').doc(partnerId).get();
    if (recipientDoc.data()?.notify_partner_response === false) return null;

    const reactorDoc = await db.collection('users').doc(reactorId).get();
    const reactorName = reactorDoc.data()?.display_name || 'Your partner';

    await sendPushNotification(partnerId, {
      title: reactorName,
      body: reactionPushBody(reactionValue),
    }, { type: 'reaction' });

    return null;
  });

/**
 * Push body for a partner reaction. Title is the reactor's name, so the body
 * reads as a continuation ("Masha loved your answer."). Reaction keys match
 * src/hooks/useReaction.ts; UI labels are Love / Spark / Smile / Moved.
 * Any other value is a user-chosen emoji (any-emoji reactions, 2026-08-02) —
 * user content, so it may appear in the push body after sanitizing.
 */
export function reactionPushBody(reaction: string): string {
  switch (reaction) {
    case 'heart':
      return 'loved your answer.';
    case 'fire':
      return 'felt a spark in your answer.';
    case 'laughing':
      return 'smiled at your answer.';
    case 'teary':
      return 'was moved by your answer.';
    default: {
      const emoji = sanitizeCustomReaction(reaction);
      return emoji ? `reacted ${emoji} to your answer.` : 'reacted to your answer.';
    }
  }
}

/**
 * A custom reaction is rendered into push copy only if it is short and free
 * of control/whitespace characters — anything else degrades to the neutral
 * body rather than risking a malformed notification.
 */
export function sanitizeCustomReaction(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 16) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F\s]/.test(trimmed)) return null;
  return trimmed;
}

// ============================================
// TRIGGER: Clarify Question / Answer (2026-08-02)
// ============================================

export interface ClarifyEntry {
  question?: unknown;
  answer?: unknown;
}

export type ClarifyEvent =
  | { kind: 'question'; askerId: string; question: string }
  | { kind: 'answer'; askerId: string; answer: string };

/**
 * Diff the clarify map of a completion doc — pure, unit tested. A clarify
 * entry is keyed by the ASKER's uid: the question appears first (answer
 * null), the partner's answer lands on the same entry later. Returns the
 * single event this update represents, or null for unrelated updates.
 */
export function findClarifyEvent(
  before: Record<string, ClarifyEntry> | undefined,
  after: Record<string, ClarifyEntry> | undefined
): ClarifyEvent | null {
  const beforeMap = before || {};
  for (const [askerId, entry] of Object.entries(after || {})) {
    const prior = beforeMap[askerId];
    const question = typeof entry.question === 'string' ? entry.question : null;
    const answer = typeof entry.answer === 'string' ? entry.answer : null;
    if (!prior && question) {
      return { kind: 'question', askerId, question };
    }
    if (
      prior &&
      answer &&
      (typeof prior.answer !== 'string' || prior.answer.length === 0)
    ) {
      return { kind: 'answer', askerId, answer };
    }
  }
  return null;
}

export const onCompletionClarified = functions.firestore
  .document('prompt_completions/{completionId}')
  .onUpdate(async (change) => {
    const before = change.before.data();
    const after = change.after.data();

    const event = findClarifyEvent(before.clarify, after.clarify);
    if (!event) return null;

    const coupleId = after.couple_id;
    if (typeof coupleId !== 'string' || coupleId.length === 0) return null;
    const coupleDoc = await db.collection('couples').doc(coupleId).get();
    const coupleData = coupleDoc.data();
    if (!coupleData || !Array.isArray(coupleData.member_ids)) return null;
    if (coupleData.status !== 'active') return null;

    const partnerId = coupleData.member_ids.find(
      (id: string) => id !== event.askerId
    );
    if (!partnerId) return null;

    // Clarify pushes are the "partner responded" family — honour the same
    // notify_partner_response preference that onReactionAdded and
    // onResponseSubmitted check. Without this the newest push type silently
    // ignored a shipped user setting (CEO cycle 2026-08-03).
    const recipientId = event.kind === 'question' ? partnerId : event.askerId;
    const recipientDoc = await db.collection('users').doc(recipientId).get();
    if (recipientDoc.data()?.notify_partner_response === false) return null;

    if (event.kind === 'question') {
      // The asker wrote a question about their PARTNER's answer — notify the
      // partner. Person-to-person, named human, reward-family push.
      // Security note (audited 2026-11-06): user-authored question text
      // (truncated to 60 chars) appears on the lock screen. Accepted risk
      // per founder decision (P0 #7) — matches the explore-send precedent.
      const askerDoc = await db.collection('users').doc(event.askerId).get();
      const askerName = askerDoc.data()?.display_name || 'Your partner';
      await sendPushNotification(partnerId, {
        title: askerName,
        body: 'asked a question about your answer.',
      }, { type: 'clarify_question' });
    } else {
      // The partner answered the asker's question — notify the asker.
      const partnerDoc = await db.collection('users').doc(partnerId).get();
      const partnerName = partnerDoc.data()?.display_name || 'Your partner';
      await sendPushNotification(event.askerId, {
        title: partnerName,
        body: 'answered your question.',
      }, { type: 'clarify_answer' });
    }

    return null;
  });

// ============================================
// TRIGGER: On Check-In Submitted
// ============================================

export const onCheckInSubmitted = functions.firestore
  .document('couples/{coupleId}/check_ins/{checkInId}')
  .onCreate(async (snap, context) => {
    const { coupleId } = context.params;
    const checkInData = snap.data();
    const submitterId = checkInData.user_id;

    // Get couple to find partner
    const coupleDoc = await db.collection('couples').doc(coupleId).get();
    if (!coupleDoc.exists) return;

    const coupleData = coupleDoc.data()!;
    const memberIds: string[] = coupleData.member_ids || [];
    const partnerId = memberIds.find((id: string) => id !== submitterId);

    if (!partnerId) return;

    // Get submitter's name
    const submitterDoc = await db.collection('users').doc(submitterId).get();
    const submitterName = submitterDoc.exists
      ? submitterDoc.data()?.display_name || 'Your partner'
      : 'Your partner';

    await sendPushNotification(
      partnerId,
      { title: 'Stoke', body: `${submitterName} checked in this week` },
      { type: 'check_in' }
    );
  });

// ============================================
// FIRESTORE TRIGGER: Chat Message Created
// ============================================

export const onChatMessageCreated = functions.firestore
  .document('couples/{coupleId}/messages/{messageId}')
  .onCreate(async (snap, context) => {
    const { coupleId } = context.params;
    const messageData = snap.data();
    const senderId = messageData.sender_id;

    // Get couple to find partner
    const coupleDoc = await db.collection('couples').doc(coupleId).get();
    if (!coupleDoc.exists) return;

    const coupleData = coupleDoc.data()!;
    const memberIds: string[] = coupleData.member_ids || [];
    const partnerId = memberIds.find((id: string) => id !== senderId);

    if (!partnerId) return;

    // Check partner's presence — only send push if offline
    const partnerPresenceRef = db.collection('presence').doc(coupleId)
      .collection('members').doc(partnerId);
    const partnerPresence = await partnerPresenceRef.get();
    const partnerStatus = partnerPresence.exists
      ? partnerPresence.data()?.status
      : 'offline';

    if (partnerStatus !== 'online') {
      // Get sender's name
      const senderDoc = await db.collection('users').doc(senderId).get();
      const senderName = senderDoc.exists
        ? senderDoc.data()?.display_name || 'Your partner'
        : 'Your partner';

      const body = messageData.type === 'image'
        ? 'Sent a photo'
        : 'Sent you a message';

      await sendPushNotification(
        partnerId,
        { title: senderName, body },
        { type: 'chat_message' }
      );
    }
  });

// ============================================
// SCHEDULED: Deliver Check-In (Sunday 10 AM PT)
// ============================================

export const deliverCheckIn = functions.pubsub
  .schedule('every sunday 10:00')
  .timeZone('America/Los_Angeles')
  .onRun(async () => {
    const now = admin.firestore.Timestamp.now();
    const oneWeekAgo = admin.firestore.Timestamp.fromMillis(
      now.toMillis() - 7 * 24 * 60 * 60 * 1000
    );

    // Get all active couples
    const couplesSnap = await db
      .collection('couples')
      .where('status', '==', 'active')
      .get();

    let flaggedCount = 0;

    for (const coupleDoc of couplesSnap.docs) {
      const memberIds: string[] = coupleDoc.data().member_ids || [];

      for (const userId of memberIds) {
        // Check latest check-in for this user
        const checkInsSnap = await db
          .collection('couples')
          .doc(coupleDoc.id)
          .collection('check_ins')
          .where('user_id', '==', userId)
          .orderBy('created_at', 'desc')
          .limit(1)
          .get();

        const needsCheckIn =
          checkInsSnap.empty ||
          checkInsSnap.docs[0].data().created_at <= oneWeekAgo;

        if (needsCheckIn) {
          await db.collection('users').doc(userId).update({
            pending_check_in: true,
          });
          await sendPushNotification(
            userId,
            { title: 'Stoke', body: 'A quiet moment to reflect on your week together' },
            { type: 'check_in' }
          );
          flaggedCount++;
        }
      }
    }

    console.log(`deliverCheckIn: flagged ${flaggedCount} users for check-in`);
    return null;
  });
