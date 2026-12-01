import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CalendarClock, CalendarRange, Clock3 } from 'lucide-react';
import ReservationCalendar from './ReservationCalendar';
import { formatShortDate, hourOptions, todayKey } from './schedule.utils';
import { reservationsService } from '../../../services/reservations.service';
import type {
  ReservationAvailability,
  ReservationExitDay,
  ReservationExitOptions,
} from '../../../types/parking.types';

/** Selección de una reserva por jornadas: fechas obligatorias, horarios aproximados opcionales */
export interface ScheduledSelection {
  startDate: string; // 'YYYY-MM-DD'
  endDate: string;
  days: number;
  dailyRate: number;
  totalAmount: number;
  depositAmount: number;
  arrivalHour?: string; // 'HH:00'
  departureHour?: string;
  openTime: string;
  closeTime: string;
}

interface Props {
  parkingLotId: string;
  /** Tipo del vehículo registrado elegido (no se elige a mano) */
  vehicleType: string;
  onChange: (selection: ScheduledSelection | null) => void;
}

type Step = 'entry' | 'exit';

const money = (n: number) =>
  n.toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

const jornadas = (n: number) => `${n} ${n === 1 ? 'jornada' : 'jornadas'}`;

/**
 * Reserva anticipada por jornadas completas: el cliente elige la fecha de ingreso y
 * la de egreso (puede ser el mismo día). El backend devuelve solo fechas habilitadas
 * y calcula el importe; los horarios de llegada y salida son aproximados y opcionales.
 */
