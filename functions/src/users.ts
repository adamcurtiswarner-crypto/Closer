import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { db, APP_NAME, sendPushNotification, logEvent, reportError, runScheduled, isLiveCoupleMember } from './shared';
import { setCoupleClaim } from './invites';
import { personalizeText } from './personalize';
import {
  buildReadableExport,
  dateKeyFromTimestamp,
  sanitizeRawExport,
  QUESTION_UNAVAILABLE,
  PHOTOS_NOTE,
  ReadableResponseItem,
} from './exportFormat';

// Shape of the embedded response copies stored on prompt_completions and
// memory_artifacts (responses[] arrays).
interface EmbeddedResponse {
  user_id: string;
  response_text: string;
  response_text_encrypted: string;
  image_url: string | null;
  response_score?: number | null;
  [key: string]: unknown;
}

interface ClarifyEntry {
  question?: unknown;
  asked_at?: unknown;
  answer?: unknown;
  answered_at?: unknown;
  [key: string]: unknown;
}

const PURGE_DELAY_DAYS = 29;
const REMOVED = '[removed]';

// ============================================
// SHARED SCRUB HELPERS
// ============================================
// A user's answer text lives in three places: the prompt_responses doc AND
// embedded copies inside prompt_completions.responses[] and
// memory_artifacts.responses[]. Anonymization and account purge must scrub
// all three — these helpers are the single source of truth for the embedded
// copies (used by anonymizeMyResponses and cleanupDeletedAccounts).

/**
 * Clarify entries live on prompt_completions.clarify, keyed by the ASKER's
 * uid: { question, asked_at, answer, answered_at }. The question is authored
 * by the asker; the answer is authored by the other partner.
 */
export function scrubClarifyForUser(
  clarify: unknown,
  userId: string
): { next: Record<string, unknown> | null; changed: boolean } {
  if (!clarify || typeof clarify !== 'object') {
    return { next: null, changed: false };
  }

  const source = clarify as Record<string, unknown>;
  const next: Record<string, unknown> = { ...source };
  let changed = false;

  for (const [askerId, raw] of Object.entries(source)) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = { ...(raw as ClarifyEntry) };

    if (askerId === userId) {
      if (entry.question !== REMOVED) {
        entry.question = REMOVED;
        changed = true;
      }
    } else if (typeof entry.answer === 'string' && entry.answer.length > 0 && entry.answer !== REMOVED) {
      // Two-person couple: the answer on the partner's entry is this user's text.
      entry.answer = REMOVED;
      changed = true;
    }

    next[askerId] = entry;
  }

  return { next, changed };
}

function scrubEmbeddedResponse(
  response: EmbeddedResponse,
  options: { nullScore: boolean }
): EmbeddedResponse {
  return {
    ...response,
    response_text: REMOVED,
    response_text_encrypted: REMOVED,
    image_url: null,
    ...(options.nullScore ? { response_score: null } : {}),
  };
}

/** Scrubs the user's embedded copy inside prompt_completions/{assignmentId}. */
async function scrubUserFromCompletion(
  assignmentId: string,
  userId: string,
  options: { nullScore: boolean } = { nullScore: false }
): Promise<void> {
  const completionRef = db.collection('prompt_completions').doc(assignmentId);
  const completionDoc = await completionRef.get();
  if (!completionDoc.exists) return;

  const completionData = completionDoc.data()!;
  const responses = (completionData.responses || []) as EmbeddedResponse[];
  const hasOwnResponse = responses.some((r) => r.user_id === userId);
  const clarifyScrub = scrubClarifyForUser(completionData.clarify, userId);

  if (!hasOwnResponse && !clarifyScrub.changed) return;

  const updates: Record<string, unknown> = {
    updated_at: admin.firestore.FieldValue.serverTimestamp(),
  };

  if (hasOwnResponse) {
    updates.responses = responses.map((r) =>
      r.user_id === userId ? scrubEmbeddedResponse(r, options) : r
    );
  }
  if (clarifyScrub.changed && clarifyScrub.next) {
    updates.clarify = clarifyScrub.next;
  }

  await completionRef.update(updates);
}

