/**
 * Targeted starter scale-label sync: the update payload may touch only
 * scale_config.min_label and scale_config.max_label, and a dry run writes
 * nothing.
 */
import * as path from 'path';
import {
  STARTER_SCALE_LABELS,
  buildScaleLabelUpdate,
  loadStarterScaleLabels,
  syncStarterScaleLabels,
} from '../scripts/syncStarterScaleLabels';

describe('buildScaleLabelUpdate', () => {
  it('writes only the two nested label fields with the given values', () => {
    const payload = buildScaleLabelUpdate('Not well', 'Very well');
    expect(Object.keys(payload).sort()).toEqual([
      'scale_config.max_label',
      'scale_config.min_label',
    ]);
    expect(payload).toEqual({
      'scale_config.min_label': 'Not well',
      'scale_config.max_label': 'Very well',
    });
  });
});

describe('loadStarterScaleLabels', () => {
  it('reads the seven starter labels from the seed JSON', () => {
    const dataDir = path.join(__dirname, '../../../data');
    const labels = loadStarterScaleLabels(dataDir);
    expect(labels).toHaveLength(7);
    expect(labels.map((row) => row.id).sort()).toEqual(
      Object.keys(STARTER_SCALE_LABELS).sort()
    );
    for (const row of labels) {
      expect(row.minLabel).toBe(STARTER_SCALE_LABELS[row.id].minLabel);
      expect(row.maxLabel).toBe(STARTER_SCALE_LABELS[row.id].maxLabel);
    }
  });
});

describe('syncStarterScaleLabels', () => {
  const targets = [
    { id: 'V6-FUN-05', minLabel: 'Not well', maxLabel: 'Very well' },
    { id: 'V5-AFF-02', minLabel: 'Not warm', maxLabel: 'Very warm' },
  ];

  it('dry-run writes nothing even when live labels differ', async () => {
    const updateDoc = jest.fn();
    const result = await syncStarterScaleLabels({
      apply: false,
      targets,
      getLiveLabels: async (id) =>
        id === 'V6-FUN-05'
          ? { minLabel: 'Struggling', maxLabel: 'Thriving' }
          : { minLabel: 'Struggling', maxLabel: 'Thriving' },
      updateDoc,
    });

    expect(updateDoc).not.toHaveBeenCalled();
    expect(result.updated).toBe(0);
    expect(result.wouldUpdate).toBe(2);
  });

  it('apply writes only the two label fields for prompts whose labels differ', async () => {
    const updateDoc = jest.fn().mockResolvedValue(undefined);
    await syncStarterScaleLabels({
      apply: true,
      targets,
      getLiveLabels: async (id) =>
        id === 'V6-FUN-05'
          ? { minLabel: 'Struggling', maxLabel: 'Thriving' }
          : { minLabel: 'Not warm', maxLabel: 'Very warm' },
      updateDoc,
    });

    expect(updateDoc).toHaveBeenCalledTimes(1);
    expect(updateDoc).toHaveBeenCalledWith('V6-FUN-05', {
      'scale_config.min_label': 'Not well',
      'scale_config.max_label': 'Very well',
    });
  });
});
