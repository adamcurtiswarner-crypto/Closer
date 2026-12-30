/**
 * Reviewer seed CLI: --prompt parsing, prompt-id resolution, and the
 * today-assignment reuse path. Firestore is mocked; nothing talks to a
 * real project.
 */
import {
  DEFAULT_REVIEW_PROMPT_ID,
  ReviewPromptError,
  assignmentFieldsFromPrompt,
  buildAssignmentDoc,
  decideTodayAssignmentAction,
  loadReviewPrompt,
  parseSeedReviewerArgs,
  partnerANoteForCategory,
  repointMismatchMessage,
  validateResolvedReviewPrompt,
} from '../scripts/seedReviewerCoupleLib';

const SCALE_PROMPT = {
  text: 'How well do you know what makes {partner} laugh right now?',
  hint: null,
  type: 'fun_play',
  category: 'fun_play',
  requires_conversation: false,
  status: 'active',
  response_format: 'scale',
  scale_config: {
    min: 1,
    max: 10,
    low_threshold: 4,
    high_threshold: 9,
    divergence_gap: 4,
    min_label: 'Not well',
    max_label: 'Very well',
  },
};

function mockPromptLookup(
  docs: Record<string, Record<string, unknown> | undefined>
): {
  collection: jest.Mock;
  doc: jest.Mock;
  get: jest.Mock;
} {
  const get = jest.fn();
  const doc = jest.fn((id: string) => ({
    get: async () => {
      get(id);
      const data = docs[id];
      return {
        exists: data !== undefined,
        id,
        data: () => data,
      };
    },
  }));
  const collection = jest.fn((name: string) => {
    if (name !== 'prompts') {
      throw new Error(`unexpected collection ${name}`);
    }
    return { doc };
  });
  return { collection, doc, get };
}

describe('parseSeedReviewerArgs', () => {
  it('defaults the prompt id to V6-FUN-05 when --prompt is omitted', () => {
    expect(parseSeedReviewerArgs(['node', 'seedReviewerCouple.ts'])).toEqual({
      apply: false,
      promptId: 'V6-FUN-05',
    });
    expect(DEFAULT_REVIEW_PROMPT_ID).toBe('V6-FUN-05');
  });

  it('parses --prompt X and keeps --apply', () => {
    expect(
      parseSeedReviewerArgs(['node', 'seedReviewerCouple.ts', '--apply', '--prompt', 'V6-APT-02'])
    ).toEqual({
      apply: true,
      promptId: 'V6-APT-02',
    });
  });

  it('parses --prompt=X', () => {
    expect(
      parseSeedReviewerArgs(['node', 'seedReviewerCouple.ts', '--prompt=V5-AFF-02'])
    ).toEqual({
      apply: false,
      promptId: 'V5-AFF-02',
    });
  });

  it('fails clearly when --prompt is missing a value', () => {
    expect(() => parseSeedReviewerArgs(['node', 'seedReviewerCouple.ts', '--prompt'])).toThrow(
      ReviewPromptError
    );
    expect(() => parseSeedReviewerArgs(['node', 'seedReviewerCouple.ts', '--prompt='])).toThrow(
      /--prompt/
    );
    expect(() =>
      parseSeedReviewerArgs(['node', 'seedReviewerCouple.ts', '--prompt', '--apply'])
    ).toThrow(/--prompt/);
  });
});

describe('validateResolvedReviewPrompt', () => {
  it('accepts an active scale prompt', () => {
    expect(() => validateResolvedReviewPrompt('V6-FUN-05', true, SCALE_PROMPT)).not.toThrow();
  });

  it('fails when the prompt document is missing', () => {
    expect(() => validateResolvedReviewPrompt('NO-SUCH', false, undefined)).toThrow(
      /not found.*document ID/i
    );
  });

  it('fails when the prompt is not active', () => {
    expect(() =>
      validateResolvedReviewPrompt('V6-FUN-05', true, { ...SCALE_PROMPT, status: 'retired' })
    ).toThrow(/not active/);
  });

  it('fails when the prompt is not a scored scale prompt', () => {
    expect(() =>
      validateResolvedReviewPrompt('V4-TEXT-01', true, {
        ...SCALE_PROMPT,
        response_format: 'text',
      })
    ).toThrow(/scored \(scale\)/);
  });
});

