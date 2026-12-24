import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { randomInt } from 'crypto';
import {
  db,
  enforceWindowedRateLimit,
  getWeekId,
  logEvent,
  reportError,
  assertAppCheck,
} from './shared';

// Accept legacy 6-character production codes and new 8-character codes.
// Generation uses the unambiguous alphabet (no 0/O/1/I). Validation allows
// A-Z/0-9 so a stored code never fails the regex if the alphabet changes.
const INVITE_CODE_REGEX = /^[A-Z0-9]{6,8}$/;
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const INVITE_CODE_LENGTH = 8;
const INVITE_CODE_ATTEMPTS = 8;
const GENERIC_INVITE_ERROR = 'Invalid invite code';

const ACCEPT_INVITE_LIMITS = { hourMax: 10, dayMax: 30 };
const CREATE_INVITE_LIMITS = { hourMax: 8, dayMax: 20 };

// ============================================
// CUSTOM CLAIM: coupleId
// ============================================

/**
 * Sets (or clears, when coupleId is null) the `coupleId` custom auth claim.
 *
 * Storage security rules cannot read Firestore, so couple membership for
 * Storage paths is proven via this claim (`request.auth.token.coupleId`).
 * It is set when a couple activates (acceptInvite) and cleared when the
 * couple dissolves (unlinkCouple / deleteAccount). Claims propagate to
 * clients on ID token refresh: immediately with getIdToken(true), or
 * within ~1 hour on natural token expiry.
 */
export async function setCoupleClaim(userId: string, coupleId: string | null): Promise<void> {
  const userRecord = await admin.auth().getUser(userId);
  const claims: Record<string, unknown> = { ...(userRecord.customClaims || {}) };
  if (coupleId) {
    claims.coupleId = coupleId;
  } else {
    delete claims.coupleId;
  }
  await admin.auth().setCustomUserClaims(userId, claims);
}

function generateInviteCode(): string {
  let code = '';
  for (let i = 0; i < INVITE_CODE_LENGTH; i++) {
    code += INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)];
  }
  return code;
}

function inviteExpiryDate(): Date {
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + 7);
  return expiresAt;
}

// ============================================
// CALLABLE: Create Invite
// ============================================

/**
 * Server-side invite creation. Generates an 8-character code with
 * crypto.randomInt, collision-checks the invite doc, and writes the
 * pending couple, invite, and users.couple_id in one Admin SDK
 * transaction.
 *
 * Build 75 still creates 6-character invites from the client. Those
 * documents remain valid: acceptInvite accepts 6-8 character codes, and
 * Firestore rules still allow the live client create path until a later
 * rollout removes it.
 */
export const createInvite = functions.https.onCall(async (_data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }
  assertAppCheck(context);

  const userId = context.auth.uid;
  await enforceWindowedRateLimit(userId, 'create_invite', CREATE_INVITE_LIMITS);

  const userRef = db.collection('users').doc(userId);
  const userDoc = await userRef.get();
  if (!userDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }
  const userData = userDoc.data()!;

  if (userData.couple_id) {
    const existingCouple = await db.collection('couples').doc(userData.couple_id).get();
    if (existingCouple.exists && existingCouple.data()!.status === 'active') {
      throw new functions.https.HttpsError('failed-precondition', 'Already in a couple');
    }
  }

  const expiresAt = inviteExpiryDate();
  let lastError: unknown = null;

  for (let attempt = 0; attempt < INVITE_CODE_ATTEMPTS; attempt++) {
    const code = generateInviteCode();
    const coupleRef = db.collection('couples').doc();
    const inviteRef = db.collection('couple_invites').doc(code);

    try {
      await db.runTransaction(async (transaction) => {
        const inviteSnap = await transaction.get(inviteRef);
        if (inviteSnap.exists) {
          throw new functions.https.HttpsError('already-exists', 'Invite code collision');
        }

        const freshUser = await transaction.get(userRef);
        if (!freshUser.exists) {
          throw new functions.https.HttpsError('not-found', 'User not found');
        }
        const freshData = freshUser.data()!;
        if (freshData.couple_id) {
          const coupleSnap = await transaction.get(
            db.collection('couples').doc(freshData.couple_id)
          );
          if (coupleSnap.exists && coupleSnap.data()!.status === 'active') {
            throw new functions.https.HttpsError('failed-precondition', 'Already in a couple');
          }
        }

        transaction.set(coupleRef, {
          member_ids: [userId],
          member_emails: [freshData.email || null],
          status: 'pending',
          linked_at: null,
          prompt_frequency: 'daily',
          total_completions: 0,
          current_week_completions: 0,
          last_completion_at: null,
          created_at: admin.firestore.FieldValue.serverTimestamp(),
          updated_at: admin.firestore.FieldValue.serverTimestamp(),
          cohort_week: null,
          relationship_length: null,
        });

        transaction.set(inviteRef, {
          invite_code: code,
          inviter_id: userId,
          inviter_email: freshData.email || null,
          couple_id: coupleRef.id,
          status: 'pending',
          created_at: admin.firestore.FieldValue.serverTimestamp(),
          expires_at: admin.firestore.Timestamp.fromDate(expiresAt),
          accepted_at: null,
          accepted_by: null,
        });

        transaction.update(userRef, {
          couple_id: coupleRef.id,
          updated_at: admin.firestore.FieldValue.serverTimestamp(),
        });
      });

      await logEvent('invite_created', userId, coupleRef.id, { invite_code: code });
      return { code, coupleId: coupleRef.id };
    } catch (error) {
      lastError = error;
      if (
        error instanceof functions.https.HttpsError &&
        error.code === 'already-exists'
      ) {
        continue;
      }
      throw error;
    }
  }

  await reportError('createInvite:collision', lastError, { userId });
  throw new functions.https.HttpsError(
    'internal',
    'Could not create an invite. Please try again.'
  );
});

