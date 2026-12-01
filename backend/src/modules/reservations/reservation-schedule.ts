/**
 * Reservas por jornada completa (lógica pura, sin BD).
 *
 * Reglas (historia "Reservas anticipadas por vehículo y jornada"):
 *  - El cliente elige una fecha de ingreso y una de egreso (rango de días).
 *    Cada día del rango es una jornada completa: de la apertura al cierre.
 *  - La reserva compromete el espacio desde la apertura del primer día hasta el
 *    cierre del último. Los horarios aproximados de llegada y salida son opcionales
 *    y solo informativos (siempre en hora en punto y dentro de la jornada).
 *  - Solo fechas futuras: hoy se puede reservar únicamente si la jornada de hoy
 *    todavía no comenzó. Todos los días son hábiles.
 *  - Importe: días × precio por jornada. Se abona una seña fija al reservar.
 *  - Solo se ofrecen fechas con al menos un espacio compatible libre.
 */
import { zonedInstant } from '../occupancy-services/charge-calculator';

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
export const DEFAULT_MAX_ADVANCE_DAYS = 15;
/** Plazo para pagar la seña cuando la billetera no tenía saldo al reservar */
export const DEPOSIT_PAYMENT_MINUTES = 15;

export interface DailySettings {
  openTime: string; // 'HH:mm' o 'HH:mm:ss'
  closeTime: string;
  timeZone: string;
  maxAdvanceDays: number;
}

/** Espacio candidato con las reservas activas que ya lo ocupan */
export interface SpaceBusy {
  spaceId: string;
  spaceNumber: string;
  /** true si hoy está ocupado físicamente: no sirve para ingresos inminentes */
  currentlyOccupied: boolean;
  busy: Array<{ start: number; end: number }>;
}

export interface Window {
  start: number;
  end: number;
}

// ------------------------------------------------------------ helpers de zona horaria

