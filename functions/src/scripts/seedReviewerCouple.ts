/**
 * Seed the App Review demo couple for the ONE-DEVICE review path.
 *
 * Dry run (default): npx ts-node src/scripts/seedReviewerCouple.ts
 * Apply:             npx ts-node src/scripts/seedReviewerCouple.ts --apply
 * Pick a prompt:     npx ts-node src/scripts/seedReviewerCouple.ts --prompt V6-FUN-05
 *                    npx ts-node src/scripts/seedReviewerCouple.ts --apply --prompt=V6-FUN-05
 *
 * --prompt <ID> / --prompt=<ID> selects the daily question by Firestore
 * document ID in /prompts (seedPrompts.ts keys docs as doc(prompt.id)).
 * Default is V6-FUN-05. The ID must exist, be status 'active', and be a
 * scored (scale) prompt; otherwise the script exits non-zero. It never
 * falls back to category picking when --prompt resolution fails.
 *
 * Reuse path: if today's reviewer-couple daily assignment already uses the
 * requested prompt, it is reused. If it uses a different prompt, the script
 * re-points THAT assignment (reviewer couple only) to the requested prompt
 * and refreshes Partner A's seeded note to match the new category. If
 * Partner B has already answered a different prompt, the script exits and
 * asks the operator to clear that assignment first.
 *
 * Why: App Review usually tests on a single device. Stoke's daily loop needs
 * BOTH partners to answer before the reveal, so a reviewer signing in as one
 * account would only ever see the sealed "waiting for your partner" state.
 * This script stages the demo couple so a reviewer signing in as Partner B
 * ALONE experiences the full loop: today's question is waiting with Partner A
 * already answered (score 9 + a warm note) → B responds → the reveal opens →
 * because both scores land >= 9, the same-day deepener follow-up fires.
 *
 * What it ensures (idempotent — safe to re-run each morning of the review window):
 * 1. TODAY's daily assignment exists for the demo couple (America/Los_Angeles
 *    local day), on the requested active scale prompt (default V6-FUN-05);
 *    stale live assignments from earlier days are expired.
 * 2. Partner A's response is already submitted (deterministic id
 *    `${assignmentId}_${uidA}`, score 9) and the assignment is 'partial'.
 * 3. Couple-scoped premium: /subscriptions/{uidA} (couple_id + status active +
 *    far-future expires_at — the exact shape revenueCatWebhook writes and
 *    src/hooks/useSubscription.ts checks) plus the couples.premium_until
 *    mirror, so BOTH demo accounts resolve premium with no purchase.
 * 4. Both members carry the coupleId custom auth claim (Storage rules need it).
 * 5. Read-only report of existing Hearth/Explore history so we know the
 *    reviewer has something to browse.
 *
 * For emulator usage set FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST.
 * For production set GOOGLE_APPLICATION_CREDENTIALS to a service account key.
 */

import * as admin from 'firebase-admin';
import {
  REVIEW_TIMEZONE,
  ReviewPromptError,
  assignmentFieldsFromPrompt,
  buildAssignmentDoc,
  decideTodayAssignmentAction,
  loadReviewPrompt,
  parseSeedReviewerArgs,
  partnerANoteForCategory,
  repointMismatchMessage,
  type ResolvedReviewPrompt,
} from './seedReviewerCoupleLib';

// ---------------------------------------------------------------------------
// Project bootstrap — MUST run before ../shared loads.
//
// shared.ts calls admin.initializeApp() with NO options at import time, and
// the Auth admin API cannot infer the project from ADC alone (see the same
// fix in backfillCoupleClaims.ts) — without a projectId every getUser()
// errors. Bare initializeApp() DOES honor GCLOUD_PROJECT/GOOGLE_CLOUD_PROJECT,
// so we inject the project via env here and defer every import that touches
// shared.ts (invites, prompts) to dynamic import() inside main().
// ---------------------------------------------------------------------------
const IS_EMULATOR = !!process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT_ID = IS_EMULATOR
  ? 'closer-app-dev'
  : process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || 'stoke-5f762';
process.env.GCLOUD_PROJECT = PROJECT_ID;
process.env.GOOGLE_CLOUD_PROJECT = PROJECT_ID;

let isApply = false;
let requestedPromptId = '';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PARTNER_A_EMAIL = 'stoke.uitest.a@example.com'; // pre-seeded answerer
const PARTNER_B_EMAIL = 'stoke.uitest.b@example.com'; // the reviewer signs in here

