jest.mock('firebase-admin', () => ({
  initializeApp: jest.fn(),
  firestore: Object.assign(jest.fn(), {
    Timestamp: {
      fromDate: (d: Date) => ({ toDate: () => d }),
    },
  }),
}));

jest.mock('@google-cloud/bigquery', () => ({
  BigQuery: jest.fn(),
}));

jest.mock('../shared', () => ({
  APP_NAME: 'Stoke',
  db: {},
  logEvent: jest.fn(),
  notifyCoupleMembers: jest.fn(),
  reportError: jest.fn(),
  runScheduled: jest.fn(),
}));

import { toBigQueryEventRow } from '../analytics';

describe('toBigQueryEventRow', () => {
  it('nulls user_id, couple_id, and session_id on export rows', () => {
    const timestamp = new Date('2026-09-01T12:00:00Z');
    const createdAt = new Date('2026-09-01T12:00:01Z');

    const row = toBigQueryEventRow('evt-1', {
      event_name: 'prompt_viewed',
      user_id: 'user-a',
      couple_id: 'couple-1',
      session_id: 'sess-9',
      properties: { assignment_id: 'asg-1' },
      platform: 'ios',
      app_version: '1.0.0',
      timestamp: { toDate: () => timestamp },
      date: '2026-09-01',
      week: '2026-W36',
      created_at: { toDate: () => createdAt },
    });

    expect(row).toEqual({
      id: 'evt-1',
      event_name: 'prompt_viewed',
      user_id: null,
      couple_id: null,
      properties: JSON.stringify({ assignment_id: 'asg-1' }),
      platform: 'ios',
      app_version: '1.0.0',
      session_id: null,
      timestamp,
      date: '2026-09-01',
      week: '2026-W36',
      created_at: createdAt,
    });
  });

  it('keeps identifiers null even when the source event omitted them', () => {
    const row = toBigQueryEventRow('evt-2', { event_name: 'session_started' });
    expect(row.user_id).toBeNull();
    expect(row.couple_id).toBeNull();
    expect(row.session_id).toBeNull();
  });

  it('strips emotional_response and response_id from object properties', () => {
    const sourceProperties = {
      assignment_id: 'asg-1',
      emotional_response: 'positive',
      response_id: 'resp-9',
      category: 'daily',
    };

    const row = toBigQueryEventRow('evt-3', {
      event_name: 'emotional_response_submitted',
      properties: sourceProperties,
    });

    expect(JSON.parse(row.properties as string)).toEqual({
      assignment_id: 'asg-1',
      category: 'daily',
    });
    expect(row.properties).not.toContain('emotional_response');
    expect(row.properties).not.toContain('response_id');
    expect(sourceProperties).toEqual({
      assignment_id: 'asg-1',
      emotional_response: 'positive',
      response_id: 'resp-9',
      category: 'daily',
    });
  });

  it('strips emotional_response and response_id from serialized JSON properties', () => {
    const row = toBigQueryEventRow('evt-4', {
      event_name: 'prompt_response_submitted',
      properties: JSON.stringify({
        assignment_id: 'asg-2',
        emotional_response: 'neutral',
        response_id: 'resp-4',
        has_photo: true,
      }),
    });

    expect(JSON.parse(row.properties as string)).toEqual({
      assignment_id: 'asg-2',
      has_photo: true,
    });
    expect(row.properties).not.toContain('emotional_response');
    expect(row.properties).not.toContain('response_id');
  });

  it('leaves null, undefined, and non-object properties unchanged', () => {
    expect(toBigQueryEventRow('evt-5', { event_name: 'session_started' }).properties).toBeNull();
    expect(
      toBigQueryEventRow('evt-6', { event_name: 'session_started', properties: null }).properties
    ).toBeNull();
    expect(
      toBigQueryEventRow('evt-7', {
        event_name: 'session_started',
        properties: 'plain-note',
      }).properties
    ).toBe(JSON.stringify('plain-note'));
  });
});
