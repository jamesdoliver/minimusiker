import Airtable from 'airtable';
import crypto from 'crypto';
import {
  generateClassId,
  appendClassIdCollisionSuffix,
  generateFallbackClassId,
} from '@/lib/utils/eventIdentifiers';
import { dedupeClassViews } from '@/lib/utils/eventAggregation';
import { assertReadyEligible } from '@/lib/utils/audioFileInvariants';
import { isSchulsongOnlyEvent } from '@/lib/utils/eventTier';
import {
  Teacher,
  Song,
  AudioFile,
  SongWithAudio,
  TeacherEventView,
  TeacherClassView,
  ClassGroup,
  CreateClassGroupInput,
  UpdateClassGroupInput,
  UpsertSongRequest,
  UpsertClassRequest,
  AudioFileType,
  AudioFileStatus,
  AudioApprovalStatus,
  TeacherInvite,
  AssignedStaffInfo,
  TEACHERS_TABLE_ID,
  SONGS_TABLE_ID,
  AUDIO_FILES_TABLE_ID,
  TEACHER_INVITES_TABLE_ID,
  TEACHERS_FIELD_IDS,
  SONGS_FIELD_IDS,
  AUDIO_FILES_FIELD_IDS,
  TEACHER_INVITES_FIELD_IDS,
  MAGIC_LINK_EXPIRY_MS,
  INVITE_EXPIRY_MS,
} from '@/lib/types/teacher';
import {
  AIRTABLE_FIELD_IDS,
  SCHOOL_BOOKINGS_TABLE_ID,
  SCHOOL_BOOKINGS_FIELD_IDS,
  CLASSES_FIELD_IDS,
  EVENTS_FIELD_IDS,
  SONGS_LINKED_FIELD_IDS,
  AUDIO_FILES_LINKED_FIELD_IDS,
  EVENTS_TABLE_ID,
  CLASSES_TABLE_ID,
  GROUPS_TABLE_ID,
  GROUPS_FIELD_IDS,
  ClassType,
} from '@/lib/types/airtable';
import { getAirtableService } from './airtableService';
import { getR2Service } from './r2Service';

// Table names in Airtable - use table IDs for API calls
const TEACHERS_TABLE = TEACHERS_TABLE_ID; // tblLO2vXcgvNjrJ0T
const SONGS_TABLE = SONGS_TABLE_ID; // tblPjGWQlHuG8jp5X
const AUDIO_FILES_TABLE = AUDIO_FILES_TABLE_ID; // tbloCM4tmH7mYoyXR
const PARENT_JOURNEY_TABLE = 'parent_journey_table';

/**
 * Service for Teacher Portal operations
 * Handles teachers, songs, and audio files
 */
class TeacherService {
  private base: Airtable.Base;
  private static instance: TeacherService;
  private eventsTable: Airtable.Table<any> | null = null;
  private classesTable: Airtable.Table<any> | null = null;
  private groupsTable: Airtable.Table<any> | null = null;

  private constructor() {
    Airtable.configure({
      apiKey: process.env.AIRTABLE_API_KEY!,
    });
    this.base = Airtable.base(process.env.AIRTABLE_BASE_ID!);

    // Initialize normalized tables if feature flag is enabled
    if (this.useNormalizedTables()) {
      this.eventsTable = this.base(EVENTS_TABLE_ID);
      this.classesTable = this.base(CLASSES_TABLE_ID);
    }

    // Groups table is always available (not behind feature flag)
    this.groupsTable = this.base(GROUPS_TABLE_ID);
  }

  public static getInstance(): TeacherService {
    if (!TeacherService.instance) {
      TeacherService.instance = new TeacherService();
    }
    return TeacherService.instance;
  }

  /**
   * Check if normalized tables should be used (feature flag)
   */
  private useNormalizedTables(): boolean {
    return process.env.USE_NORMALIZED_TABLES === 'true';
  }

  /**
   * Ensure normalized tables are initialized (lazy initialization)
   * Called at the start of every method that needs normalized tables
   * to avoid race condition with environment variable loading
   */
  private ensureNormalizedTablesInitialized(): void {
    if (this.useNormalizedTables() && !this.eventsTable) {
      this.eventsTable = this.base(EVENTS_TABLE_ID);
      this.classesTable = this.base(CLASSES_TABLE_ID);
    }
  }

  // =============================================================================
  // TEACHER CRUD OPERATIONS
  // =============================================================================

  /**
   * Transform Airtable record to Teacher interface
   */
  private transformTeacherRecord(record: any): Teacher {
    return {
      id: record.id,
      email: record.fields.email || record.fields[TEACHERS_FIELD_IDS.email] || '',
      name: record.fields.name || record.fields[TEACHERS_FIELD_IDS.name] || '',
      phone: record.fields.phone || record.fields[TEACHERS_FIELD_IDS.phone],
      schoolName: record.fields.school_name || record.fields[TEACHERS_FIELD_IDS.school_name] || '',
      simplybookBookingId:
        record.fields.simplybook_booking_id || record.fields[TEACHERS_FIELD_IDS.simplybook_booking_id],
      magicLinkToken: record.fields.magic_link_token || record.fields[TEACHERS_FIELD_IDS.magic_link_token],
      tokenExpiresAt: record.fields.token_expires_at || record.fields[TEACHERS_FIELD_IDS.token_expires_at],
      linkedEvents: record.fields.linked_events || record.fields[TEACHERS_FIELD_IDS.linked_events],
      createdAt: record.fields.created_at || record.fields[TEACHERS_FIELD_IDS.created_at] || record.createdTime,
      // New fields for portal revamp
      region: record.fields.region || record.fields[TEACHERS_FIELD_IDS.region],
      schoolAddress: record.fields.school_address || record.fields[TEACHERS_FIELD_IDS.school_address],
      schoolPhone: record.fields.school_phone || record.fields[TEACHERS_FIELD_IDS.school_phone],
    };
  }

