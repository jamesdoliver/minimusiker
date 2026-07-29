/**
 * @jest-environment node
 */
import { requireTeacherEvent, TEACHER_EVENT_NOT_FOUND } from './requireTeacherEvent';

describe('requireTeacherEvent', () => {
  const allow = async () => true;
  const deny = async () => false;

  it('returns 401 when there is no session', async () => {
    const auth = await requireTeacherEvent(null, 'evt_x_abc123', allow);
    expect(auth.ok).toBe(false);
    if (auth.ok) throw new Error('expected denial');
    expect(auth.response.status).toBe(401);
    await expect(auth.response.json()).resolves.toEqual({ error: 'Unauthorized' });
  });

  it('allows a teacher who owns the event and returns the normalized email', async () => {
    const auth = await requireTeacherEvent(
      { email: ' Teacher@Example.com ' },
      'evt_x_abc123',
      allow
    );
    expect(auth.ok).toBe(true);
    if (!auth.ok) throw new Error('expected access');
    expect(auth.email).toBe('teacher@example.com');
  });

  it('returns 404 — not 403 — when the teacher does not own the event', async () => {
    // 403 would confirm the event exists; the body must be byte-identical to the
    // one the already-correct routes return for a genuinely unknown event.
    const auth = await requireTeacherEvent(
      { email: 'teacher@example.com' },
      'evt_someone_elses_event_abc123',
      deny
    );
    if (auth.ok) throw new Error('expected denial');
    expect(auth.response.status).toBe(404);
    await expect(auth.response.json()).resolves.toEqual({ error: TEACHER_EVENT_NOT_FOUND });
    expect(TEACHER_EVENT_NOT_FOUND).toBe(
      'Event not found or you do not have access to this event'
    );
  });

  it('denies a session with a blank email without consulting the access check', async () => {
    // An empty session email must never match a booking whose contact email is blank.
    const checker = jest.fn(async () => true);
    for (const email of ['', '   ', undefined]) {
      const auth = await requireTeacherEvent(
        { email: email as string | undefined },
        'evt_x_abc123',
        checker
      );
      expect(auth.ok).toBe(false);
      if (auth.ok) throw new Error('expected denial');
      expect(auth.response.status).toBe(404);
    }
    expect(checker).not.toHaveBeenCalled();
  });

  it('passes the normalized email and the event id to the access check', async () => {
    const checker = jest.fn(async () => true);
    await requireTeacherEvent({ email: ' Teacher@Example.com ' }, 'evt_x_abc123', checker);
    expect(checker).toHaveBeenCalledWith('teacher@example.com', 'evt_x_abc123');
  });

  it('propagates a failing access check rather than reporting "not found"', async () => {
    // An Airtable outage must surface as a 500 from the route's own catch,
    // not be disguised as a clean authorization denial.
    const boom = async () => {
      throw new Error('Airtable unavailable');
    };
    await expect(
      requireTeacherEvent({ email: 'teacher@example.com' }, 'evt_x_abc123', boom)
    ).rejects.toThrow('Airtable unavailable');
  });
});
