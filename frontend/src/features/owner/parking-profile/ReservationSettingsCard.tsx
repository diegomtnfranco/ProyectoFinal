import { useEffect, useState, type ReactNode } from 'react';
import { Car, LoaderCircle, Motorbike, Truck } from 'lucide-react';
import { useParkingLotsStore } from '../../../stores/parkingStore';
import { useRatesStore } from '../../../stores/ratesStore';
import { ratesService } from '../../../services/rates.service';
import { parkingLotsService } from '../../../services/parking.service';
import { useToast } from '../../../shared/hooks/useToast';
import type { Rate } from '../../../types/parking.types';

interface ReservationSettingsCardProps {
  parkingLotId: string;
  /** Valores guardados en parking_lots.settings */
  allowOnlineReservations: boolean;
  reservationDepositAmount: number | null | undefined;
}

/** Tipos de vehículo que se pueden reservar, cada uno con su precio por jornada */
const VEHICLES: Array<{ type: string; label: string; icon: ReactNode }> = [
  { type: 'car', label: 'Auto', icon: <Car size={18} /> },
  { type: 'motorcycle', label: 'Moto', icon: <Motorbike size={18} /> },
  { type: 'truck', label: 'Camioneta', icon: <Truck size={18} /> },
];

const MAX_DIGITS = 9;
/** Solo dígitos: el importe se escribe con el teclado (sin flechas de incremento) */
const onlyDigits = (v: string) => v.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, MAX_DIGITS);
const toInput = (v: number | string | null | undefined) => (v != null && Number(v) > 0 ? String(Math.round(Number(v))) : '');

const INPUT =
  'w-full rounded-xl border border-gray-300 py-2.5 pl-7 pr-3 text-sm text-gray-900 tabular-nums ' +
  'focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200 disabled:bg-gray-50 disabled:text-gray-400';

/**
 * Configuración de reservas del estacionamiento: habilitar reservas online, seña fija y
 * precio por jornada completa de cada tipo de vehículo. Se muestra dentro del bloque
 * "Reservas del estacionamiento" de la página de configuración y se guarda con su propio botón.
 */
