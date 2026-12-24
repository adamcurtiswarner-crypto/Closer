/**
 * assigned_date is the user-local calendar day. Querying only UTC today and
 * yesterday missed assignments whose local date was already tomorrow.
 */

import { reminderAssignedDateFloor } from '../notifications';

describe('reminderAssignedDateFloor', () => {
  it('looks back two UTC days so local dates ahead of UTC still match', () => {
    // 2026-12-24 21:00 UTC is already 2026-12-25 in UTC+10.
    const now = new Date('2026-12-24T21:00:00Z');
    expect(reminderAssignedDateFloor(now)).toBe('2026-12-22');
  });

  it('still includes UTC yesterday for morning reminders', () => {
    const now = new Date('2026-12-24T08:00:00Z');
    expect(reminderAssignedDateFloor(now) <= '2026-12-23').toBe(true);
  });
});
