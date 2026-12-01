// src/modules/reservations/entities/reservation.entity.ts
import { 
  Entity, 
  Column, 
  PrimaryGeneratedColumn, 
  ManyToOne, 
  JoinColumn, 
  CreateDateColumn, 
  UpdateDateColumn 
} from 'typeorm';
import { ClientProfile } from '../../client-profiles/entities/client-profile.entity';
import { Space } from '../../spaces/entities/space.entity';
import { Rate } from '../../rates/entities/rate.entity';
import { VehicleType } from '../../common/enums/vehicle-type.enum';
import { ClientVehicle } from '../../client-vehicles/entities/client-vehicle.entity';

export enum ReservationStatus {
  /** Reserva por jornadas creada sin saldo para la seña: espera el pago (DEPOSIT_PAYMENT_MINUTES) */
  PENDING_PAYMENT = 'pending_payment',
  PENDING_CONFIRMATION = 'pending_confirmation',  // ← esperando confirmación del parking
  CONFIRMED = 'confirmed',
  CANCELLED_BY_CLIENT = 'cancelled_by_client',
  CANCELLED_BY_PARKING = 'cancelled_by_parking',
  EXPIRED = 'expired',
  COMPLETED = 'completed',
}

@Entity('reservations')
export class Reservation {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'client_id', type: 'uuid' })
  clientId!: string;

  @ManyToOne(() => ClientProfile)
  @JoinColumn({ name: 'client_id' })
  client!: ClientProfile;

  @Column({ name: 'space_id', type: 'uuid' })
  spaceId!: string;

  @ManyToOne(() => Space)
  @JoinColumn({ name: 'space_id' })
  space!: Space;

  @Column({ type: 'enum', enum: VehicleType })
  vehicleType!: VehicleType;

  @Column({ name: 'vehicle_plate' })
  vehiclePlate!: string;

  @Column({ name: 'start_time', type: 'timestamp' })
  startTime!: Date;

  @Column({ name: 'end_time', type: 'timestamp' })
  endTime!: Date;

  @Column({ type: 'enum', enum: ReservationStatus, default: ReservationStatus.PENDING_CONFIRMATION })
  status!: ReservationStatus;

  @Column({ name: 'total_amount', type: 'decimal', precision: 10, scale: 2, nullable: true })
  totalAmount?: number;

  @Column({ name: 'applied_rate_id', type: 'uuid', nullable: true })
  appliedRateId?: string;

  @ManyToOne(() => Rate, { nullable: true })
  @JoinColumn({ name: 'applied_rate_id' })
  appliedRate?: Rate;

  @Column({ name: 'expires_at', type: 'timestamp', nullable: true })
  expiresAt?: Date;

  @Column({ name: 'cancelled_at', type: 'timestamp', nullable: true })
  cancelledAt?: Date;

  @Column({ nullable: true })
  cancellationReason?: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;

  @Column({ name: 'block_space_at', type: 'timestamp', nullable: true })
  blockSpaceAt?: Date;

  /** Histórico: reservas por hora hechas con >= 24 h de anticipación (ya no se usa) */
  @Column({ name: 'is_scheduled', type: 'boolean', default: false })
  isScheduled!: boolean;

  /** Histórico: importe sin descuento de las reservas por hora */
  @Column({ name: 'base_amount', type: 'decimal', precision: 10, scale: 2, nullable: true })
  baseAmount?: number;

  /** Histórico: descuento de las reservas por hora programadas */
  @Column({ name: 'discount_percent', type: 'decimal', precision: 5, scale: 2, nullable: true })
  discountPercent?: number;

  // ------------------------------------------------ reservas por jornada (rango de días)

  /** Vehículo del perfil del cliente. vehicle_type y vehicle_plate guardan una copia */
  @Column({ name: 'client_vehicle_id', type: 'uuid', nullable: true })
  clientVehicleId?: string | null;

  @ManyToOne(() => ClientVehicle, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'client_vehicle_id' })
  clientVehicle?: ClientVehicle | null;

  /** 'daily' = reserva por jornadas. Null = reserva por horas (histórica) */
  @Column({ name: 'billing_mode', type: 'varchar', length: 10, nullable: true })
  billingMode?: string | null;

  /** Cantidad de jornadas reservadas */
  @Column({ name: 'days', type: 'int', nullable: true })
  days?: number | null;

  /** Precio por jornada aplicado (copia de rates.price_per_day al reservar) */
  @Column({ name: 'daily_rate', type: 'decimal', precision: 10, scale: 2, nullable: true })
  dailyRate?: number | null;

  /** Seña fija abonada con la billetera (copia de settings.reservationDepositAmount) */
  @Column({ name: 'deposit_amount', type: 'decimal', precision: 10, scale: 2, nullable: true })
  depositAmount?: number | null;

  /** Horario aproximado de llegada ('HH:00'), opcional e informativo */
  @Column({ name: 'arrival_hour', type: 'varchar', length: 5, nullable: true })
  arrivalHour?: string | null;

  /** Horario aproximado de salida ('HH:00'), opcional e informativo */
  @Column({ name: 'departure_hour', type: 'varchar', length: 5, nullable: true })
  departureHour?: string | null;

  /** Venció la última jornada sin ingreso: se adeuda el total de los días menos la seña */
  @Column({ name: 'no_show', type: 'boolean', default: false })
  noShow!: boolean;
}

export const DAILY_BILLING = 'daily';