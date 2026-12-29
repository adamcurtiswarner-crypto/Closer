/**
 * Push starter scale end-labels from the seed files to the live `prompts`
 * collection.
 *
 * From the functions/ directory:
 *   npx ts-node src/scripts/syncStarterScaleLabels.ts           (dry run)
 *   npx ts-node src/scripts/syncStarterScaleLabels.ts --apply   (writes)
 *
 * For the emulator, set FIRESTORE_EMULATOR_HOST=localhost:8080.
 * For a real project, application-default credentials are used — do not run
 * against production unless you intend to write. Default is dry-run.
 *
 * Use this, not seedPrompts.ts, for label changes: seeding overwrites whole
 * documents and resets their metrics and created_at. This updates ONLY
 * scale_config.min_label and scale_config.max_label (dot-path) on the seven
 * starter prompt ids, and only where the live labels differ. Missing prompts
 * are reported, never created. Text, metrics, and every other field stay put.
 */

import * as fs from 'fs';
import * as path from 'path';

export const STARTER_SCALE_LABELS: Readonly<
  Record<string, { minLabel: string; maxLabel: string }>
> = {
  'V6-FUN-05': { minLabel: 'Not well', maxLabel: 'Very well' },
  'V5-AFF-02': { minLabel: 'Not warm', maxLabel: 'Very warm' },
  'V6-FUT-02': { minLabel: 'Rarely', maxLabel: 'Almost always' },
  'V6-APT-02': { minLabel: 'Rarely', maxLabel: 'Almost always' },
  'V6-EVD-02': { minLabel: 'Rarely', maxLabel: 'Almost always' },
  'V6-FUN-12': { minLabel: 'Not much', maxLabel: 'A lot' },
  'V6-INT-04': { minLabel: 'Rarely', maxLabel: 'Almost always' },
};

export interface StarterScaleLabel {
  id: string;
  minLabel: string;
  maxLabel: string;
}

export interface ScaleLabelUpdate {
  'scale_config.min_label': string;
  'scale_config.max_label': string;
}

export interface LiveScaleLabels {
  minLabel?: string;
  maxLabel?: string;
}

export interface SyncStarterScaleLabelsResult {
  checked: number;
  wouldUpdate: number;
  updated: number;
  missing: number;
  unchanged: number;
}

const DATA_DIR = path.join(__dirname, '../../../data');
const PROMPT_FILES = ['seed-prompts-v5.json', 'seed-prompts-v6.json'];

/** Dot-path payload: only the two nested label fields, nothing else. */
export function buildScaleLabelUpdate(
  minLabel: string,
  maxLabel: string
): ScaleLabelUpdate {
  return {
    'scale_config.min_label': minLabel,
    'scale_config.max_label': maxLabel,
  };
}

/**
 * Load the seven starter labels from seed JSON and refuse to proceed if a
 * seed row drifted from the expected wording.
 */
export function loadStarterScaleLabels(dataDir: string = DATA_DIR): StarterScaleLabel[] {
  const byId = new Map<string, { scale_config?: { min_label?: string; max_label?: string } }>();
  for (const file of PROMPT_FILES) {
    const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf-8')) as {
      prompts: Array<{ id: string; scale_config?: { min_label?: string; max_label?: string } }>;
    };
    for (const prompt of parsed.prompts) {
      byId.set(prompt.id, prompt);
    }
  }

  return Object.entries(STARTER_SCALE_LABELS).map(([id, expected]) => {
    const prompt = byId.get(id);
    const minLabel = prompt?.scale_config?.min_label;
    const maxLabel = prompt?.scale_config?.max_label;
    if (!minLabel || !maxLabel) {
      throw new Error(`Starter prompt ${id} is missing scale labels in seed JSON`);
    }
    if (minLabel !== expected.minLabel || maxLabel !== expected.maxLabel) {
      throw new Error(
        `Starter prompt ${id} seed labels "${minLabel}" / "${maxLabel}" ` +
          `do not match expected "${expected.minLabel}" / "${expected.maxLabel}"`
      );
    }
    return { id, minLabel, maxLabel };
  });
}

export async function syncStarterScaleLabels(options: {
  apply: boolean;
  targets: StarterScaleLabel[];
  getLiveLabels: (id: string) => Promise<LiveScaleLabels | null>;
  updateDoc: (id: string, payload: ScaleLabelUpdate) => Promise<void>;
}): Promise<SyncStarterScaleLabelsResult> {
  const { apply, targets, getLiveLabels, updateDoc } = options;
  let wouldUpdate = 0;
  let updated = 0;
  let missing = 0;
  let unchanged = 0;

  for (const target of targets) {
    const live = await getLiveLabels(target.id);
    if (!live) {
      missing += 1;
      console.log(`MISSING ${target.id} (not in Firestore, skipped)`);
      continue;
    }
    if (live.minLabel === target.minLabel && live.maxLabel === target.maxLabel) {
      unchanged += 1;
      continue;
    }

    wouldUpdate += 1;
    const payload = buildScaleLabelUpdate(target.minLabel, target.maxLabel);
    console.log(
      `${target.id}\n  - ${live.minLabel ?? '(none)'} / ${live.maxLabel ?? '(none)'}` +
        `\n  + ${target.minLabel} / ${target.maxLabel}`
    );
    if (apply) {
      await updateDoc(target.id, payload);
      updated += 1;
    }
  }

  console.log(
    `${targets.length} checked, ${wouldUpdate} to update, ${unchanged} unchanged, ${missing} missing`
  );
  if (!apply) {
    console.log('Dry run complete. Re-run with --apply to write.');
  } else {
    console.log(`Updated ${updated} prompts.`);
  }

  return {
    checked: targets.length,
    wouldUpdate,
    updated,
    missing,
    unchanged,
  };
}

async function runFromCli(apply: boolean): Promise<void> {
  const admin = await import('firebase-admin');
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    admin.initializeApp({ projectId: 'closer-app-dev' });
  } else {
    admin.initializeApp({ credential: admin.credential.applicationDefault() });
  }

  const db = admin.firestore();
  const targets = loadStarterScaleLabels();
  await syncStarterScaleLabels({
    apply,
    targets,
    getLiveLabels: async (id) => {
      const snap = await db.collection('prompts').doc(id).get();
      if (!snap.exists) return null;
      const scale = snap.data()?.scale_config as
        | { min_label?: string; max_label?: string }
        | undefined;
      return {
        minLabel: scale?.min_label,
        maxLabel: scale?.max_label,
      };
    },
    updateDoc: async (id, payload) => {
      await db.collection('prompts').doc(id).update({
        'scale_config.min_label': payload['scale_config.min_label'],
        'scale_config.max_label': payload['scale_config.max_label'],
      });
    },
  });
}

if (require.main === module) {
  runFromCli(process.argv.includes('--apply'))
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Starter scale label sync failed:', err);
      process.exit(1);
    });
}