function ScheduledReservationPicker({ parkingLotId, vehicleType, onChange }: Props) {
  const [availability, setAvailability] = useState<ReservationAvailability | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('entry');
  const [startDate, setStartDate] = useState('');
  const [exits, setExits] = useState<ReservationExitOptions | null>(null);
  const [exitsLoading, setExitsLoading] = useState(false);
  const [exit, setExit] = useState<ReservationExitDay | null>(null);
  const [arrivalHour, setArrivalHour] = useState('');
  const [departureHour, setDepartureHour] = useState('');

  const timeZone = availability?.timeZone ?? 'America/Argentina/Buenos_Aires';

  // 1) Al abrir se piden solo las fechas habilitadas. El padre remonta el componente
  //    (key) cuando cambia el vehículo elegido.
  useEffect(() => {
    let cancelled = false;
    reservationsService
      .getAvailability(parkingLotId, vehicleType)
      .then((data) => !cancelled && setAvailability(data))
      .catch((err) => !cancelled && setError(typeof err === 'string' ? err : 'No se pudieron cargar las fechas'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [parkingLotId, vehicleType]);

  // Notifica la selección completa al padre
  useEffect(() => {
    if (!availability || !startDate || !exit) {
      onChange(null);
      return;
    }
    onChange({
      startDate,
      endDate: exit.date,
      days: exit.days,
      dailyRate: exit.dailyRate,
      totalAmount: exit.totalAmount,
      depositAmount: exit.depositAmount,
      arrivalHour: arrivalHour || undefined,
      departureHour: departureHour || undefined,
      openTime: availability.openTime,
      closeTime: availability.closeTime,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availability, startDate, exit, arrivalHour, departureHour]);

  // 2) Elegida la fecha de ingreso se piden los egresos posibles. Por defecto queda
  //    elegida la misma fecha (una jornada); el cliente puede extender el rango.
  const exitsRequest = useRef(0);
  const chooseStartDate = (date: string) => {
    const req = ++exitsRequest.current;
    setStartDate(date);
    setExit(null);
    setExits(null);
    setError(null);
    setDepartureHour('');
    setExitsLoading(true);
    setStep('exit');
    reservationsService
      .getExitOptions(parkingLotId, vehicleType, date)
      .then((data) => {
        if (req !== exitsRequest.current) return;
        setExits(data);
        setExit(data.days[0] ?? null);
      })
      .catch((err) => req === exitsRequest.current && setError(typeof err === 'string' ? err : 'No se pudieron cargar las fechas de egreso'))
      .finally(() => req === exitsRequest.current && setExitsLoading(false));
  };

  const chooseEndDate = (date: string) => {
    const day = exits?.days.find((d) => d.date === date) ?? null;
    setExit(day);
    setDepartureHour('');
  };

  const arrivalOptions = useMemo(
    () => (availability ? hourOptions(availability.openTime, availability.closeTime, 'arrival') : []),
    [availability],
  );
  const departureOptions = useMemo(() => {
    if (!availability) return [];
    const all = hourOptions(availability.openTime, availability.closeTime, 'departure');
    // mismo día: la salida aproximada tiene que ser posterior a la llegada
    if (exit && exit.date === startDate && arrivalHour) {
      const idx = arrivalOptions.indexOf(arrivalHour);
      return all.filter((h) => {
        const pos = all.indexOf(h);
        return pos >= idx; // departure[i] es una hora después de arrival[i]
      });
    }
    return all;
  }, [availability, exit, startDate, arrivalHour, arrivalOptions]);

  if (loading) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-gray-200 p-6 text-gray-600">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
        Buscando fechas disponibles...
      </div>
    );
  }

  if (error && !availability) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-red-700">
        <AlertCircle size={18} /> {error}
      </div>
    );
  }

  if (availability && !availability.reservable) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-800">
        <AlertCircle size={18} />
        {availability.unavailableReason ?? 'Este estacionamiento no acepta reservas para este vehículo.'}
      </div>
    );
  }

  if (!availability || availability.days.length === 0) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-800">
        <AlertCircle size={18} />
        No hay fechas disponibles para reservar en los próximos {availability?.maxAdvanceDays ?? 15} días.
      </div>
    );
  }

  const onExitStep = step === 'exit' && !!startDate;
  const calendarDates = onExitStep ? (exits?.days ?? []).map((d) => d.date) : availability.days.map((d) => d.date);

  return (
    <div className="space-y-4">
      <div className="mx-auto max-w-md rounded-3xl border border-gray-200 bg-white p-5 shadow-sm">
        {/* Encabezado: ingreso → egreso (cada lado vuelve a su paso) */}
        <div className="flex items-center justify-between rounded-2xl bg-blue-50 px-4 py-3">
          <button type="button" onClick={() => setStep('entry')} className="text-left">
            <span className={`block text-xs ${step === 'entry' ? 'font-semibold text-blue-700' : 'text-gray-500'}`}>
              Ingreso
            </span>
            <span className="block text-base font-bold text-gray-900">
              {startDate ? formatShortDate(startDate) : '—'}
            </span>
          </button>
          <span className="flex flex-col items-center px-2 text-xs font-semibold text-blue-700">
            {exit ? jornadas(exit.days) : ''}
            <span className="mt-1 flex w-16 items-center justify-between">
              <span className="h-1.5 w-1.5 rounded-full bg-blue-600" />
              <span className="h-px flex-1 bg-blue-200" />
              <span className="h-1.5 w-1.5 rounded-full bg-blue-600" />
            </span>
          </span>
          <button
            type="button"
            disabled={!startDate}
            onClick={() => setStep('exit')}
            className="text-right disabled:cursor-not-allowed"
          >
            <span className={`block text-xs ${step === 'exit' ? 'font-semibold text-blue-700' : 'text-gray-500'}`}>
              Egreso
            </span>
            <span className="block text-base font-bold text-gray-900">{exit ? formatShortDate(exit.date) : '—'}</span>
          </button>
        </div>

        <p className="mt-4 text-sm font-medium text-gray-700">
          {onExitStep ? '¿Hasta qué día? (última jornada reservada)' : '¿Qué día ingresás?'}
        </p>

        <div className="mt-2 border-t border-gray-100 pt-3">
          {onExitStep && exitsLoading ? (
            <p className="py-10 text-center text-sm text-gray-500">Calculando fechas de egreso...</p>
          ) : onExitStep && calendarDates.length === 0 ? (
            <p className="py-10 text-center text-sm text-amber-700">
              No hay fechas de egreso disponibles para ese ingreso. Probá con otro día.
            </p>
          ) : (
            <ReservationCalendar
              key={step}
              enabledDates={calendarDates}
              today={todayKey(timeZone)}
              selected={onExitStep ? exit?.date : startDate || undefined}
              rangeStart={startDate || undefined}
              rangeEnd={exit?.date}
              onSelect={onExitStep ? chooseEndDate : chooseStartDate}
            />
          )}
          {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
        </div>

        {/* Horarios aproximados (opcionales e informativos: la tarifa es por jornada completa) */}
        {startDate && exit && (
          <div className="mt-4 grid grid-cols-2 gap-3">
            <label className="text-sm">
              <span className="mb-1 block font-medium text-gray-700">Llegada aprox. (opcional)</span>
              <select
                value={arrivalHour}
                onChange={(e) => {
                  setArrivalHour(e.target.value);
                  setDepartureHour('');
                }}
                className="w-full rounded-xl border border-gray-300 p-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">Sin indicar</option>
                {arrivalOptions.map((h) => (
                  <option key={h} value={h}>{h}</option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              <span className="mb-1 block font-medium text-gray-700">Salida aprox. (opcional)</span>
              <select
                value={departureHour}
                onChange={(e) => setDepartureHour(e.target.value)}
                className="w-full rounded-xl border border-gray-300 p-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">Sin indicar</option>
                {departureOptions.map((h) => (
                  <option key={h} value={h}>{h}</option>
                ))}
              </select>
            </label>
          </div>
        )}

        <p className="mt-4 flex items-start gap-2 text-xs text-gray-500">
          <CalendarClock size={14} className="mt-0.5 shrink-0" />
          Se cobra por jornada completa ({availability.openTime} a {availability.closeTime}), todos los días. Podés
          reservar hasta {availability.maxAdvanceDays} días hacia adelante.
        </p>
      </div>

      {/* RESUMEN: importe y condiciones antes de confirmar */}
      {startDate && exit && (
        <div className="mx-auto max-w-md rounded-2xl border border-green-200 bg-green-50 p-4">
          <h3 className="flex items-center gap-2 font-bold text-gray-800">
            <CalendarRange size={18} className="text-green-600" /> Resumen
          </h3>
          <div className="mt-2 space-y-1 text-sm text-gray-700">
            <p>
              Desde <strong>{formatShortDate(startDate)}</strong> hasta <strong>{formatShortDate(exit.date)}</strong> ·{' '}
              {jornadas(exit.days)}
            </p>
            {(arrivalHour || departureHour) && (
              <p className="flex items-center gap-1">
                <Clock3 size={14} />
                {arrivalHour && <>Llegada aprox. <strong>{arrivalHour}</strong></>}
                {arrivalHour && departureHour && ' · '}
                {departureHour && <>Salida aprox. <strong>{departureHour}</strong></>}
              </p>
            )}
            <p>
              Tarifa por jornada: <strong>${money(exit.dailyRate)}</strong> × {exit.days}
            </p>
            <p className="text-lg font-semibold text-green-700">Total de la reserva: ${money(exit.totalAmount)}</p>
            <p className="rounded-xl bg-white/70 p-2 text-gray-700">
              Seña a pagar ahora con tu billetera: <strong>${money(exit.depositAmount)}</strong>. El resto se abona al
              retirar el vehículo.
            </p>
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-gray-600">
              <li>El estacionamiento debe confirmar la reserva. Si la rechaza o no responde a tiempo, te devolvemos la seña a la billetera.</li>
              <li>Si cancelás vos, la seña no se devuelve.</li>
              <li>Si no ingresás antes del cierre de la última jornada, la reserva vence y se adeuda el total de todos los días (menos la seña).</li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

export default ScheduledReservationPicker;
