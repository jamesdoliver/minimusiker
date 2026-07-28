import { isValidClassId, isValidEventId } from './validators';
import {
  generateClassId,
  generateEventId,
  appendClassIdCollisionSuffix,
  generateFallbackClassId,
} from './eventIdentifiers';

/**
 * Round-trip drift alarm: every ID format the system can mint MUST pass the
 * validators that gate parent registration. If a new minting path is added
 * and these fail, fix the validator BEFORE shipping — otherwise parents in
 * affected classes get "Validation failed" at registration submit.
 */
describe('minted IDs always validate (round-trip)', () => {
  const school = 'Grundschule Schloß Neuhaus';
  const date = '2026-06-23';

  it('canonical generateClassId output validates', () => {
    expect(isValidClassId(generateClassId(school, date, '1a'))).toBe(true);
  });

  it('collision-suffixed class ids validate', () => {
    const suffixed = appendClassIdCollisionSuffix(generateClassId(school, date, '1a'));
    expect(isValidClassId(suffixed)).toBe(true);
  });

  it('timestamp-fallback class ids validate', () => {
    const eventId = generateEventId(school, 'Minimusikertag', date);
    expect(isValidClassId(generateFallbackClassId(eventId))).toBe(true);
  });

  it('generateEventId output validates', () => {
    expect(isValidEventId(generateEventId(school, 'Minimusikertag', date))).toBe(true);
  });
});

describe('isValidClassId (charset/length injection guard)', () => {
  it('accepts the real-world formats currently in Airtable', () => {
    expect(isValidClassId('cls_grundschule_schlo_neuhaus_20260623_1c_edb493')).toBe(true);
    expect(isValidClassId('cls_grundschule_schlo_neuhaus_20260623_1a_a844b8_j19v')).toBe(true);
    expect(isValidClassId('1772_class_1772468527371')).toBe(true);
    expect(isValidClassId('cls_200__allekinder_e2e40c')).toBe(true);
    expect(isValidClassId('TEST-EVENT-001_class_1768648781254')).toBe(true);
  });

  it('rejects values that are unsafe to interpolate into Airtable formulas', () => {
    expect(isValidClassId('')).toBe(false);
    expect(isValidClassId("cls_x_20251120_1a_a1b2c3' OR 1=1")).toBe(false);
    expect(isValidClassId('cls_x_{injection}')).toBe(false);
    expect(isValidClassId('cls x space')).toBe(false);
    expect(isValidClassId('cls_ümlaut_20251120_1a_a1b2c3')).toBe(false);
  });

  it('rejects unreasonably long values', () => {
    expect(isValidClassId('a'.repeat(121))).toBe(false);
    expect(isValidClassId('a'.repeat(120))).toBe(true);
  });
});

describe('isValidEventId (charset/length injection guard)', () => {
  it('accepts real-world event ids', () => {
    expect(isValidEventId('evt_grundschule_schlo_neuhaus_minimusiker_20260623_9df5bf')).toBe(true);
    expect(isValidEventId('evt_200_minimusiker_8c26cd')).toBe(true);
    expect(isValidEventId('1772')).toBe(true);
    expect(isValidEventId('M-65519a')).toBe(true);
  });

  it('rejects unsafe or overlong values', () => {
    expect(isValidEventId('')).toBe(false);
    expect(isValidEventId("evt_x' OR 1=1")).toBe(false);
    expect(isValidEventId('evt x space')).toBe(false);
    expect(isValidEventId('a'.repeat(121))).toBe(false);
  });
});
