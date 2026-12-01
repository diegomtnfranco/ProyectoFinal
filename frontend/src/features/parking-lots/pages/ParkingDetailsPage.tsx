import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  MapPin,
  Clock3,
  CircleDot,
  Car,
  Navigation,
  AlertCircle,
  ChevronLeft,
  DollarSign,
  Calendar,
  CheckCircle2,
  Wallet,
} from 'lucide-react';
import { useReservationsStore } from '../../../stores/reservationStore';
import { useAuthStore } from '../../../stores/authStore';
import { useClientVehiclesStore } from '../../../stores/clientVehiclesStore';
import { useToast } from '../../../shared/hooks/useToast';
import { UserRole } from '../../../types/auth.types';
import ParkingPublicInfo from '../components/ParkingPublicInfo';
import ScheduledReservationPicker, {
  type ScheduledSelection,
} from '../../../shared/components/reservation/ScheduledReservationPicker';
import { formatShortDate } from '../../../shared/components/reservation/schedule.utils';
import type { CreateReservationResult } from '../../../types/parking.types';

const money = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 2 });

function ParkingDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const { createReservation, payDeposit, isLoading: isCreatingReservation } = useReservationsStore();
  const { showSuccess, showError } = useToast();

  // Vehículos registrados del cliente (Perfil > Mi vehículo)
  const isClient = user?.role === UserRole.CLIENT;
  const vehicles = useClientVehiclesStore((s) => s.vehicles);
  const vehiclesStatus = useClientVehiclesStore((s) => s.status);
  const vehiclesOwner = useClientVehiclesStore((s) => s.userId);
  const loadVehicles = useClientVehiclesStore((s) => s.load);

  // Estados del parking
  const [parking, setParking] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rates, setRates] = useState<any[]>([]);
  const [availability, setAvailability] = useState({ total: 0, available: 0, occupied: 0, reserved: 0 });

  // Formulario: vehículo del perfil + fechas habilitadas
  const [vehicleId, setVehicleId] = useState<string>('');
  const [showSchedule, setShowSchedule] = useState(false);
  const [selection, setSelection] = useState<ScheduledSelection | null>(null);
  const [result, setResult] = useState<CreateReservationResult | null>(null);
  const [isPayingDeposit, setIsPayingDeposit] = useState(false);

  // Cargar datos del parking
  useEffect(() => {
    const fetchParkingDetails = async () => {
      if (!id) {
        setError('ID de estacionamiento no encontrado');
        setIsLoading(false);
        return;
      }

      try {
        setIsLoading(true);
        const response = await fetch(`${import.meta.env.VITE_API_URL || '/api'}/parking-lots/${id}`);
        if (!response.ok) throw new Error('Error al cargar el estacionamiento');
        const data = await response.json();

        setParking(data);

        if (data.rates) {
          setRates(data.rates);
        }

        const availabilityResponse = await fetch(`${import.meta.env.VITE_API_URL || '/api'}/parking-lots/${id}/availability`);
        if (availabilityResponse.ok) {
          const availabilityData = await availabilityResponse.json();
          setAvailability(availabilityData);
        }
      } catch (err) {
        console.error('Error fetching parking:', err);
        setError('No se pudo cargar la información del estacionamiento');
      } finally {
        setIsLoading(false);
      }
    };

    fetchParkingDetails();
  }, [id]);

  // Cargar los vehículos del cliente autenticado
  useEffect(() => {
    if (isClient && user?.id) loadVehicles(user.id);
  }, [isClient, user?.id, loadVehicles]);

  const myVehicles = isClient && vehiclesOwner === user?.id ? vehicles : [];
  const selectedVehicle = myVehicles.find((v) => v.id === vehicleId) ?? null;

  // Con un único vehículo registrado queda elegido automáticamente
  useEffect(() => {
    if (!vehicleId && myVehicles.length === 1) setVehicleId(myVehicles[0].id);
    if (vehicleId && myVehicles.length > 0 && !myVehicles.some((v) => v.id === vehicleId)) setVehicleId('');
  }, [myVehicles, vehicleId]);

  const rateFor = (type?: string) => rates.find((r) => r.vehicleType === type);
  const selectedRate = rateFor(selectedVehicle?.vehicleType);

  const requireClient = () => {
    if (!user) {
      showError('Debés iniciar sesión para reservar');
      navigate('/');
      return false;
    }
    if (!isClient) {
      showError('Las reservas se hacen desde una cuenta de cliente');
      return false;
    }
    return true;
  };

  // Botón "Reservar": muestra las fechas habilitadas para el vehículo elegido
  const handleOpenSchedule = () => {
    if (!requireClient()) return;
    if (!selectedVehicle) {
      showError('Elegí uno de tus vehículos registrados');
      return;
    }
    setShowSchedule(true);
  };

  // Crear reserva y cobrar la seña con la billetera
  const handleReserve = async () => {
    if (!requireClient()) return;
    if (!selectedVehicle || !selection) {
      showError('Elegí el vehículo y las fechas de la reserva');
      return;
    }

    try {
      const created = await createReservation({
        parkingLotId: id!,
        clientVehicleId: selectedVehicle.id,
        startDate: selection.startDate,
        endDate: selection.endDate,
        ...(selection.arrivalHour ? { arrivalHour: selection.arrivalHour } : {}),
        ...(selection.departureHour ? { departureHour: selection.departureHour } : {}),
      });
      setResult(created);
      if (created.deposit.status === 'paid') showSuccess('¡Reserva registrada! Esperá la confirmación del estacionamiento.');
      else showError(created.deposit.message);
    } catch (err: any) {
      console.error('Error creating reservation:', err);
      const errorMsg = typeof err === 'string' ? err : err?.message || 'Error al crear la reserva';
      showError(errorMsg);
    }
  };

  // Reintentar el pago de la seña (después de cargar saldo)
  const handlePayDeposit = async () => {
    if (!result) return;
    setIsPayingDeposit(true);
    try {
      const paid = await payDeposit(result.reservation.id);
      setResult(paid);
      showSuccess('Seña abonada. La reserva espera la confirmación del estacionamiento.');
    } catch (err: any) {
      showError(typeof err === 'string' ? err : err?.message || 'No se pudo cobrar la seña');
    } finally {
      setIsPayingDeposit(false);
    }
  };

  // Formatear tarifas para mostrar
  const getRateDisplay = () => {
    if (!rates || rates.length === 0) {
      return <p className="text-gray-500">Consultar tarifas</p>;
    }
    
    const vehicleTypeLabels: Record<string, string> = {
      car: 'Auto',
      motorcycle: 'Moto',
      van: 'Van',
      truck: 'Camioneta',
    };
    
    return (
      <div className="space-y-2">
        <p className="font-medium text-gray-700">Por hora (ingreso sin reserva) y por jornada (reservas):</p>
        <div className="flex flex-wrap gap-2">
          {rates.map((rate) => (
            <div
              key={rate.id ?? rate.vehicleType}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-sm ${
                selectedVehicle?.vehicleType === rate.vehicleType
                  ? 'bg-blue-600 text-white'
                  : 'bg-gray-100 text-gray-700'
              }`}
            >
              <span className="text-xs">
                {vehicleTypeLabels[rate.vehicleType] || rate.vehicleType}
              </span>
              <span className="font-semibold">${rate.pricePerHour || rate.price} / h</span>
              {Number(rate.pricePerDay) > 0 && (
                <span className="font-semibold">· ${money(Number(rate.pricePerDay))} / jornada</span>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  };

  if (isLoading) {
    return (
      <div className='min-h-screen bg-gray-100 flex items-center justify-center'>
        <div className='text-center'>
          <div className='animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4'></div>
          <p className='text-gray-600'>Cargando información del estacionamiento...</p>
        </div>
      </div>
    );
  }

  if (error || !parking) {
    return (
      <div className='min-h-screen bg-gray-100 flex items-center justify-center p-4'>
        <div className='bg-white rounded-3xl shadow-xl p-8 max-w-md text-center'>
          <AlertCircle size={64} className='text-red-500 mx-auto mb-4' />
          <h2 className='text-2xl font-bold mb-2'>Error</h2>
          <p className='text-gray-600 mb-6'>{error || 'Estacionamiento no encontrado'}</p>
          <button
            onClick={() => navigate('/')}
            className='bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 px-6 rounded-xl transition-all'
          >
            Volver al inicio
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className='min-h-screen bg-gray-100'>
      <main className='max-w-6xl mx-auto p-4'>
        {/* Botón volver */}
        <button
          onClick={() => navigate(-1)}
          className='flex items-center gap-2 text-gray-600 hover:text-blue-600 mb-4 transition-colors'
        >
          <ChevronLeft size={20} />
          Volver
        </button>

        <div className='bg-white rounded-3xl shadow-md overflow-hidden'>
          {/* FOTO DEL ESTACIONAMIENTO */}
          <div className='w-full h-80 bg-gradient-to-r from-blue-500 to-blue-700 flex items-center justify-center'>
            <span className='text-white text-8xl'>🅿️</span>
          </div>

          <div className='p-8 flex flex-col gap-6'>
            {/* NOMBRE Y DIRECCIÓN */}
            <div>
              <h1 className='text-4xl font-bold'>{parking.name}</h1>
              <p className='text-gray-500 mt-2'>{parking.address}</p>
            </div>

            {/* INFORMACIÓN GENERAL */}
            <div className='flex flex-wrap gap-4'>
              {/* DISPONIBILIDAD */}
              <div className={`px-4 py-2 rounded-xl flex items-center gap-2 ${
                availability.available > 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
              }`}>
                <CircleDot size={18} />
                {availability.available} lugares disponibles
              </div>

              {/* HORARIO */}
              <div className='bg-blue-100 text-blue-700 px-4 py-2 rounded-xl flex items-center gap-2'>
                <Clock3 size={18} />
                {parking.openTime} - {parking.closeTime}
              </div>

              {/* DISTANCIA (si está disponible) */}
              {parking.distance && (
                <div className='bg-yellow-100 text-yellow-700 px-4 py-2 rounded-xl flex items-center gap-2'>
                  <Navigation size={18} />
                  {(parking.distance / 1000).toFixed(1)} km
                </div>
              )}

              {/* CÓMO LLEGAR */}
              <button
                onClick={() => window.open(
                  `https://www.google.com/maps/dir/?api=1&destination=${parking.latitude},${parking.longitude}`,
                  '_blank'
                )}
                className='bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl transition-colors flex items-center gap-2'
              >
                <MapPin size={18} />
                Cómo llegar
              </button>
            </div>

            <hr />

            {/* INFORMACIÓN PUBLICADA POR EL ESTACIONAMIENTO (solo lectura) */}
            {id && <ParkingPublicInfo parkingLotId={id} />}

            {/* TARIFAS */}
            <div className='bg-blue-50 rounded-2xl p-6'>
              <div className="flex items-center gap-2 mb-3">
                <DollarSign size={20} className="text-blue-600" />
                <h2 className="text-xl font-semibold">Tarifas</h2>
              </div>
              {getRateDisplay()}
            </div>

            {/* RESULTADO: reserva registrada y estado de la seña */}
            {result ? (
              <div
                className={`rounded-2xl border p-6 ${
                  result.deposit.status === 'paid' ? 'border-green-300 bg-green-50' : 'border-amber-300 bg-amber-50'
                }`}
              >
                <h2
                  className={`flex items-center gap-2 text-2xl font-bold ${
                    result.deposit.status === 'paid' ? 'text-green-800' : 'text-amber-800'
                  }`}
                >
                  {result.deposit.status === 'paid' ? <CheckCircle2 size={24} /> : <AlertCircle size={24} />}
                  {result.deposit.status === 'paid' ? '¡Reserva registrada!' : 'Reserva pendiente de pago'}
                </h2>
                <div className='mt-4 grid gap-3 sm:grid-cols-2 text-gray-700'>
                  <p>
                    <span className='block text-sm text-gray-500'>Estacionamiento</span>
                    <strong>{result.reservation.parkingLotName || parking.name}</strong>
                    <span className='block text-sm'>{result.reservation.parkingLotAddress || parking.address}</span>
                  </p>
                  <p>
                    <span className='block text-sm text-gray-500'>Vehículo</span>
                    <strong>{result.reservation.vehicleName || 'Vehículo'}</strong>{' '}
                    <span className='font-mono'>{result.reservation.vehiclePlate}</span>
                  </p>
                  <p>
                    <span className='block text-sm text-gray-500'>Fechas</span>
                    <strong>
                      {result.reservation.startDate && formatShortDate(result.reservation.startDate)}
                      {result.reservation.endDate && result.reservation.endDate !== result.reservation.startDate &&
                        ` → ${formatShortDate(result.reservation.endDate)}`}
                    </strong>
                    <span className='block text-sm'>
                      {result.reservation.days} {result.reservation.days === 1 ? 'jornada' : 'jornadas'} ·{' '}
                      {result.reservation.openTime} a {result.reservation.closeTime}
                    </span>
                  </p>
                  <p>
                    <span className='block text-sm text-gray-500'>Total de la reserva</span>
                    <strong>${money(Number(result.reservation.totalAmount ?? 0))}</strong>
                    <span className='block text-sm'>
                      ${money(Number(result.reservation.dailyRate ?? 0))} por jornada
                    </span>
                  </p>
                  <p>
                    <span className='block text-sm text-gray-500'>Seña</span>
                    <strong>${money(Number(result.reservation.depositAmount ?? 0))}</strong>{' '}
                    <span className='text-sm'>
                      {result.reservation.depositStatus === 'paid' ? '(abonada con tu billetera)' : '(sin pagar)'}
                    </span>
                  </p>
                  <p>
                    <span className='block text-sm text-gray-500'>Espacio asignado</span>
                    <strong className='text-xl'>{result.reservation.spaceNumber}</strong>
                  </p>
                </div>

                <p className='mt-4 text-sm text-gray-600'>{result.deposit.message}</p>
                {result.deposit.status === 'paid' && (
                  <p className='mt-1 text-sm text-gray-600'>
                    No hace falta que ingreses ahora: el lugar queda reservado para esas jornadas. El resto del importe
                    se abona al retirar el vehículo.
                  </p>
                )}

                <div className='mt-4 flex flex-wrap gap-3'>
                  {result.deposit.status !== 'paid' && result.reservation.status === 'pending_payment' && (
                    <>
                      <button
                        onClick={() => navigate('/client/wallet')}
                        className='inline-flex items-center gap-2 rounded-xl border border-blue-200 bg-white px-5 py-3 font-semibold text-blue-700 hover:bg-blue-50'
                      >
                        <Wallet size={18} /> Cargar saldo
                      </button>
                      <button
                        onClick={handlePayDeposit}
                        disabled={isPayingDeposit}
                        className='rounded-xl bg-blue-600 px-5 py-3 font-semibold text-white hover:bg-blue-700 disabled:opacity-50'
                      >
                        {isPayingDeposit ? 'Cobrando…' : 'Pagar seña'}
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => navigate('/client/my-reservations')}
                    className='rounded-xl bg-blue-600 px-5 py-3 font-semibold text-white hover:bg-blue-700'
                  >
                    Ver mis reservas
                  </button>
                </div>
              </div>
            ) : (
              <>
                <h2 className='text-2xl font-bold flex items-center gap-2'>
                  <Calendar size={22} />
                  Reservar por jornada
                </h2>

                {availability.available === 0 && (
                  <div className='bg-amber-50 border border-amber-200 text-amber-800 p-3 rounded-xl flex items-center gap-3 text-sm'>
                    <AlertCircle size={18} />
                    <span>Ahora está completo, pero podés reservar para otra fecha.</span>
                  </div>
                )}

                {/* VEHÍCULO: solo los registrados en el perfil (tipo y patente no se editan acá) */}
                <div>
                  <label className='flex items-center gap-2 mb-2 font-medium'>
                    <Car size={18} />
                    Vehículo
                  </label>
                  {!user || !isClient ? (
                    <p className='rounded-xl bg-gray-50 p-3 text-sm text-gray-600'>
                      {user ? 'Las reservas se hacen desde una cuenta de cliente.' : 'Iniciá sesión como cliente para reservar con uno de tus vehículos.'}
                    </p>
                  ) : vehiclesStatus === 'loading' || vehiclesStatus === 'idle' ? (
                    <p className='text-sm text-gray-500'>Cargando tus vehículos...</p>
                  ) : vehiclesStatus === 'error' ? (
                    <p className='rounded-xl bg-red-50 p-3 text-sm text-red-700'>
                      No se pudieron cargar tus vehículos.{' '}
                      <button type='button' className='font-semibold underline' onClick={() => user?.id && loadVehicles(user.id)}>
                        Reintentar
                      </button>
                    </p>
                  ) : myVehicles.length === 0 ? (
                    <div className='rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800'>
                      <p>Para reservar necesitás registrar al menos un vehículo.</p>
                      <button
                        type='button'
                        onClick={() => navigate('/client/profile?tab=vehicles')}
                        className='mt-2 font-semibold text-blue-700 hover:underline'
                      >
                        Ir a Mi vehículo
                      </button>
                    </div>
                  ) : (
                    <div className='grid gap-2 sm:grid-cols-2 lg:grid-cols-3'>
                      {myVehicles.map((v) => {
                        const active = v.id === vehicleId;
                        const hasDaily = Number(rateFor(v.vehicleType)?.pricePerDay) > 0;
                        return (
                          <button
                            key={v.id}
                            type='button'
                            aria-pressed={active}
                            onClick={() => {
                              setVehicleId(v.id);
                              setSelection(null);
                            }}
                            className={`rounded-xl border p-3 text-left transition ${
                              active ? 'border-blue-600 bg-blue-50 ring-2 ring-blue-200' : 'border-gray-200 hover:border-blue-300'
                            }`}
                          >
                            <span className='block font-semibold text-gray-900'>{v.name || 'Vehículo'}</span>
                            <span className='block font-mono text-sm text-gray-700'>{v.plate}</span>
                            {!hasDaily && (
                              <span className='mt-1 block text-xs text-amber-700'>Sin precio por jornada en este estacionamiento</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {selectedVehicle && selectedRate && Number(selectedRate.pricePerDay) > 0 && (
                    <p className='mt-2 text-sm text-gray-600'>
                      Jornada completa: <strong>${money(Number(selectedRate.pricePerDay))}</strong>
                    </p>
                  )}
                </div>

                {!showSchedule ? (
                  <button
                    onClick={handleOpenSchedule}
                    disabled={isClient && !selectedVehicle}
                    className='py-4 rounded-xl font-semibold transition-all text-white flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed'
                  >
                    <Calendar size={18} />
                    Elegir fechas
                  </button>
                ) : (
                  <>
                    {id && selectedVehicle && (
                      <ScheduledReservationPicker
                        key={selectedVehicle.id}
                        parkingLotId={id}
                        vehicleType={selectedVehicle.vehicleType}
                        onChange={setSelection}
                      />
                    )}

                    <button
                      onClick={handleReserve}
                      disabled={isCreatingReservation || !selection || !selectedVehicle}
                      className={`py-4 rounded-xl font-semibold transition-all text-white flex items-center justify-center gap-2
                        ${selection && selectedVehicle && !isCreatingReservation
                          ? 'bg-blue-600 hover:bg-blue-700'
                          : 'bg-gray-400 cursor-not-allowed'
                        }`}
                    >
                      {isCreatingReservation ? (
                        <>
                          <div className='animate-spin rounded-full h-5 w-5 border-2 border-white border-t-transparent'></div>
                          Procesando...
                        </>
                      ) : (
                        <>
                          <Wallet size={18} />
                          {selection ? `Reservar y pagar seña ($${money(selection.depositAmount)})` : 'Reservar y pagar seña'}
                        </>
                      )}
                    </button>
                  </>
                )}

                {/* Información adicional */}
                <div className='bg-gray-50 rounded-xl p-4 text-sm text-gray-500'>
                  <p className="flex items-center gap-2">
                    <Wallet size={14} />
                    Al reservar se cobra una seña fija con tu billetera.
                  </p>
                  <p className="flex items-center gap-2 mt-1">
                    <Clock3 size={14} />
                    La reserva requiere la confirmación del estacionamiento; si la rechaza, te devolvemos la seña.
                  </p>
                  <p className="flex items-center gap-2 mt-1">
                    <CircleDot size={14} />
                    Recibirás una notificación cuando tu reserva sea confirmada.
                  </p>
                </div>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

export default ParkingDetailsPage;