  /**
   * Get teacher by email address
   */
  async getTeacherByEmail(email: string): Promise<Teacher | null> {
    try {
      const records = await this.base(TEACHERS_TABLE)
        .select({
          filterByFormula: `LOWER({email}) = LOWER('${email.replace(/'/g, "\\'")}')`,
          maxRecords: 1,
        })
        .all();

      if (records.length === 0) {
        return null;
      }

      return this.transformTeacherRecord(records[0]);
    } catch (error) {
      console.error('Error getting teacher by email:', error);
      throw new Error(`Failed to get teacher: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Get teacher by ID
   */
  async getTeacherById(teacherId: string): Promise<Teacher | null> {
    try {
      const record = await this.base(TEACHERS_TABLE).find(teacherId);
      return this.transformTeacherRecord(record);
    } catch (error) {
      console.error('Error getting teacher by ID:', error);
      return null;
    }
  }

  /**
   * Get teacher by magic link token
   */
  async getTeacherByToken(token: string): Promise<Teacher | null> {
    try {
      const records = await this.base(TEACHERS_TABLE)
        .select({
          filterByFormula: `{magic_link_token} = '${token.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
        })
        .all();

      if (records.length === 0) {
        return null;
      }

      return this.transformTeacherRecord(records[0]);
    } catch (error) {
      console.error('Error getting teacher by token:', error);
      return null;
    }
  }

  /**
   * Create a new teacher (typically from SimplyBook webhook)
   */
  async createTeacher(data: {
    email: string;
    name: string;
    phone?: string;
    schoolName: string;
    simplybookBookingId?: string;
    schoolAddress?: string;
    schoolPhone?: string;
    regionRecordId?: string;
    linkedEventId?: string;
  }): Promise<Teacher> {
    try {
      const record = await this.base(TEACHERS_TABLE).create({
        [TEACHERS_FIELD_IDS.email]: data.email,
        [TEACHERS_FIELD_IDS.name]: data.name,
        [TEACHERS_FIELD_IDS.phone]: data.phone,
        [TEACHERS_FIELD_IDS.school_name]: data.schoolName,
        [TEACHERS_FIELD_IDS.simplybook_booking_id]: data.simplybookBookingId,
        [TEACHERS_FIELD_IDS.created_at]: new Date().toISOString(),
        [TEACHERS_FIELD_IDS.school_address]: data.schoolAddress,
        [TEACHERS_FIELD_IDS.school_phone]: data.schoolPhone,
        [TEACHERS_FIELD_IDS.region]: data.regionRecordId ? [data.regionRecordId] : [],
        [TEACHERS_FIELD_IDS.linked_events]: data.linkedEventId ? [data.linkedEventId] : [],
      });

      return this.transformTeacherRecord(record);
    } catch (error) {
      console.error('Error creating teacher:', error);
      throw new Error(`Failed to create teacher: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Generate and store magic link token for teacher
   * Returns the generated token
   */
  async generateMagicLinkToken(teacherId: string): Promise<string> {
    try {
      // Generate secure random token
      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + MAGIC_LINK_EXPIRY_MS).toISOString();

      await this.base(TEACHERS_TABLE).update(teacherId, {
        magic_link_token: token,
        token_expires_at: expiresAt,
      });

      return token;
    } catch (error) {
      console.error('Error generating magic link token:', error);
      throw new Error(`Failed to generate token: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Clear magic link token after use
   */
  async clearMagicLinkToken(teacherId: string): Promise<void> {
    try {
      await this.base(TEACHERS_TABLE).update(teacherId, {
        magic_link_token: '',
        token_expires_at: '',
      });
    } catch (error) {
      console.error('Error clearing magic link token:', error);
    }
  }

  /**
   * Verify magic link token is valid and not expired
   */
  async verifyMagicLinkToken(token: string): Promise<Teacher | null> {
    const teacher = await this.getTeacherByToken(token);

    if (!teacher) {
      return null;
    }

    // Check expiration
    if (teacher.tokenExpiresAt) {
      const expiresAt = new Date(teacher.tokenExpiresAt);
      if (expiresAt < new Date()) {
        // Token expired
        await this.clearMagicLinkToken(teacher.id);
        return null;
      }
    }

    return teacher;
  }

  /**
   * Find or create teacher by email
   * Used when processing SimplyBook webhooks
   */
  async findOrCreateTeacher(data: {
    email: string;
    name: string;
    phone?: string;
    schoolName: string;
    simplybookBookingId?: string;
    schoolAddress?: string;
    schoolPhone?: string;
    regionRecordId?: string;
    eventRecordId?: string;
  }): Promise<Teacher> {
    let teacher = await this.getTeacherByEmail(data.email);

    if (!teacher) {
      // Create new teacher with all data including linked event
      teacher = await this.createTeacher({
        email: data.email,
        name: data.name,
        phone: data.phone,
        schoolName: data.schoolName,
        simplybookBookingId: data.simplybookBookingId,
        schoolAddress: data.schoolAddress,
        schoolPhone: data.schoolPhone,
        regionRecordId: data.regionRecordId,
        linkedEventId: data.eventRecordId,
      });
    } else if (data.eventRecordId) {
      // Teacher exists - link this event to them
      await this.linkEventToTeacher(teacher.id, data.eventRecordId);
    }

    return teacher;
  }

  /**
   * Link an event to an existing teacher
   * Appends the event ID to the teacher's linked_events field
   */
  async linkEventToTeacher(teacherId: string, eventRecordId: string): Promise<void> {
    try {
      // Get current linked events
      const records = await this.base(TEACHERS_TABLE).find(teacherId);
      const currentLinkedEvents = (records.get('linked_events') as string[]) || [];

      // Only add if not already linked
      if (!currentLinkedEvents.includes(eventRecordId)) {
        await this.base(TEACHERS_TABLE).update(teacherId, {
          linked_events: [...currentLinkedEvents, eventRecordId],
        });
      }
    } catch (error) {
      console.error('Error linking event to teacher:', error);
      // Non-blocking - don't throw
    }
  }

  /**
   * Update teacher's school contact information
   * Allows teachers to edit school_address and school_phone fields
   */
  async updateTeacherSchoolInfo(
    teacherEmail: string,
    data: {
      address?: string;
      phone?: string;
    }
  ): Promise<void> {
    try {
      // Find teacher by email
      const teacher = await this.getTeacherByEmail(teacherEmail);

      if (!teacher) {
        // No Teachers record (e.g. admin preview session, or teacher never accepted an invite).
        // The primary update runs via updateSchoolBookingById — skip this legacy sync.
        console.warn(
          `[updateTeacherSchoolInfo] No Teachers record for ${teacherEmail} — skipping Teachers table update`
        );
        return;
      }

      // Build update object using field IDs
      const updateFields: Record<string, string> = {};

      if (data.address !== undefined) {
        updateFields[TEACHERS_FIELD_IDS.school_address] = data.address;
      }

      if (data.phone !== undefined) {
        updateFields[TEACHERS_FIELD_IDS.school_phone] = data.phone;
      }

      // Update teacher record
      await this.base(TEACHERS_TABLE).update(teacher.id, updateFields);
    } catch (error) {
      console.error('Error updating teacher school info:', error);
      throw new Error(`Failed to update school info: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Update school booking information to sync with teacher updates
   * Ensures admin view reflects teacher portal changes
   *
   * This function finds all bookings associated with a teacher's email
   * and updates the school contact information (address/phone) to match
   * what the teacher entered in the portal.
   *
   * Note: Updates ALL bookings (past and future) for data consistency.
   * Silently fails if no bookings found or update fails, to avoid blocking teacher updates.
   */
  async updateSchoolBookingInfo(
    teacherEmail: string,
    data: {
      address?: string;
      phone?: string;
    }
  ): Promise<void> {
    try {
      // Find all school bookings for this teacher's school
      // Use lowercase comparison to handle email case variations
      const bookings = await this.base(SCHOOL_BOOKINGS_TABLE_ID)
        .select({
          filterByFormula: `LOWER({school_contact_email}) = LOWER('${teacherEmail.replace(/'/g, "\\'")}')`,
        })
        .all();

      if (bookings.length === 0) {
        console.warn(`[updateSchoolBookingInfo] No bookings found for teacher: ${teacherEmail}`);
        return;
      }

      // Build update object using field IDs
      const updateFields: Record<string, string> = {};

      if (data.address !== undefined) {
        updateFields[SCHOOL_BOOKINGS_FIELD_IDS.school_address] = data.address;
      }

      if (data.phone !== undefined) {
        updateFields[SCHOOL_BOOKINGS_FIELD_IDS.school_phone] = data.phone;
      }

      // Update all bookings for this school
      console.log(`[updateSchoolBookingInfo] Updating ${bookings.length} booking(s) for ${teacherEmail}`);

      for (const booking of bookings) {
        await this.base(SCHOOL_BOOKINGS_TABLE_ID).update(booking.id, updateFields);
      }

      console.log(`[updateSchoolBookingInfo] Successfully updated ${bookings.length} booking(s)`);
    } catch (error) {
      console.error('[updateSchoolBookingInfo] Error updating school booking info:', error);
      // Don't throw - allow teacher update to succeed even if booking update fails
      // This ensures teachers can always update their portal info
    }
  }

  /**
   * Update a specific school booking's contact information by ID
   * Used when teacher edits address/phone for a specific event
   * Also cascades updates to the linked Events record
   */
  async updateSchoolBookingById(
    bookingId: string,
    data: {
      address?: string;
      phone?: string;
    }
  ): Promise<void>;
  /**
   * Update a specific school booking using raw field IDs
   * Used by admin refresh API to update arbitrary fields
   */
  async updateSchoolBookingById(
    bookingId: string,
    data: Record<string, string | number>
  ): Promise<void>;
  async updateSchoolBookingById(
    bookingId: string,
    data: { address?: string; phone?: string } | Record<string, string | number>
  ): Promise<void> {
    try {
      // Check if this is the semantic interface (has address/phone keys) or raw field IDs
      const isSemanticInterface = 'address' in data || 'phone' in data;

      let updateFields: Record<string, string | number>;
      let cascadeData: { address?: string; phone?: string } | undefined;

      if (isSemanticInterface) {
        // Build update object using field IDs from semantic keys
        updateFields = {};
        const semanticData = data as { address?: string; phone?: string };

        if (semanticData.address !== undefined) {
          updateFields[SCHOOL_BOOKINGS_FIELD_IDS.school_address] = semanticData.address;
        }

        if (semanticData.phone !== undefined) {
          updateFields[SCHOOL_BOOKINGS_FIELD_IDS.school_phone] = semanticData.phone;
        }

        cascadeData = semanticData;
      } else {
        // Raw field IDs passed directly
        updateFields = data as Record<string, string | number>;
      }

      if (Object.keys(updateFields).length === 0) {
        console.warn('[updateSchoolBookingById] No fields to update');
        return;
      }

      await this.base(SCHOOL_BOOKINGS_TABLE_ID).update(bookingId, updateFields);
      console.log(`[updateSchoolBookingById] Successfully updated booking: ${bookingId}`);

      // Cascade update to linked Event record (only for semantic interface with address/phone)
      if (cascadeData) {
        try {
          const airtableService = getAirtableService();
          const linkedEvent = await airtableService.getEventBySchoolBookingId(bookingId);
          if (linkedEvent) {
            await airtableService.updateEvent(linkedEvent.id, {
              school_address: cascadeData.address,
              school_phone: cascadeData.phone,
            });
            console.log(`[updateSchoolBookingById] Cascaded update to Event: ${linkedEvent.id}`);
          }
        } catch (eventError) {
          // Log but don't fail - booking update succeeded
          console.error('[updateSchoolBookingById] Failed to cascade to Event:', eventError);
        }
      }
    } catch (error) {
      console.error('[updateSchoolBookingById] Error updating booking:', error);
      throw new Error(`Failed to update booking: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  // =============================================================================
  // SONG CRUD OPERATIONS
  // =============================================================================

  /**
   * Transform Airtable record to Song interface
   */
  private transformSongRecord(record: any): Song {
    return {
      id: record.id,
      classId: record.fields.class_id || record.fields[SONGS_FIELD_IDS.class_id] || '',
      eventId: record.fields.event_id || record.fields[SONGS_FIELD_IDS.event_id] || '',
      title: record.fields.title || record.fields[SONGS_FIELD_IDS.title] || '',
      artist: record.fields.artist || record.fields[SONGS_FIELD_IDS.artist],
      publicNotes: record.fields.public_notes || record.fields[SONGS_FIELD_IDS.public_notes],
      internalNotes: record.fields.internal_notes || record.fields[SONGS_FIELD_IDS.internal_notes],
      order: record.fields.order ?? record.fields[SONGS_FIELD_IDS.order] ?? 1,
      albumOrder: record.fields.album_order ?? record.fields[SONGS_FIELD_IDS.album_order],
      createdBy: record.fields.created_by || record.fields[SONGS_FIELD_IDS.created_by],
      createdAt: record.fields.created_at || record.fields[SONGS_FIELD_IDS.created_at] || record.createdTime,
      hiddenByEngineer: Boolean(record.fields[SONGS_FIELD_IDS.hidden_by_engineer] || record.fields.hidden_by_engineer),
    };
  }

  /**
   * Get songs for a class
   */
  async getSongsByClassId(classId: string, options?: { excludeHidden?: boolean }): Promise<Song[]> {
    const maybeFilterHidden = (songs: Song[]): Song[] =>
      options?.excludeHidden ? songs.filter(s => !s.hiddenByEngineer) : songs;

    // For groups (classId starts with 'group_'), query by class_id text field directly
    // because groups don't use the class_link linked record field
    const isGroup = classId.startsWith('group_');

    if (isGroup) {
      try {
        const records = await this.base(SONGS_TABLE)
          .select({
            filterByFormula: `{class_id} = '${classId.replace(/'/g, "\\'")}'`,
            sort: [{ field: 'order', direction: 'asc' }],
          })
          .all();
        return maybeFilterHidden(records.map((record) => this.transformSongRecord(record)));
      } catch (error) {
        console.error('Error getting songs for group:', error);
        return [];
      }
    }

    if (this.useNormalizedTables()) {
      this.ensureNormalizedTablesInitialized();
      // Use text field (class_id) for querying - linked record queries don't work
      // reliably in Airtable formulas. The text class_id is always set and indexed.
      try {
        const records = await this.base(SONGS_TABLE)
          .select({
            filterByFormula: `{class_id} = '${classId.replace(/'/g, "\\'")}'`,
            sort: [{ field: 'order', direction: 'asc' }],
          })
          .all();

        return maybeFilterHidden(records.map((record) => this.transformSongRecord(record)));
      } catch (error) {
        console.error('Error getting songs by class ID (normalized):', error);
        return [];
      }
    } else {
      // LEGACY: Use text field (class_id)
      try {
        const records = await this.base(SONGS_TABLE)
          .select({
            filterByFormula: `{class_id} = '${classId.replace(/'/g, "\\'")}'`,
            sort: [{ field: 'order', direction: 'asc' }],
          })
          .all();

        return maybeFilterHidden(records.map((record) => this.transformSongRecord(record)));
      } catch (error) {
        console.error('Error getting songs by class ID:', error);
        return [];
      }
    }
  }

  /**
   * Get songs for an event (all classes)
   */
  async getSongsByEventId(eventId: string, options?: { excludeHidden?: boolean }): Promise<Song[]> {
    const maybeFilterHidden = (songs: Song[]): Song[] =>
      options?.excludeHidden ? songs.filter(s => !s.hiddenByEngineer) : songs;

    try {
      // Primary query: by text event_id field (fast, indexed)
      const records = await this.base(SONGS_TABLE)
        .select({
          filterByFormula: `{event_id} = '${eventId.replace(/'/g, "\\'")}'`,
          sort: [
            { field: 'class_id', direction: 'asc' },
            { field: 'order', direction: 'asc' },
          ],
        })
        .all();

      // Some songs may have event_id set to the SimplyBook ID instead of
      // the canonical format (e.g. group songs created via old flow).
      // Look up the SimplyBook ID and merge any additional songs found.
      if (records.length > 0) {
        let allRecords = [...records];

        const airtable = getAirtableService();
        const evtRecord = await airtable.getEventByEventId(eventId);
        if (evtRecord?.simplybook_booking?.[0]) {
          const schoolBooking = await airtable.getSchoolBookingById(evtRecord.simplybook_booking[0]);
          if (schoolBooking?.simplybookId && schoolBooking.simplybookId !== eventId) {
            const extraRecords = await this.base(SONGS_TABLE)
              .select({
                filterByFormula: `{event_id} = '${schoolBooking.simplybookId.replace(/'/g, "\\'")}'`,
                sort: [
                  { field: 'class_id', direction: 'asc' },
                  { field: 'order', direction: 'asc' },
                ],
              })
              .all();

            if (extraRecords.length > 0) {
              const existingIds = new Set(records.map(r => r.id));
              const newRecords = extraRecords.filter(r => !existingIds.has(r.id));
              if (newRecords.length > 0) {
                console.warn(`[getSongsByEventId] Found ${newRecords.length} additional songs via SimplyBook ID '${schoolBooking.simplybookId}' for event '${eventId}'`);
                allRecords = [...allRecords, ...newRecords];
              }
            }
          }
        }

        return maybeFilterHidden(allRecords.map((record) => this.transformSongRecord(record)));
      }

      // Fallback: resolve eventId to Airtable record ID and query by linked event_link field.
      // This handles the case where songs have the correct linked record but a different text event_id.
      if (this.useNormalizedTables()) {
        this.ensureNormalizedTablesInitialized();
        // Try event_id OR legacy_booking_id
        let eventRecords = await this.eventsTable!.select({
          filterByFormula: `OR({${EVENTS_FIELD_IDS.event_id}} = '${eventId.replace(/'/g, "\\'")}', {${EVENTS_FIELD_IDS.legacy_booking_id}} = '${eventId.replace(/'/g, "\\'")}')`,
          maxRecords: 1,
        }).firstPage();

        // SimplyBook ID fallback (numeric IDs and "M-xxxxxx" manual booking codes)
        if (eventRecords.length === 0 && (/^\d+$/.test(eventId) || /^M-[a-f0-9]+$/i.test(eventId))) {
          const booking = await getAirtableService().getSchoolBookingBySimplybookId(eventId);
          if (booking) {
            const eventRecord = await getAirtableService().getEventBySchoolBookingId(booking.id);
            if (eventRecord) {
              eventRecords = await this.eventsTable!.select({
                filterByFormula: `RECORD_ID() = '${eventRecord.id}'`,
                maxRecords: 1,
              }).firstPage();
            }
          }
        }

        if (eventRecords.length > 0) {
          const eventRecordId = eventRecords[0].id;

          // Try re-querying by the event's canonical event_id (songs store text event_id, which may differ from the input)
          const canonicalEventId = eventRecords[0].fields[EVENTS_FIELD_IDS.event_id] as string;
          if (canonicalEventId && canonicalEventId !== eventId) {
            const canonicalRecords = await this.base(SONGS_TABLE)
              .select({
                filterByFormula: `{event_id} = '${canonicalEventId.replace(/'/g, "\\'")}'`,
                sort: [
                  { field: 'class_id', direction: 'asc' },
                  { field: 'order', direction: 'asc' },
                ],
              })
              .all();

            if (canonicalRecords.length > 0) {
              console.warn(`[getSongsByEventId] Found ${canonicalRecords.length} songs via canonical event_id '${canonicalEventId}' for input '${eventId}'`);
              return maybeFilterHidden(canonicalRecords.map((record) => this.transformSongRecord(record)));
            }
          }

          const linkedRecords = await this.base(SONGS_TABLE)
            .select({
              filterByFormula: `{${SONGS_LINKED_FIELD_IDS.event_link}} = '${eventRecordId}'`,
              sort: [
                { field: 'class_id', direction: 'asc' },
                { field: 'order', direction: 'asc' },
              ],
            })
            .all();

          if (linkedRecords.length > 0) {
            console.warn(`[getSongsByEventId] Found ${linkedRecords.length} songs via event_link fallback for ${eventId}`);
            return maybeFilterHidden(linkedRecords.map((record) => this.transformSongRecord(record)));
          }
        }
      }

      return [];
    } catch (error) {
      console.error('Error getting songs by event ID:', error);
      return [];
    }
  }

  /**
   * Get a single song by ID
   */
  async getSongById(songId: string): Promise<Song | null> {
    try {
      const record = await this.base(SONGS_TABLE).find(songId);
      return this.transformSongRecord(record);
    } catch (error) {
      console.error('Error getting song by ID:', error);
      return null;
    }
  }

  /**
   * Create a new song for a class
   */
  async createSong(data: {
    classId: string;
    eventId: string;
    title: string;
    artist?: string;
    publicNotes?: string;
    internalNotes?: string;
    order?: number;
    createdBy?: string;
  }): Promise<Song> {
    try {
      // If no order provided, get the next order number
      let order = data.order;
      if (!order) {
        const existingSongs = await this.getSongsByClassId(data.classId);
        order = existingSongs.length + 1;
      }

      const fields: any = {
        class_id: data.classId,
        event_id: data.eventId,
        title: data.title,
        artist: data.artist,
        [SONGS_FIELD_IDS.public_notes]: data.publicNotes,
        [SONGS_FIELD_IDS.internal_notes]: data.internalNotes,
        order: order,
        created_by: data.createdBy,
        created_at: new Date().toISOString(),
      };

      // Always populate linked record fields (event_link, class_link) to prevent
      // mismatches between text event_id and the linked record reference.
      this.ensureNormalizedTablesInitialized();

      if (this.eventsTable && this.classesTable) {
        // Find Classes record by class_id
        const classRecords = await this.classesTable.select({
          filterByFormula: `{${CLASSES_FIELD_IDS.class_id}} = '${data.classId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
        }).firstPage();

        if (classRecords.length > 0) {
          fields[SONGS_LINKED_FIELD_IDS.class_link] = [classRecords[0].id];
        }

        // Find Events record by event_id
        const eventRecords = await this.eventsTable.select({
          filterByFormula: `{${EVENTS_FIELD_IDS.event_id}} = '${data.eventId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
        }).firstPage();

        if (eventRecords.length > 0) {
          fields[SONGS_LINKED_FIELD_IDS.event_link] = [eventRecords[0].id];
        }
      }

      const record = await this.base(SONGS_TABLE).create(fields);

      return this.transformSongRecord(record);
    } catch (error) {
      console.error('Error creating song:', error);
      throw new Error(`Failed to create song: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Update a song
   */
  async updateSong(
    songId: string,
    data: {
      title?: string;
      artist?: string;
      publicNotes?: string;
      internalNotes?: string;
      order?: number;
    }
  ): Promise<Song> {
    try {
      const updateData: any = {};
      if (data.title !== undefined) updateData.title = data.title;
      if (data.artist !== undefined) updateData.artist = data.artist;
      if (data.publicNotes !== undefined) updateData[SONGS_FIELD_IDS.public_notes] = data.publicNotes;
      if (data.internalNotes !== undefined) updateData[SONGS_FIELD_IDS.internal_notes] = data.internalNotes;
      if (data.order !== undefined) updateData.order = data.order;

      const record = await this.base(SONGS_TABLE).update(songId, updateData);
      return this.transformSongRecord(record);
    } catch (error) {
      console.error('Error updating song:', error);
      throw new Error(`Failed to update song: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Update the hidden_by_engineer flag on a song
   */
  async updateSongHiddenByEngineer(songId: string, hidden: boolean): Promise<void> {
    await this.base(SONGS_TABLE).update(songId, {
      [SONGS_FIELD_IDS.hidden_by_engineer]: hidden,
    } as Airtable.FieldSet);
  }

  /**
   * Exclude songs from the album by setting album_order to 0.
   * Songs with album_order = 0 are hidden from the Master CD tracklist
   * but remain in the teacher's class setlist.
   */
  async excludeSongsFromAlbum(songIds: string[]): Promise<void> {
    for (const songId of songIds) {
      await this.base(SONGS_TABLE).update(songId, {
        album_order: 0,
      } as Airtable.FieldSet);
    }
  }

  /**
   * Delete a song
   */
  async deleteSong(songId: string): Promise<void> {
    try {
      await this.base(SONGS_TABLE).destroy(songId);
    } catch (error) {
      console.error('Error deleting song:', error);
      throw new Error(`Failed to delete song: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  // =============================================================================
  // AUDIO FILE CRUD OPERATIONS
  // =============================================================================

  /**
   * Transform Airtable record to AudioFile interface
   */
  private transformAudioFileRecord(record: any): AudioFile {
    return {
      id: record.id,
      classId: record.fields.class_id || record.fields[AUDIO_FILES_FIELD_IDS.class_id] || '',
      eventId: record.fields.event_id || record.fields[AUDIO_FILES_FIELD_IDS.event_id] || '',
      songId: record.fields.song_id || record.fields[AUDIO_FILES_FIELD_IDS.song_id],
      type: (record.fields.type || record.fields[AUDIO_FILES_FIELD_IDS.type] || 'raw') as AudioFileType,
      r2Key: record.fields.r2_key || record.fields[AUDIO_FILES_FIELD_IDS.r2_key] || '',
      filename: record.fields.filename || record.fields[AUDIO_FILES_FIELD_IDS.filename] || '',
      uploadedBy: record.fields.uploaded_by || record.fields[AUDIO_FILES_FIELD_IDS.uploaded_by] || '',
      uploadedAt:
        record.fields.uploaded_at || record.fields[AUDIO_FILES_FIELD_IDS.uploaded_at] || record.createdTime,
      durationSeconds: record.fields.duration_seconds || record.fields[AUDIO_FILES_FIELD_IDS.duration_seconds],
      fileSizeBytes: record.fields.file_size_bytes || record.fields[AUDIO_FILES_FIELD_IDS.file_size_bytes],
      status: (record.fields.status || record.fields[AUDIO_FILES_FIELD_IDS.status] || 'pending') as AudioFileStatus,
      isSchulsong: record.fields.is_schulsong ?? record.fields[AUDIO_FILES_FIELD_IDS.is_schulsong] ?? false,
      // Admin approval fields
      approvalStatus: (record.fields.approval_status || record.fields[AUDIO_FILES_FIELD_IDS.approval_status] || 'pending') as AudioApprovalStatus,
      rejectionComment: record.fields.rejection_comment || record.fields[AUDIO_FILES_FIELD_IDS.rejection_comment],
      // Teacher approval for schulsong
      teacherApprovedAt: record.fields.teacher_approved_at || record.fields[AUDIO_FILES_FIELD_IDS.teacher_approved_at],
      // Audio processing fields
      previewR2Key: record.fields.preview_r2_key || record.fields[AUDIO_FILES_FIELD_IDS.preview_r2_key],
      mp3R2Key: record.fields.mp3_r2_key || record.fields[AUDIO_FILES_FIELD_IDS.mp3_r2_key],
      schulsongVersion: record.fields.schulsong_version || record.fields[AUDIO_FILES_FIELD_IDS.schulsong_version],
    };
  }

  /**
   * Get audio files for a class
   */
  async getAudioFilesByClassId(classId: string): Promise<AudioFile[]> {
    if (this.useNormalizedTables()) {
      this.ensureNormalizedTablesInitialized();
      try {
        // Query by linked record field (class_link) using the class_id text value.
        // Airtable linked record fields in formulas resolve to the primary field
        // value (class_id text), NOT the record ID — so we query directly with classId.
        // Also query the text class_id field and merge results for completeness
        // (some records may only have one or the other set).
        const [linkRecords, textRecords] = await Promise.all([
          this.base(AUDIO_FILES_TABLE)
            .select({
              filterByFormula: `{${AUDIO_FILES_LINKED_FIELD_IDS.class_link}} = '${classId.replace(/'/g, "\\'")}'`,
              sort: [{ field: 'uploaded_at', direction: 'desc' }],
            })
            .all(),
          this.base(AUDIO_FILES_TABLE)
            .select({
              filterByFormula: `{${AUDIO_FILES_FIELD_IDS.class_id}} = '${classId.replace(/'/g, "\\'")}'`,
              sort: [{ field: 'uploaded_at', direction: 'desc' }],
            })
            .all(),
        ]);

        // Merge and deduplicate by record ID
        const seen = new Set<string>();
        const merged = [];
        for (const record of [...linkRecords, ...textRecords]) {
          if (!seen.has(record.id)) {
            seen.add(record.id);
            merged.push(record);
          }
        }

        return merged.map((record) => this.transformAudioFileRecord(record));
      } catch (error) {
        console.error('Error getting audio files by class ID (normalized):', error);
        return [];
      }
    } else {
      // LEGACY: Use text field (class_id)
      try {
        const records = await this.base(AUDIO_FILES_TABLE)
          .select({
            filterByFormula: `{class_id} = '${classId.replace(/'/g, "\\'")}'`,
            sort: [{ field: 'uploaded_at', direction: 'desc' }],
          })
          .all();

        return records.map((record) => this.transformAudioFileRecord(record));
      } catch (error) {
        console.error('Error getting audio files by class ID:', error);
        return [];
      }
    }
  }

  /**
   * Get audio files for an event
   */
  async getAudioFilesByEventId(eventId: string): Promise<AudioFile[]> {
    if (this.useNormalizedTables()) {
      this.ensureNormalizedTablesInitialized();
      // Use linked record field (event_link) with fallback ID resolution
      // matching getSongsByEventId() logic: legacy_booking_id, SimplyBook ID, canonical re-query
      try {
        // First, find the Events record by event_id OR legacy_booking_id
        // MUST use returnFieldsByFieldId so we can access fields by field ID below
        let eventRecords = await this.eventsTable!.select({
          filterByFormula: `OR({${EVENTS_FIELD_IDS.event_id}} = '${eventId.replace(/'/g, "\\'")}', {${EVENTS_FIELD_IDS.legacy_booking_id}} = '${eventId.replace(/'/g, "\\'")}')`,
          returnFieldsByFieldId: true,
          maxRecords: 1,
        }).firstPage();

        // SimplyBook ID fallback (numeric IDs and "M-xxxxxx" manual booking codes)
        if (eventRecords.length === 0 && (/^\d+$/.test(eventId) || /^M-[a-f0-9]+$/i.test(eventId))) {
          const booking = await getAirtableService().getSchoolBookingBySimplybookId(eventId);
          if (booking) {
            const eventRecord = await getAirtableService().getEventBySchoolBookingId(booking.id);
            if (eventRecord) {
              eventRecords = await this.eventsTable!.select({
                filterByFormula: `RECORD_ID() = '${eventRecord.id}'`,
                returnFieldsByFieldId: true,
                maxRecords: 1,
              }).firstPage();
            }
          }
        }

        if (eventRecords.length === 0) return [];

        const eventRecordId = eventRecords[0].id;

        // Determine all text event_id variants to search for
        const canonicalEventId = eventRecords[0].fields[EVENTS_FIELD_IDS.event_id] as string;
        const textIds = new Set<string>([eventId]);
        if (canonicalEventId && canonicalEventId !== eventId) {
          textIds.add(canonicalEventId);
        }

        // Also add SimplyBook ID if available
        const simplybookLinks = eventRecords[0].fields[EVENTS_FIELD_IDS.simplybook_booking] as string[] | undefined;
        if (simplybookLinks?.[0]) {
          const schoolBooking = await getAirtableService().getSchoolBookingById(simplybookLinks[0]);
          if (schoolBooking?.simplybookId) {
            textIds.add(schoolBooking.simplybookId);
          }
        }

        // Build text field query for all variant IDs
        const textIdArray = Array.from(textIds);
        const textFilter = textIdArray.length === 1
          ? `{event_id} = '${textIdArray[0].replace(/'/g, "\\'")}'`
          : `OR(${textIdArray.map(id => `{event_id} = '${id.replace(/'/g, "\\'")}'`).join(',')})`;

        // Query AudioFiles by linked record (event_link) AND by text event_id field(s),
        // then merge results. Some records (e.g. Logic Pro projects) may only have
        // the text event_id set without event_link, so we need both queries.
        const [linkRecords, textRecords] = await Promise.all([
          this.base(AUDIO_FILES_TABLE)
            .select({
              filterByFormula: `{${AUDIO_FILES_LINKED_FIELD_IDS.event_link}} = '${canonicalEventId.replace(/'/g, "\\'")}'`,
              sort: [{ field: 'uploaded_at', direction: 'desc' }],
            })
            .all(),
          this.base(AUDIO_FILES_TABLE)
            .select({
              filterByFormula: textFilter,
              sort: [{ field: 'uploaded_at', direction: 'desc' }],
            })
            .all(),
        ]);

        // Merge and deduplicate by record ID
        const seenIds = new Set(linkRecords.map(r => r.id));
        const records = [...linkRecords, ...textRecords.filter(r => !seenIds.has(r.id))];

        return records.map((record) => this.transformAudioFileRecord(record));
      } catch (error) {
        console.error('Error getting audio files by event ID (normalized):', error);
        return [];
      }
    } else {
      // LEGACY: Use text field (event_id) with fallback resolution
      try {
        const records = await this.base(AUDIO_FILES_TABLE)
          .select({
            filterByFormula: `{event_id} = '${eventId.replace(/'/g, "\\'")}'`,
            sort: [{ field: 'uploaded_at', direction: 'desc' }],
          })
          .all();

        if (records.length > 0) {
          return records.map((record) => this.transformAudioFileRecord(record));
        }

        // Fallback: resolve via Events table (canonical ID + SimplyBook)
        const airtable = getAirtableService();
        const evtRecord = await airtable.getEventByEventId(eventId);
        if (evtRecord) {
          const canonicalId = evtRecord.event_id;
          if (canonicalId && canonicalId !== eventId) {
            const fallbackRecords = await this.base(AUDIO_FILES_TABLE)
              .select({
                filterByFormula: `{event_id} = '${canonicalId.replace(/'/g, "\\'")}'`,
                sort: [{ field: 'uploaded_at', direction: 'desc' }],
              })
              .all();
            if (fallbackRecords.length > 0) {
              return fallbackRecords.map((record) => this.transformAudioFileRecord(record));
            }
          }
          // Try SimplyBook ID
          if (evtRecord.simplybook_booking?.[0]) {
            const schoolBooking = await airtable.getSchoolBookingById(evtRecord.simplybook_booking[0]);
            if (schoolBooking?.simplybookId && schoolBooking.simplybookId !== eventId) {
              const sbRecords = await this.base(AUDIO_FILES_TABLE)
                .select({
                  filterByFormula: `{event_id} = '${schoolBooking.simplybookId.replace(/'/g, "\\'")}'`,
                  sort: [{ field: 'uploaded_at', direction: 'desc' }],
                })
                .all();
              if (sbRecords.length > 0) {
                return sbRecords.map((record) => this.transformAudioFileRecord(record));
              }
            }
          }
        }

        return [];
      } catch (error) {
        console.error('Error getting audio files by event ID:', error);
        return [];
      }
    }
  }

  /**
   * Batch get audio files for multiple event IDs in a single Airtable query.
   * Uses OR formula to avoid N+1 queries.
   */
  async batchGetAudioFilesByEventIds(eventIds: string[]): Promise<AudioFile[]> {
    if (eventIds.length === 0) return [];

    try {
      const orClauses = eventIds.map((id) => `{event_id} = '${id.replace(/'/g, "\\'")}'`);
      const formula = eventIds.length === 1 ? orClauses[0] : `OR(${orClauses.join(',')})`;

      const records = await this.base(AUDIO_FILES_TABLE)
        .select({
          filterByFormula: formula,
          sort: [{ field: 'uploaded_at', direction: 'desc' }],
        })
        .all();

      return records.map((record) => this.transformAudioFileRecord(record));
    } catch (error) {
      console.error('Error batch getting audio files:', error);
      return [];
    }
  }

  /**
   * Get audio files by type for a class
   */
  async getAudioFilesByType(classId: string, type: AudioFileType): Promise<AudioFile[]> {
    if (this.useNormalizedTables()) {
      this.ensureNormalizedTablesInitialized();
      // NEW: Use linked record field (class_link) + type filter
      try {
        // First, find the Classes record by class_id field
        const classRecords = await this.classesTable!.select({
          filterByFormula: `{${CLASSES_FIELD_IDS.class_id}} = '${classId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
        }).firstPage();

        if (classRecords.length === 0) return [];

        const classRecordId = classRecords[0].id;

        // Query AudioFiles table by linked record (class_link) and type
        const records = await this.base(AUDIO_FILES_TABLE)
          .select({
            filterByFormula: `AND({${AUDIO_FILES_LINKED_FIELD_IDS.class_link}} = '${classRecordId}', {type} = '${type}')`,
            sort: [{ field: 'uploaded_at', direction: 'desc' }],
          })
          .all();

        return records.map((record) => this.transformAudioFileRecord(record));
      } catch (error) {
        console.error('Error getting audio files by type (normalized):', error);
        return [];
      }
    } else {
      // LEGACY: Use text field (class_id) + type filter
      try {
        const records = await this.base(AUDIO_FILES_TABLE)
          .select({
            filterByFormula: `AND({class_id} = '${classId.replace(/'/g, "\\'")}', {type} = '${type}')`,
            sort: [{ field: 'uploaded_at', direction: 'desc' }],
          })
          .all();

        return records.map((record) => this.transformAudioFileRecord(record));
      } catch (error) {
        console.error('Error getting audio files by type:', error);
        return [];
      }
    }
  }

  /**
   * Create audio file record
   */
  async createAudioFile(data: {
    classId?: string;
    eventId: string;
    songId?: string;
    type: AudioFileType;
    r2Key: string;
    filename: string;
    uploadedBy: string;
    durationSeconds?: number;
    fileSizeBytes?: number;
    status?: AudioFileStatus;
    isSchulsong?: boolean;
  }): Promise<AudioFile> {
    // Declared outside try so it's accessible in catch for error logging
    const fields: any = {};
    try {
      // Only set fields that have actual values — Airtable may reject undefined/empty fields
      if (data.classId) fields.class_id = data.classId;
      fields.event_id = data.eventId;
      if (data.songId) fields.song_id = data.songId;
      fields.type = data.type;
      fields.r2_key = data.r2Key;
      fields.filename = data.filename;
      fields.uploaded_by = data.uploadedBy;
      fields.uploaded_at = new Date().toISOString();
      if (data.durationSeconds != null) fields.duration_seconds = data.durationSeconds;
      if (data.fileSizeBytes != null) fields.file_size_bytes = data.fileSizeBytes;
      fields.status = data.status ?? 'pending';
      fields.is_schulsong = data.isSchulsong ?? false;

      // Invariant: don't allow creating an AudioFile in 'ready' state if it
      // would violate the WAV-needs-mp3R2Key rule. mp3R2Key isn't a creation
      // field, so a fresh 'ready' record from a .wav source is impossible by
      // design — assert it here so future signature changes can't bypass.
      if (fields.status === 'ready') {
        assertReadyEligible({ r2Key: data.r2Key, mp3R2Key: null });
      }

      // If using normalized tables, also populate linked record fields
      if (this.useNormalizedTables()) {
        this.ensureNormalizedTablesInitialized();

        // Only look up Classes record if classId is provided (event-level records won't have one)
        if (data.classId) {
          const classRecords = await this.classesTable!.select({
            filterByFormula: `{${CLASSES_FIELD_IDS.class_id}} = '${data.classId.replace(/'/g, "\\'")}'`,
            maxRecords: 1,
          }).firstPage();

          if (classRecords.length > 0) {
            fields[AUDIO_FILES_LINKED_FIELD_IDS.class_link] = [classRecords[0].id];
          }
        }

        // Find Events record by event_id
        const eventRecords = await this.eventsTable!.select({
          filterByFormula: `{${EVENTS_FIELD_IDS.event_id}} = '${data.eventId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
        }).firstPage();

        if (eventRecords.length > 0) {
          fields[AUDIO_FILES_LINKED_FIELD_IDS.event_link] = [eventRecords[0].id];
        }

        // If songId provided, find Song record and link
        if (data.songId) {
          // songId is the Airtable record ID, so we can link directly
          fields[AUDIO_FILES_LINKED_FIELD_IDS.song_link] = [data.songId];
        }
      }

      const record = await this.base(AUDIO_FILES_TABLE).create(fields);

      return this.transformAudioFileRecord(record);
    } catch (error) {
      console.error('Error creating audio file record:', error);
      console.error('Fields attempted:', JSON.stringify(fields));
      throw new Error(`Failed to create audio file record: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Update audio file status
   */
  async updateAudioFileStatus(audioFileId: string, status: AudioFileStatus): Promise<AudioFile> {
    try {
      const record = await this.base(AUDIO_FILES_TABLE).update(audioFileId, {
        status: status,
      });
      return this.transformAudioFileRecord(record);
    } catch (error) {
      console.error('Error updating audio file status:', error);
      throw new Error(`Failed to update audio file: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Update audio file record with multiple fields
   */
  async updateAudioFile(
    audioFileId: string,
    data: {
      r2Key?: string;
      filename?: string;
      uploadedBy?: string;
      durationSeconds?: number;
      fileSizeBytes?: number;
      status?: AudioFileStatus;
      isSchulsong?: boolean;
      previewR2Key?: string;
      mp3R2Key?: string;
      schulsongVersion?: number;
    }
  ): Promise<AudioFile> {
    try {
      // Invariant: any update that sets status='ready' must result in a state
      // where the file is actually playable (mp3 source or mp3R2Key present).
      // We need the existing record to know fields that aren't being changed.
      if (data.status === 'ready') {
        const existing = await this.getAudioFileById(audioFileId);
        const postUpdate = {
          r2Key: data.r2Key ?? existing?.r2Key ?? '',
          mp3R2Key: data.mp3R2Key !== undefined ? data.mp3R2Key : existing?.mp3R2Key,
        };
        assertReadyEligible(postUpdate);
      }

      const updateData: Record<string, string | number | boolean | undefined> = {};
      if (data.r2Key !== undefined) updateData.r2_key = data.r2Key;
      if (data.filename !== undefined) updateData.filename = data.filename;
      if (data.uploadedBy !== undefined) updateData.uploaded_by = data.uploadedBy;
      if (data.durationSeconds !== undefined) updateData.duration_seconds = data.durationSeconds;
      if (data.fileSizeBytes !== undefined) updateData.file_size_bytes = data.fileSizeBytes;
      if (data.status !== undefined) updateData.status = data.status;
      if (data.isSchulsong !== undefined) updateData.is_schulsong = data.isSchulsong;
      if (data.previewR2Key !== undefined) updateData.preview_r2_key = data.previewR2Key;
      if (data.mp3R2Key !== undefined) updateData.mp3_r2_key = data.mp3R2Key;
      if (data.schulsongVersion !== undefined) updateData.schulsong_version = data.schulsongVersion;
      // Update uploaded_at timestamp
      updateData.uploaded_at = new Date().toISOString();

      const record = await this.base(AUDIO_FILES_TABLE).update(audioFileId, updateData);
      return this.transformAudioFileRecord(record);
    } catch (error) {
      console.error('Error updating audio file:', error);
      throw new Error(`Failed to update audio file: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Update audio file approval status
   * Used by admin to approve or reject final audio tracks
   */
  async updateAudioFileApprovalStatus(
    audioFileId: string,
    status: 'pending' | 'approved' | 'rejected',
    comment?: string
  ): Promise<AudioFile> {
    try {
      const updateData: Record<string, string> = {
        [AUDIO_FILES_FIELD_IDS.approval_status]: status,
      };
      if (comment !== undefined) {
        updateData[AUDIO_FILES_FIELD_IDS.rejection_comment] = comment || '';
      }

      const record = await this.base(AUDIO_FILES_TABLE).update(audioFileId, updateData);
      return this.transformAudioFileRecord(record);
    } catch (error) {
      console.error('Error updating audio file approval status:', error);
      throw new Error(`Failed to update approval status: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Clear teacher_approved_at on an audio file
   * Used when admin rejects schulsong — teacher must re-approve after fix
   */
  async clearTeacherApprovedAt(audioFileId: string): Promise<void> {
    try {
      // Use null to clear a DateTime field — Airtable rejects empty strings for date fields
      await this.base(AUDIO_FILES_TABLE).update(audioFileId, {
        [AUDIO_FILES_FIELD_IDS.teacher_approved_at]: null as any,
      });
    } catch (error) {
      console.error('Error clearing teacher_approved_at:', error);
      throw new Error(`Failed to clear teacher approval: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Get a single audio file by its Airtable record ID
   */
  async getAudioFileById(audioFileId: string): Promise<AudioFile | null> {
    try {
      const record = await this.base(AUDIO_FILES_TABLE).find(audioFileId);
      return this.transformAudioFileRecord(record);
    } catch (error: any) {
      if (error?.statusCode === 404 || error?.message?.includes('NOT_FOUND')) {
        return null;
      }
      console.error('Error fetching audio file by ID:', error);
      throw new Error(`Failed to fetch audio file: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Delete audio file record
   */
  async deleteAudioFile(audioFileId: string): Promise<void> {
    try {
      await this.base(AUDIO_FILES_TABLE).destroy(audioFileId);
    } catch (error) {
      console.error('Error deleting audio file:', error);
      throw new Error(`Failed to delete audio file: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Get the schulsong audio file for an event
   * Returns the audio file with is_schulsong=true, type=final, status=ready
   * Prefers MP3 for web playback when both MP3 and WAV exist
   */
  async getSchulsongAudioFile(eventId: string): Promise<AudioFile | null> {
    try {
      const allFiles = await this.getAudioFilesByEventId(eventId);
      const schulsongFiles = allFiles.filter(
        (f) => f.isSchulsong && f.type === 'final' && f.status === 'ready'
      );
      // Prefer MP3 for web playback; fall back to any format
      return schulsongFiles.find(f => f.r2Key.endsWith('.mp3'))
        || schulsongFiles[0]
        || null;
    } catch (error) {
      console.error('Error getting schulsong audio file:', error);
      return null;
    }
  }

  // =============================================================================
  // SONG-LEVEL AUDIO OPERATIONS
  // =============================================================================

  /**
   * Get audio files for a specific song
   * Optionally filter by type (raw or final)
   */
  async getAudioFilesBySongId(songId: string, type?: 'raw' | 'final'): Promise<AudioFile[]> {
    try {
      let filterFormula = `{song_id} = '${songId.replace(/'/g, "\\'")}'`;

      if (type) {
        filterFormula = `AND({song_id} = '${songId.replace(/'/g, "\\'")}', {type} = '${type}')`;
      }

      const records = await this.base(AUDIO_FILES_TABLE)
        .select({
          filterByFormula: filterFormula,
          sort: [{ field: 'uploaded_at', direction: 'desc' }],
        })
        .all();

      return records.map((record) => this.transformAudioFileRecord(record));
    } catch (error) {
      console.error('Error getting audio files by song ID:', error);
      return [];
    }
  }

  /**
   * Get all songs for an event with their associated audio files
   * Used by staff and engineer portals to show upload/download status
   */
  async getSongsWithAudioStatus(eventId: string): Promise<SongWithAudio[]> {
    if (this.useNormalizedTables()) {
      this.ensureNormalizedTablesInitialized();
      // NEW: Use linked record field (event_link) for audio files
      try {
        // Get all songs for this event (already uses dual-read)
        const songs = await this.getSongsByEventId(eventId);

        // Find the Events record by event_id field
        const eventRecords = await this.eventsTable!.select({
          filterByFormula: `{${EVENTS_FIELD_IDS.event_id}} = '${eventId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
        }).firstPage();

        if (eventRecords.length === 0) {
          // No event found, return songs with empty audio
          return songs.map((song) => ({
            ...song,
            rawAudioFiles: [],
            finalAudioFiles: [],
          }));
        }

        const eventRecordId = eventRecords[0].id;

        // Get all audio files for this event that have a songId using event_link
        const audioFiles = await this.base(AUDIO_FILES_TABLE)
          .select({
            filterByFormula: `AND({${AUDIO_FILES_LINKED_FIELD_IDS.event_link}} = '${eventRecordId}', {song_id} != '')`,
            sort: [{ field: 'uploaded_at', direction: 'desc' }],
          })
          .all();

        const audioFileRecords = audioFiles.map((record) => this.transformAudioFileRecord(record));

        // Map songs to SongWithAudio by adding their audio files
        const songsWithAudio: SongWithAudio[] = songs.map((song) => {
          const songAudioFiles = audioFileRecords.filter((af) => af.songId === song.id);

          return {
            ...song,
            rawAudioFiles: songAudioFiles.filter((af) => af.type === 'raw'),
            finalAudioFiles: songAudioFiles.filter((af) => af.type === 'final'),
          };
        });

        return songsWithAudio;
      } catch (error) {
        console.error('Error getting songs with audio status (normalized):', error);
        return [];
      }
    } else {
      // LEGACY: Use text field (event_id)
      try {
        // Get all songs for this event
        const songs = await this.getSongsByEventId(eventId);

        // Get all audio files for this event that have a songId
        const audioFiles = await this.base(AUDIO_FILES_TABLE)
          .select({
            filterByFormula: `AND({event_id} = '${eventId.replace(/'/g, "\\'")}', {song_id} != '')`,
            sort: [{ field: 'uploaded_at', direction: 'desc' }],
          })
          .all();

        const audioFileRecords = audioFiles.map((record) => this.transformAudioFileRecord(record));

        // Map songs to SongWithAudio by adding their audio files
        const songsWithAudio: SongWithAudio[] = songs.map((song) => {
          const songAudioFiles = audioFileRecords.filter((af) => af.songId === song.id);

          return {
            ...song,
            rawAudioFiles: songAudioFiles.filter((af) => af.type === 'raw'),
            finalAudioFiles: songAudioFiles.filter((af) => af.type === 'final'),
          };
        });

        return songsWithAudio;
      } catch (error) {
        console.error('Error getting songs with audio status:', error);
        return [];
      }
    }
  }

  /**
   * Create audio file record for a song
   * This is called after a file is uploaded to R2 to track it in Airtable
   */
  async createSongAudioFile(data: {
    songId: string;
    classId: string;
    eventId: string;
    type: 'raw' | 'final';
    r2Key: string;
    filename: string;
    uploadedBy: string;
    durationSeconds?: number;
    fileSizeBytes?: number;
    status?: AudioFileStatus;
    isSchulsong?: boolean;
  }): Promise<AudioFile> {
    try {
      const status = data.status || 'ready';
      // Same invariant as createAudioFile — see updateAudioFile docstring.
      if (status === 'ready') {
        assertReadyEligible({ r2Key: data.r2Key, mp3R2Key: null });
      }
      const fields: any = {
        song_id: data.songId,
        class_id: data.classId,
        event_id: data.eventId,
        type: data.type,
        r2_key: data.r2Key,
        filename: data.filename,
        uploaded_by: data.uploadedBy,
        uploaded_at: new Date().toISOString(),
        duration_seconds: data.durationSeconds,
        file_size_bytes: data.fileSizeBytes,
        status,
        [AUDIO_FILES_FIELD_IDS.is_schulsong]: data.isSchulsong || false,
      };

      // If using normalized tables, also populate linked record fields
      if (this.useNormalizedTables()) {
        this.ensureNormalizedTablesInitialized();
        // Find Classes record by class_id
        const classRecords = await this.classesTable!.select({
          filterByFormula: `{${CLASSES_FIELD_IDS.class_id}} = '${data.classId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
        }).firstPage();

        if (classRecords.length > 0) {
          fields[AUDIO_FILES_LINKED_FIELD_IDS.class_link] = [classRecords[0].id];
        }

        // Find Events record by event_id
        const eventRecords = await this.eventsTable!.select({
          filterByFormula: `{${EVENTS_FIELD_IDS.event_id}} = '${data.eventId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
        }).firstPage();

        if (eventRecords.length > 0) {
          fields[AUDIO_FILES_LINKED_FIELD_IDS.event_link] = [eventRecords[0].id];
        }

        // Link to song (songId is the Airtable record ID, so we can link directly)
        if (data.songId) {
          fields[AUDIO_FILES_LINKED_FIELD_IDS.song_link] = [data.songId];
        }
      }

      const record = await this.base(AUDIO_FILES_TABLE).create(fields);

      return this.transformAudioFileRecord(record);
    } catch (error) {
      console.error('Error creating song audio file record:', error);
      throw new Error(`Failed to create song audio file: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  // =============================================================================
  // CLASS CRUD OPERATIONS
  // =============================================================================

  /**
   * Create a new class for an event
   * Creates a record in the normalized Classes table only
   */
  async createClass(data: {
    eventId: string;
    className: string;
    teacherEmail: string;
    teacherName?: string;
    numChildren?: number;
    classType?: ClassType;
  }): Promise<TeacherClassView> {
    try {
      // First, look up the Event record - it's the source of truth for event info
      let eventRecord = await getAirtableService().getEventByEventId(data.eventId);

      // Fallback: if eventId is a simplybookId (numeric SimplyBook code or "M-xxxxxx"
      // manual booking code), resolve via SchoolBookings. Without this fallback, the
      // class is created with no Event linkage and a timestamp-based class_id, which
      // turns it into a parent-visible orphan that breaks registration.
      if (!eventRecord && (/^\d+$/.test(data.eventId) || /^M-[a-f0-9]+$/i.test(data.eventId))) {
        console.log(`createClass: eventId "${data.eventId}" looks like a simplybookId, trying fallback resolution`);
        const booking = await getAirtableService().getSchoolBookingBySimplybookId(data.eventId);
        if (booking) {
          eventRecord = await getAirtableService().getEventBySchoolBookingId(booking.id);
          if (eventRecord) {
            console.log(`createClass: Resolved Event via SchoolBooking: ${eventRecord.id} (${eventRecord.event_id})`);
          }
        }
      }

      // Get school info from Event record (preferred) or fallback to SchoolBooking lookup
      let schoolName = eventRecord?.school_name || '';
      let bookingDate = eventRecord?.event_date || '';
      const eventRecordId = eventRecord?.id || null;

      // If Event doesn't have school info, try looking up the linked SchoolBooking
      if ((!schoolName || !bookingDate) && eventRecord?.simplybook_booking?.[0]) {
        const schoolBooking = await getAirtableService().getSchoolBookingById(eventRecord.simplybook_booking[0]);
        schoolName = schoolName || schoolBooking?.schoolName || schoolBooking?.schoolContactName || '';
        bookingDate = bookingDate || schoolBooking?.startDate || '';
      }

      // Generate a consistent class_id using generateClassId() when we have the required data
      // Falls back to timestamp-based ID for backward compatibility
      let classId: string;
      if (schoolName && bookingDate) {
        classId = generateClassId(schoolName, bookingDate, data.className);
      } else {
        // Fallback for cases where school info isn't available
        classId = generateFallbackClassId(data.eventId);
        console.warn('createClass: Missing schoolName or bookingDate, using fallback class_id format');
      }

      // generateClassId is deterministic over (schoolName, bookingDate, className), so two
      // classes with the same name on one event produce the same class_id text. That collision
      // is what corrupted Grundschule Südstadt's Klasse 2c — we now force a unique slug.
      const collisions = await this.base(CLASSES_TABLE_ID)
        .select({
          filterByFormula: `{${CLASSES_FIELD_IDS.class_id}} = '${classId.replace(/'/g, "\\'")}'`,
          maxRecords: 5,
        })
        .firstPage();
      if (collisions.length > 0) {
        classId = appendClassIdCollisionSuffix(classId);
        console.warn(`createClass: class_id collision detected, suffixing to ${classId}`);
      }

      // Create Class record in normalized Classes table
      const classFields: Airtable.FieldSet = {
        [CLASSES_FIELD_IDS.class_id]: classId,
        [CLASSES_FIELD_IDS.class_name]: data.className,
        [CLASSES_FIELD_IDS.main_teacher]: data.teacherName || '',
        [CLASSES_FIELD_IDS.legacy_booking_id]: data.eventId,
      };

      // Only add total_children if it's a positive number
      if (data.numChildren && data.numChildren > 0) {
        classFields[CLASSES_FIELD_IDS.total_children] = data.numChildren;
      }

      // Set class_type (defaults to 'regular' if not specified)
      if (data.classType) {
        classFields[CLASSES_FIELD_IDS.class_type] = data.classType;
      }

      // Link to Event if found
      if (eventRecordId) {
        classFields[CLASSES_FIELD_IDS.event_id] = [eventRecordId];
      }

      await this.base(CLASSES_TABLE_ID).create([{ fields: classFields }]);
      console.log(`Created Class record: ${classId}`);

      // Return the new class view
      return {
        classId,
        className: data.className,
        numChildren: data.numChildren,
        songs: [],
        audioStatus: {
          hasRawAudio: false,
          hasPreview: false,
          hasFinal: false,
        },
        classType: data.classType,
      };
    } catch (error) {
      console.error('Error creating class:', error);
      throw new Error(`Failed to create class: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Create a collection (Choir or Teacher Song) for an event
   * Collections are special class types that hold songs visible to all parents
   */
  async createCollection(data: {
    eventId: string;
    name: string;
    type: 'choir' | 'teacher_song';
    teacherEmail: string;
  }): Promise<TeacherClassView> {
    return this.createClass({
      eventId: data.eventId,
      className: data.name,
      teacherEmail: data.teacherEmail,
      classType: data.type,
      numChildren: 0, // Collections don't have children
    });
  }

  /**
   * Create a default "Alle Kinder" catch-all class for an event
   * Called automatically when SimplyBook webhook creates an event
   * This ensures parents can always register even if teacher hasn't set up classes
   */
  async createDefaultClass(data: {
    eventId: string;
    eventRecordId: string;  // Airtable record ID for Events table linking
    schoolName: string;
    bookingDate: string;
    estimatedChildren?: number;
    mainTeacher?: string;
  }): Promise<TeacherClassView | null> {
    const DEFAULT_CLASS_NAME = 'Alle Kinder';

    try {
      // Generate class_id for the catch-all class
      const classId = generateClassId(data.schoolName, data.bookingDate, DEFAULT_CLASS_NAME);

      // Idempotency (primary): does this Event already have ANY default class
      // linked? Checking via the Event's reverse-link is robust to class_id
      // drift — generateClassId changes when the booking is rescheduled (the
      // date is baked in) or when the slug-normalization code changes between
      // deploys, which the class_id check below silently misses, producing the
      // duplicate "Alle Kinder" rows teachers were seeing.
      try {
        // Read the reverse-link by FIELD ID (returnFieldsByFieldId), matching how
        // the rest of the codebase reads EVENTS_FIELD_IDS.classes — robust to the
        // Airtable display name. (.find() can't return fields by id, so select.)
        const [eventRecord] = await this.base(EVENTS_TABLE_ID)
          .select({
            filterByFormula: `RECORD_ID() = '${data.eventRecordId.replace(/'/g, "\\'")}'`,
            returnFieldsByFieldId: true,
            maxRecords: 1,
          })
          .firstPage();
        const linkedClassIds =
          (eventRecord?.fields[EVENTS_FIELD_IDS.classes] as string[] | undefined) || [];
        if (linkedClassIds.length > 0) {
          const existingDefaults = await this.base(CLASSES_TABLE_ID)
            .select({
              filterByFormula: `AND(OR(${linkedClassIds
                .map((id) => `RECORD_ID() = '${id}'`)
                .join(',')}), {${CLASSES_FIELD_IDS.is_default}} = TRUE())`,
              maxRecords: 1,
            })
            .firstPage();
          if (existingDefaults.length > 0) {
            console.log(`Default class already linked to event ${data.eventId}, skipping creation`);
            return null;
          }
        }
      } catch (linkErr) {
        console.warn(
          'createDefaultClass: event-link idempotency check failed, relying on class_id check',
          linkErr
        );
      }

      // Idempotency (secondary): exact class_id match (covers events whose
      // reverse-link is momentarily empty, e.g. first class on a fresh event).
      const existingRecords = await this.base(CLASSES_TABLE_ID)
        .select({
          filterByFormula: `AND({${CLASSES_FIELD_IDS.class_id}} = '${classId.replace(/'/g, "\\'")}', {${CLASSES_FIELD_IDS.is_default}} = TRUE())`,
          maxRecords: 1,
        })
        .firstPage();

      if (existingRecords.length > 0) {
        console.log(`Default class already exists for event ${data.eventId}, skipping creation`);
        return null;
      }

      // Create record in Classes table with is_default flag
      const classFields: Airtable.FieldSet = {
        [CLASSES_FIELD_IDS.class_id]: classId,
        [CLASSES_FIELD_IDS.class_name]: DEFAULT_CLASS_NAME,
        [CLASSES_FIELD_IDS.main_teacher]: data.mainTeacher || '',
        [CLASSES_FIELD_IDS.legacy_booking_id]: data.eventId,
        [CLASSES_FIELD_IDS.event_id]: [data.eventRecordId],
        [CLASSES_FIELD_IDS.is_default]: true,
      };

      if (data.estimatedChildren && data.estimatedChildren > 0) {
        classFields[CLASSES_FIELD_IDS.total_children] = data.estimatedChildren;
      }

      await this.base(CLASSES_TABLE_ID).create([{ fields: classFields }]);
      console.log(`Created default "Alle Kinder" class: ${classId} for event ${data.eventId}`);

      return {
        classId,
        className: DEFAULT_CLASS_NAME,
        numChildren: data.estimatedChildren,
        songs: [],
        audioStatus: {
          hasRawAudio: false,
          hasPreview: false,
          hasFinal: false,
        },
        isDefault: true,
      };
    } catch (error) {
      console.error('Error creating default class:', error);
      return null;
    }
  }

  /**
   * Ensure a virtual "Schulsong" class exists for the event (idempotent).
   * Used by the engineer portal to give schulsong audio a dedicated classId.
   */
  async ensureSchulsongClass(data: {
    eventId: string;
    schoolName: string;
    bookingDate: string;
  }): Promise<TeacherClassView | null> {
    const SCHULSONG_CLASS_NAME = 'Schulsong';

    try {
      const classId = generateClassId(data.schoolName, data.bookingDate, SCHULSONG_CLASS_NAME);

      // Check if class already exists (idempotency)
      const existingRecords = await this.base(CLASSES_TABLE_ID)
        .select({
          filterByFormula: `{${CLASSES_FIELD_IDS.class_id}} = '${classId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
          returnFieldsByFieldId: true,
        })
        .firstPage();

      if (existingRecords.length > 0) {
        return {
          classId,
          className: SCHULSONG_CLASS_NAME,
          numChildren: 0,
          songs: [],
          audioStatus: {
            hasRawAudio: false,
            hasPreview: false,
            hasFinal: false,
          },
          classType: 'teacher_song',
        };
      }

      // Create via existing createClass method
      return await this.createClass({
        eventId: data.eventId,
        className: SCHULSONG_CLASS_NAME,
        teacherEmail: '',
        teacherName: '',
        numChildren: 0,
        classType: 'teacher_song',
      });
    } catch (error) {
      console.error('Error ensuring schulsong class:', error);
      return null;
    }
  }

  /**
   * Resolve a class identifier (Airtable record ID OR class_id text) to a single record.
   * Throws AMBIGUOUS_CLASS_ID if a text classId matches multiple records — caller must
   * pass the record ID explicitly to disambiguate. Record IDs (rec*) always resolve uniquely.
   */
  private async resolveClassRecord(
    idOrText: string,
  ): Promise<Airtable.Record<Airtable.FieldSet>> {
    const isRecordId = /^rec[A-Za-z0-9]{14,17}$/.test(idOrText);
    const filter = isRecordId
      ? `RECORD_ID() = '${idOrText}'`
      : `{${CLASSES_FIELD_IDS.class_id}} = '${idOrText.replace(/'/g, "\\'")}'`;
    const records = await this.base(CLASSES_TABLE_ID)
      .select({
        filterByFormula: filter,
        maxRecords: isRecordId ? 1 : 10,
        returnFieldsByFieldId: true,
      })
      .firstPage();

    if (records.length === 0) {
      throw new Error('Class not found');
    }
    if (!isRecordId && records.length > 1) {
      const err = new Error('AMBIGUOUS_CLASS_ID') as Error & { recordIds?: string[] };
      err.recordIds = records.map(r => r.id);
      throw err;
    }
    return records[0];
  }

  /**
   * Update a class — accepts either a class record ID (rec*) or a class_id text slug.
   */
  async updateClass(
    idOrText: string,
    data: {
      className?: string;
      numChildren?: number;
    }
  ): Promise<void> {
    try {
      const classRecord = await this.resolveClassRecord(idOrText);

      const updates: Airtable.FieldSet = {};
      if (data.className !== undefined) updates[CLASSES_FIELD_IDS.class_name] = data.className;
      if (data.numChildren !== undefined) updates[CLASSES_FIELD_IDS.total_children] = data.numChildren;

      await this.base(CLASSES_TABLE_ID).update(classRecord.id, updates);
    } catch (error) {
      if (error instanceof Error && error.message === 'AMBIGUOUS_CLASS_ID') {
        throw error;
      }
      console.error('Error updating class:', error);
      throw new Error(`Failed to update class: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Verify that a teacher owns a class (via event ownership)
   */
  async verifyTeacherOwnsClass(classId: string, teacherEmail: string): Promise<boolean> {
    try {
      // Find the class record in Classes table to get its booking_id
      const classRecords = await this.base(CLASSES_TABLE_ID)
        .select({
          filterByFormula: `{${CLASSES_FIELD_IDS.class_id}} = '${classId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
          returnFieldsByFieldId: true,
        })
        .firstPage();

      if (classRecords.length === 0) {
        return false;
      }

      const classRecord = classRecords[0];
      const bookingId = classRecord.fields[CLASSES_FIELD_IDS.legacy_booking_id] as string;

      if (!bookingId) {
        return false;
      }

      // Check if teacher has access to this event
      const event = await this.getTeacherEventDetail(bookingId, teacherEmail);
      return event !== null;
    } catch (error) {
      console.error('Error verifying class ownership:', error);
      return false;
    }
  }

  /**
   * Delete a class — accepts either a class record ID (rec*) or a class_id text slug.
   * - Cannot delete the default "Alle Kinder" class
   * - Throws AMBIGUOUS_CLASS_ID if a text classId matches multiple records (caller must pass the record ID)
   * - If songs or registrations exist and confirmMove is false, throws DATA_ATTACHED with counts
   * - If confirmMove is true, moves the THIS-record-only data to "Alle Kinder" before deleting
   *   (data on other records that share the same class_id text is left untouched)
   */
  async deleteClass(idOrText: string, options?: { confirmMove?: boolean }): Promise<void> {
    try {
      const classRecord = await this.resolveClassRecord(idOrText);
      const classRecordId = classRecord.id;
      const classFields = classRecord.fields as Record<string, unknown>;
      const classIdText = classFields[CLASSES_FIELD_IDS.class_id] as string;

      const isDefault = Boolean(classFields[CLASSES_FIELD_IDS.is_default]);
      const className = classFields[CLASSES_FIELD_IDS.class_name] as string;
      if (isDefault || className === 'Alle Kinder') {
        throw new Error('Die Standardklasse kann nicht gelöscht werden. Eltern können sich hier registrieren, bevor Sie Klassen einrichten.');
      }

      // Songs scoped to THIS class record (not all records that share the class_id text)
      const songs = await this.getSongsForClassRecord(classRecordId, classIdText);

      // Registrations from the class's reverse-link — exact, no formula needed
      const linkedRegistrationIds =
        (classFields[CLASSES_FIELD_IDS.registrations] as string[] | undefined) || [];
      const registrations = linkedRegistrationIds.map(id => ({
        id,
        table: 'normalized' as const,
      }));

      if ((songs.length > 0 || registrations.length > 0) && !options?.confirmMove) {
        const error = new Error('DATA_ATTACHED') as Error & { songCount: number; registrationCount: number };
        error.songCount = songs.length;
        error.registrationCount = registrations.length;
        throw error;
      }

      if (songs.length > 0 || registrations.length > 0) {
        const eventRecordId = await this.getEventRecordIdForClass(classRecordId);
        const defaultClass = await this.getOrCreateDefaultClassForEvent(eventRecordId);

        if (songs.length > 0) {
          await this.moveSongsToClass(songs, defaultClass.recordId, defaultClass.classId);
          console.log(`Moved ${songs.length} songs from ${classRecordId} to ${defaultClass.classId}`);
        }

        if (registrations.length > 0) {
          await this.moveRegistrationsToClass(registrations, defaultClass.recordId, defaultClass.classId);
          console.log(`Moved ${registrations.length} registrations from ${classRecordId} to ${defaultClass.classId}`);
        }
      }

      await this.base(CLASSES_TABLE_ID).destroy(classRecordId);
    } catch (error) {
      if (error instanceof Error && (error.message === 'DATA_ATTACHED' || error.message === 'AMBIGUOUS_CLASS_ID')) {
        throw error;
      }
      console.error('Error deleting class:', error);
      throw new Error(`Failed to delete class: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Get songs that are linked specifically to a Class record (not just sharing the same class_id text).
   * Falls back to the text-only filter if the song lacks a class_link, since older songs
   * may only have the text class_id set.
   */
  private async getSongsForClassRecord(classRecordId: string, classIdText: string): Promise<Song[]> {
    if (!this.useNormalizedTables()) {
      return this.getSongsByClassId(classIdText);
    }
    this.ensureNormalizedTablesInitialized();
    try {
      // Pull all songs that share the class_id text, then filter to those whose class_link
      // points specifically at THIS record. Songs without a class_link still match (legacy).
      const records = await this.base(SONGS_TABLE)
        .select({
          filterByFormula: `{class_id} = '${classIdText.replace(/'/g, "\\'")}'`,
          sort: [{ field: 'order', direction: 'asc' }],
        })
        .all();
      const filtered = records.filter(record => {
        const link = (record.fields as Record<string, unknown>)[SONGS_LINKED_FIELD_IDS.class_link] as
          | string[]
          | undefined;
        if (!link || link.length === 0) return true;
        return link.includes(classRecordId);
      });
      return filtered.map(record => this.transformSongRecord(record));
    } catch (error) {
      console.error('Error getting songs for class record:', error);
      return [];
    }
  }

  /**
   * Get all collections (Choir and Teacher Song) for an event
   * Used by parent portal to display shared song collections
   */
  async getCollectionsForEvent(
    eventId: string,
    type?: 'choir' | 'teacher_song',
    options?: { excludeHidden?: boolean }
  ): Promise<TeacherClassView[]> {
    try {
      // Classes may have legacy_booking_id set to either the canonical event_id
      // or the SimplyBook ID, so look up the linked SchoolBooking to find both
      let legacyMatch = `{${CLASSES_FIELD_IDS.legacy_booking_id}} = '${eventId.replace(/'/g, "\\'")}'`;

      const airtable = getAirtableService();
      const eventRecord = await airtable.getEventByEventId(eventId);
      if (eventRecord?.simplybook_booking?.[0]) {
        const schoolBooking = await airtable.getSchoolBookingById(eventRecord.simplybook_booking[0]);
        if (schoolBooking?.simplybookId && schoolBooking.simplybookId !== eventId) {
          legacyMatch = `OR({${CLASSES_FIELD_IDS.legacy_booking_id}} = '${eventId.replace(/'/g, "\\'")}', {${CLASSES_FIELD_IDS.legacy_booking_id}} = '${schoolBooking.simplybookId.replace(/'/g, "\\'")}')`;
        }
      }

      // Build filter formula - get collections by class_type
      let filterFormula: string;
      if (type) {
        filterFormula = `AND(${legacyMatch}, {${CLASSES_FIELD_IDS.class_type}} = '${type}')`;
      } else {
        filterFormula = `AND(${legacyMatch}, OR({${CLASSES_FIELD_IDS.class_type}} = 'choir', {${CLASSES_FIELD_IDS.class_type}} = 'teacher_song'))`;
      }

      const classRecords = await this.base(CLASSES_TABLE_ID)
        .select({
          filterByFormula: filterFormula,
          returnFieldsByFieldId: true,
        })
        .all();

      // Get songs and audio files for this event
      const songs = await this.getSongsByEventId(eventId, options);
      const audioFiles = await this.getAudioFilesByEventId(eventId);

      // Build class views
      const collections: TeacherClassView[] = [];
      for (const classRecord of classRecords) {
        const classId = classRecord.fields[CLASSES_FIELD_IDS.class_id] as string;
        const className = classRecord.fields[CLASSES_FIELD_IDS.class_name] as string;
        const classType = (classRecord.fields[CLASSES_FIELD_IDS.class_type] as ClassType | undefined) || 'regular';

        const classSongs = songs.filter((s) => s.classId === classId);
        const classAudioFiles = audioFiles.filter((a) => a.classId === classId);

        collections.push({
          classId,
          className,
          numChildren: 0,
          songs: classSongs,
          audioStatus: {
            hasRawAudio: classAudioFiles.some((a) => a.type === 'raw' && a.status !== 'error'),
            hasPreview: classAudioFiles.some((a) => a.type === 'preview' && a.status !== 'error'),
            hasFinal: classAudioFiles.some((a) => a.type === 'final' && a.status !== 'error'),
          },
          classType,
        });
      }

      return collections;
    } catch (error) {
      console.error('Error getting collections for event:', error);
      return [];
    }
  }

  // =============================================================================
  // CLASS GROUP OPERATIONS ("Classes Singing Together")
  // =============================================================================

  /**
   * Transform Airtable record to ClassGroup interface
   */
  private transformGroupRecord(record: any): ClassGroup {
    const memberClasses = record.fields[GROUPS_FIELD_IDS.member_classes] || [];
    return {
      groupId: record.fields[GROUPS_FIELD_IDS.group_id] || record.id,
      groupName: record.fields[GROUPS_FIELD_IDS.group_name] || '',
      eventId: '', // Will be populated from linked record lookup
      memberClassIds: Array.isArray(memberClasses) ? memberClasses : [],
      songs: [], // Will be populated separately
      audioStatus: {
        hasRawAudio: false,
        hasPreview: false,
        hasFinal: false,
      },
      createdAt: record.fields[GROUPS_FIELD_IDS.created_at] || record.createdTime || '',
      createdBy: record.fields[GROUPS_FIELD_IDS.created_by] || '',
    };
  }

  /**
   * Get all groups for an event
   */
  async getGroupsByEventId(eventId: string): Promise<ClassGroup[]> {
    try {
      if (!this.groupsTable) {
        console.warn('Groups table not initialized');
        return [];
      }

      // First, find the Events record by event_id
      let eventRecords = await this.base(EVENTS_TABLE_ID)
        .select({
          filterByFormula: `OR({${EVENTS_FIELD_IDS.event_id}} = '${eventId.replace(/'/g, "\\'")}', {${EVENTS_FIELD_IDS.legacy_booking_id}} = '${eventId.replace(/'/g, "\\'")}')`,
          maxRecords: 1,
        })
        .firstPage();

      // Fallback: if eventId is a simplybookId (numeric or "M-xxxxxx" manual code),
      // resolve via SchoolBookings.
      if (eventRecords.length === 0 && (/^\d+$/.test(eventId) || /^M-[a-f0-9]+$/i.test(eventId))) {
        const booking = await getAirtableService().getSchoolBookingBySimplybookId(eventId);
        if (booking) {
          const eventRecord = await getAirtableService().getEventBySchoolBookingId(booking.id);
          if (eventRecord) {
            eventRecords = await this.base(EVENTS_TABLE_ID)
              .select({
                filterByFormula: `RECORD_ID() = '${eventRecord.id}'`,
                maxRecords: 1,
              })
              .firstPage();
          }
        }
      }

      if (eventRecords.length === 0) {
        return [];
      }

      const eventRecordId = eventRecords[0].id;

      // Query Groups table and filter by event_id linked record
      // Note: We fetch all groups and filter in JS because ARRAYJOIN on linked record fields
      // returns display text (primary field values), not record IDs
      const allRecords = await this.groupsTable.select({ returnFieldsByFieldId: true }).all();

      // Filter to groups where the event_id linked record contains our target event record ID
      const records = allRecords.filter((record) => {
        const linkedEventIds = record.fields[GROUPS_FIELD_IDS.event_id];
        return Array.isArray(linkedEventIds) && linkedEventIds.includes(eventRecordId);
      });

      const groups: ClassGroup[] = [];

      for (const record of records) {
        const group = this.transformGroupRecord(record);
        group.eventId = eventId;

        // Get songs for this group (stored with group_id as the class_id)
        const songs = await this.getSongsByClassId(group.groupId);
        group.songs = songs;

        // Get audio files for this group
        const audioFiles = await this.getAudioFilesByClassId(group.groupId);
        group.audioStatus = {
          hasRawAudio: audioFiles.some((a) => a.type === 'raw' && a.status !== 'error'),
          hasPreview: audioFiles.some((a) => a.type === 'preview' && a.status !== 'error'),
          hasFinal: audioFiles.some((a) => a.type === 'final' && a.status !== 'error'),
        };

        // Populate member classes details (always an array, even for empty groups)
        const memberClasses: TeacherClassView[] = [];
        if (group.memberClassIds.length > 0) {
          for (const classRecordId of group.memberClassIds) {
            try {
              // Use .select() instead of .find() to support returnFieldsByFieldId
              const classRecords = await this.base(CLASSES_TABLE_ID)
                .select({
                  filterByFormula: `RECORD_ID() = '${classRecordId}'`,
                  maxRecords: 1,
                  returnFieldsByFieldId: true,
                })
                .firstPage();
              if (classRecords.length === 0) continue;
              const classRecord = classRecords[0];
              const classId = classRecord.fields[CLASSES_FIELD_IDS.class_id] as string;
              const className = classRecord.fields[CLASSES_FIELD_IDS.class_name] as string;
              const numChildren = classRecord.fields[CLASSES_FIELD_IDS.total_children] as number | undefined;
              memberClasses.push({
                classId,
                className,
                numChildren,
                songs: [],
                audioStatus: { hasRawAudio: false, hasPreview: false, hasFinal: false },
              });
            } catch (err) {
              console.warn(`Could not fetch class record ${classRecordId}:`, err);
            }
          }
        }
        group.memberClasses = memberClasses;

        groups.push(group);
      }

      return groups;
    } catch (error) {
      console.error('Error getting groups by event ID:', error);
      return [];
    }
  }

  /**
   * Get a single group by ID
   */
  async getGroupById(groupId: string): Promise<ClassGroup | null> {
    try {
      if (!this.groupsTable) {
        return null;
      }

      // Query by group_id field
      const records = await this.groupsTable
        .select({
          filterByFormula: `{${GROUPS_FIELD_IDS.group_id}} = '${groupId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
          returnFieldsByFieldId: true,
        })
        .firstPage();

      if (records.length === 0) {
        return null;
      }

      const group = this.transformGroupRecord(records[0]);

      // Get the event_id from the linked record
      const eventLink = records[0].fields[GROUPS_FIELD_IDS.event_id];
      if (Array.isArray(eventLink) && eventLink.length > 0) {
        try {
          const eventRecord = await this.base(EVENTS_TABLE_ID).find(eventLink[0]);
          group.eventId = (eventRecord.fields[EVENTS_FIELD_IDS.event_id] || eventRecord.fields[EVENTS_FIELD_IDS.legacy_booking_id] || '') as string;
        } catch (err) {
          console.warn('Could not fetch event record:', err);
        }
      }

      // Get songs and audio for this group
      group.songs = await this.getSongsByClassId(groupId);
      const audioFiles = await this.getAudioFilesByClassId(groupId);
      group.audioStatus = {
        hasRawAudio: audioFiles.some((a) => a.type === 'raw' && a.status !== 'error'),
        hasPreview: audioFiles.some((a) => a.type === 'preview' && a.status !== 'error'),
        hasFinal: audioFiles.some((a) => a.type === 'final' && a.status !== 'error'),
      };

      return group;
    } catch (error) {
      console.error('Error getting group by ID:', error);
      return null;
    }
  }

  /**
   * Create a new class group
   */
  async createGroup(data: {
    eventId: string;
    groupName: string;
    memberClassIds: string[];  // These are class_id values (not Airtable record IDs)
    createdBy: string;
  }): Promise<ClassGroup> {
    try {
      if (!this.groupsTable) {
        throw new Error('Groups table not initialized');
      }

      if (data.memberClassIds.length < 2) {
        throw new Error('A group must contain at least 2 classes');
      }

      // Generate a unique group_id
      const groupId = `group_${data.eventId}_${Date.now()}`;

      // Find the Events record
      let eventRecords = await this.base(EVENTS_TABLE_ID)
        .select({
          filterByFormula: `OR({${EVENTS_FIELD_IDS.event_id}} = '${data.eventId.replace(/'/g, "\\'")}', {${EVENTS_FIELD_IDS.legacy_booking_id}} = '${data.eventId.replace(/'/g, "\\'")}')`,
          maxRecords: 1,
        })
        .firstPage();

      // Fallback: if eventId is a simplybookId (numeric or "M-xxxxxx" manual code),
      // resolve via SchoolBookings.
      if (eventRecords.length === 0 && (/^\d+$/.test(data.eventId) || /^M-[a-f0-9]+$/i.test(data.eventId))) {
        console.log(`createGroup: eventId "${data.eventId}" looks like a simplybookId, trying fallback resolution`);
        const booking = await getAirtableService().getSchoolBookingBySimplybookId(data.eventId);
        if (booking) {
          const eventRecord = await getAirtableService().getEventBySchoolBookingId(booking.id);
          if (eventRecord) {
            console.log(`createGroup: Resolved Event via SchoolBooking: ${eventRecord.id} (${eventRecord.event_id})`);
            // Get the event record from Airtable directly
            eventRecords = await this.base(EVENTS_TABLE_ID)
              .select({
                filterByFormula: `RECORD_ID() = '${eventRecord.id}'`,
                maxRecords: 1,
              })
              .firstPage();
          }
        }
      }

      if (eventRecords.length === 0) {
        throw new Error('Event not found');
      }

      const eventRecordId = eventRecords[0].id;

      // Convert class_id values to Airtable record IDs
      const classRecordIds: string[] = [];
      for (const classId of data.memberClassIds) {
        const classRecords = await this.base(CLASSES_TABLE_ID)
          .select({
            filterByFormula: `{${CLASSES_FIELD_IDS.class_id}} = '${classId.replace(/'/g, "\\'")}'`,
            maxRecords: 1,
          })
          .firstPage();

        if (classRecords.length > 0) {
          classRecordIds.push(classRecords[0].id);
        } else {
          console.warn(`Class not found: ${classId}`);
        }
      }

      if (classRecordIds.length < 2) {
        throw new Error('Could not find enough valid classes to create group');
      }

      // Create the group record
      const record = await this.groupsTable.create({
        [GROUPS_FIELD_IDS.group_id]: groupId,
        [GROUPS_FIELD_IDS.group_name]: data.groupName,
        [GROUPS_FIELD_IDS.event_id]: [eventRecordId],
        [GROUPS_FIELD_IDS.member_classes]: classRecordIds,
        [GROUPS_FIELD_IDS.created_at]: new Date().toISOString(),
        [GROUPS_FIELD_IDS.created_by]: data.createdBy,
      });

      const group = this.transformGroupRecord(record);
      group.eventId = data.eventId;
      group.memberClassIds = classRecordIds;

      return group;
    } catch (error) {
      console.error('Error creating group:', error);
      throw new Error(`Failed to create group: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Update a class group
   */
  async updateGroup(
    groupId: string,
    data: UpdateClassGroupInput
  ): Promise<ClassGroup> {
    try {
      if (!this.groupsTable) {
        throw new Error('Groups table not initialized');
      }

      // Find the group record
      const records = await this.groupsTable
        .select({
          filterByFormula: `{${GROUPS_FIELD_IDS.group_id}} = '${groupId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
          returnFieldsByFieldId: true,
        })
        .firstPage();

      if (records.length === 0) {
        throw new Error('Group not found');
      }

      const recordId = records[0].id;
      const updateFields: Record<string, any> = {};

      if (data.groupName !== undefined) {
        updateFields[GROUPS_FIELD_IDS.group_name] = data.groupName;
      }

      if (data.memberClassIds !== undefined) {
        if (data.memberClassIds.length < 2) {
          throw new Error('A group must contain at least 2 classes');
        }

        // Convert class_id values to Airtable record IDs
        const classRecordIds: string[] = [];
        for (const classId of data.memberClassIds) {
          const classRecords = await this.base(CLASSES_TABLE_ID)
            .select({
              filterByFormula: `{${CLASSES_FIELD_IDS.class_id}} = '${classId.replace(/'/g, "\\'")}'`,
              maxRecords: 1,
            })
            .firstPage();

          if (classRecords.length > 0) {
            classRecordIds.push(classRecords[0].id);
          }
        }

        if (classRecordIds.length < 2) {
          throw new Error('Could not find enough valid classes');
        }

        updateFields[GROUPS_FIELD_IDS.member_classes] = classRecordIds;
      }

      const updatedRecord = await this.groupsTable.update(recordId, updateFields);
      const group = this.transformGroupRecord(updatedRecord);

      // Fetch full group details
      const fullGroup = await this.getGroupById(groupId);
      return fullGroup || group;
    } catch (error) {
      console.error('Error updating group:', error);
      throw new Error(`Failed to update group: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Delete a class group
   * - If songs or audio files exist and confirmMove is false, throws DATA_ATTACHED error with counts
   * - If confirmMove is true, moves all songs to "Alle Kinder" before deleting
   */
  async deleteGroup(groupId: string, options?: { confirmMove?: boolean }): Promise<void> {
    try {
      if (!this.groupsTable) {
        throw new Error('Groups table not initialized');
      }

      // Find the group record
      const records = await this.groupsTable
        .select({
          filterByFormula: `{${GROUPS_FIELD_IDS.group_id}} = '${groupId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
          returnFieldsByFieldId: true,
        })
        .firstPage();

      if (records.length === 0) {
        throw new Error('Group not found');
      }

      const groupRecord = records[0];

      // Check what data needs to be moved
      const songs = await this.getSongsByClassId(groupId);
      const audioFiles = await this.getAudioFilesByClassId(groupId);

      // If data exists and no confirmation, throw error with counts for frontend dialog
      if ((songs.length > 0 || audioFiles.length > 0) && !options?.confirmMove) {
        const error = new Error('DATA_ATTACHED') as Error & { songCount: number; audioFileCount: number };
        error.songCount = songs.length;
        error.audioFileCount = audioFiles.length;
        throw error;
      }

      // Move songs to "Alle Kinder" before deleting (if confirmed)
      if (songs.length > 0) {
        // Get the event record ID from the group's linked event
        const eventLink = groupRecord.fields[GROUPS_FIELD_IDS.event_id] as string[] | undefined;
        if (!eventLink || eventLink.length === 0) {
          throw new Error('Group not linked to event');
        }
        const eventRecordId = eventLink[0];

        // Get or create the default class for this event
        const defaultClass = await this.getOrCreateDefaultClassForEvent(eventRecordId);

        // Move songs to default class
        await this.moveSongsToClass(songs, defaultClass.recordId, defaultClass.classId);
        console.log(`Moved ${songs.length} songs from group ${groupId} to ${defaultClass.classId}`);
      }

      // Note: Audio files are moved along with songs (they reference the song, not the group directly)
      // Audio files that reference the group's classId directly will remain orphaned
      // In practice, this should be rare as audio files are typically linked to songs

      await this.groupsTable.destroy(groupRecord.id);
    } catch (error) {
      // Re-throw DATA_ATTACHED errors as-is (they're expected)
      if (error instanceof Error && error.message === 'DATA_ATTACHED') {
        throw error;
      }
      console.error('Error deleting group:', error);
      throw new Error(`Failed to delete group: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Get all groups that a specific class belongs to
   */
  async getGroupsForClass(classId: string, options?: { excludeHidden?: boolean }): Promise<ClassGroup[]> {
    try {
      if (!this.groupsTable) {
        return [];
      }

      // First, find the class record ID
      const classRecords = await this.base(CLASSES_TABLE_ID)
        .select({
          filterByFormula: `{${CLASSES_FIELD_IDS.class_id}} = '${classId.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
        })
        .firstPage();

      if (classRecords.length === 0) {
        return [];
      }

      const classRecordId = classRecords[0].id;

      // Query Groups where member_classes contains this class record ID
      // Note: We fetch all groups and filter in JS because ARRAYJOIN on linked record fields
      // returns display text (primary field values), not record IDs
      const allRecords = await this.groupsTable.select({ returnFieldsByFieldId: true }).all();

      const records = allRecords.filter((record) => {
        const memberClassIds = record.fields[GROUPS_FIELD_IDS.member_classes];
        return Array.isArray(memberClassIds) && memberClassIds.includes(classRecordId);
      });

      const groups: ClassGroup[] = [];
      for (const record of records) {
        const group = this.transformGroupRecord(record);

        // Get the event_id from the linked record
        const eventLink = record.fields[GROUPS_FIELD_IDS.event_id];
        if (Array.isArray(eventLink) && eventLink.length > 0) {
          try {
            const eventRecord = await this.base(EVENTS_TABLE_ID).find(eventLink[0]);
            group.eventId = (eventRecord.fields[EVENTS_FIELD_IDS.event_id] || eventRecord.fields[EVENTS_FIELD_IDS.legacy_booking_id] || '') as string;
          } catch (err) {
            console.warn('Could not fetch event record:', err);
          }
        }

        // Get songs for this group (stored with group_id as the class_id)
        const songs = await this.getSongsByClassId(group.groupId, options);
        group.songs = songs;

        // Get audio files for this group
        const audioFiles = await this.getAudioFilesByClassId(group.groupId);
        group.audioStatus = {
          hasRawAudio: audioFiles.some((a) => a.type === 'raw' && a.status !== 'error'),
          hasPreview: audioFiles.some((a) => a.type === 'preview' && a.status !== 'error'),
          hasFinal: audioFiles.some((a) => a.type === 'final' && a.status !== 'error'),
        };

        groups.push(group);
      }

      return groups;
    } catch (error) {
      console.error('Error getting groups for class:', error);
      return [];
    }
  }

  /**
   * Verify that a teacher owns a group (via event ownership)
   */
  async verifyTeacherOwnsGroup(groupId: string, teacherEmail: string): Promise<boolean> {
    try {
      const group = await this.getGroupById(groupId);
      if (!group || !group.eventId) {
        return false;
      }

      // Check if teacher has access to this event
      const event = await this.getTeacherEventDetail(group.eventId, teacherEmail);
      return event !== null;
    } catch (error) {
      console.error('Error verifying group ownership:', error);
      return false;
    }
  }

  // =============================================================================
  // TEACHER EVENT VIEW OPERATIONS
  // =============================================================================

  /**
   * Get registration count for an event using normalized tables or legacy fallback
   */
  private async getRegistrationCountForEvent(eventId: string): Promise<number> {
    if (this.useNormalizedTables()) {
      try {
        const airtableService = getAirtableService();
        const eventRecordId = await airtableService.getEventsRecordIdByBookingId(eventId);
        if (!eventRecordId) return 0;
        const counts = await airtableService.getRegistrationCountsByEventIds([eventRecordId]);
        return counts.get(eventRecordId) || 0;
      } catch (err) {
        console.warn('Could not get normalized registration count:', err);
        return 0;
      }
    }
    // Legacy fallback
    try {
      const records = await this.base(PARENT_JOURNEY_TABLE)
        .select({
          filterByFormula: `AND({${AIRTABLE_FIELD_IDS.booking_id}} = '${eventId.replace(/'/g, "\\'")}', {${AIRTABLE_FIELD_IDS.registered_child}} != '')`,
        })
        .all();
      return records.length;
    } catch (err) {
      console.warn('Could not get legacy registration count:', err);
      return 0;
    }
  }

  /**
   * Fetch assigned staff profile for an Event.
   * Returns AssignedStaffInfo or null if no staff assigned.
   */
  private async getAssignedStaffInfo(assignedStaffIds?: string[]): Promise<AssignedStaffInfo | null> {
    if (!assignedStaffIds || assignedStaffIds.length === 0) return null;

    const person = await getAirtableService().getPersonWithProfile(assignedStaffIds[0]);
    if (!person || !person.staff_name) return null;

    let profilePhotoUrl: string | undefined;
    if (person.profile_photo) {
      try {
        profilePhotoUrl = await getR2Service().generateSignedUrlForAssetsBucket(person.profile_photo, 86400); // 24h expiry
      } catch (err) {
        console.warn('Failed to generate staff photo URL:', err);
      }
    }

    return {
      name: person.staff_name,
      email: person.email,
      phone: person.phone,
      bio: person.bio,
      profilePhotoUrl,
    };
  }

  /**
   * Get events for a teacher (by email)
   * Returns events where the teacher's email matches the school contact
   */
  async getTeacherEvents(teacherEmail: string): Promise<TeacherEventView[]> {
    try {
      // Get teacher's bookings from SchoolBookings table (source of truth)
      const schoolBookings = await getAirtableService().getBookingsForTeacher(teacherEmail);

      // Check parent_journey_table for legacy/test events not in SchoolBookings
      // Only query when not using normalized tables (legacy fallback)
      const legacyEventIds = new Set<string>();
      const legacyEventData = new Map<string, { schoolName: string; eventDate: string; eventType: string }>();

      if (!this.useNormalizedTables()) {
        const legacyRecords = await this.base(PARENT_JOURNEY_TABLE)
          .select({
            filterByFormula: `LOWER({${AIRTABLE_FIELD_IDS.parent_email}}) = LOWER('${teacherEmail.replace(/'/g, "\\'")}')`,
          })
          .all();

        for (const record of legacyRecords) {
          const eventId = (record.fields.booking_id || record.fields[AIRTABLE_FIELD_IDS.booking_id]) as string;
          if (eventId && !legacyEventIds.has(eventId)) {
            legacyEventIds.add(eventId);
            legacyEventData.set(eventId, {
              schoolName: (record.fields.school_name || record.fields[AIRTABLE_FIELD_IDS.school_name] || '') as string,
              eventDate: (record.fields.booking_date || record.fields[AIRTABLE_FIELD_IDS.booking_date] || '') as string,
              eventType: (record.fields.event_type || record.fields[AIRTABLE_FIELD_IDS.event_type] || '') as string,
            });
          }
        }
      }

      // Build a set of booking IDs we already have from SchoolBookings
      const schoolBookingIds = new Set(schoolBookings.map(b => b.simplybookId).filter(Boolean));

      // Get teacher record to check linked_events field
      const teacher = await this.getTeacherByEmail(teacherEmail);
      const linkedEventRecordIds = teacher?.linkedEvents || [];

      // Fetch events directly linked to teacher via Teachers.linked_events
      const linkedEvents = await getAirtableService().getEventsByRecordIds(linkedEventRecordIds);

      // Track all processed event IDs to avoid duplicates
      const processedEventIds = new Set<string>();

      // Build TeacherEventView array
      const events: TeacherEventView[] = [];

      // Process SchoolBookings first
      for (const booking of schoolBookings) {
        // Look up the Event record to get the canonical event_id
        // This ensures we use a consistent identifier for class queries
        const eventRecord = await getAirtableService().getEventBySchoolBookingId(booking.id);

        // Use Event's event_id if available, fallback to simplybookId for legacy support
        const eventId = eventRecord?.event_id || booking.simplybookId;
        if (!eventId) continue;

        const actualEventDate = booking.startDate || '';
        const actualSchoolName = booking.schoolName || '';

        // Query Classes table using Event's linked class record IDs (primary)
        // Falls back to legacy_booking_id text match if Event record unavailable
        let classRecords: Airtable.Records<Airtable.FieldSet>;

        const linkedClassIds = eventRecord?.classes;
        if (linkedClassIds && linkedClassIds.length > 0) {
          // Fetch classes by linked record IDs from Event — guaranteed complete
          const classFormula = linkedClassIds.length === 1
            ? `RECORD_ID() = '${linkedClassIds[0]}'`
            : `OR(${linkedClassIds.map(id => `RECORD_ID() = '${id}'`).join(',')})`;

          classRecords = await this.base(CLASSES_TABLE_ID)
            .select({
              filterByFormula: classFormula,
              returnFieldsByFieldId: true,
            })
            .all();
        } else {
          // Fallback: text-based lookup (legacy events without linked records)
          const simplybookId = booking.simplybookId;
          const classFilterFormula = simplybookId && simplybookId !== eventId
            ? `OR({${CLASSES_FIELD_IDS.legacy_booking_id}} = '${eventId.replace(/'/g, "\\'")}', {${CLASSES_FIELD_IDS.legacy_booking_id}} = '${simplybookId.replace(/'/g, "\\'")}')`
            : `{${CLASSES_FIELD_IDS.legacy_booking_id}} = '${eventId.replace(/'/g, "\\'")}'`;

          classRecords = await this.base(CLASSES_TABLE_ID)
            .select({
              filterByFormula: classFilterFormula,
              returnFieldsByFieldId: true,
            })
            .all();
        }

        // Get songs and audio files for this event (exclude engineer-hidden songs)
        const songs = await this.getSongsByEventId(eventId, { excludeHidden: true });
        const audioFiles = await this.getAudioFilesByEventId(eventId);

        // Build class views from Classes table
        let classViews: TeacherClassView[] = [];
        for (const classRecord of classRecords) {
          const classId = classRecord.fields[CLASSES_FIELD_IDS.class_id] as string;
          const className = classRecord.fields[CLASSES_FIELD_IDS.class_name] as string;
          const numChildren = classRecord.fields[CLASSES_FIELD_IDS.total_children] as number | undefined;
          const isDefault = Boolean(classRecord.fields[CLASSES_FIELD_IDS.is_default]);
          const classType = (classRecord.fields[CLASSES_FIELD_IDS.class_type] as ClassType | undefined) || 'regular';

          const classSongs = songs.filter((s) => s.classId === classId);
          const classAudioFiles = audioFiles.filter((a) => a.classId === classId);

          classViews.push({
            classId,
            className,
            numChildren,
            songs: classSongs,
            audioStatus: {
              hasRawAudio: classAudioFiles.some((a) => a.type === 'raw' && a.status !== 'error'),
              hasPreview: classAudioFiles.some((a) => a.type === 'preview' && a.status !== 'error'),
              hasFinal: classAudioFiles.some((a) => a.type === 'final' && a.status !== 'error'),
            },
            isDefault,
            classType,
          });
        }

        // Collapse duplicate class rows (drifted-class_id duplicates) before counts/display
        classViews = dedupeClassViews(classViews);

        // Determine event status - Use date-only comparison to avoid timezone issues
        const eventDate = new Date(actualEventDate);
        const now = new Date();

        // Normalize both dates to start of day in local timezone
        const eventDateOnly = new Date(
          eventDate.getFullYear(),
          eventDate.getMonth(),
          eventDate.getDate()
        );
        const nowDateOnly = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate()
        );

        // Events with no classes are considered "needs-setup"
        const needsSetup = classViews.length === 0;

        let status: 'upcoming' | 'in-progress' | 'completed' | 'needs-setup';
        if (needsSetup) {
          status = 'needs-setup';
        } else if (eventDateOnly > nowDateOnly) {
          status = 'upcoming';
        } else if (eventDateOnly.getTime() === nowDateOnly.getTime()) {
          status = 'in-progress';
        } else {
          status = 'completed';
        }

        // Calculate progress metrics
        const classesCount = classViews.length;
        const songsCount = songs.length;

        const registrationsCount = await this.getRegistrationCountForEvent(eventId);

        // Calculate total expected children (sum of total_children from all classes)
        const totalChildrenExpected = classViews.reduce(
          (sum, cls) => sum + (cls.numChildren || 0),
          0
        );

        // Calculate days and weeks until event
        const msPerDay = 24 * 60 * 60 * 1000;
        const daysUntilEvent = Math.floor((eventDate.getTime() - now.getTime()) / msPerDay);
        const weeksUntilEvent = Math.round(daysUntilEvent / 7);

        // Expected songs: default to 1 song per class
        const SONGS_PER_CLASS = 1;
        const expectedSongs = classesCount * SONGS_PER_CLASS;

        const assignedStaff = await this.getAssignedStaffInfo(eventRecord?.assigned_staff) ?? undefined;

        events.push({
          eventId,
          simplybookId: booking.simplybookId, // Store simplybookId for fallback lookup
          schoolName: actualSchoolName,
          eventDate: actualEventDate,
          eventType: 'MiniMusiker Day',
          classes: classViews,
          status,
          simplybookHash: booking.simplybookHash,
          bookingRecordId: booking.id,
          schoolAddress: booking.schoolAddress,
          schoolPhone: booking.schoolPhone,
          isSchulsong: eventRecord?.is_schulsong === true,
          isSchulsongOnly: eventRecord ? isSchulsongOnlyEvent(eventRecord) : false,
          scsShirtsIncluded: eventRecord?.scs_shirts_included === true,
          estimatedChildren: eventRecord?.estimated_children,
          tracklistFinalizedAt: eventRecord?.tracklist_finalized_at,
          schulsongTracklistTitle: eventRecord?.schulsong_tracklist_title,
          assignedStaff,
          progress: {
            classesCount,
            expectedClasses: undefined,
            songsCount,
            expectedSongs,
            registrationsCount,
            totalChildrenExpected: totalChildrenExpected > 0 ? totalChildrenExpected : undefined,
            daysUntilEvent,
            weeksUntilEvent,
          },
        });

        // Track this event to avoid duplicates from linked_events
        processedEventIds.add(eventId);
        // Also track simplybookId to detect duplicates
        if (booking.simplybookId) {
          processedEventIds.add(booking.simplybookId);
        }
      }

      // Process legacy events not in SchoolBookings
      for (const eventId of legacyEventIds) {
        if (schoolBookingIds.has(eventId)) continue; // Skip if already processed

        const legacyData = legacyEventData.get(eventId)!;
        const actualEventDate = legacyData.eventDate;
        const actualSchoolName = legacyData.schoolName;

        // Query Classes table to get classes for this event
        const classRecords = await this.base(CLASSES_TABLE_ID)
          .select({
            filterByFormula: `{${CLASSES_FIELD_IDS.legacy_booking_id}} = '${eventId.replace(/'/g, "\\'")}'`,
            returnFieldsByFieldId: true,
          })
          .all();

        // Get songs and audio files for this event (exclude engineer-hidden songs)
        const songs = await this.getSongsByEventId(eventId, { excludeHidden: true });
        const audioFiles = await this.getAudioFilesByEventId(eventId);

        // Build class views from Classes table
        let classViews: TeacherClassView[] = [];
        for (const classRecord of classRecords) {
          const classId = classRecord.fields[CLASSES_FIELD_IDS.class_id] as string;
          const className = classRecord.fields[CLASSES_FIELD_IDS.class_name] as string;
          const numChildren = classRecord.fields[CLASSES_FIELD_IDS.total_children] as number | undefined;
          const isDefault = Boolean(classRecord.fields[CLASSES_FIELD_IDS.is_default]);
          const classType = (classRecord.fields[CLASSES_FIELD_IDS.class_type] as ClassType | undefined) || 'regular';

          const classSongs = songs.filter((s) => s.classId === classId);
          const classAudioFiles = audioFiles.filter((a) => a.classId === classId);

          classViews.push({
            classId,
            className,
            numChildren,
            songs: classSongs,
            audioStatus: {
              hasRawAudio: classAudioFiles.some((a) => a.type === 'raw' && a.status !== 'error'),
              hasPreview: classAudioFiles.some((a) => a.type === 'preview' && a.status !== 'error'),
              hasFinal: classAudioFiles.some((a) => a.type === 'final' && a.status !== 'error'),
            },
            isDefault,
            classType,
          });
        }

        // Collapse duplicate class rows (drifted-class_id duplicates) before counts/display
        classViews = dedupeClassViews(classViews);

        // Determine event status
        const eventDate = new Date(actualEventDate);
        const now = new Date();
        const eventDateOnly = new Date(eventDate.getFullYear(), eventDate.getMonth(), eventDate.getDate());
        const nowDateOnly = new Date(now.getFullYear(), now.getMonth(), now.getDate());

        const needsSetup = classViews.length === 0;
        let status: 'upcoming' | 'in-progress' | 'completed' | 'needs-setup';
        if (needsSetup) {
          status = 'needs-setup';
        } else if (eventDateOnly > nowDateOnly) {
          status = 'upcoming';
        } else if (eventDateOnly.getTime() === nowDateOnly.getTime()) {
          status = 'in-progress';
        } else {
          status = 'completed';
        }

        // Calculate progress metrics
        const classesCount = classViews.length;
        const songsCount = songs.length;

        const registrationsCount = await this.getRegistrationCountForEvent(eventId);

        const totalChildrenExpected = classViews.reduce((sum, cls) => sum + (cls.numChildren || 0), 0);
        const msPerDay = 24 * 60 * 60 * 1000;
        const daysUntilEvent = Math.floor((eventDate.getTime() - now.getTime()) / msPerDay);
        const weeksUntilEvent = Math.round(daysUntilEvent / 7);
        const SONGS_PER_CLASS = 1;
        const expectedSongs = classesCount * SONGS_PER_CLASS;

        events.push({
          eventId,
          schoolName: actualSchoolName,
          eventDate: actualEventDate,
          eventType: legacyData.eventType || 'MiniMusiker Day',
          classes: classViews,
          status,
          progress: {
            classesCount,
            expectedClasses: undefined,
            songsCount,
            expectedSongs,
            registrationsCount,
            totalChildrenExpected: totalChildrenExpected > 0 ? totalChildrenExpected : undefined,
            daysUntilEvent,
            weeksUntilEvent,
          },
        });

        // Track this event to avoid duplicates from linked_events
        processedEventIds.add(eventId);
      }

      // Process events from Teachers.linked_events that aren't already included
      // No date filter — invited teachers should see past events (same as primary teachers)
      for (const linkedEvent of linkedEvents) {
        const eventId = linkedEvent.event_id;

        // Skip if already processed via SchoolBookings or legacy
        if (processedEventIds.has(eventId)) continue;
        if (schoolBookingIds.has(eventId)) continue;
        if (legacyEventIds.has(eventId)) continue;

        const actualEventDate = linkedEvent.event_date;
        const actualSchoolName = linkedEvent.school_name;

        // Query Classes using Event's linked class record IDs
        let classRecords: Airtable.Records<Airtable.FieldSet>;

        const linkedClassIds = linkedEvent.classes;
        if (linkedClassIds && linkedClassIds.length > 0) {
          const classFormula = linkedClassIds.length === 1
            ? `RECORD_ID() = '${linkedClassIds[0]}'`
            : `OR(${linkedClassIds.map(id => `RECORD_ID() = '${id}'`).join(',')})`;

          classRecords = await this.base(CLASSES_TABLE_ID)
            .select({
              filterByFormula: classFormula,
              returnFieldsByFieldId: true,
            })
            .all();
        } else {
          classRecords = await this.base(CLASSES_TABLE_ID)
            .select({
              filterByFormula: `{${CLASSES_FIELD_IDS.legacy_booking_id}} = '${eventId.replace(/'/g, "\\'")}'`,
              returnFieldsByFieldId: true,
            })
            .all();
        }

        // Get songs and audio files for this event (exclude engineer-hidden songs)
        const songs = await this.getSongsByEventId(eventId, { excludeHidden: true });
        const audioFiles = await this.getAudioFilesByEventId(eventId);

        // Build class views from Classes table
        let classViews: TeacherClassView[] = [];
        for (const classRecord of classRecords) {
          const classId = classRecord.fields[CLASSES_FIELD_IDS.class_id] as string;
          const className = classRecord.fields[CLASSES_FIELD_IDS.class_name] as string;
          const numChildren = classRecord.fields[CLASSES_FIELD_IDS.total_children] as number | undefined;
          const isDefault = Boolean(classRecord.fields[CLASSES_FIELD_IDS.is_default]);
          const classType = (classRecord.fields[CLASSES_FIELD_IDS.class_type] as ClassType | undefined) || 'regular';

          const classSongs = songs.filter((s) => s.classId === classId);
          const classAudioFiles = audioFiles.filter((a) => a.classId === classId);

          classViews.push({
            classId,
            className,
            numChildren,
            songs: classSongs,
            audioStatus: {
              hasRawAudio: classAudioFiles.some((a) => a.type === 'raw' && a.status !== 'error'),
              hasPreview: classAudioFiles.some((a) => a.type === 'preview' && a.status !== 'error'),
              hasFinal: classAudioFiles.some((a) => a.type === 'final' && a.status !== 'error'),
            },
            isDefault,
            classType,
          });
        }

        // Collapse duplicate class rows (drifted-class_id duplicates) before counts/display
        classViews = dedupeClassViews(classViews);

        // Determine event status
        const eventDateParsed = new Date(actualEventDate);
        const now = new Date();
        const eventDateOnly = new Date(eventDateParsed.getFullYear(), eventDateParsed.getMonth(), eventDateParsed.getDate());
        const nowDateOnly = new Date(now.getFullYear(), now.getMonth(), now.getDate());

        const needsSetup = classViews.length === 0;
        let status: 'upcoming' | 'in-progress' | 'completed' | 'needs-setup';
        if (needsSetup) {
          status = 'needs-setup';
        } else if (eventDateOnly > nowDateOnly) {
          status = 'upcoming';
        } else if (eventDateOnly.getTime() === nowDateOnly.getTime()) {
          status = 'in-progress';
        } else {
          status = 'completed';
        }

        // Calculate progress metrics
        const classesCount = classViews.length;
        const songsCount = songs.length;

        const registrationsCount = await this.getRegistrationCountForEvent(eventId);

        const totalChildrenExpected = classViews.reduce((sum, cls) => sum + (cls.numChildren || 0), 0);
        const msPerDay = 24 * 60 * 60 * 1000;
        const daysUntilEvent = Math.floor((eventDateParsed.getTime() - now.getTime()) / msPerDay);
        const weeksUntilEvent = Math.round(daysUntilEvent / 7);
        const SONGS_PER_CLASS = 1;
        const expectedSongs = classesCount * SONGS_PER_CLASS;

        const assignedStaff = await this.getAssignedStaffInfo(linkedEvent.assigned_staff) ?? undefined;

        events.push({
          eventId,
          schoolName: actualSchoolName,
          eventDate: actualEventDate,
          eventType: linkedEvent.event_type || 'MiniMusiker Day',
          classes: classViews,
          status,
          simplybookHash: undefined,  // No booking for directly linked events
          bookingRecordId: undefined, // No booking for directly linked events
          isSchulsong: linkedEvent.is_schulsong === true,
          isSchulsongOnly: isSchulsongOnlyEvent(linkedEvent),
          scsShirtsIncluded: linkedEvent.scs_shirts_included === true,
          estimatedChildren: linkedEvent.estimated_children,
          tracklistFinalizedAt: linkedEvent.tracklist_finalized_at,
          schulsongTracklistTitle: linkedEvent.schulsong_tracklist_title,
          assignedStaff,
          progress: {
            classesCount,
            expectedClasses: undefined,
            songsCount,
            expectedSongs,
            registrationsCount,
            totalChildrenExpected: totalChildrenExpected > 0 ? totalChildrenExpected : undefined,
            daysUntilEvent,
            weeksUntilEvent,
          },
        });

        processedEventIds.add(eventId);
      }

      // Sort by date (upcoming first)
      events.sort((a, b) => new Date(a.eventDate).getTime() - new Date(b.eventDate).getTime());

      return events;
    } catch (error) {
      console.error('Error getting teacher events:', error);
      return [];
    }
  }

  /**
   * Get a single event detail for teacher
   * Supports lookup by canonical eventId or simplybookId for backward compatibility
   */
  async getTeacherEventDetail(eventId: string, teacherEmail: string): Promise<TeacherEventView | null> {
    const events = await this.getTeacherEvents(teacherEmail);
    // First try exact match on eventId
    let event = events.find((e) => e.eventId === eventId);
    // If not found, try matching by simplybookId (for setup-booking page compatibility)
    if (!event) {
      event = events.find((e) => e.simplybookId === eventId);
    }
    return event || null;
  }

  // =============================================================================
  // TEACHER INVITE OPERATIONS
  // =============================================================================

  /**
   * Transform Airtable record to TeacherInvite interface
   */
  private transformInviteRecord(record: any): TeacherInvite {
    const fields = record.fields;
    return {
      id: record.id,
      inviteToken: fields[TEACHER_INVITES_FIELD_IDS.invite_token] || fields.invite_token || '',
      eventId: '', // Populated from linked event
      eventRecordId: Array.isArray(fields[TEACHER_INVITES_FIELD_IDS.event_id])
        ? fields[TEACHER_INVITES_FIELD_IDS.event_id][0]
        : fields[TEACHER_INVITES_FIELD_IDS.event_id],
      invitedBy: Array.isArray(fields[TEACHER_INVITES_FIELD_IDS.invited_by])
        ? fields[TEACHER_INVITES_FIELD_IDS.invited_by][0]
        : fields[TEACHER_INVITES_FIELD_IDS.invited_by] || '',
      expiresAt: fields[TEACHER_INVITES_FIELD_IDS.expires_at] || fields.expires_at || '',
      usedAt: fields[TEACHER_INVITES_FIELD_IDS.used_at] || fields.used_at,
      usedBy: Array.isArray(fields[TEACHER_INVITES_FIELD_IDS.used_by])
        ? fields[TEACHER_INVITES_FIELD_IDS.used_by][0]
        : fields[TEACHER_INVITES_FIELD_IDS.used_by],
      status: fields[TEACHER_INVITES_FIELD_IDS.status] || fields.status || 'pending',
    };
  }

  /**
   * Create an invite for a teacher to access a specific event
   * @param eventRecordId - The Airtable record ID of the event
   * @param invitedByTeacherId - The teacher record ID who is creating the invite, or null for admin-initiated invites
   * @returns Token, expiry date, and full invite URL
   */
  async createEventInvite(
    eventRecordId: string,
    invitedByTeacherId: string | null
  ): Promise<{
    token: string;
    expiresAt: string;
    inviteUrl: string;
  }> {
    try {
      // Generate 64-char hex token
      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + INVITE_EXPIRY_MS).toISOString();

      const fields: Record<string, any> = {
        [TEACHER_INVITES_FIELD_IDS.invite_token]: token,
        [TEACHER_INVITES_FIELD_IDS.event_id]: [eventRecordId],
        [TEACHER_INVITES_FIELD_IDS.expires_at]: expiresAt,
        [TEACHER_INVITES_FIELD_IDS.status]: 'pending',
      };
      if (invitedByTeacherId) {
        fields[TEACHER_INVITES_FIELD_IDS.invited_by] = [invitedByTeacherId];
      }
      await this.base(TEACHER_INVITES_TABLE_ID).create(fields);

      const appUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://portal.minimusiker.de';
      const inviteUrl = `${appUrl}/paedagogen-einladung/${token}`;

      return {
        token,
        expiresAt,
        inviteUrl,
      };
    } catch (error) {
      console.error('Error creating event invite:', error);
      throw new Error(`Failed to create invite: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Get invite by token
   * Returns null if not found, expired, or already used
   */
  async getInviteByToken(token: string): Promise<TeacherInvite | null> {
    try {
      const records = await this.base(TEACHER_INVITES_TABLE_ID)
        .select({
          filterByFormula: `{${TEACHER_INVITES_FIELD_IDS.invite_token}} = '${token.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
          returnFieldsByFieldId: true,
        })
        .all();

      if (records.length === 0) {
        return null;
      }

      const invite = this.transformInviteRecord(records[0]);

      // Check if already used
      if (invite.status === 'accepted' || invite.usedAt) {
        return null;
      }

      // Check expiration
      if (invite.expiresAt && new Date(invite.expiresAt) < new Date()) {
        // Mark as expired
        await this.base(TEACHER_INVITES_TABLE_ID).update(records[0].id, {
          [TEACHER_INVITES_FIELD_IDS.status]: 'expired',
        });
        return null;
      }

      // Populate invitedByName
      if (invite.invitedBy) {
        const invitingTeacher = await this.getTeacherById(invite.invitedBy);
        if (invitingTeacher) {
          invite.invitedByName = invitingTeacher.name;
        }
      }

      return invite;
    } catch (error) {
      console.error('Error getting invite by token:', error);
      return null;
    }
  }

  /**
   * Accept an invite - creates/links teacher and grants event access
   * @param token - The invite token
   * @param email - Email of the accepting teacher
   * @param name - Optional name for new teachers
   * @returns The teacher and eventId for session/redirect
   */
  async acceptInvite(
    token: string,
    email: string,
    name?: string
  ): Promise<{
    teacher: Teacher;
    eventId: string;
    eventRecordId: string;
  }> {
    try {
      // Validate the invite
      const records = await this.base(TEACHER_INVITES_TABLE_ID)
        .select({
          filterByFormula: `{${TEACHER_INVITES_FIELD_IDS.invite_token}} = '${token.replace(/'/g, "\\'")}'`,
          maxRecords: 1,
          returnFieldsByFieldId: true,
        })
        .all();

      if (records.length === 0) {
        throw new Error('Invite not found');
      }

      const inviteRecord = records[0];
      const invite = this.transformInviteRecord(inviteRecord);

      // Check if already used
      if (invite.status === 'accepted' || invite.usedAt) {
        throw new Error('This invite has already been used');
      }

      // Check expiration
      if (invite.expiresAt && new Date(invite.expiresAt) < new Date()) {
        await this.base(TEACHER_INVITES_TABLE_ID).update(inviteRecord.id, {
          [TEACHER_INVITES_FIELD_IDS.status]: 'expired',
        });
        throw new Error('This invite has expired');
      }

      // Get event record ID from invite
      const eventRecordId = invite.eventRecordId;
      if (!eventRecordId) {
        throw new Error('Invalid invite: no event linked');
      }

      // Get the event to find the event_id (booking_id)
      // Use select with returnFieldsByFieldId instead of .find()
      const eventRecords = await this.base(EVENTS_TABLE_ID)
        .select({
          filterByFormula: `RECORD_ID() = '${eventRecordId}'`,
          maxRecords: 1,
          returnFieldsByFieldId: true,
        })
        .firstPage();

      if (eventRecords.length === 0) {
        throw new Error('Invalid event: event record not found');
      }

      const eventRecord = eventRecords[0];
      const eventId =
        (eventRecord.fields[EVENTS_FIELD_IDS.event_id] as string) ||
        (eventRecord.fields[EVENTS_FIELD_IDS.legacy_booking_id] as string);

      if (!eventId) {
        throw new Error('Invalid event: no event ID found');
      }

      // Get the school name from the event
      const schoolName = (eventRecord.fields[EVENTS_FIELD_IDS.school_name] as string) || 'Unknown School';

      // Find or create the teacher
      let teacher = await this.getTeacherByEmail(email);
      if (!teacher) {
        teacher = await this.createTeacher({
          email,
          name: name || email.split('@')[0],
          schoolName,
          linkedEventId: eventRecordId,
        });
      } else {
        // Link the event to the existing teacher
        await this.linkEventToTeacher(teacher.id, eventRecordId);
      }

      // Mark invite as accepted
      await this.base(TEACHER_INVITES_TABLE_ID).update(inviteRecord.id, {
        [TEACHER_INVITES_FIELD_IDS.status]: 'accepted',
        [TEACHER_INVITES_FIELD_IDS.used_at]: new Date().toISOString(),
        [TEACHER_INVITES_FIELD_IDS.used_by]: [teacher.id],
      });

      return {
        teacher,
        eventId,
        eventRecordId,
      };
    } catch (error) {
      console.error('Error accepting invite:', error);
      throw error;
    }
  }

  /**
   * Get all teachers who have access to an event
   * @param eventRecordId - The Airtable record ID of the event
   * @returns Array of teachers with access
   */
  async getEventTeachers(eventRecordId: string): Promise<Teacher[]> {
    try {
      // Query teachers who have this event in their linked_events
      const records = await this.base(TEACHERS_TABLE)
        .select({
          filterByFormula: `FIND('${eventRecordId}', ARRAYJOIN({${TEACHERS_FIELD_IDS.linked_events}}, ',')) > 0`,
        })
        .all();

      return records.map((record) => this.transformTeacherRecord(record));
    } catch (error) {
      console.error('Error getting event teachers:', error);
      return [];
    }
  }

  /**
   * Get all invites for an event (pending, accepted, expired)
   * @param eventRecordId - The Airtable record ID of the event
   * @returns Array of enriched invite objects with teacher names
   */
  async getEventInvites(eventRecordId: string): Promise<Array<{
    id: string;
    inviteToken: string;
    status: 'pending' | 'accepted' | 'expired';
    invitedByName: string;
    invitedAt: string;
    acceptedAt?: string;
    acceptedByName?: string;
    acceptedByEmail?: string;
  }>> {
    try {
      // Fetch all invites with returnFieldsByFieldId and filter in code,
      // because ARRAYJOIN on linked record fields returns display values (not record IDs)
      // so we can't filter by eventRecordId in the formula
      const allRecords = await this.base(TEACHER_INVITES_TABLE_ID)
        .select({
          returnFieldsByFieldId: true,
        })
        .all();

      // Filter to invites linked to this event
      const records = allRecords.filter((record) => {
        const linkedEventIds = record.fields[TEACHER_INVITES_FIELD_IDS.event_id] as string[] | undefined;
        return linkedEventIds && linkedEventIds.includes(eventRecordId);
      });

      const invites = records.map((record) => this.transformInviteRecord(record));

      const enriched = await Promise.all(
        invites.map(async (invite) => {
          // Look up inviting teacher name; admin-initiated invites have no invitedBy
          let invitedByName = 'Verwaltung';
          if (invite.invitedBy) {
            const inviter = await this.getTeacherById(invite.invitedBy);
            if (inviter) {
              invitedByName = inviter.name;
            }
          }

          // Calculate invitedAt from expiresAt minus INVITE_EXPIRY_MS
          const invitedAt = invite.expiresAt
            ? new Date(new Date(invite.expiresAt).getTime() - INVITE_EXPIRY_MS).toISOString()
            : '';

          const result: {
            id: string;
            inviteToken: string;
            status: 'pending' | 'accepted' | 'expired';
            invitedByName: string;
            invitedAt: string;
            acceptedAt?: string;
            acceptedByName?: string;
            acceptedByEmail?: string;
          } = {
            id: invite.id,
            inviteToken: invite.inviteToken,
            status: invite.status,
            invitedByName,
            invitedAt,
          };

          // If accepted, enrich with acceptor details
          if (invite.status === 'accepted' && invite.usedBy) {
            const acceptor = await this.getTeacherById(invite.usedBy);
            if (acceptor) {
              result.acceptedByName = acceptor.name;
              result.acceptedByEmail = acceptor.email;
            }
            if (invite.usedAt) {
              result.acceptedAt = invite.usedAt;
            }
          }

          return result;
        })
      );

      return enriched;
    } catch (error) {
      console.error('Error getting event invites:', error);
      return [];
    }
  }

  /**
   * Revoke a pending invite by setting its status to expired
   * @param inviteRecordId - The Airtable record ID of the invite
   * @param eventRecordId - The Airtable record ID of the event (for verification)
   */
  async revokeInvite(inviteRecordId: string, eventRecordId: string): Promise<void> {
    try {
      // Use select with RECORD_ID() filter instead of .find() because
      // .find() doesn't support returnFieldsByFieldId, which causes field mapping issues
      const records = await this.base(TEACHER_INVITES_TABLE_ID)
        .select({
          filterByFormula: `RECORD_ID() = '${inviteRecordId}'`,
          maxRecords: 1,
          returnFieldsByFieldId: true,
        })
        .firstPage();

      if (records.length === 0) {
        throw new Error('Invite not found');
      }

      const invite = this.transformInviteRecord(records[0]);

      // Verify invite belongs to the given event
      if (invite.eventRecordId !== eventRecordId) {
        throw new Error('Invite does not belong to this event');
      }

      // Only pending invites can be revoked
      if (invite.status !== 'pending') {
        throw new Error(`Cannot revoke invite with status: ${invite.status}`);
      }

      await this.base(TEACHER_INVITES_TABLE_ID).update(inviteRecordId, {
        [TEACHER_INVITES_FIELD_IDS.status]: 'expired',
      });
    } catch (error) {
      console.error('Error revoking invite:', error);
      throw error;
    }
  }

  /**
   * Check if a teacher has access to an event
   */
  async teacherHasEventAccess(teacherEmail: string, eventId: string): Promise<boolean> {
    const event = await this.getTeacherEventDetail(eventId, teacherEmail);
    return event !== null;
  }

  /**
   * Get event info for an invite (for display on acceptance page)
   */
  async getEventInfoForInvite(eventRecordId: string): Promise<{
    schoolName: string;
    eventDate: string;
    eventType: string;
  } | null> {
    try {
      const eventRecord = await this.base(EVENTS_TABLE_ID).find(eventRecordId);
      return {
        schoolName: (eventRecord.fields[EVENTS_FIELD_IDS.school_name] as string) || 'Unknown School',
        eventDate: (eventRecord.fields[EVENTS_FIELD_IDS.event_date] as string) || '',
        eventType: (eventRecord.fields[EVENTS_FIELD_IDS.event_type] as string) || 'Minimusikertag',
      };
    } catch (error) {
      console.error('Error getting event info for invite:', error);
      return null;
    }
  }

  // =============================================================================
  // CLASS/GROUP DELETION HELPERS (Move data to "Alle Kinder" before deleting)
  // =============================================================================

  /**
   * Get registrations for a class from both legacy and normalized tables
   */
  async getRegistrationsForClass(classRecordId: string, classId: string): Promise<Array<{ id: string; table: 'legacy' | 'normalized' }>> {
    const results: Array<{ id: string; table: 'legacy' | 'normalized' }> = [];

    // Check legacy parent_journey_table using class_id string (only when not using normalized tables)
    if (!this.useNormalizedTables()) {
      try {
        const legacyRecords = await this.base(PARENT_JOURNEY_TABLE)
          .select({
            filterByFormula: `AND({${AIRTABLE_FIELD_IDS.class_id}} = '${classId.replace(/'/g, "\\'")}', {${AIRTABLE_FIELD_IDS.registered_child}} != '')`,
          })
          .all();

        for (const r of legacyRecords) {
          results.push({ id: r.id, table: 'legacy' });
        }
      } catch (error) {
        console.error('Error fetching legacy registrations:', error);
      }
    }

    // Check normalized Registrations table using linked record
    if (this.useNormalizedTables()) {
      this.ensureNormalizedTablesInitialized();
      try {
        const normalizedRecords = await this.base('Registrations')
          .select({
            filterByFormula: `FIND('${classRecordId}', ARRAYJOIN({class_id}))`,
          })
          .all();

        for (const r of normalizedRecords) {
          results.push({ id: r.id, table: 'normalized' });
        }
      } catch (error) {
        console.error('Error fetching normalized registrations:', error);
      }
    }

    return results;
  }

  /**
   * Move registrations from one class to another
   */
  async moveRegistrationsToClass(
    registrations: Array<{ id: string; table: 'legacy' | 'normalized' }>,
    targetClassRecordId: string,
    targetClassId: string
  ): Promise<void> {
    for (const reg of registrations) {
      try {
        if (reg.table === 'legacy') {
          // Legacy table uses class_id string field
          await this.base(PARENT_JOURNEY_TABLE).update(reg.id, {
            [AIRTABLE_FIELD_IDS.class_id]: targetClassId,
          });
        } else {
          // Normalized table uses linked record
          await this.base('Registrations').update(reg.id, {
            class_id: [targetClassRecordId],
          });
        }
      } catch (error) {
        console.error(`Error moving registration ${reg.id}:`, error);
        throw error;
      }
    }
  }

  /**
   * Move songs from one class to another
   */
  async moveSongsToClass(songs: Song[], targetClassRecordId: string, targetClassId: string): Promise<void> {
    for (const song of songs) {
      try {
        const updateFields: any = {
          class_id: targetClassId, // Text field for compatibility
        };

        // If using normalized tables, also update linked record
        if (this.useNormalizedTables()) {
          this.ensureNormalizedTablesInitialized();
          updateFields[SONGS_LINKED_FIELD_IDS.class_link] = [targetClassRecordId];
        }

        await this.base(SONGS_TABLE).update(song.id, updateFields);
      } catch (error) {
        console.error(`Error moving song ${song.id}:`, error);
        throw error;
      }
    }
  }

  /**
   * Get event record ID from a class record
   */
  private async getEventRecordIdForClass(classRecordId: string): Promise<string> {
    const classRecord = await this.base(CLASSES_TABLE_ID)
      .select({
        filterByFormula: `RECORD_ID() = '${classRecordId}'`,
        maxRecords: 1,
        returnFieldsByFieldId: true,
      })
      .firstPage();

    if (classRecord.length === 0) throw new Error('Class not found');

    const eventIds = classRecord[0].fields[CLASSES_FIELD_IDS.event_id] as string[];
    if (!eventIds?.length) throw new Error('Class not linked to event');
    return eventIds[0];
  }

  /**
   * Get or create the default "Alle Kinder" class for an event
   */
  async getOrCreateDefaultClassForEvent(eventRecordId: string): Promise<{ classId: string; recordId: string }> {
    // Find existing default class for this event
    // Note: We filter by is_default in the formula, then check event linkage in JS
    // because ARRAYJOIN on linked records returns display values, not record IDs
    const defaultClasses = await this.base(CLASSES_TABLE_ID)
      .select({
        filterByFormula: `{${CLASSES_FIELD_IDS.is_default}} = TRUE()`,
        returnFieldsByFieldId: true,
      })
      .firstPage();

    const existing = defaultClasses.find(record => {
      const eventIds = record.fields[CLASSES_FIELD_IDS.event_id] as string[] | undefined;
      return eventIds?.includes(eventRecordId);
    });

    if (existing) {
      return {
        classId: existing.fields[CLASSES_FIELD_IDS.class_id] as string,
        recordId: existing.id,
      };
    }

    // Create default class if missing
    const eventRecord = await this.base(EVENTS_TABLE_ID).find(eventRecordId);
    const schoolName = (eventRecord.fields[EVENTS_FIELD_IDS.school_name] as string) || 'Unknown';
    const eventDate = (eventRecord.fields[EVENTS_FIELD_IDS.event_date] as string) || new Date().toISOString().split('T')[0];
    const legacyBookingId = (eventRecord.fields[EVENTS_FIELD_IDS.event_id] as string) || '';

    const defaultClassId = generateClassId(schoolName, eventDate, 'Alle Kinder');
    const created = await this.base(CLASSES_TABLE_ID).create({
      [CLASSES_FIELD_IDS.class_id]: defaultClassId,
      [CLASSES_FIELD_IDS.class_name]: 'Alle Kinder',
      [CLASSES_FIELD_IDS.is_default]: true,
      [CLASSES_FIELD_IDS.event_id]: [eventRecordId],
      [CLASSES_FIELD_IDS.legacy_booking_id]: legacyBookingId,
    });

    return { classId: defaultClassId, recordId: created.id };
  }

  // =============================================================================
  // ALBUM ORDER METHODS
  // =============================================================================

  /**
   * Get all songs for an event formatted for album layout modal
   * Includes songs from regular classes, groups, and collection types (choir, teacher_song)
   */
  /**
   * Get album tracks without auth check — used by admin route directly
   */
  async getAlbumTracksData(eventId: string): Promise<AlbumTrack[]> {
    try {
      // Get all songs for this event
      const songs = await this.getSongsByEventId(eventId, { excludeHidden: true });

      // Get all classes for this event to map class names
      // Classes may have legacy_booking_id set to either the canonical event_id
      // or the SimplyBook ID, so look up the linked SchoolBooking to find both
      let classFilterFormula = `{${CLASSES_FIELD_IDS.legacy_booking_id}} = '${eventId.replace(/'/g, "\\'")}'`;

      const airtable = getAirtableService();
      const eventRecord = await airtable.getEventByEventId(eventId);
      if (eventRecord?.simplybook_booking?.[0]) {
        const schoolBooking = await airtable.getSchoolBookingById(eventRecord.simplybook_booking[0]);
        if (schoolBooking?.simplybookId && schoolBooking.simplybookId !== eventId) {
          classFilterFormula = `OR({${CLASSES_FIELD_IDS.legacy_booking_id}} = '${eventId.replace(/'/g, "\\'")}', {${CLASSES_FIELD_IDS.legacy_booking_id}} = '${schoolBooking.simplybookId.replace(/'/g, "\\'")}')`;
        }
      }

      const classRecords = await this.base(CLASSES_TABLE_ID)
        .select({
          filterByFormula: classFilterFormula,
          returnFieldsByFieldId: true,
        })
        .all();

      // Build class lookup map
      const classMap = new Map<string, { name: string; type: ClassType; displayOrder: number }>();
      for (const record of classRecords) {
        const classId = record.fields[CLASSES_FIELD_IDS.class_id] as string;
        const className = record.fields[CLASSES_FIELD_IDS.class_name] as string;
        const classType = (record.fields[CLASSES_FIELD_IDS.class_type] as ClassType) || 'regular';
        const displayOrder = (record.fields[CLASSES_FIELD_IDS.display_order] as number) || 0;
        classMap.set(classId, { name: className, type: classType, displayOrder });
      }

      // Get groups by looking up group_ids found in songs (the linked-record
      // SEARCH on event_id fails for numeric SimplyBook IDs like "1718")
      const groupClassIds = [...new Set(songs
        .map(s => s.classId)
        .filter(id => id.startsWith('group_'))
      )];

      for (const groupId of groupClassIds) {
        try {
          const groupRecords = await this.base(GROUPS_TABLE_ID)
            .select({
              filterByFormula: `{${GROUPS_FIELD_IDS.group_id}} = '${groupId.replace(/'/g, "\\'")}'`,
              returnFieldsByFieldId: true,
              maxRecords: 1,
            })
            .firstPage();

          if (groupRecords.length > 0) {
            const record = groupRecords[0];
            const groupName = record.fields[GROUPS_FIELD_IDS.group_name] as string;
            classMap.set(groupId, { name: groupName, type: 'regular', displayOrder: 999 });
          }
        } catch (err) {
          console.error(`Error fetching group ${groupId}:`, err);
        }
      }

      // Build album tracks array
      // Songs with album_order = 0 have been excluded from the album via
      // excludeSongsFromAlbum() and should not appear in tracklists.
      const tracks: AlbumTrack[] = [];
      let defaultOrder = 1;

      for (const song of songs) {
        if (song.albumOrder === 0) continue;

        const classInfo = classMap.get(song.classId);
        const className = classInfo?.name || 'Unknown';
        const classType = classInfo?.type || 'regular';

        tracks.push({
          songId: song.id,
          songTitle: song.title,
          classId: song.classId,
          className,
          classType,
          albumOrder: song.albumOrder ?? defaultOrder,
          originalTitle: song.title,
          originalClassName: className,
        });

        defaultOrder++;
      }

      // Sort by album order
      tracks.sort((a, b) => a.albumOrder - b.albumOrder);

      // Renumber to ensure sequential ordering
      tracks.forEach((track, index) => {
        track.albumOrder = index + 1;
      });

      // Inject virtual schulsong track if event has schulsong enabled
      if (eventRecord?.is_schulsong) {
        const schulsongTitle = eventRecord.schulsong_tracklist_title
          || 'Schulsong';
        const schulsongClassName = eventRecord.schulsong_tracklist_class
          || eventRecord.school_name;

        // Shift all existing tracks by +1
        tracks.forEach(track => { track.albumOrder += 1; });

        // Insert virtual schulsong at position 1
        tracks.unshift({
          songId: '__schulsong__',
          songTitle: schulsongTitle,
          classId: '__schulsong__',
          className: schulsongClassName,
          classType: 'schulsong',
          albumOrder: 1,
          originalTitle: schulsongTitle,
          originalClassName: schulsongClassName,
          isSchulsong: true,
        });
      }

      return tracks;
    } catch (error) {
      console.error('Error getting album tracks:', error);
      throw new Error(`Failed to get album tracks: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  async getAlbumTracks(eventId: string, teacherEmail: string): Promise<AlbumTrack[]> {
    // Verify teacher has access to this event
    const event = await this.getTeacherEventDetail(eventId, teacherEmail);
    if (!event) {
      throw new Error('Event not found or access denied');
    }
    return this.getAlbumTracksData(eventId);
  }

  /**
   * Bulk update album order and optionally song titles/class names
   * Also updates class display_order based on first song position
   */
  /**
   * Update album order without auth check — used by admin route directly
   */
  async updateAlbumOrderData(eventId: string, tracks: AlbumTrackUpdate[]): Promise<void> {
    try {
      // Strip virtual schulsong entry — it's not a real Song record
      const schulsongTrack = tracks.find(t => t.songId === '__schulsong__');
      const realTracks = tracks.filter(t => t.songId !== '__schulsong__');

      // Re-number real tracks starting at 1 (shifted to 2+ on read when schulsong present)
      realTracks.forEach((t, i) => { t.albumOrder = i + 1; });

      // Update songs with new album order and optional title changes
      // Use field names (not field IDs) to match how getSongsByEventId reads them
      for (const track of realTracks) {
        const updateData: Record<string, string | number> = {
          album_order: track.albumOrder,
        };

        if (track.title !== undefined) {
          updateData.title = track.title;
        }

        await this.base(SONGS_TABLE).update(track.songId, updateData as Airtable.FieldSet);
      }

      // Update class names if changed
      const classUpdates = new Map<string, string>();
      for (const track of realTracks) {
        if (track.className !== undefined && !track.classId.startsWith('group_')) {
          classUpdates.set(track.classId, track.className);
        }
      }

      for (const [classId, className] of classUpdates) {
        const classRecords = await this.base(CLASSES_TABLE_ID)
          .select({
            filterByFormula: `{${CLASSES_FIELD_IDS.class_id}} = '${classId.replace(/'/g, "\\'")}'`,
            maxRecords: 1,
          })
          .firstPage();

        if (classRecords.length > 0) {
          await this.base(CLASSES_TABLE_ID).update(classRecords[0].id, {
            [CLASSES_FIELD_IDS.class_name]: className,
          });
        }
      }

      // Update group names if changed
      for (const track of realTracks) {
        if (track.className !== undefined && track.classId.startsWith('group_')) {
          const groupRecords = await this.base(GROUPS_TABLE_ID)
            .select({
              filterByFormula: `{${GROUPS_FIELD_IDS.group_id}} = '${track.classId.replace(/'/g, "\\'")}'`,
              maxRecords: 1,
            })
            .firstPage();

          if (groupRecords.length > 0) {
            await this.base(GROUPS_TABLE_ID).update(groupRecords[0].id, {
              [GROUPS_FIELD_IDS.group_name]: track.className,
            });
          }
        }
      }

      // Calculate class display order based on first song position
      const classFirstPosition = new Map<string, number>();
      for (const track of realTracks) {
        if (!classFirstPosition.has(track.classId)) {
          classFirstPosition.set(track.classId, track.albumOrder);
        } else {
          const current = classFirstPosition.get(track.classId)!;
          if (track.albumOrder < current) {
            classFirstPosition.set(track.classId, track.albumOrder);
          }
        }
      }

      // Update class display_order
      for (const [classId, displayOrder] of classFirstPosition) {
        if (classId.startsWith('group_')) continue; // Groups don't have display_order

        const classRecords = await this.base(CLASSES_TABLE_ID)
          .select({
            filterByFormula: `{${CLASSES_FIELD_IDS.class_id}} = '${classId.replace(/'/g, "\\'")}'`,
            maxRecords: 1,
          })
          .firstPage();

        if (classRecords.length > 0) {
          await this.base(CLASSES_TABLE_ID).update(classRecords[0].id, {
            [CLASSES_FIELD_IDS.display_order]: displayOrder,
          });
        }
      }

      // Save edited schulsong title and class name if present
      if (schulsongTrack) {
        const airtable = getAirtableService();
        const eventRecord = await airtable.getEventByEventId(eventId);
        if (eventRecord) {
          const schulsongUpdates: Record<string, string | null> = {};
          if (schulsongTrack.title !== undefined) {
            schulsongUpdates.schulsong_tracklist_title = schulsongTrack.title;
          }
          if (schulsongTrack.className !== undefined) {
            schulsongUpdates.schulsong_tracklist_class = schulsongTrack.className;
          }
          if (Object.keys(schulsongUpdates).length > 0) {
            await airtable.updateEventFields(eventRecord.id, schulsongUpdates);
          }
        }
      }

    } catch (error) {
      console.error('Error updating album order:', error);
      throw new Error(`Failed to update album order: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  async updateAlbumOrder(eventId: string, teacherEmail: string, tracks: AlbumTrackUpdate[]): Promise<void> {
    // Verify teacher has access to this event
    const event = await this.getTeacherEventDetail(eventId, teacherEmail);
    if (!event) {
      throw new Error('Event not found or access denied');
    }
    return this.updateAlbumOrderData(eventId, tracks);
  }

  // =============================================================================
  // SCHULSONG TEACHER APPROVAL
  // =============================================================================

  /**
   * Get schulsong status for teacher portal
   * Returns the current state of schulsong approval workflow
   */
  async getSchulsongStatusForTeacher(eventId: string): Promise<{
    hasSchulsong: boolean;
    status: 'waiting' | 'ready_for_approval' | 'approved' | 'rejected';
    audioUrl?: string;
    teacherApprovedAt?: string;
    availableToParentsAt?: string;
    rejectionComment?: string;
    version?: number;
    uploadedAt?: string;
  }> {
    try {
      // Get event to check if schulsong feature is enabled
      const event = await getAirtableService().getEventByEventId(eventId);

      if (!event?.is_schulsong) {
        return { hasSchulsong: false, status: 'waiting' };
      }

      // Use schulsong_released_at from event (set when admin approves after teacher)
      const availableToParentsAt = event.schulsong_released_at || undefined;

      // Get all audio files for the event and find the schulsong file
      // Prefer MP3 for web playback when both MP3 and WAV exist
      const allFiles = await this.getAudioFilesByEventId(eventId);
      const schulsongFiles = allFiles.filter(
        (f) => f.isSchulsong && f.type === 'final' && f.status === 'ready'
      );
      const schulsongFile = schulsongFiles.find(f => f.r2Key.endsWith('.mp3'))
        || schulsongFiles[0];

      // If no schulsong file -> waiting
      if (!schulsongFile) {
        return {
          hasSchulsong: true,
          status: 'waiting',
        };
      }

      // If teacher rejected -> show rejected state
      if (schulsongFile.approvalStatus === 'rejected' && !schulsongFile.teacherApprovedAt) {
        return {
          hasSchulsong: true,
          status: 'rejected',
          rejectionComment: schulsongFile.rejectionComment,
        };
      }

      // If teacher has approved -> approved
      if (schulsongFile.teacherApprovedAt) {
        return {
          hasSchulsong: true,
          status: 'approved',
          audioUrl: schulsongFile.r2Key, // Will be signed by API route
          teacherApprovedAt: schulsongFile.teacherApprovedAt,
          availableToParentsAt,
          version: schulsongFile.schulsongVersion,
          uploadedAt: schulsongFile.uploadedAt,
        };
      }

      // File exists but teacher hasn't approved -> ready_for_approval
      return {
        hasSchulsong: true,
        status: 'ready_for_approval',
        audioUrl: schulsongFile.r2Key, // Will be signed by API route
        version: schulsongFile.schulsongVersion,
        uploadedAt: schulsongFile.uploadedAt,
      };
    } catch (error) {
      console.error('Error getting schulsong status for teacher:', error);
      throw new Error(`Failed to get schulsong status: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Teacher approves the schulsong
   * Sets teacher_approved_at timestamp on the schulsong audio file
   */
  async approveSchulsongAsTeacher(eventId: string, notes?: string): Promise<{ approvedAt: string }> {
    try {
      // Get event to verify schulsong feature is enabled
      const event = await getAirtableService().getEventByEventId(eventId);

      if (!event?.is_schulsong) {
        throw new Error('Event does not have schulsong feature enabled');
      }

      // Find the schulsong audio file
      const allFiles = await this.getAudioFilesByEventId(eventId);
      const schulsongFile = allFiles.find(
        (f) => f.isSchulsong && f.type === 'final' && f.status === 'ready'
      );

      if (!schulsongFile) {
        throw new Error('No schulsong audio file found');
      }

      // Check if already approved by teacher
      if (schulsongFile.teacherApprovedAt) {
        return { approvedAt: schulsongFile.teacherApprovedAt };
      }

      // Set teacher_approved_at + approval_status in single call
      const approvedAt = new Date().toISOString();
      const updateData: Record<string, string> = {
        [AUDIO_FILES_FIELD_IDS.teacher_approved_at]: approvedAt,
        [AUDIO_FILES_FIELD_IDS.approval_status]: 'approved',
      };
      if (notes) {
        updateData[AUDIO_FILES_FIELD_IDS.rejection_comment] = notes;
      }
      await this.base(AUDIO_FILES_TABLE).update(schulsongFile.id, updateData);

      console.log(`[approveSchulsongAsTeacher] Teacher approved schulsong for event ${eventId}`);
      return { approvedAt };
    } catch (error) {
      console.error('Error approving schulsong as teacher:', error);
      throw new Error(`Failed to approve schulsong: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Teacher rejects the schulsong with optional notes
   * Sets approval_status to 'rejected', stores notes, clears teacher_approved_at
   */
  async rejectSchulsongAsTeacher(eventId: string, notes?: string): Promise<{ rejectedAt: string }> {
    try {
      const event = await getAirtableService().getEventByEventId(eventId);

      if (!event?.is_schulsong) {
        throw new Error('Event does not have schulsong feature enabled');
      }

      const allFiles = await this.getAudioFilesByEventId(eventId);
      const schulsongFile = allFiles.find(
        (f) => f.isSchulsong && f.type === 'final' && f.status === 'ready'
      );

      if (!schulsongFile) {
        throw new Error('No schulsong audio file found');
      }

      const rejectedAt = new Date().toISOString();

      // Update approval status and rejection comment
      await this.updateAudioFileApprovalStatus(schulsongFile.id, 'rejected', notes || '');

      // Clear teacher_approved_at so status reverts
      await this.clearTeacherApprovedAt(schulsongFile.id);

      console.log(`[rejectSchulsongAsTeacher] Teacher rejected schulsong for event ${eventId}`);
      return { rejectedAt };
    } catch (error) {
      console.error('Error rejecting schulsong as teacher:', error);
      throw new Error(`Failed to reject schulsong: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }
}

// Export singleton instance getter
export function getTeacherService(): TeacherService {
  return TeacherService.getInstance();
}

// Export standalone function for updating teacher school info
export async function updateTeacherSchoolInfo(
  teacherEmail: string,
  data: { address?: string; phone?: string }
): Promise<void> {
  const service = TeacherService.getInstance();
  return service.updateTeacherSchoolInfo(teacherEmail, data);
}

// =============================================================================
// ALBUM ORDER OPERATIONS
// =============================================================================

/**
 * Track data for album layout modal
 */
export interface AlbumTrack {
  songId: string;
  songTitle: string;
  classId: string;
  className: string;
  classType: ClassType | 'schulsong';
  albumOrder: number;
  originalTitle: string;
  originalClassName: string;
  isSchulsong?: boolean;
}

/**
 * Track update data from album layout modal
 */
export interface AlbumTrackUpdate {
  songId: string;
  albumOrder: number;
  title?: string;
  classId: string;
  className?: string;
}

// Export standalone function for updating school booking info
// This ensures admin view stays in sync with teacher portal updates
export async function updateSchoolBookingInfo(
  teacherEmail: string,
  data: { address?: string; phone?: string }
): Promise<void> {
  const service = TeacherService.getInstance();
  return service.updateSchoolBookingInfo(teacherEmail, data);
}

// Export standalone function for updating a specific booking by ID
// Used when teacher edits address/phone for a specific event (not all bookings)
// Also supports raw field ID updates for admin refresh API
export function updateSchoolBookingById(
  bookingId: string,
  data: { address?: string; phone?: string }
): Promise<void>;
export function updateSchoolBookingById(
  bookingId: string,
  data: Record<string, string | number>
): Promise<void>;
export function updateSchoolBookingById(
  bookingId: string,
  data: { address?: string; phone?: string } | Record<string, string | number>
): Promise<void> {
  const service = TeacherService.getInstance();
  return service.updateSchoolBookingById(bookingId, data);
}

// Re-export ClassType for AlbumTrack interface consumers
export type { ClassType } from '@/lib/types/airtable';

export default TeacherService;