function ReservationSettingsCard({ parkingLotId, allowOnlineReservations, reservationDepositAmount }: ReservationSettingsCardProps) {
  const { showSuccess, showError } = useToast();

  // Valores guardados (se actualizan después de cada guardado)
  const [savedAllow, setSavedAllow] = useState(allowOnlineReservations);
  const [savedDeposit, setSavedDeposit] = useState(toInput(reservationDepositAmount));
  const [rates, setRates] = useState<Rate[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  // Valores editados
  const [allow, setAllow] = useState(allowOnlineReservations);
  const [deposit, setDeposit] = useState(toInput(reservationDepositAmount));
  const [daily, setDaily] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    ratesService
      .getByParkingLot(parkingLotId)
      .then((list) => {
        if (cancelled) return;
        setRates(list.filter((r) => r.isActive !== false));
        setLoadError(null);
      })
      .catch((err) => !cancelled && setLoadError(typeof err === 'string' ? err : 'No se pudieron cargar las tarifas'));
    return () => {
      cancelled = true;
    };
  }, [parkingLotId, reloadToken]);

  if (loadError && !rates) {
    return (
      <div className="text-sm text-gray-900">
        <p className="text-red-700">{loadError}</p>
        <button
          type="button"
          onClick={() => setReloadToken((t) => t + 1)}
          className="mt-2 font-semibold text-blue-600 underline underline-offset-2 hover:text-blue-700"
        >
          Reintentar
        </button>
      </div>
    );
  }
  if (!rates) {
    return (
      <div className="flex items-center gap-2 text-sm text-gray-500">
        <LoaderCircle size={16} className="animate-spin" /> Cargando configuración de reservas…
      </div>
    );
  }

  const rateOf = (type: string) => rates.find((r) => r.vehicleType === type && !r.startTime) ?? rates.find((r) => r.vehicleType === type);
  const savedDaily = (type: string) => toInput(rateOf(type)?.pricePerDay);
  const dailyOf = (type: string) => daily[type] ?? savedDaily(type);
  const changedDaily = VEHICLES.filter((v) => rateOf(v.type) && dailyOf(v.type) !== savedDaily(v.type));
  const settingsChanged = allow !== savedAllow || deposit !== savedDeposit;
  const isDirty = settingsChanged || changedDaily.length > 0;
  const reservableTypes = VEHICLES.filter((v) => dailyOf(v.type) !== '');

  const handleSave = async () => {
    if (saving || !isDirty) return;
    setSaving(true);
    try {
      if (settingsChanged) {
        // Directo al servicio (sin el estado de carga global, que desmontaría la página)
        const updatedLot = await parkingLotsService.update(parkingLotId, {
          settings: { allowOnlineReservations: allow, reservationDepositAmount: deposit === '' ? 0 : Number(deposit) },
        });
        useParkingLotsStore.setState((s) => ({
          currentParkingLot:
            s.currentParkingLot && String(s.currentParkingLot.id) === String(parkingLotId)
              ? { ...s.currentParkingLot, ...updatedLot }
              : s.currentParkingLot,
        }));
        setSavedAllow(allow);
        setSavedDeposit(deposit);
      }
      // Solo el precio por jornada: el precio por hora se edita en Tarifas
      const updated: Rate[] = [];
      for (const v of changedDaily) {
        const value = dailyOf(v.type);
        updated.push(await ratesService.update(rateOf(v.type)!.id, { pricePerDay: value === '' ? null : Number(value) }));
      }
      if (updated.length) {
        setRates((prev) => (prev ?? []).map((r) => updated.find((u) => u.id === r.id) ?? r));
        // mantiene sincronizada la página de Tarifas si ya cargó las del estacionamiento
        useRatesStore.setState((s) => ({ rates: s.rates.map((r) => updated.find((u) => u.id === r.id) ?? r) }));
        setDaily({});
      }
      showSuccess('Configuración de reservas guardada');
    } catch (err) {
      showError(typeof err === 'string' ? err : 'No se pudo guardar la configuración de reservas');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-7">
      {/* Habilitar reservas */}
      <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-gray-200 px-4 py-3 transition-colors hover:bg-blue-50/40">
        <span>
          <span className="block text-base font-bold text-gray-900">Permitir reservas online</span>
          <span className="mt-0.5 block text-sm text-gray-500">Los clientes pueden reservar por jornada desde la app.</span>
        </span>
        <input
          type="checkbox"
          checked={allow}
          onChange={(e) => setAllow(e.target.checked)}
          disabled={saving}
          className="h-4 w-4 flex-shrink-0 rounded border-gray-300 accent-blue-600"
        />
      </label>

      {/* Seña */}
      <div className="max-w-xs">
        <label htmlFor="reservation-deposit" className="mb-1 block text-base font-bold text-gray-900">
          Seña de la reserva
        </label>
        <p className="mb-2 text-sm text-gray-500">Importe fijo que el cliente paga con su billetera al reservar.</p>
        <div className="relative">
          <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
          <input
            id="reservation-deposit"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={deposit}
            onChange={(e) => setDeposit(onlyDigits(e.target.value))}
            disabled={saving}
            placeholder="Ej: 3000"
            className={INPUT}
          />
        </div>
      </div>

      {/* Pago por jornada */}
      <div>
        <p className="mb-1 block text-base font-bold text-gray-900">Pago por jornada</p>
        <p className="mb-3 text-sm text-gray-500">
          Precio de cada día reservado (jornada completa) según el tipo de vehículo. Si lo dejás vacío, ese tipo no se puede reservar.
        </p>
        <div className="grid gap-3 cq-md:grid-cols-3">
          {VEHICLES.map((v) => {
            const rate = rateOf(v.type);
            const id = `daily-${v.type}`;
            return (
              <div key={v.type} className={`rounded-xl border p-4 ${rate ? 'border-gray-200' : 'border-dashed border-gray-200 bg-gray-50'}`}>
                <label htmlFor={id} className="mb-2 flex items-center gap-2 text-sm font-bold text-gray-900">
                  <span className="text-gray-600">{v.icon}</span> {v.label}
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
                  <input
                    id={id}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={rate ? dailyOf(v.type) : ''}
                    onChange={(e) => setDaily((prev) => ({ ...prev, [v.type]: onlyDigits(e.target.value) }))}
                    disabled={saving || !rate}
                    placeholder={rate ? 'Sin reservas' : '—'}
                    className={INPUT}
                  />
                </div>
                <p className="mt-1.5 text-xs text-gray-500">
                  {rate ? `Por hora: $${Number(rate.pricePerHour)}` : 'Primero creá su tarifa por hora en Tarifas.'}
                </p>
              </div>
            );
          })}
        </div>
      </div>

      {allow && (deposit === '' || Number(deposit) === 0 || reservableTypes.length === 0) && (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
          {deposit === '' || Number(deposit) === 0
            ? 'Sin seña configurada los clientes no pueden reservar.'
            : 'Configurá el pago por jornada de al menos un tipo de vehículo para recibir reservas.'}
        </p>
      )}

      <p className="text-xs text-gray-500">
        Los cambios aplican a las reservas nuevas; las ya hechas conservan el precio y la seña con los que se reservaron.
      </p>

      {/* Barra de guardado: queda fija sobre la pantalla mientras el bloque está a la vista */}
      <div className="sticky bottom-2 z-10 flex flex-wrap items-center justify-end gap-2 rounded-xl border border-gray-200 bg-white/95 p-3 shadow-sm backdrop-blur">
        <span className={`mr-auto text-sm ${isDirty ? 'font-semibold text-gray-900' : 'text-gray-500'}`}>
          {isDirty ? 'Tenés cambios sin guardar.' : 'Sin cambios.'}
        </span>
        <button
          type="button"
          onClick={handleSave}
          disabled={!isDirty || saving}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40
            focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-1"
        >
          {saving && <LoaderCircle size={16} className="animate-spin" />}
          {saving ? 'Guardando…' : 'Guardar cambios'}
        </button>
      </div>
    </div>
  );
}

export default ReservationSettingsCard;