/**
 * Both scores >= high_threshold (9) fire the same-day deepener. Seeding A at
 * 9 means the reviewer triggers it by answering 9 or 10 (review notes say so).
 */
const PARTNER_A_SCORE = 9;

/** Far-future expiry so the demo premium never lapses mid-review. */
const PREMIUM_EXPIRES_AT = new Date('2036-12-31T00:00:00Z');

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Modules that transitively load shared.ts — imported after env bootstrap. */
interface LoadedModules {
  db: admin.firestore.Firestore;
  setCoupleClaim: (userId: string, coupleId: string | null) => Promise<void>;
  assignmentDateWindow: (
    timezone: string,
    now?: Date
  ) => { yesterday: string; today: string; tomorrow: string };
}

interface DemoCouple {
  coupleId: string;
  uidA: string;
  uidB: string;
  coupleData: admin.firestore.DocumentData;
}

interface SeedReport {
  assignmentId: string | null;
  assignmentCreated: boolean;
  assignmentReused: boolean;
  assignmentRepointed: boolean;
  staleExpired: number;
  responseSeeded: boolean;
  promptText: string | null;
  promptCategory: string | null;
  subscriptionWritten: boolean;
  premiumMirrorWritten: boolean;
  claimsSet: number;
  completionsCount: number;
  exploreCount: number;
  warnings: string[];
}

function newReport(): SeedReport {
  return {
    assignmentId: null,
    assignmentCreated: false,
    assignmentReused: false,
    assignmentRepointed: false,
    staleExpired: 0,
    responseSeeded: false,
    promptText: null,
    promptCategory: null,
    subscriptionWritten: false,
    premiumMirrorWritten: false,
    claimsSet: 0,
    completionsCount: 0,
    exploreCount: 0,
    warnings: [],
  };
}

function warn(report: SeedReport, message: string): void {
  report.warnings.push(message);
  console.warn(`  WARN ${message}`);
}

// ---------------------------------------------------------------------------
// Lookup helpers
// ---------------------------------------------------------------------------

/** Loads shared-dependent modules AFTER the project env is bootstrapped. */
async function loadModules(): Promise<LoadedModules> {
  const shared = await import('../shared'); // triggers admin.initializeApp()
  const invites = await import('../invites');
  const prompts = await import('../prompts');
  return {
    db: shared.db,
    setCoupleClaim: invites.setCoupleClaim,
    assignmentDateWindow: prompts.assignmentDateWindow,
  };
}

/** Finds the demo couple by BOTH member emails; fails loudly when absent. */
async function findDemoCouple(db: admin.firestore.Firestore): Promise<DemoCouple> {
  const [userA, userB] = await Promise.all([
    admin.auth().getUserByEmail(PARTNER_A_EMAIL),
    admin.auth().getUserByEmail(PARTNER_B_EMAIL),
  ]);

  const couplesSnap = await db
    .collection('couples')
    .where('member_ids', 'array-contains', userA.uid)
    .get();

  const coupleDoc = couplesSnap.docs.find((doc) =>
    (doc.data().member_ids || []).includes(userB.uid)
  );
  if (!coupleDoc) {
    throw new Error(
      `No couple doc contains both ${PARTNER_A_EMAIL} and ${PARTNER_B_EMAIL} — ` +
        'pair the demo accounts in-app first, then re-run.'
    );
  }

  const coupleData = coupleDoc.data();
  if (coupleData.status !== 'active') {
    throw new Error(
      `Demo couple ${coupleDoc.id} has status '${coupleData.status}' (needs 'active'). ` +
        'Re-pair the demo accounts before seeding.'
    );
  }

  console.log(
    `Demo couple ${coupleDoc.id}: A=${userA.uid} (${PARTNER_A_EMAIL}), B=${userB.uid} (${PARTNER_B_EMAIL})`
  );
  return { coupleId: coupleDoc.id, uidA: userA.uid, uidB: userB.uid, coupleData };
}

// ---------------------------------------------------------------------------
// Step 1 — today's daily assignment
// ---------------------------------------------------------------------------

