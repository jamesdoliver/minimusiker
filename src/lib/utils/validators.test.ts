import { isValidClassId, isValidEventId } from './validators';

describe('isValidClassId', () => {
  it('accepts canonical generateClassId output', () => {
    expect(isValidClassId('cls_calder_high_20251120_3rdgrade_a1b2c3')).toBe(true);
    expect(isValidClassId('cls_grundschule_schlo_neuhaus_20260623_1c_edb493')).toBe(true);
  });

  it('accepts collision-suffixed ids from teacherService.createClass', () => {
    // createClass appends _<4 base36 chars> when the deterministic id collides
    expect(isValidClassId('cls_grundschule_schlo_neuhaus_20260623_1a_a844b8_j19v')).toBe(true);
    expect(isValidClassId('cls_grundschule_schlo_neuhaus_20260623_1b_231ed3_qufm')).toBe(true);
    expect(isValidClassId('cls_gemeinschaftsgrundschule_alsdo_20260707_2d_49c9ea_d341')).toBe(true);
  });

  it('accepts the timestamp fallback format used when school info is missing', () => {
    // createClass falls back to `${eventId}_class_${Date.now()}`
    expect(isValidClassId('1772_class_1772468527371')).toBe(true);
    expect(isValidClassId('evt_calder_high_minimusiker_20251120_a1b2c3_class_1772468527371')).toBe(true);
  });

  it('accepts ids without a date segment (legacy data)', () => {
    expect(isValidClassId('cls_200__allekinder_e2e40c')).toBe(true);
  });

  it('rejects malformed or unsafe values', () => {
    expect(isValidClassId('')).toBe(false);
    expect(isValidClassId('not_a_class')).toBe(false);
    expect(isValidClassId("cls_x_20251120_1a_a1b2c3' OR 1=1")).toBe(false);
    expect(isValidClassId('cls_x_20251120_1a_zzzzzz')).toBe(false);
    expect(isValidClassId('CLS_UPPER_20251120_1A_A1B2C3')).toBe(false);
  });
});

describe('isValidEventId', () => {
  it('keeps accepting canonical event ids', () => {
    expect(isValidEventId('evt_grundschule_schlo_neuhaus_minimusiker_20260623_9df5bf')).toBe(true);
    expect(isValidEventId('evt_200_minimusiker_8c26cd')).toBe(true);
  });

  it('still rejects malformed values', () => {
    expect(isValidEventId('')).toBe(false);
    expect(isValidEventId("evt_x' OR 1=1")).toBe(false);
  });
});
