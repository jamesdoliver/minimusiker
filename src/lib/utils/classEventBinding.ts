/**
 * Decides whether a client-supplied class_id may be used against a given event.
 *
 * The parent audio endpoint authorizes the eventId but historically accepted any
 * classId, which let a logged-in parent pull another school's recordings (the
 * audio file records carry absolute R2 keys, so scoping paths by event was not
 * enough). This is the decision half of that gate, kept pure so it can be tested
 * without Airtable.
 */

export interface ClassEventRecord {
  /** Record ids from the Class's linked `event_id` field. */
  eventRecordIds: string[];
  /** Free-text booking id kept on legacy classes that predate the link. */
  legacyBookingId?: string;
}

export interface ClassEventTarget {
  /** Airtable record id of the resolved Event. */
  id: string;
  event_id?: string;
  legacy_booking_id?: string;
}

export function classBelongsToEvent(
  classRecords: ClassEventRecord[],
  event: ClassEventTarget,
  bookingSimplybookId?: string
): boolean {
  // An unresolvable class_id is not an authorization failure: it yields no audio
  // files, and every R2 path the caller builds is scoped to the caller's own
  // event. Rejecting here would lock out parents whose still-valid session
  // carries a class_id that has since been deleted.
  if (classRecords.length === 0) {
    return true;
  }

  const legacyIdentifiers = new Set(
    [event.event_id, event.legacy_booking_id, bookingSimplybookId].filter(
      (value): value is string => !!value
    )
  );

  return classRecords.some((record) => {
    if (record.eventRecordIds.length > 0) {
      // An explicit link is authoritative — never let a stale legacy booking id
      // override it, or a class linked to another event would be accepted here.
      return record.eventRecordIds.includes(event.id);
    }
    return !!record.legacyBookingId && legacyIdentifiers.has(record.legacyBookingId);
  });
}