describe('loadReviewPrompt', () => {
  it('loads the prompt by Firestore document ID, not a nested id field', async () => {
    const lookup = mockPromptLookup({ 'V6-FUN-05': SCALE_PROMPT });
    const db = { collection: lookup.collection };

    const resolved = await loadReviewPrompt(db, 'V6-FUN-05');

    expect(lookup.collection).toHaveBeenCalledWith('prompts');
    expect(lookup.doc).toHaveBeenCalledWith('V6-FUN-05');
    expect(resolved).toEqual({ id: 'V6-FUN-05', data: SCALE_PROMPT });
  });

  it('does not fall back to another prompt when the requested ID is missing', async () => {
    const lookup = mockPromptLookup({
      'V6-APT-02': { ...SCALE_PROMPT, category: 'appreciation_trust' },
    });
    const db = { collection: lookup.collection };

    await expect(loadReviewPrompt(db, 'V6-FUN-05')).rejects.toThrow(/not found/);
    expect(lookup.doc).toHaveBeenCalledTimes(1);
    expect(lookup.doc).toHaveBeenCalledWith('V6-FUN-05');
  });

  it('rejects an inactive prompt without substituting another', async () => {
    const lookup = mockPromptLookup({
      'V6-FUN-05': { ...SCALE_PROMPT, status: 'draft' },
    });
    await expect(loadReviewPrompt({ collection: lookup.collection }, 'V6-FUN-05')).rejects.toThrow(
      /not active/
    );
  });

  it('rejects a non-scale prompt without substituting another', async () => {
    const lookup = mockPromptLookup({
      'V6-FUN-05': { ...SCALE_PROMPT, response_format: 'text' },
    });
    await expect(loadReviewPrompt({ collection: lookup.collection }, 'V6-FUN-05')).rejects.toThrow(
      /scored \(scale\)/
    );
  });
});

describe('buildAssignmentDoc', () => {
  it('uses the resolved prompt id and text for the seeded daily assignment', () => {
    const assignment = buildAssignmentDoc('couple-1', 'V6-FUN-05', SCALE_PROMPT, '2026-12-30');
    expect(assignment.prompt_id).toBe('V6-FUN-05');
    expect(assignment.prompt_text).toBe(SCALE_PROMPT.text);
    expect(assignment.category).toBe('fun_play');
    expect(assignment.response_format).toBe('scale');
    expect(assignment.assignment_kind).toBe('daily');
    expect(assignment.couple_id).toBe('couple-1');
    expect(assignment.assigned_date).toBe('2026-12-30');
  });
});

describe('decideTodayAssignmentAction', () => {
  it('creates when today has no daily assignment', () => {
    expect(
      decideTodayAssignmentAction({
        existing: null,
        requestedPromptId: 'V6-FUN-05',
        partnerBResponded: false,
      })
    ).toEqual({ action: 'create' });
  });

  it('reuses today\'s assignment when it already uses the requested prompt', () => {
    expect(
      decideTodayAssignmentAction({
        existing: {
          prompt_id: 'V6-FUN-05',
          status: 'partial',
          assignment_kind: 'daily',
          response_format: 'scale',
        },
        requestedPromptId: 'V6-FUN-05',
        partnerBResponded: false,
      })
    ).toEqual({ action: 'reuse' });
  });

  it('re-points today\'s reviewer assignment when it uses a different prompt', () => {
    expect(
      decideTodayAssignmentAction({
        existing: {
          prompt_id: 'V6-APT-02',
          status: 'partial',
          assignment_kind: 'daily',
          response_format: 'scale',
        },
        requestedPromptId: 'V6-FUN-05',
        partnerBResponded: false,
      })
    ).toEqual({ action: 'repoint', existingPromptId: 'V6-APT-02' });
  });

  it('refuses to re-point when Partner B has already answered a different prompt', () => {
    expect(
      decideTodayAssignmentAction({
        existing: {
          prompt_id: 'V6-APT-02',
          status: 'partial',
          assignment_kind: 'daily',
          response_format: 'scale',
        },
        requestedPromptId: 'V6-FUN-05',
        partnerBResponded: true,
      })
    ).toEqual({ action: 'refuse-partner-b', existingPromptId: 'V6-APT-02' });
  });

  it('keeps the completed-assignment skip even when the prompt differs', () => {
    expect(
      decideTodayAssignmentAction({
        existing: {
          prompt_id: 'V6-APT-02',
          status: 'completed',
          assignment_kind: 'daily',
          response_format: 'scale',
        },
        requestedPromptId: 'V6-FUN-05',
        partnerBResponded: true,
      })
    ).toEqual({ action: 'skip-completed' });
  });
});

describe('assignmentFieldsFromPrompt', () => {
  it('copies the resolved prompt onto an existing assignment payload', () => {
    expect(assignmentFieldsFromPrompt('V6-FUN-05', SCALE_PROMPT)).toEqual({
      prompt_id: 'V6-FUN-05',
      prompt_text: SCALE_PROMPT.text,
      prompt_hint: null,
      prompt_type: 'fun_play',
      requires_conversation: false,
      category: 'fun_play',
      response_format: 'scale',
      scale_config: SCALE_PROMPT.scale_config,
    });
  });
});

describe('repointMismatchMessage', () => {
  it('names both prompt ids and the assignment so the operator can act', () => {
    const message = repointMismatchMessage('asg-1', 'V6-APT-02', 'V6-FUN-05');
    expect(message).toContain('asg-1');
    expect(message).toContain('V6-APT-02');
    expect(message).toContain('V6-FUN-05');
  });
});

describe('partnerANoteForCategory', () => {
  it('returns the fun_play note for the default screenshot prompt category', () => {
    expect(partnerANoteForCategory('fun_play')).toMatch(/laughing more this month/);
  });
});
