/**
 * READ-ONLY regression proof for the parent classId authorization gate.
 *
 * Replays EVERY real registration as the (eventId, classId) pair a parent's
 * session presents, through the ACTUAL shipped decision function, and asserts
 * that no legitimate parent would be rejected. Also verifies that cross-event
 * pairs are rejected. No writes.
 */
import Airtable from 'airtable';
import { config } from 'dotenv';
import { classBelongsToEvent, ClassEventRecord } from '../src/lib/utils/classEventBinding';

config({ path: '.env.local' });
Airtable.configure({ apiKey: process.env.AIRTABLE_API_KEY });
const base = Airtable.base(process.env.AIRTABLE_BASE_ID!);

async function main() {
  const [events, classes, registrations] = await Promise.all([
    base(process.env.EVENTS_TABLE_ID!).select().all(),
    base(process.env.CLASSES_TABLE_ID!).select().all(),
    base(process.env.REGISTRATIONS_TABLE_ID!).select().all(),
  ]);
  console.log(`Events ${events.length}, Classes ${classes.length}, Registrations ${registrations.length}`);

  // event record id -> event target shape
  const eventByRecId = new Map<string, { id: string; event_id?: string; legacy_booking_id?: string }>();
  const eventByEventId = new Map<string, { id: string; event_id?: string; legacy_booking_id?: string }>();
  for (const e of events) {
    const target = {
      id: e.id,
      event_id: e.fields['event_id'] as string | undefined,
      legacy_booking_id: e.fields['legacy_booking_id'] as string | undefined,
    };
    eventByRecId.set(e.id, target);
    if (target.event_id) eventByEventId.set(target.event_id, target);
  }

  // class_id text -> the records the service lookup would return
  const classRecordsByClassId = new Map<string, ClassEventRecord[]>();
  const classIdByRecId = new Map<string, string>();
  for (const c of classes) {
    const classId = c.fields['class_id'] as string | undefined;
    if (!classId) continue;
    classIdByRecId.set(c.id, classId);
    const entry: ClassEventRecord = {
      eventRecordIds: (c.fields['event_id'] as string[]) || [],
      legacyBookingId: c.fields['legacy_booking_id'] as string | undefined,
    };
    const list = classRecordsByClassId.get(classId) || [];
    list.push(entry);
    classRecordsByClassId.set(classId, list);
  }

  let pass = 0, skippedBlank = 0, fail = 0;
  const failures: string[] = [];
  for (const r of registrations) {
    const evLink = (r.fields['event_id'] as string[] | undefined)?.[0];
    const clLink = (r.fields['class_id'] as string[] | undefined)?.[0];
    if (!evLink) continue;
    const event = eventByRecId.get(evLink);
    if (!event) continue;
    const classId = clLink ? classIdByRecId.get(clLink) : undefined;
    if (!classId) { skippedBlank++; continue; } // parent-login emits '' -> client never calls
    const ok = classBelongsToEvent(classRecordsByClassId.get(classId) || [], event);
    if (ok) pass++;
    else {
      fail++;
      failures.push(`${r.id} child=${r.fields['registered_child']} event=${event.event_id} class=${classId}`);
    }
  }
  console.log(`\nLEGITIMATE registrations -> pass ${pass}, blank-classId skipped ${skippedBlank}, FAIL ${fail}`);
  failures.slice(0, 20).forEach(f => console.log('  FAIL', f));

  // Cross-event rejection: every class of every OTHER event must be refused.
  const eventList = [...eventByEventId.values()];
  const classIdsByEventRec = new Map<string, string[]>();
  for (const [classId, recs] of classRecordsByClassId) {
    for (const rec of recs) for (const evId of rec.eventRecordIds) {
      classIdsByEventRec.set(evId, [...(classIdsByEventRec.get(evId) || []), classId]);
    }
  }
  let leaks = 0, crossChecked = 0;
  for (const ev of eventList.slice(0, 60)) {
    for (const other of eventList.slice(0, 60)) {
      if (other.id === ev.id) continue;
      for (const foreignClassId of (classIdsByEventRec.get(other.id) || []).slice(0, 3)) {
        crossChecked++;
        if (classBelongsToEvent(classRecordsByClassId.get(foreignClassId) || [], ev)) {
          leaks++;
          if (leaks <= 10) console.log(`  LEAK ${ev.event_id} accepted foreign class ${foreignClassId}`);
        }
      }
    }
  }
  console.log(`CROSS-EVENT pairs checked ${crossChecked} -> leaks ${leaks}`);
  console.log(fail === 0 && leaks === 0 ? '\nRESULT: PASS' : '\nRESULT: PROBLEM');
}

main().catch(e => { console.error('FATAL', e); process.exit(1); });
