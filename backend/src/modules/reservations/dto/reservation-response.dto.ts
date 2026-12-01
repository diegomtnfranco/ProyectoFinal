import { VehicleType } from '../../common/enums/vehicle-type.enum';
import { ReservationStatus } from '../entities/reservation.entity';

export class ReservationResponseDto {
  id!: string;
  spaceId!: string;
  spaceNumber!: string;
  parkingLotId!: string;
  parkingLotName!: string;
  vehicleType!: VehicleType;
  vehiclePlate!: string;
  startTime!: string;
  endTime!: string;
  status!: ReservationStatus;
  totalAmount?: number;
  createdAt!: string;
  clientName?: string;
  expiresAt?: string;
  avatarUrl?: string;
  parkingLotAddress?: string;
  /** Ej: '2026-11-24 10:00' (America/Argentina/Buenos_Aires) */
  startLocal?: string;
  endLocal?: string;
  /** 'daily' = reserva por jornadas; 'hourly' = reserva por horas (histórica) */
  billingMode?: 'daily' | 'hourly';
  clientVehicleId?: string | null;
  /** Nombre del vehículo en el perfil (puede no tener) */
  vehicleName?: string | null;
  // ---- reservas por jornadas
  startDate?: string;
  endDate?: string;
  days?: number;
  dailyRate?: number;
  depositAmount?: number;
  /** unpaid = falta pagar la seña; paid = abonada; refunded = devuelta a la billetera */
  depositStatus?: 'unpaid' | 'paid' | 'refunded';
  depositPaidAmount?: number;
  /** Saldo adeudado por una reserva vencida sin ingreso (total − seña) */
  balanceDue?: number;
  arrivalHour?: string | null;
  departureHour?: string | null;
  noShow?: boolean;
  openTime?: string;
  closeTime?: string;
}

export class DepositResultDto {
  /** paid = seña cobrada; pending = sin saldo (la reserva espera el pago); failed = error */
  status!: 'paid' | 'pending' | 'failed';
  code?: string;
  amountCents?: number;
  balanceCents?: number;
  message!: string;
}

export class CreateReservationResultDto {
  reservation!: ReservationResponseDto;
  deposit!: DepositResultDto;
}