async function scrubUserClarifyAcrossCouple(
  coupleId: string,
  userId: string,
  options: { nullScore: boolean }
): Promise<void> {
  const completionsSnap = await db
    .collection('prompt_completions')
    .where('couple_id', '==', coupleId)
    .get();

  for (const completionDoc of completionsSnap.docs) {
    await scrubUserFromCompletion(completionDoc.id, userId, options);
  }
}

async function tryDeleteStorageObject(objectPath: string): Promise<void> {
  try {
    const bucket = admin.storage().bucket();
    await bucket.file(objectPath).delete();
  } catch {
    // Missing objects must never block the rest of the purge.
  }
}

/** Scrubs the user's embedded copies across the couple's memory_artifacts. */
async function scrubUserFromMemoryArtifacts(
  coupleId: string,
  userId: string,
  options: { nullScore: boolean } = { nullScore: false }
): Promise<void> {
  const memoriesSnap = await db
    .collection('memory_artifacts')
    .where('couple_id', '==', coupleId)
    .get();

  for (const memoryDoc of memoriesSnap.docs) {
    const memoryData = memoryDoc.data();
    const memoryResponses = (memoryData.responses || []) as EmbeddedResponse[];
    if (!memoryResponses.some((r) => r.user_id === userId)) continue;

    const updatedResponses = memoryResponses.map((r) =>
      r.user_id === userId
        ? scrubEmbeddedResponse(r, options)
        : r
    );
    await memoryDoc.ref.update({
      responses: updatedResponses,
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
}

// ============================================
// CALLABLE: Delete Account
// ============================================

export const deleteAccount = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }

  const userId = context.auth.uid;
  const userRef = db.collection('users').doc(userId);
  const userDoc = await userRef.get();

  if (!userDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }

  const userData = userDoc.data()!;
  const now = new Date();
  const scheduledPurgeAt = new Date(now.getTime() + PURGE_DELAY_DAYS * 24 * 60 * 60 * 1000);

  // Mark user as deleted with a 29-day purge window. The daily 3 AM PT cron
  // then always finishes inside the promised 30 days.
  // purge_couple_id snapshots couple_id BEFORE the couple dissolution below
  // nulls it — cleanupDeletedAccounts needs it to purge chat messages and
  // the embedded response copies 30 days from now.
  await userRef.update({
    is_deleted: true,
    deleted_at: admin.firestore.FieldValue.serverTimestamp(),
    scheduled_purge_at: admin.firestore.Timestamp.fromDate(scheduledPurgeAt),
    purge_couple_id: userData.couple_id || null,
    push_tokens: [],
    updated_at: admin.firestore.FieldValue.serverTimestamp(),
  });

  // Handle couple disconnection
  if (userData.couple_id) {
    const coupleRef = db.collection('couples').doc(userData.couple_id);
    const coupleDoc = await coupleRef.get();

    if (coupleDoc.exists) {
      const coupleData = coupleDoc.data()!;

      // Same dissolution shape as unlinkCouple — see the policy note there.
      // The roster is read first, then cleared: everything below this point
      // uses the captured `memberIds`, never the couple doc.
      const memberIds: string[] = coupleData.member_ids || [];

      // Set couple status to deleted and retire the live roster
      await coupleRef.update({
        status: 'deleted',
        member_ids: [],
        former_member_ids: memberIds,
        updated_at: admin.firestore.FieldValue.serverTimestamp(),
      });

      // Null out couple_id for both users and clear the coupleId custom
      // claim (Storage rules key off it). Claim failures are reported but
      // never block deletion — denial is the safe direction.
      for (const memberId of memberIds) {
        await db.collection('users').doc(memberId).update({
          couple_id: null,
          updated_at: admin.firestore.FieldValue.serverTimestamp(),
        });
        try {
          await setCoupleClaim(memberId, null);
        } catch (error) {
          await reportError('deleteAccount:setCoupleClaim', error, { userId: memberId });
        }
      }

      // Notify partner
      const partnerId = memberIds.find((id: string) => id !== userId);
      if (partnerId) {
        await sendPushNotification(partnerId, {
          title: APP_NAME,
          body: 'Your partner has left Stoke.',
        }, { type: 'prompt' });
      }
    }
  }

  // Delete Firebase Auth account
  try {
    await admin.auth().deleteUser(userId);
  } catch (error) {
    await reportError('deleteAccount', error, { userId });
  }

  await logEvent('account_deleted', userId, userData.couple_id || null, {});

  return {
    success: true,
    purge_date: scheduledPurgeAt.toISOString(),
  };
});