/** Warn when the chosen prompt's category has no live deepener step-1 template. */
async function warnIfNoDeepener(
  db: admin.firestore.Firestore,
  prompt: ResolvedReviewPrompt,
  report: SeedReport
): Promise<void> {
  const category = typeof prompt.data.category === 'string' ? prompt.data.category : '';
  if (!category) {
    warn(report, `Prompt ${prompt.id} has no category — the deepener demo may not fire.`);
    return;
  }
  const templatesSnap = await db
    .collection('follow_up_templates')
    .where('category', '==', category)
    .where('branch', '==', 'deepener')
    .where('step', '==', 1)
    .where('active', '==', true)
    .limit(1)
    .get();
  if (templatesSnap.empty) {
    warn(
      report,
      `Category '${category}' has no active deepener template — shot 4 follow-up may not appear.`
    );
  }
}

async function partnerBHasResponded(
  db: admin.firestore.Firestore,
  assignmentId: string,
  uidB: string
): Promise<boolean> {
  const snap = await db.collection('prompt_responses').doc(`${assignmentId}_${uidB}`).get();
  return snap.exists;
}

/**
 * Re-points today's reviewer-couple assignment at the requested prompt and
 * refreshes Partner A's seeded note when that response already exists.
 */
async function repointTodayAssignment(
  db: admin.firestore.Firestore,
  couple: DemoCouple,
  assignmentId: string,
  assignmentData: admin.firestore.DocumentData,
  prompt: ResolvedReviewPrompt,
  report: SeedReport
): Promise<admin.firestore.DocumentData> {
  const fields = assignmentFieldsFromPrompt(prompt.id, prompt.data);
  const nextData = { ...assignmentData, ...fields };
  const category = typeof prompt.data.category === 'string' ? prompt.data.category : '';
  const responseText = partnerANoteForCategory(category);
  const responseId = `${assignmentId}_${couple.uidA}`;

  if (isApply) {
    await db.collection('prompt_assignments').doc(assignmentId).update({
      ...fields,
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    });
    const existingA = await db.collection('prompt_responses').doc(responseId).get();
    if (existingA.exists) {
      await db.collection('prompt_responses').doc(responseId).update({
        prompt_id: prompt.id,
        response_text: responseText,
        response_length: responseText.length,
        updated_at: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    console.log(
      `Re-pointed today's assignment ${assignmentId} from '${assignmentData.prompt_id}' to '${prompt.id}'`
    );
  } else {
    console.log(
      `DRY-RUN would re-point today's assignment ${assignmentId} from '${assignmentData.prompt_id}' to '${prompt.id}'`
    );
  }

  report.assignmentRepointed = true;
  report.promptText = (prompt.data.text as string) || null;
  report.promptCategory = category || null;
  return nextData;
}

/**
 * Ensures exactly one live daily-track assignment dated today: expires stale
 * live ones from earlier local days, reuses today's when it already uses the
 * requested prompt, re-points it when the prompt differs, and otherwise
 * creates a fresh one on the requested prompt.
 * Returns the assignment id plus whether Partner A's response still needs
 * seeding (null id means today cannot be staged — e.g. already completed).
 */
async function ensureTodayAssignment(
  db: admin.firestore.Firestore,
  modules: LoadedModules,
  couple: DemoCouple,
  prompt: ResolvedReviewPrompt,
  report: SeedReport
): Promise<{ assignmentId: string | null; assignmentData: admin.firestore.DocumentData | null }> {
  const { yesterday, today, tomorrow } = modules.assignmentDateWindow(REVIEW_TIMEZONE);
  console.log(`Local window (${REVIEW_TIMEZONE}): ${yesterday} … ${tomorrow}, today=${today}`);
  console.log(`Requested prompt: ${prompt.id}`);

  const windowSnap = await db
    .collection('prompt_assignments')
    .where('couple_id', '==', couple.coupleId)
    .where('assigned_date', '>=', yesterday)
    .where('assigned_date', '<=', tomorrow)
    .get();

  let todayDoc: admin.firestore.QueryDocumentSnapshot | null = null;
  for (const doc of windowSnap.docs) {
    const data = doc.data();
    if (data.source === 'explore') continue; // parallel track — never touched
    if (data.assigned_date === today) {
      if (!todayDoc) todayDoc = doc;
      continue;
    }
    // Stale live assignment from another local day would block the client's
    // window query — expire it (demo couple only; mirrors expireStalePrompts).
    if (data.status !== 'expired' && data.status !== 'completed') {
      report.staleExpired++;
      if (isApply) {
        await doc.ref.update({
          status: 'expired',
          updated_at: admin.firestore.FieldValue.serverTimestamp(),
        });
        console.log(`  expired stale assignment ${doc.id} (${data.assigned_date})`);
      } else {
        console.log(`  DRY-RUN would expire stale assignment ${doc.id} (${data.assigned_date})`);
      }
    }
  }

  if (todayDoc) {
    const data = todayDoc.data();
    const partnerBResponded = await partnerBHasResponded(db, todayDoc.id, couple.uidB);
    const decision = decideTodayAssignmentAction({
      existing: data,
      requestedPromptId: prompt.id,
      partnerBResponded,
    });

    if (decision.action === 'skip-completed') {
      warn(
        report,
        `Today's assignment ${todayDoc.id} is already completed — the reviewer would land on ` +
          'the revealed state. Re-run tomorrow morning (PT) for the fresh answer→reveal path.'
      );
      report.assignmentId = todayDoc.id;
      return { assignmentId: null, assignmentData: null };
    }
    if (decision.action === 'skip-not-scale-daily') {
      warn(
        report,
        `Today's assignment ${todayDoc.id} is ${data.assignment_kind}/${data.response_format}, ` +
          'not a scale daily — scores and the deepener demo do not apply to it. Not replacing it.'
      );
      report.assignmentId = todayDoc.id;
      return { assignmentId: null, assignmentData: null };
    }
    if (decision.action === 'refuse-partner-b') {
      throw new ReviewPromptError(
        repointMismatchMessage(todayDoc.id, decision.existingPromptId, prompt.id)
      );
    }
    if (decision.action === 'repoint') {
      const nextData = await repointTodayAssignment(
        db,
        couple,
        todayDoc.id,
        data,
        prompt,
        report
      );
      report.assignmentId = todayDoc.id;
      return { assignmentId: todayDoc.id, assignmentData: nextData };
    }

    console.log(`Reusing today's assignment ${todayDoc.id} (status ${data.status})`);
    report.assignmentId = todayDoc.id;
    report.assignmentReused = true;
    report.promptText = data.prompt_text || null;
    report.promptCategory = data.category || null;
    return { assignmentId: todayDoc.id, assignmentData: data };
  }

  report.promptText = (prompt.data.text as string) || null;
  report.promptCategory = (prompt.data.category as string) || null;
  const assignmentDoc = buildAssignmentDoc(couple.coupleId, prompt.id, prompt.data, today);

  if (isApply) {
    const ref = await db.collection('prompt_assignments').add(assignmentDoc);
    console.log(`Created today's assignment ${ref.id} — "${prompt.data.text}"`);
    report.assignmentId = ref.id;
    report.assignmentCreated = true;
    return { assignmentId: ref.id, assignmentData: assignmentDoc };
  }

  console.log(`DRY-RUN would create today's assignment — "${prompt.data.text}"`);
  report.assignmentCreated = true;
  report.assignmentId = 'DRY_RUN_ASSIGNMENT';
  return { assignmentId: 'DRY_RUN_ASSIGNMENT', assignmentData: assignmentDoc };
}

// ---------------------------------------------------------------------------
// Step 2 — Partner A's submitted response
// ---------------------------------------------------------------------------

/**
 * Seeds Partner A's response exactly the way the client writes it
 * (deterministic id `${assignmentId}_${uid}`, same field set as
 * useSubmitResponse) and moves the assignment to 'partial'. In production
 * the write fires onResponseSubmitted, which with one distinct response only
 * nudges Partner B — the demo accounts have no push tokens, so it is a no-op.
 */
async function seedPartnerAResponse(
  db: admin.firestore.Firestore,
  couple: DemoCouple,
  assignmentId: string,
  assignmentData: admin.firestore.DocumentData,
  report: SeedReport
): Promise<void> {
  const isDryRunId = assignmentId === 'DRY_RUN_ASSIGNMENT';
  const responseId = `${assignmentId}_${couple.uidA}`;

  if (!isDryRunId) {
    const existingA = await db.collection('prompt_responses').doc(responseId).get();
    if (existingA.exists) {
      console.log(`Partner A response ${responseId} already exists — leaving it alone.`);
      report.responseSeeded = true;
      return;
    }
    const existingB = await db
      .collection('prompt_responses')
      .doc(`${assignmentId}_${couple.uidB}`)
      .get();
    if (existingB.exists) {
      warn(
        report,
        "Partner B already answered today's assignment — seeding A would complete the reveal " +
          'before the reviewer signs in. Skipping the response seed; re-run tomorrow.'
      );
      return;
    }
  }

  const category: string = assignmentData.category || '';
  const responseText = partnerANoteForCategory(category);

  const responseDoc = {
    assignment_id: assignmentId,
    couple_id: couple.coupleId,
    user_id: couple.uidA,
    prompt_id: assignmentData.prompt_id,
    response_text: responseText,
    response_score: PARTNER_A_SCORE,
    image_url: null,
    status: 'submitted',
    submitted_at: admin.firestore.FieldValue.serverTimestamp(),
    emotional_response: null,
    talked_about_it: null,
    response_length: responseText.length,
    time_to_respond_seconds: null,
    created_at: admin.firestore.FieldValue.serverTimestamp(),
    updated_at: admin.firestore.FieldValue.serverTimestamp(),
  };

  const assignmentUpdates = {
    response_count: 1,
    first_response_at: admin.firestore.FieldValue.serverTimestamp(),
    first_responder_id: couple.uidA,
    status: 'partial',
    updated_at: admin.firestore.FieldValue.serverTimestamp(),
  };

  if (isApply && !isDryRunId) {
    await db.collection('prompt_responses').doc(responseId).set(responseDoc);
    await db.collection('prompt_assignments').doc(assignmentId).update(assignmentUpdates);
    console.log(`Seeded Partner A response ${responseId} (score ${PARTNER_A_SCORE}) → assignment partial`);
  } else {
    console.log(
      `DRY-RUN would seed Partner A response (score ${PARTNER_A_SCORE}) and mark the assignment partial`
    );
  }
  report.responseSeeded = true;
}

// ---------------------------------------------------------------------------
// Step 3 — couple-scoped premium entitlement
// ---------------------------------------------------------------------------

/**
 * Grants the demo couple premium through the same two writes the RevenueCat
 * webhook makes (functions/src/admin.ts): a /subscriptions/{uidA} doc that
 * useSubscription's couple-scoped query matches (couple_id + status 'active'
 * + live expires_at), and the couples.premium_until mirror.
 */
async function ensureDemoPremium(
  db: admin.firestore.Firestore,
  couple: DemoCouple,
  report: SeedReport
): Promise<void> {
  const expiresAt = admin.firestore.Timestamp.fromDate(PREMIUM_EXPIRES_AT);

  const subscriptionDoc = {
    user_id: couple.uidA,
    couple_id: couple.coupleId,
    status: 'active',
    plan: 'premium',
    platform: 'promo', // manually granted for App Review, not a store purchase
    expires_at: expiresAt,
    updated_at: admin.firestore.FieldValue.serverTimestamp(),
    created_at: admin.firestore.FieldValue.serverTimestamp(),
  };
  const coupleUpdates = {
    premium_until: expiresAt,
    premium_source: couple.uidA,
    updated_at: admin.firestore.FieldValue.serverTimestamp(),
  };

  if (isApply) {
    await db.collection('subscriptions').doc(couple.uidA).set(subscriptionDoc, { merge: true });
    await db.collection('couples').doc(couple.coupleId).update(coupleUpdates);
    console.log(
      `Premium granted: subscriptions/${couple.uidA} active until ${PREMIUM_EXPIRES_AT.toISOString()} ` +
        `+ couples/${couple.coupleId}.premium_until mirror`
    );
  } else {
    console.log(
      `DRY-RUN would write subscriptions/${couple.uidA} (status active, couple_id ${couple.coupleId}, ` +
        `expires ${PREMIUM_EXPIRES_AT.toISOString()}) and couples.premium_until mirror`
    );
  }
  report.subscriptionWritten = true;
  report.premiumMirrorWritten = true;
}

// ---------------------------------------------------------------------------
// Step 4 — coupleId custom claims
// ---------------------------------------------------------------------------

/** Ensures both demo members carry the coupleId claim (Storage rules need it). */
async function ensureCoupleClaims(
  modules: LoadedModules,
  couple: DemoCouple,
  report: SeedReport
): Promise<void> {
  for (const uid of [couple.uidA, couple.uidB]) {
    const userRecord = await admin.auth().getUser(uid);
    const currentClaim = (userRecord.customClaims || {}).coupleId;
    if (currentClaim === couple.coupleId) {
      console.log(`Claim already correct for ${uid}`);
      continue;
    }
    if (isApply) {
      await modules.setCoupleClaim(uid, couple.coupleId);
      console.log(`SET claim coupleId=${couple.coupleId} for ${uid}`);
    } else {
      console.log(`DRY-RUN would set claim coupleId=${couple.coupleId} for ${uid}`);
    }
    report.claimsSet++;
  }
}

// ---------------------------------------------------------------------------
// Step 5 — read-only history report (Hearth + Explore browsing content)
// ---------------------------------------------------------------------------

async function reportBrowsableHistory(
  db: admin.firestore.Firestore,
  couple: DemoCouple,
  report: SeedReport
): Promise<void> {
  const [completionsSnap, exploreSnap] = await Promise.all([
    db.collection('prompt_completions').where('couple_id', '==', couple.coupleId).get(),
    db
      .collection('prompt_assignments')
      .where('couple_id', '==', couple.coupleId)
      .where('source', '==', 'explore')
      .get(),
  ]);
  report.completionsCount = completionsSnap.size;
  report.exploreCount = exploreSnap.size;

  console.log(
    `History: ${completionsSnap.size} completions (Hearth) · ${exploreSnap.size} explore assignments`
  );
  if (completionsSnap.size === 0) {
    warn(report, 'Hearth has ZERO completions to browse — the review notes promise seeded history.');
  }
  if (exploreSnap.size === 0) {
    warn(report, 'No explore history exists — send a couple of Explore questions between the demo accounts.');
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function printSummary(report: SeedReport): void {
  console.log('\n=== Reviewer seed summary ===');
  console.log(`mode:                ${isApply ? 'APPLY' : 'dry run'}`);
  console.log(`project:             ${PROJECT_ID}${IS_EMULATOR ? ' (emulator)' : ''}`);
  console.log(`assignment:          ${report.assignmentId ?? 'not staged'}`);
  console.log(
    `  created/reused:    ${
      report.assignmentCreated
        ? 'created'
        : report.assignmentRepointed
          ? 're-pointed'
          : report.assignmentReused
            ? 'reused'
            : 'n/a'
    }`
  );
  console.log(`  prompt:            ${report.promptText ?? 'n/a'} [${report.promptCategory ?? '-'}]`);
  console.log(`  stale expired:     ${report.staleExpired}`);
  console.log(`partner A response:  ${report.responseSeeded ? `seeded/present (score ${PARTNER_A_SCORE})` : 'NOT seeded'}`);
  console.log(`premium:             ${report.subscriptionWritten ? 'subscription doc + couple mirror' : 'NOT written'}`);
  console.log(`claims set:          ${report.claimsSet} (0 = both already correct)`);
  console.log(`hearth completions:  ${report.completionsCount}`);
  console.log(`explore history:     ${report.exploreCount}`);
  if (report.warnings.length > 0) {
    console.log(`warnings:            ${report.warnings.length} (see WARN lines above)`);
  }
  if (!isApply) {
    console.log('\nRe-run with --apply to write.');
  }
}

async function main(): Promise<void> {
  const args = parseSeedReviewerArgs(process.argv);
  isApply = args.apply;
  requestedPromptId = args.promptId;

  console.log(
    isApply
      ? 'Seeding reviewer demo couple (APPLY mode — writing)'
      : 'Seeding reviewer demo couple (dry run — pass --apply to write)'
  );
  console.log(`Prompt id: ${requestedPromptId}`);

  const modules = await loadModules();
  const { db } = modules;
  const report = newReport();

  const prompt = await loadReviewPrompt(db, requestedPromptId);
  await warnIfNoDeepener(db, prompt, report);

  const couple = await findDemoCouple(db);

  const { assignmentId, assignmentData } = await ensureTodayAssignment(
    db,
    modules,
    couple,
    prompt,
    report
  );
  if (assignmentId && assignmentData) {
    await seedPartnerAResponse(db, couple, assignmentId, assignmentData, report);
  }

  await ensureDemoPremium(db, couple, report);
  await ensureCoupleClaims(modules, couple, report);
  await reportBrowsableHistory(db, couple, report);

  printSummary(report);

  if (!report.assignmentId || !report.responseSeeded) {
    console.error('\nReview path is NOT fully staged — resolve the warnings above before submitting.');
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Reviewer seed failed:', message);
      process.exit(1);
    });
}
