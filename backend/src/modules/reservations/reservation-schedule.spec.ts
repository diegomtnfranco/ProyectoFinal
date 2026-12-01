import {
  DailySettings,
  SpaceBusy,
  addDaysKey,
  bookableRange,
  dailyEntryDays,
  dailyExitDays,
  diffDaysKey,
  jornada,
  openWindows,
  parseDateKey,
  quoteDaily,
  reservationInterval,
  validateApproxHour,
  validateDailyRange,
} from './reservation-schedule';

const TZ = 'America/Argentina/Buenos_Aires'; // UTC-3, sin horario de verano
/** instante para una hora local de Buenos Aires */
const ar = (iso: string) => new Date(`${iso}-03:00`).getTime();

const settings: DailySettings = { openTime: '08:00:00', closeTime: '20:00:00', timeZone: TZ, maxAdvanceDays: 7 };

const space = (id: string, busy: Array<[string, string]> = [], occupied = false): SpaceBusy => ({
  spaceId: id,
  spaceNumber: id,
  currentlyOccupied: occupied,
  busy: busy.map(([a, b]) => ({ start: ar(a), end: ar(b) })),
});

describe('reservation-schedule (jornadas)', () => {
  describe('openWindows', () => {
    it('horario diurno: un tramo por día', () => {
      const w = openWindows(ar('2026-11-24T00:00'), ar('2026-11-24T23:59'), '08:00', '20:00', TZ);
      expect(w).toEqual([{ start: ar('2026-11-24T08:00'), end: ar('2026-11-24T20:00') }]);
    });
    it('24 h: fusiona los tramos contiguos', () => {
      expect(openWindows(ar('2026-11-24T10:00'), ar('2026-11-26T10:00'), '00:00', '00:00', TZ)).toHaveLength(1);
    });
  });

  describe('fechas', () => {
    it('parsea solo fechas reales AAAA-MM-DD', () => {
      expect(parseDateKey('2026-11-30')).toEqual({ y: 2026, m: 11, d: 30 });
      expect(parseDateKey('2026-02-30')).toBeNull();
      expect(parseDateKey('30/11/2026')).toBeNull();
    });
    it('suma y resta días cruzando meses y años', () => {
      expect(addDaysKey('2026-12-31', 1)).toBe('2027-01-01');
      expect(diffDaysKey('2026-11-28', '2026-12-02')).toBe(4);
    });
  });

  describe('jornada', () => {
    it('diurna: de la apertura al cierre del mismo día, en hora local', () => {
      expect(jornada('2026-11-25', '08:00', '20:00', TZ)).toEqual({ start: ar('2026-11-25T08:00'), end: ar('2026-11-25T20:00') });
    });
    it('cruza medianoche: termina al día siguiente', () => {
      expect(jornada('2026-11-25', '18:00', '02:00', TZ)).toEqual({ start: ar('2026-11-25T18:00'), end: ar('2026-11-26T02:00') });
    });
    it('24 h: dura un día completo', () => {
      expect(jornada('2026-11-25', '00:00', '00:00', TZ)).toEqual({ start: ar('2026-11-25T00:00'), end: ar('2026-11-26T00:00') });
    });
    it('rango de varios días: apertura del primero al cierre del último', () => {
      expect(reservationInterval('2026-11-25', '2026-11-27', settings)).toEqual({
        start: ar('2026-11-25T08:00'),
        end: ar('2026-11-27T20:00'),
        days: 3,
      });
    });
  });

  describe('fechas habilitadas (zona horaria del estacionamiento)', () => {
    it('antes de la apertura, hoy se puede reservar', () => {
      expect(bookableRange(ar('2026-11-24T07:00'), settings)).toEqual({ today: '2026-11-24', first: '2026-11-24', last: '2026-12-01' });
    });
    it('con la jornada de hoy comenzada, recién desde mañana', () => {
      expect(bookableRange(ar('2026-11-24T08:00'), settings).first).toBe('2026-11-25');
    });
    it('a las 22:00 locales (01:00 UTC del día siguiente) "hoy" sigue siendo el día local', () => {
      const now = ar('2026-11-24T22:00');
      expect(new Date(now).toISOString().slice(0, 10)).toBe('2026-11-25');
      expect(bookableRange(now, settings)).toMatchObject({ today: '2026-11-24', first: '2026-11-25' });
    });
  });

  describe('validateDailyRange', () => {
    const now = ar('2026-11-24T10:00');
    it('acepta un rango futuro válido', () => {
      expect(validateDailyRange(now, '2026-11-25', '2026-11-27', settings)).toBeNull();
      expect(validateDailyRange(now, '2026-11-25', '2026-11-25', settings)).toBeNull();
    });
    it('rechaza fechas pasadas y la jornada de hoy ya comenzada', () => {
      expect(validateDailyRange(now, '2026-11-23', '2026-11-25', settings)).toMatch(/pasada/);
      expect(validateDailyRange(now, '2026-11-24', '2026-11-25', settings)).toMatch(/ya comenzó/);
    });
    it('rechaza egreso anterior al ingreso', () => {
      expect(validateDailyRange(now, '2026-11-27', '2026-11-26', settings)).toMatch(/anterior/);
    });
    it('rechaza más allá de los días máximos de anticipación', () => {
      expect(validateDailyRange(now, '2026-11-25', '2026-12-02', settings)).toMatch(/7 días/);
      expect(validateDailyRange(now, '2026-11-25', '2026-12-01', settings)).toBeNull();
    });
    it('rechaza formatos inválidos', () => {
      expect(validateDailyRange(now, '25/11/2026', '2026-11-26', settings)).toMatch(/inválida/);
    });
  });

  describe('horario aproximado (opcional)', () => {
    it('solo horas en punto dentro de la jornada', () => {
      expect(validateApproxHour('arrival', '2026-11-25', '10:00', settings)).toBeNull();
      expect(validateApproxHour('arrival', '2026-11-25', '10:30', settings)).toMatch(/hora en punto/);
      expect(validateApproxHour('arrival', '2026-11-25', '20:00', settings)).toMatch(/fuera/);
      expect(validateApproxHour('departure', '2026-11-25', '20:00', settings)).toBeNull();
      expect(validateApproxHour('departure', '2026-11-25', '07:00', settings)).toMatch(/fuera/);
    });
    it('jornada nocturna: la madrugada pertenece a la misma jornada', () => {
      const night: DailySettings = { ...settings, openTime: '18:00', closeTime: '02:00' };
      expect(validateApproxHour('departure', '2026-11-25', '01:00', night)).toBeNull();
      expect(validateApproxHour('arrival', '2026-11-25', '12:00', night)).toMatch(/fuera/);
    });
  });

  describe('disponibilidad por jornada', () => {
    const now = ar('2026-11-24T10:00');
    it('solo fechas futuras con un espacio libre toda la jornada', () => {
      const days = dailyEntryDays(now, settings, [space('A', [['2026-11-26T08:00', '2026-11-26T20:00']])], 2 * 3600e3);
      expect(days.map(d => d.date)).toEqual(['2026-11-25', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01']);
    });
    it('una reserva por horas de otro cliente también bloquea la jornada', () => {
      const days = dailyEntryDays(now, settings, [space('A', [['2026-11-25T15:00', '2026-11-25T16:00']])], 2 * 3600e3);
      expect(days.map(d => d.date)).not.toContain('2026-11-25');
    });
    it('un espacio ocupado físicamente hoy sirve para jornadas futuras', () => {
      expect(dailyEntryDays(now, settings, [space('A', [], true)], 2 * 3600e3)[0].date).toBe('2026-11-25');
    });
    it('egresos: se cortan cuando ningún espacio queda libre todo el rango', () => {
      const exits = dailyExitDays(now, '2026-11-25', settings, [space('A', [['2026-11-27T09:00', '2026-11-27T10:00']])], 2 * 3600e3);
      expect(exits).toEqual([
        { date: '2026-11-25', days: 1, freeSpaces: 1 },
        { date: '2026-11-26', days: 2, freeSpaces: 1 },
      ]);
    });
    it('con dos espacios, el rango sigue mientras alguno esté libre todo el período', () => {
      const exits = dailyExitDays(
        now,
        '2026-11-25',
        settings,
        [space('A', [['2026-11-27T09:00', '2026-11-27T10:00']]), space('B')],
        2 * 3600e3,
      );
      expect(exits.map(e => e.date)).toEqual(['2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01']);
      expect(exits[2].freeSpaces).toBe(1);
    });
  });

  describe('quoteDaily', () => {
    it('días × precio por jornada, sin descuentos, con la seña fija', () => {
      expect(quoteDaily(3, 8000, 2500)).toEqual({ days: 3, dailyRate: 8000, totalAmount: 24000, depositAmount: 2500 });
    });
    it('la seña nunca supera el total', () => {
      expect(quoteDaily(1, 1500, 2500).depositAmount).toBe(1500);
    });
  });
});