// ============================================
// SCHEDULED: Cleanup Deleted Accounts (Daily 3 AM PT)
// ============================================

export const cleanupDeletedAccounts = functions.pubsub
  .schedule('every day 03:00')
  .timeZone('America/Los_Angeles')
  .onRun(async () =>
    runScheduled('cleanupDeletedAccounts', async () => {
      const now = admin.firestore.Timestamp.now();

      // Find users past their purge date
      const deletedUsers = await db
        .collection('users')
        .where('is_deleted', '==', true)
        .where('scheduled_purge_at', '<=', now)
        .get();

      let purgedCount = 0;

      for (const userDoc of deletedUsers.docs) {
        const userId = userDoc.id;

        try {
          // deleteAccount nulls couple_id when the couple dissolves, so the
          // purge reads the snapshot it took at deletion time. couple_id is
          // kept as a fallback for users deleted before purge_couple_id existed.
          const userData = userDoc.data();
          const purgeCoupleId: string | null =
            userData?.purge_couple_id || userData?.couple_id || null;

          // Delete prompt_responses and their attached images, and scrub the
          // embedded copies inside prompt_completions.responses[]
          const responsesSnap = await db
            .collection('prompt_responses')
            .where('user_id', '==', userId)
            .get();
          for (const responseDoc of responsesSnap.docs) {
            const rData = responseDoc.data();
            if (rData.image_url && rData.couple_id && rData.assignment_id) {
              try {
                const bucket = admin.storage().bucket();
                await bucket.file(`responses/${rData.couple_id}/${rData.assignment_id}/${userId}.jpg`).delete();
              } catch (e) {
                // Image may not exist
              }
            }
            if (rData.assignment_id) {
              await scrubUserFromCompletion(rData.assignment_id, userId, { nullScore: true });
            }
            await responseDoc.ref.delete();
          }

          // Scrub embedded copies and leftover clarify entries for the couple
          if (purgeCoupleId) {
            await scrubUserClarifyAcrossCouple(purgeCoupleId, userId, { nullScore: true });
            await scrubUserFromMemoryArtifacts(purgeCoupleId, userId, { nullScore: true });
          }

          // Delete events
          const eventsSnap = await db
            .collection('events')
            .where('user_id', '==', userId)
            .get();
          for (const doc of eventsSnap.docs) {
            await doc.ref.delete();
          }

          // Delete chat messages and images
          if (purgeCoupleId) {
            const chatSnap = await db
              .collection('couples')
              .doc(purgeCoupleId)
              .collection('messages')
              .where('sender_id', '==', userId)
              .get();
            for (const chatDoc of chatSnap.docs) {
              const chatData = chatDoc.data();
              if (chatData.image_url) {
                try {
                  const filePath = storagePathFromDownloadUrl(chatData.image_url);
                  if (filePath && isChatStoragePathForCouple(filePath, purgeCoupleId)) {
                    const bucket = admin.storage().bucket();
                    await bucket.file(filePath).delete();
                  } else if (filePath) {
                    console.warn(
                      `cleanupDeletedAccounts: skipped Storage delete outside chat/${purgeCoupleId}/: ${filePath}`
                    );
                  }
                } catch (e) {
                  // Image may not exist
                }
              }
              await chatDoc.ref.delete();
            }
          }

          // Delete profile and partner photos. Current uploads land at
          // avatars/{uid}/profile.jpg and partner-photos/{coupleId}/{uid}.jpg;
          // the legacy users/{uid}/profile.jpg path is still attempted.
          await tryDeleteStorageObject(`avatars/${userId}/profile.jpg`);
          await tryDeleteStorageObject(`users/${userId}/profile.jpg`);
          if (purgeCoupleId) {
            await tryDeleteStorageObject(`partner-photos/${purgeCoupleId}/${userId}.jpg`);
          }

          // Delete the user doc itself
          await userDoc.ref.delete();

          purgedCount++;
        } catch (error) {
          await reportError('cleanupDeletedAccounts', error, { userId });
        }
      }

      console.log(`Purged ${purgedCount} deleted accounts`);
      return null;
    })
  );