// ============================================
// CALLABLE: Accept Invite
// ============================================

/**
 * Server-side invite acceptance. Clients can no longer read or update
 * couple_invites for codes they didn't create (enumeration fix), so the
 * whole join happens here with the Admin SDK inside a transaction.
 *
 * Distinguishing invite-state errors (expired / already used / not found)
 * are collapsed to one generic message. The specific reason is logged
 * server-side only. Caller-state errors stay distinct:
 *   'Already in a couple' / "You can't accept your own invite"
 */
export const acceptInvite = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }
  assertAppCheck(context);

  const userId = context.auth.uid;

  const rawCode = typeof data?.code === 'string' ? data.code.trim().toUpperCase() : '';
  if (!INVITE_CODE_REGEX.test(rawCode)) {
    throw new functions.https.HttpsError('invalid-argument', GENERIC_INVITE_ERROR);
  }
  const code = rawCode;

  await enforceWindowedRateLimit(userId, 'accept_invite', ACCEPT_INVITE_LIMITS);

  const userRef = db.collection('users').doc(userId);
  const userDoc = await userRef.get();
  if (!userDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }
  const userData = userDoc.data()!;

  // Reject when already in an ACTIVE couple; a stale pending/deleted
  // couple_id is simply overwritten by the join below.
  if (userData.couple_id) {
    const existingCouple = await db.collection('couples').doc(userData.couple_id).get();
    if (existingCouple.exists && existingCouple.data()!.status === 'active') {
      throw new functions.https.HttpsError('failed-precondition', 'Already in a couple');
    }
  }

  const inviteRef = db.collection('couple_invites').doc(code);

  const result = await db.runTransaction(async (transaction) => {
    const inviteSnap = await transaction.get(inviteRef);
    if (!inviteSnap.exists) {
      console.warn(`acceptInvite: invite not found for caller ${userId}`);
      throw new functions.https.HttpsError('not-found', GENERIC_INVITE_ERROR);
    }
    const inviteData = inviteSnap.data()!;

    if (inviteData.status !== 'pending') {
      console.warn(
        `acceptInvite: invite ${code} status=${String(inviteData.status)} for caller ${userId}`
      );
      throw new functions.https.HttpsError('failed-precondition', GENERIC_INVITE_ERROR);
    }

    if (inviteData.expires_at && inviteData.expires_at.toDate() < new Date()) {
      console.warn(`acceptInvite: invite ${code} expired for caller ${userId}`);
      throw new functions.https.HttpsError('failed-precondition', GENERIC_INVITE_ERROR);
    }

    if (inviteData.inviter_id === userId) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        "You can't accept your own invite"
      );
    }

    const coupleId: string = inviteData.couple_id;
    const coupleRef = db.collection('couples').doc(coupleId);
    const coupleSnap = await transaction.get(coupleRef);
    const coupleData = coupleSnap.exists ? coupleSnap.data() : undefined;

    if (
      !coupleData ||
      coupleData.status !== 'pending' ||
      !Array.isArray(coupleData.member_ids) ||
      coupleData.member_ids.length !== 1 ||
      coupleData.member_ids[0] !== inviteData.inviter_id
    ) {
      console.warn(`acceptInvite: invite ${code} couple state invalid for caller ${userId}`);
      throw new functions.https.HttpsError('failed-precondition', GENERIC_INVITE_ERROR);
    }

    const memberIds: string[] = [...coupleData.member_ids, userId];

    transaction.update(inviteRef, {
      status: 'accepted',
      accepted_at: admin.firestore.FieldValue.serverTimestamp(),
      accepted_by: userId,
    });

    transaction.update(coupleRef, {
      member_ids: memberIds,
      member_emails: [...(coupleData.member_emails || []), userData.email || null],
      status: 'active',
      linked_at: admin.firestore.FieldValue.serverTimestamp(),
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
      cohort_week: getWeekId(new Date()),
    });

    transaction.update(userRef, {
      couple_id: coupleId,
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    });

    return { coupleId, memberIds };
  });

  // Set the coupleId custom claim for BOTH members so Storage rules admit
  // them. A claim failure must not undo the join — the failure direction is
  // safe (Storage denies until the backfill/retry), so report and continue.
  for (const memberId of result.memberIds) {
    try {
      await setCoupleClaim(memberId, result.coupleId);
    } catch (error) {
      await reportError('acceptInvite:setCoupleClaim', error, {
        userId: memberId,
        coupleId: result.coupleId,
      });
    }
  }

  await logEvent('couple_linked', userId, result.coupleId, { invite_code: code });

  return { coupleId: result.coupleId };
});
