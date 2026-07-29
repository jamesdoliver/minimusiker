import { NextResponse } from 'next/server';

/**
 * Byte-identical to the body the already-correct teacher routes return for an
 * event that does not exist (see api/teacher/events/[eventId]/route.ts), so a
 * foreign event is indistinguishable from a missing one.
 */
export const TEACHER_EVENT_NOT_FOUND =
  'Event not found or you do not have access to this event';

type TeacherSessionLike = { email?: string } | null;

export type TeacherEventAuth =
  | { ok: true; email: string }
  | { ok: false; response: NextResponse };

/**
 * Authorization gate for teacher routes that take an eventId from the path.
 *
 * Returns `{ ok: true, email }` when the caller may proceed — the email is
 * normalized, so callers should prefer it over `session.email`. Otherwise it
 * returns the response to send. Deliberately 404 rather than 403: a 403 would
 * confirm the event exists.
 *
 * The access check is injected so this stays unit-testable without Airtable;
 * routes pass `teacherService.teacherHasEventAccess`. A throwing check is
 * propagated rather than swallowed — an Airtable outage must surface as a 500,
 * not masquerade as a clean authorization denial.
 */
export async function requireTeacherEvent(
  session: TeacherSessionLike,
  eventId: string,
  hasEventAccess: (email: string, eventId: string) => Promise<boolean>
): Promise<TeacherEventAuth> {
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    };
  }

  // A blank session email must never match a booking with a blank contact email.
  const email = session.email?.trim().toLowerCase();
  if (!email) {
    return { ok: false, response: notFound() };
  }

  if (await hasEventAccess(email, eventId)) {
    return { ok: true, email };
  }

  return { ok: false, response: notFound() };
}

function notFound(): NextResponse {
  return NextResponse.json({ error: TEACHER_EVENT_NOT_FOUND }, { status: 404 });
}
