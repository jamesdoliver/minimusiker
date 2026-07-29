import { classBelongsToEvent, ClassEventRecord } from './classEventBinding';

const EVENT = {
  id: 'recEventA',
  event_id: 'evt_school_a_minimusiker_20260618_aaaaaa',
  legacy_booking_id: '1772',
};

const linked = (recordEventIds: string[], legacyBookingId?: string): ClassEventRecord => ({
  eventRecordIds: recordEventIds,
  legacyBookingId,
});

describe('classBelongsToEvent', () => {
  it('allows a class linked to the event', () => {
    expect(classBelongsToEvent([linked(['recEventA'])], EVENT)).toBe(true);
  });

  it('rejects a class linked to a different event', () => {
    expect(classBelongsToEvent([linked(['recEventB'])], EVENT)).toBe(false);
  });

  it('allows when the class id resolves to nothing', () => {
    // A deleted/renamed class must not lock out a parent whose 7-day session still
    // carries the old class_id: an unresolvable class yields no audio files anyway,
    // and every R2 path the route builds is scoped to the parent's own event.
    expect(classBelongsToEvent([], EVENT)).toBe(true);
  });

  it('allows an unlinked legacy class whose booking id matches the event', () => {
    expect(classBelongsToEvent([linked([], '1772')], EVENT)).toBe(true);
    expect(
      classBelongsToEvent([linked([], 'evt_school_a_minimusiker_20260618_aaaaaa')], EVENT)
    ).toBe(true);
  });

  it('allows an unlinked legacy class matching the simplybook id', () => {
    expect(classBelongsToEvent([linked([], 'M-65519a')], EVENT, 'M-65519a')).toBe(true);
  });

  it('ignores a stale legacy booking id when the class is linked elsewhere', () => {
    // The legacy clause must not override an explicit link, or a class linked to
    // event B but carrying event A's old booking id would leak B's audio to A.
    expect(classBelongsToEvent([linked(['recEventB'], '1772')], EVENT)).toBe(false);
  });

  it('allows when any of several classes sharing a class_id matches', () => {
    expect(classBelongsToEvent([linked(['recEventB']), linked(['recEventA'])], EVENT)).toBe(true);
  });

  it('rejects when none of several classes sharing a class_id matches', () => {
    expect(classBelongsToEvent([linked(['recEventB']), linked(['recEventC'])], EVENT)).toBe(false);
  });

  it('does not match a blank legacy booking id against a blank event field', () => {
    const eventWithoutLegacy = { id: 'recEventA', event_id: 'evt_x_aaaaaa' };
    expect(classBelongsToEvent([linked([], '')], eventWithoutLegacy)).toBe(false);
    expect(classBelongsToEvent([linked([], undefined)], eventWithoutLegacy)).toBe(false);
  });
});