// ============================================
// CALLABLE: Export User Data
// ============================================

/**
 * Decode a Firebase Storage download URL to an object path.
 * Returns null when the URL is missing or not a Storage download URL.
 */
export function storagePathFromDownloadUrl(imageUrl: unknown): string | null {
  if (typeof imageUrl !== 'string' || imageUrl.length === 0) return null;
  try {
    const urlPath = new URL(imageUrl).pathname;
    const encoded = urlPath.split('/o/')[1]?.split('?')[0] || '';
    if (!encoded) return null;
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

/**
 * Chat image deletes during account purge must stay inside the snapshot
 * couple's prefix. A tampered image_url must never delete another couple's
 * objects (or avatars / response photos).
 */
export function isChatStoragePathForCouple(filePath: string, coupleId: string): boolean {
  if (!filePath || !coupleId) return false;
  if (filePath.includes('..') || filePath.includes('\\')) return false;
  return filePath.startsWith(`chat/${coupleId}/`);
}

/**
 * Couple-scoped export is limited to a LIVE member. After unpairing,
 * member_ids is emptied and couple_id is nulled; former_member_ids is
 * history only and does not unlock the other couple's shared memories,
 * goals, wishlist, chat, or partner display name.
 */
async function verifiedExportCoupleId(
  coupleId: string | null,
  userId: string
): Promise<string | null> {
  if (!coupleId) return null;
  const coupleDoc = await db.collection('couples').doc(coupleId).get();
  if (!coupleDoc.exists) return null;
  if (!isLiveCoupleMember(coupleDoc.data(), userId)) return null;
  return coupleId;
}

/** Partner's display name for {partner}/{me} rendering (exporter = {me}). */
async function fetchPartnerDisplayName(
  coupleId: string | null,
  userId: string
): Promise<string | null> {
  if (!coupleId) return null;
  const coupleDoc = await db.collection('couples').doc(coupleId).get();
  if (!coupleDoc.exists) return null;
  const memberIds: string[] = coupleDoc.data()!.member_ids || [];
  const partnerId = memberIds.find((id) => id !== userId);
  if (!partnerId) return null;
  const partnerDoc = await db.collection('users').doc(partnerId).get();
  return partnerDoc.exists ? partnerDoc.data()!.display_name || null : null;
}

/**
 * Joins each prompt response to its question text, server-side:
 * 1. the response's assignment doc (prompt_text is denormalized there),
 * 2. the prompts collection via prompt_id for any miss,
 * 3. '(question unavailable)' last.
 * Question text is personalized for the exporter ({me} = exporter).
 */
async function buildReadableResponses(
  responses: admin.firestore.DocumentData[],
  names: { partnerName: string | null; selfName: string | null }
): Promise<ReadableResponseItem[]> {
  const assignmentIds = [
    ...new Set(responses.map((r) => r.assignment_id).filter(Boolean)),
  ] as string[];
  const assignmentDocs = await Promise.all(
    assignmentIds.map((id) => db.collection('prompt_assignments').doc(id).get())
  );
  const assignmentsById = new Map<string, admin.firestore.DocumentData>();
  for (const doc of assignmentDocs) {
    if (doc.exists) assignmentsById.set(doc.id as string, doc.data()!);
  }

  // Fallback fetch from /prompts for responses whose assignment is missing
  // or carries no prompt_text.
  const missingPromptIds = [
    ...new Set(
      responses
        .filter((r) => {
          const assignment = r.assignment_id ? assignmentsById.get(r.assignment_id) : undefined;
          return !assignment?.prompt_text && r.prompt_id;
        })
        .map((r) => r.prompt_id)
    ),
  ] as string[];
  const promptDocs = await Promise.all(
    missingPromptIds.map((id) => db.collection('prompts').doc(id).get())
  );
  const promptTextById = new Map<string, string>();
  for (const doc of promptDocs) {
    if (doc.exists && doc.data()!.text) promptTextById.set(doc.id as string, doc.data()!.text);
  }

  return responses.map((r) => {
    const assignment = r.assignment_id ? assignmentsById.get(r.assignment_id) : undefined;
    const rawQuestion =
      assignment?.prompt_text || (r.prompt_id ? promptTextById.get(r.prompt_id) : undefined) || null;
    return {
      dateKey:
        assignment?.assigned_date || dateKeyFromTimestamp(r.submitted_at || r.created_at),
      question: rawQuestion ? personalizeText(rawQuestion, names) : QUESTION_UNAVAILABLE,
      text: typeof r.response_text === 'string' ? r.response_text : '',
      score: typeof r.response_score === 'number' ? r.response_score : null,
      isExplore: assignment?.source === 'explore',
    };
  });
}

export const exportUserData = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }

  const userId = context.auth.uid;
  const userRef = db.collection('users').doc(userId);
  const userDoc = await userRef.get();

  if (!userDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }

  const userData = userDoc.data()!;
  const exportCoupleId = await verifiedExportCoupleId(userData.couple_id || null, userId);

  // Rate limit: 1 export per 24 hours
  if (userData.last_export_at) {
    const lastExport = userData.last_export_at.toDate();
    const hoursSince = (Date.now() - lastExport.getTime()) / (1000 * 60 * 60);
    if (hoursSince < 24) {
      throw new functions.https.HttpsError(
        'resource-exhausted',
        'Data export is available once every 24 hours.'
      );
    }
  }

  // User profile (exclude push_tokens)
  const { push_tokens: _push_tokens, ...profileData } = userData;

  // Prompt responses
  const responsesSnap = await db
    .collection('prompt_responses')
    .where('user_id', '==', userId)
    .get();
  const responses = responsesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

  // Events
  const eventsSnap = await db
    .collection('events')
    .where('user_id', '==', userId)
    .get();
  const events = eventsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

  // Memories (saved by this user's couple). Live membership required.
  let memories: admin.firestore.DocumentData[] = [];
  if (exportCoupleId) {
    const memoriesSnap = await db
      .collection('memory_artifacts')
      .where('couple_id', '==', exportCoupleId)
      .get();
    memories = memoriesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  // Goals
  let goals: admin.firestore.DocumentData[] = [];
  if (exportCoupleId) {
    const goalsSnap = await db
      .collection('couples')
      .doc(exportCoupleId)
      .collection('goals')
      .get();
    goals = goalsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  // Wishlist items
  let wishlistItems: admin.firestore.DocumentData[] = [];
  if (exportCoupleId) {
    const wishlistSnap = await db
      .collection('couples')
      .doc(exportCoupleId)
      .collection('wishlist_items')
      .get();
    wishlistItems = wishlistSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  // Chat messages
  let chatMessages: admin.firestore.DocumentData[] = [];
  if (exportCoupleId) {
    const chatSnap = await db
      .collection('couples')
      .doc(exportCoupleId)
      .collection('messages')
      .where('sender_id', '==', userId)
      .get();
    chatMessages = chatSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  // Human-first document: join questions to answers, personalized for the
  // exporter ({me} = exporter, {partner} = the other member).
  const names = {
    partnerName: await fetchPartnerDisplayName(exportCoupleId, userId),
    selfName: (userData.display_name as string | undefined) || null,
  };
  const readableItems = await buildReadableResponses(responses, names);
  const exportedAt = new Date();
  const readable = buildReadableExport({
    exportedAt,
    profile: {
      name: names.selfName,
      email: (userData.email as string | undefined) || null,
      joinedAt: userData.created_at?.toDate?.() || null,
    },
    responses: readableItems,
  });

  // Machine-readable copy: full JSON for portability, with Firestore
  // timestamps as ISO strings and tokened storage URLs dropped.
  const raw = sanitizeRawExport({
    exported_at: exportedAt.toISOString(),
    photos_note: PHOTOS_NOTE,
    profile: profileData,
    prompt_responses: responses,
    events,
    memories,
    goals,
    wishlist_items: wishlistItems,
    chat_messages: chatMessages,
  }) as Record<string, unknown>;

  // Mark export time
  await userRef.update({
    last_export_at: admin.firestore.FieldValue.serverTimestamp(),
  });

  await logEvent('data_exported', userId, exportCoupleId, {});

  return {
    exported_at: exportedAt.toISOString(),
    readable,
    raw,
  };
});

// ============================================
// CALLABLE: Anonymize My Responses
// ============================================

export const anonymizeMyResponses = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }

  const userId = context.auth.uid;
  const userDoc = await db.collection('users').doc(userId).get();

  if (!userDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }

  const userData = userDoc.data()!;
  let anonymizedCount = 0;

  // Anonymize prompt_responses
  const responsesSnap = await db
    .collection('prompt_responses')
    .where('user_id', '==', userId)
    .get();

  for (const responseDoc of responsesSnap.docs) {
    const responseData = responseDoc.data();

    // Delete attached image from Storage
    if (responseData.image_url && responseData.couple_id && responseData.assignment_id) {
      try {
        const bucket = admin.storage().bucket();
        await bucket.file(`responses/${responseData.couple_id}/${responseData.assignment_id}/${userId}.jpg`).delete();
      } catch (e) {
        // Image may not exist
      }
    }

    await responseDoc.ref.update({
      response_text: '[removed]',
      response_text_encrypted: '[removed]',
      image_url: null,
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    });
    anonymizedCount++;

    // Update corresponding prompt_completions
    if (responseData.assignment_id) {
      await scrubUserFromCompletion(responseData.assignment_id, userId, { nullScore: false });
    }
  }

  // Clarify text is authored content too — scrub it even if a completion
  // was missed by the per-response loop. Numeric scores stay on anonymize.
  if (userData.couple_id) {
    await scrubUserClarifyAcrossCouple(userData.couple_id, userId, { nullScore: false });
    await scrubUserFromMemoryArtifacts(userData.couple_id, userId, { nullScore: false });
  }

  // Anonymize chat messages
  if (userData.couple_id) {
    const chatSnap = await db
      .collection('couples')
      .doc(userData.couple_id)
      .collection('messages')
      .where('sender_id', '==', userId)
      .where('is_deleted', '==', false)
      .get();

    for (const chatDoc of chatSnap.docs) {
      const chatData = chatDoc.data();

      // Delete chat image from Storage
      if (chatData.image_url) {
        try {
          const bucket = admin.storage().bucket();
          // Extract path from URL
          const urlPath = new URL(chatData.image_url).pathname;
          const filePath = decodeURIComponent(urlPath.split('/o/')[1]?.split('?')[0] || '');
          if (filePath) await bucket.file(filePath).delete();
        } catch (e) {
          // Image may not exist
        }
      }

      await chatDoc.ref.update({
        text: '[removed]',
        text_encrypted: '',
        image_url: null,
        is_deleted: true,
        updated_at: admin.firestore.FieldValue.serverTimestamp(),
      });
      anonymizedCount++;
    }
  }

  await logEvent('responses_anonymized', userId, userData.couple_id || null, {
    count: anonymizedCount,
  });

  return { anonymized_count: anonymizedCount };
});