function localParts(instant: number, timeZone: string) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(new Date(instant))) p[part.type] = part.value;
  return {
    y: +p.year,
    m: +p.month,
    d: +p.day,
    hh: +p.hour,
    mm: +p.minute,
    ss: +p.second,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 'YYYY-MM-DD' en la zona del estacionamiento */
export function localDateKey(instant: number, timeZone: string): string {
  const p = localParts(instant, timeZone);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

/** 'HH:00' en la zona del estacionamiento */
export function localHourLabel(instant: number, timeZone: string): string {
  const p = localParts(instant, timeZone);
  return `${pad(p.hh)}:${pad(p.mm)}`;
}

const parseHHMM = (v: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec(v ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * Tramos [apertura, cierre] del estacionamiento que tocan [from, to].
 * Cierre <= apertura => cruza medianoche. Apertura == cierre => 24 h.
 * Los tramos contiguos se fusionan.
 */
export function openWindows(
  from: number,
  to: number,
  openTime: string,
  closeTime: string,
  timeZone: string,
): Window[] {
  const open = parseHHMM(openTime);
  const close = parseHHMM(closeTime);
  if (open === null || close === null) return [];

  const first = localParts(from, timeZone);
  const raw: Window[] = [];
  // arrancamos un día antes para cubrir tramos que cruzan medianoche
  for (let add = -1; ; add++) {
    const start = zonedInstant(first.y, first.m, first.d + add, Math.floor(open / 60), open % 60, timeZone);
    if (start > to) break;
    const closeDayOffset = close <= open ? 1 : 0;
    const end = zonedInstant(
      first.y,
      first.m,
      first.d + add + closeDayOffset,
      Math.floor(close / 60),
      close % 60,
      timeZone,
    );
    if (end >= from) raw.push({ start, end });
    if (add > 400) break; // resguardo
  }

  const merged: Window[] = [];
  for (const w of raw) {
    const last = merged[merged.length - 1];
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
    else merged.push({ ...w });
  }
  return merged;
}

const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;

/** Espacios libres en [start, end] (el ocupado ahora solo descarta ingresos inminentes) */
export function freeSpaces(
  spaces: SpaceBusy[],
  start: number,
  end: number,
  now: number,
  imminentMs: number,
): SpaceBusy[] {
  return spaces.filter(sp => {
    if (sp.currentlyOccupied && start < now + imminentMs) return false;
    return !sp.busy.some(b => overlaps(start, end, b.start, b.end));
  });
}

// ------------------------------------------------------------ fechas locales (AAAA-MM-DD)

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const HOUR_RE = /^([01]\d|2[0-3]):00$/;

export function parseDateKey(key: string): { y: number; m: number; d: number } | null {
  const m = DATE_RE.exec(key ?? '');
  if (!m) return null;
  const y = +m[1];
  const mo = +m[2];
  const d = +m[3];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

export function addDaysKey(key: string, days: number): string {
  const p = parseDateKey(key)!;
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Cantidad de días de `from` a `to` (to - from) */
export function diffDaysKey(from: string, to: string): number {
  const a = parseDateKey(from)!;
  const b = parseDateKey(to)!;
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / DAY_MS);
}

/**
 * Jornada que empieza el día `key`: [apertura, cierre]. Si el cierre es <= que
 * la apertura, la jornada termina al día siguiente (cruza medianoche o 24 h).
 */
export function jornada(key: string, openTime: string, closeTime: string, timeZone: string): Window | null {
  const p = parseDateKey(key);
  const open = parseHHMM(openTime);
  const close = parseHHMM(closeTime);
  if (!p || open === null || close === null) return null;
  const start = zonedInstant(p.y, p.m, p.d, Math.floor(open / 60), open % 60, timeZone);
  const end = zonedInstant(p.y, p.m, p.d + (close <= open ? 1 : 0), Math.floor(close / 60), close % 60, timeZone);
  return { start, end };
}

/** Primera y última fecha de ingreso que se pueden reservar */
export function bookableRange(now: number, s: DailySettings): { today: string; first: string; last: string } {
  const today = localDateKey(now, s.timeZone);
  const j = jornada(today, s.openTime, s.closeTime, s.timeZone);
  const first = j && now < j.start ? today : addDaysKey(today, 1);
  return { today, first, last: addDaysKey(today, s.maxAdvanceDays) };
}

/** Intervalo que compromete la reserva: apertura del primer día → cierre del último */
export function reservationInterval(
  startKey: string,
  endKey: string,
  s: DailySettings,
): { start: number; end: number; days: number } {
  const a = jornada(startKey, s.openTime, s.closeTime, s.timeZone)!;
  const b = jornada(endKey, s.openTime, s.closeTime, s.timeZone)!;
  return { start: a.start, end: b.end, days: diffDaysKey(startKey, endKey) + 1 };
}

export function validateDailyRange(now: number, startKey: string, endKey: string, s: DailySettings): string | null {
  if (!parseDateKey(startKey)) return 'La fecha de ingreso es inválida (formato AAAA-MM-DD)';
  if (!parseDateKey(endKey)) return 'La fecha de egreso es inválida (formato AAAA-MM-DD)';
  if (!jornada(startKey, s.openTime, s.closeTime, s.timeZone))
    return 'El estacionamiento no tiene configurado su horario de atención';
  const { today, first, last } = bookableRange(now, s);
  if (startKey < today) return 'No se puede reservar para una fecha pasada';
  if (startKey < first) return 'La jornada de hoy ya comenzó: elegí una fecha a partir de mañana';
  if (endKey < startKey) return 'La fecha de egreso no puede ser anterior a la de ingreso';
  if (endKey > last) return `No se puede reservar con más de ${s.maxAdvanceDays} días de anticipación`;
  return null;
}

/** Instante de un horario aproximado 'HH:00' dentro de la jornada del día `key` */
export function approxInstant(key: string, hour: string, s: DailySettings): number | null {
  const m = HOUR_RE.exec(hour ?? '');
  const p = parseDateKey(key);
  const j = jornada(key, s.openTime, s.closeTime, s.timeZone);
  if (!m || !p || !j) return null;
  let t = zonedInstant(p.y, p.m, p.d, Number(m[1]), 0, s.timeZone);
  // jornada que cruza medianoche: las horas de madrugada son del día siguiente
  if (t < j.start) t = zonedInstant(p.y, p.m, p.d + 1, Number(m[1]), 0, s.timeZone);
  return t;
}

/** Valida el horario aproximado de llegada (jornada de ingreso) o de salida (jornada de egreso) */
export function validateApproxHour(
  kind: 'arrival' | 'departure',
  key: string,
  hour: string,
  s: DailySettings,
): string | null {
  if (!HOUR_RE.test(hour ?? '')) return 'El horario aproximado debe ser una hora en punto (HH:00)';
  const j = jornada(key, s.openTime, s.closeTime, s.timeZone)!;
  const t = approxInstant(key, hour, s)!;
  const inside = kind === 'arrival' ? t >= j.start && t < j.end : t > j.start && t <= j.end;
  if (!inside)
    return kind === 'arrival'
      ? 'El horario aproximado de llegada está fuera del horario de atención'
      : 'El horario aproximado de salida está fuera del horario de atención';
  return null;
}

export interface EntryDay {
  date: string; // 'AAAA-MM-DD' local
  freeSpaces: number;
}

/** Fechas de ingreso habilitadas: futuras y con espacio libre para la jornada completa */
export function dailyEntryDays(now: number, s: DailySettings, spaces: SpaceBusy[], imminentMs: number): EntryDay[] {
  const { first, last } = bookableRange(now, s);
  const out: EntryDay[] = [];
  for (let key = first; key <= last; key = addDaysKey(key, 1)) {
    const j = jornada(key, s.openTime, s.closeTime, s.timeZone);
    if (!j) break;
    const free = freeSpaces(spaces, j.start, j.end, now, imminentMs).length;
    if (free > 0) out.push({ date: key, freeSpaces: free });
  }
  return out;
}

export interface ExitDay {
  date: string;
  days: number;
  freeSpaces: number;
}

/** Fechas de egreso posibles para un ingreso: se corta cuando ningún espacio queda libre todo el rango */
export function dailyExitDays(
  now: number,
  startKey: string,
  s: DailySettings,
  spaces: SpaceBusy[],
  imminentMs: number,
): ExitDay[] {
  const { last } = bookableRange(now, s);
  const out: ExitDay[] = [];
  for (let key = startKey; key <= last; key = addDaysKey(key, 1)) {
    const { start, end, days } = reservationInterval(startKey, key, s);
    const free = freeSpaces(spaces, start, end, now, imminentMs).length;
    if (free === 0) break;
    out.push({ date: key, days, freeSpaces: free });
  }
  return out;
}

export interface DailyQuote {
  days: number;
  dailyRate: number;
  totalAmount: number;
  /** Seña fija; nunca mayor que el total de la reserva */
  depositAmount: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function quoteDaily(days: number, pricePerDay: number, deposit: number): DailyQuote {
  const totalAmount = round2(Math.max(1, days) * pricePerDay);
  return { days: Math.max(1, days), dailyRate: round2(pricePerDay), totalAmount, depositAmount: round2(Math.min(deposit, totalAmount)) };
}
