/**
 * Push reworded question text from the seed files to the live `prompts`
 * collection.
 *
 * Run with: npx ts-node src/scripts/syncPromptText.ts           (dry run)
 *           npx ts-node src/scripts/syncPromptText.ts --apply   (writes)
 *
 * Use this, not seedPrompts.ts, for wording changes: seeding overwrites whole
 * documents and resets their metrics and created_at. This touches `text` only,
 * and only where it differs. Missing prompts are reported, never created.
 * Past assignments and completions keep the wording the couple answered.
 */

import * as admin from 'firebase-admin';
import * as fs from 'fs';
import * as path from 'path';

if (process.env.FIRESTORE_EMULATOR_HOST) {
  admin.initializeApp({ projectId: 'closer-app-dev' });
} else {
  admin.initializeApp({ credential: admin.credential.applicationDefault() });
}

const db = admin.firestore();
const DATA_DIR = path.join(__dirname, '../../../data');
const PROMPT_FILES = ['seed-prompts-v5.json', 'seed-prompts-v6.json'];
const BATCH_LIMIT = 400; // stay under Firestore's 500-writes-per-batch cap

async function syncPromptText(apply: boolean): Promise<void> {
  const seeds: Array<{ id: string; text: string }> = PROMPT_FILES.flatMap(
    (file) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf-8')).prompts
  );
  const snapshot = await db.collection('prompts').get();
  const live = new Map(snapshot.docs.map((doc) => [doc.id, doc]));

  const missing = seeds.filter((seed) => !live.has(seed.id));
  const changed = seeds.filter(
    (seed) => live.has(seed.id) && live.get(seed.id)!.data().text !== seed.text
  );

  for (const { id } of missing) console.log(`MISSING ${id} (not in Firestore, skipped)`);
  for (const { id, text } of changed) {
    console.log(`${id}\n  - ${live.get(id)!.data().text}\n  + ${text}`);
  }
  console.log(`${seeds.length} checked, ${changed.length} to update, ${missing.length} missing`);

  if (!apply) {
    console.log('Dry run complete. Re-run with --apply to write.');
    return;
  }
  for (let i = 0; i < changed.length; i += BATCH_LIMIT) {
    const batch = db.batch();
    for (const { id, text } of changed.slice(i, i + BATCH_LIMIT)) {
      batch.update(live.get(id)!.ref, {
        text,
        updated_at: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
  }
  console.log(`Updated ${changed.length} prompts.`);
}

syncPromptText(process.argv.includes('--apply'))
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Prompt text sync failed:', err);
    process.exit(1);
  });