// ============================================
// CALLABLE: Unlink Couple (breakup)
// ============================================

/**
 * Server-side partner disconnect. The client cannot do this itself: users
 * docs are owner-write-only, so a client-side unlink could only clear its
 * OWN couple_id and left the partner half-linked. This callable verifies
 * membership, dissolves the couple, clears BOTH users' couple_id and
 * coupleId custom claims, cancels pending invites, and quietly notifies
 * the partner.
 */
export const unlinkCouple = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }

  const userId = context.auth.uid;
  const userRef = db.collection('users').doc(userId);
  const userDoc = await userRef.get();

  if (!userDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }

  const coupleId: string | null = userDoc.data()!.couple_id || null;
  if (!coupleId) {
    throw new functions.https.HttpsError('failed-precondition', 'Not in a couple');
  }

  const coupleRef = db.collection('couples').doc(coupleId);
  const coupleDoc = await coupleRef.get();

  if (!coupleDoc.exists) {
    // Couple doc is gone — self-heal the caller's link and claim.
    await userRef.update({
      couple_id: null,
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    });
    try {
      await setCoupleClaim(userId, null);
    } catch (error) {
      await reportError('unlinkCouple:setCoupleClaim', error, { userId });
    }
    return { success: true };
  }

  const coupleData = coupleDoc.data()!;
  const memberIds: string[] = coupleData.member_ids || [];
  if (!memberIds.includes(userId)) {
    throw new functions.https.HttpsError('permission-denied', 'Not a member of this couple');
  }

  // POLICY (2026-08-23): `member_ids` is a LIVE roster, never a history and
  // never a permission grant. Dissolution empties it and preserves the
  // roster as `former_member_ids`, so a server path that fans out over
  // member_ids without checking status reaches nobody instead of pushing
  // both ex-partners. Two production defects came from the old shape.
  // `memberIds` is captured above and used below for the cleanup and the
  // partner push — those read the roster deliberately, before it is cleared.
  await coupleRef.update({
    status: 'deleted',
    member_ids: [],
    former_member_ids: memberIds,
    unlinked_at: admin.firestore.FieldValue.serverTimestamp(),
    updated_at: admin.firestore.FieldValue.serverTimestamp(),
  });

  // Clear couple_id and the coupleId custom claim for BOTH members.
  for (const memberId of memberIds) {
    await db.collection('users').doc(memberId).update({
      couple_id: null,
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    });
    try {
      await setCoupleClaim(memberId, null);
    } catch (error) {
      await reportError('unlinkCouple:setCoupleClaim', error, { userId: memberId });
    }
  }

  // Cancel any pending invites for this couple
  const invitesSnap = await db
    .collection('couple_invites')
    .where('couple_id', '==', coupleId)
    .where('status', '==', 'pending')
    .get();
  for (const inviteDoc of invitesSnap.docs) {
    await inviteDoc.ref.update({ status: 'cancelled' });
  }

  // Quiet push to the partner (same copy the account-deletion path uses)
  const partnerId = memberIds.find((id: string) => id !== userId);
  if (partnerId) {
    try {
      await sendPushNotification(partnerId, {
        title: APP_NAME,
        body: 'Your partner has left Stoke.',
      }, { type: 'prompt' }); // 'prompt' routes the tap to Today, where the unpaired state explains itself
    } catch (error) {
      await reportError('unlinkCouple:push', error, { userId: partnerId, coupleId });
    }
  }

  await logEvent('couple_unlinked', userId, coupleId, {});

  return { success: true };
});
