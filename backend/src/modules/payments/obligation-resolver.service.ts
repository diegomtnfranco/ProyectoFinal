import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { Occupancy } from '../occupancy/entities/occupancy.entity';
import { DAILY_BILLING, Reservation, ReservationStatus } from '../reservations/entities/reservation.entity';
import { decimalToCents } from './money.util';
import {
  ObligationType,
  ObligationTypeValue,
  PaymentErrorCode,
  PaymentStatus,
  obligationKey,
} from './payments.constants';
import { Payment } from './entities/payment.entity';

export interface Obligation {
  type: ObligationTypeValue;
  id: string;
  key: string;
  parkingLotId: string;
  parkingLotName: string;
  reservationId: string | null;
  occupancyId: string | null;
  vehiclePlate: string | null;
  concept: string;
  /** Importe facturado por EstacionApp (reservations.total_amount u occupancies."totalAmount") */
  billedAmountCents: number;
  /** Parte ya pagada a través de la reserva (solo egresos con reserva pagada) */
  coveredAmountCents: number;
  /** Lo que falta cobrar: billed - covered, nunca negativo */
  amountCents: number;
  /** Clientes que pueden pagar esta obligación desde la app */
  payerUserIds: string[];
  /** Seña de una reserva por jornadas: solo se paga con la billetera del cliente */
  walletOnly?: boolean;
}

/**
 * Única fuente del importe a cobrar. No calcula tarifas: lee el importe que
 * ya persistieron ReservationsService (al crear la reserva) y OccupancyService
 * (al registrar el egreso con la calculadora de servicios / tarifa nocturna).
 */
@Injectable()
export class ObligationResolverService {
  async resolve(manager: EntityManager, type: ObligationTypeValue, id: string): Promise<Obligation> {
    if (type === ObligationType.RESERVATION) return this.resolveReservation(manager, id);
    if (type === ObligationType.RES_BALANCE) return this.resolveReservationBalance(manager, id);
    return this.resolveOccupancy(manager, id);
  }

  /** La seña de las reservas por jornadas no se paga con Mercado Pago ni en forma presencial */
  assertNotWalletOnly(obligation: Obligation): void {
    if (obligation.walletOnly) {
      throw new ConflictException({
        code: PaymentErrorCode.WALLET_ONLY,
        message: 'La seña de la reserva se paga con la billetera',
      });
    }
  }

  /**
   * Efecto del pago aprobado sobre la obligación, dentro de la misma transacción:
   * la seña pagada pasa la reserva de "pendiente de pago" a "pendiente de confirmación".
   * Si la reserva ya no espera la seña (venció o se canceló), se revierte el pago completo.
   */
  async applyApproved(manager: EntityManager, obligation: Obligation): Promise<void> {
    if (obligation.type !== ObligationType.RESERVATION || !obligation.walletOnly) return;
    const reservation = await manager.findOne(Reservation, {
      where: { id: obligation.id },
      lock: { mode: 'pessimistic_write' },
    });
    const now = new Date();
    if (
      !reservation ||
      reservation.status !== ReservationStatus.PENDING_PAYMENT ||
      (reservation.expiresAt && reservation.expiresAt <= now)
    ) {
      throw new ConflictException({
        code: PaymentErrorCode.NOT_PAYABLE,
        message: 'La reserva ya no espera el pago de la seña',
      });
    }
    const lot: { settings: { reservationHoldMinutes?: number } | null }[] = await manager.query(
      `SELECT pl.settings FROM spaces s JOIN parking_lots pl ON pl.id = s.parking_lot_id WHERE s.id = $1`,
      [reservation.spaceId],
    );
    const holdMinutes = lot[0]?.settings?.reservationHoldMinutes || 120;
    const expiresAt = new Date(now.getTime() + holdMinutes * 60_000);
    // el estacionamiento tiene que responder antes de que empiece la primera jornada
    if (expiresAt > reservation.startTime) expiresAt.setTime(new Date(reservation.startTime).getTime());
    reservation.status = ReservationStatus.PENDING_CONFIRMATION;
    reservation.expiresAt = expiresAt;
    await manager.save(reservation);
  }

  assertPayer(obligation: Obligation, userId: string): void {
    if (!obligation.payerUserIds.includes(userId)) {
      throw new ForbiddenException('Esta operación no pertenece a tu cuenta');
    }
  }

  assertSomethingToPay(obligation: Obligation): void {
    if (obligation.amountCents <= 0) {
      throw new ConflictException({
        code: PaymentErrorCode.NOTHING_TO_PAY,
        message: 'No hay importe pendiente: el egreso quedó cubierto por el pago de la reserva',
      });
    }
  }

  /**
   * D3: parte de una estadía ya pagada a través de su reserva. Se usa también
   * para cotizar egresos todavía abiertos (antes de que exista la obligación).
   */
  async reservationCoverage(
    manager: EntityManager,
    reservationId: string | null | undefined,
    billedCents: number,
  ): Promise<number> {
    if (!reservationId) return 0;
    const reservationPayment = await manager.findOne(Payment, {
      where: {
        obligationKey: obligationKey(ObligationType.RESERVATION, reservationId),
        status: PaymentStatus.APPROVED,
      },
    });
    return reservationPayment ? Math.min(billedCents, reservationPayment.amountCents) : 0;
  }

  // ---------------------------------------------------------------------------

  private async resolveReservation(manager: EntityManager, id: string): Promise<Obligation> {
    const reservation = await manager.findOne(Reservation, {
      where: { id },
      relations: ['client', 'space', 'space.parkingLot'],
    });
    if (!reservation) throw new NotFoundException('Reserva no encontrada');
    if (reservation.billingMode === DAILY_BILLING) return this.resolveDeposit(reservation);

    // D2: solo reservas confirmadas por el estacionamiento
    if (reservation.status !== ReservationStatus.CONFIRMED) {
      throw new ConflictException({
        code: PaymentErrorCode.NOT_PAYABLE,
        message: 'Solo se pueden pagar reservas confirmadas',
      });
    }
    const billed = decimalToCents(reservation.totalAmount ?? null);
    if (!billed || billed <= 0) {
      throw new ConflictException({ code: PaymentErrorCode.NOT_PAYABLE, message: 'La reserva no tiene importe facturado' });
    }

    return {
      type: ObligationType.RESERVATION,
      id: reservation.id,
      key: obligationKey(ObligationType.RESERVATION, reservation.id),
      parkingLotId: reservation.space.parkingLotId,
      parkingLotName: reservation.space.parkingLot?.name ?? '',
      reservationId: reservation.id,
      occupancyId: null,
      vehiclePlate: reservation.vehiclePlate?.toUpperCase() ?? null,
      concept: `Reserva · ${reservation.space.parkingLot?.name ?? 'Estacionamiento'}`,
      billedAmountCents: billed,
      coveredAmountCents: 0,
      amountCents: billed,
      payerUserIds: reservation.client?.userId ? [reservation.client.userId] : [],
    };
  }

  /** Seña fija de una reserva por jornadas: se paga al reservar, antes de la confirmación del dueño */
  private resolveDeposit(reservation: Reservation): Obligation {
    if (reservation.status !== ReservationStatus.PENDING_PAYMENT) {
      throw new ConflictException({
        code: PaymentErrorCode.NOT_PAYABLE,
        message: 'La seña de esta reserva ya fue abonada o la reserva no admite pagos',
      });
    }
    if (reservation.expiresAt && new Date(reservation.expiresAt) <= new Date()) {
      throw new ConflictException({ code: PaymentErrorCode.NOT_PAYABLE, message: 'Venció el plazo para pagar la seña' });
    }
    const billed = decimalToCents(reservation.depositAmount ?? null);
    if (!billed || billed <= 0) {
      throw new ConflictException({ code: PaymentErrorCode.NOT_PAYABLE, message: 'La reserva no tiene seña' });
    }
    const lotName = reservation.space.parkingLot?.name ?? 'Estacionamiento';
    return {
      type: ObligationType.RESERVATION,
      id: reservation.id,
      key: obligationKey(ObligationType.RESERVATION, reservation.id),
      parkingLotId: reservation.space.parkingLotId,
      parkingLotName: reservation.space.parkingLot?.name ?? '',
      reservationId: reservation.id,
      occupancyId: null,
      vehiclePlate: reservation.vehiclePlate?.toUpperCase() ?? null,
      concept: `Seña de reserva · ${lotName}`,
      billedAmountCents: billed,
      coveredAmountCents: 0,
      amountCents: billed,
      payerUserIds: reservation.client?.userId ? [reservation.client.userId] : [],
      walletOnly: true,
    };
  }

  /**
   * Reserva por jornadas vencida sin ingreso: se cobra el total de todos los días
   * reservados menos la seña abonada.
   */
  private async resolveReservationBalance(manager: EntityManager, id: string): Promise<Obligation> {
    const reservation = await manager.findOne(Reservation, {
      where: { id },
      relations: ['client', 'space', 'space.parkingLot'],
    });
    if (!reservation) throw new NotFoundException('Reserva no encontrada');
    if (
      reservation.billingMode !== DAILY_BILLING ||
      reservation.status !== ReservationStatus.EXPIRED ||
      !reservation.noShow
    ) {
      throw new ConflictException({
        code: PaymentErrorCode.NOT_PAYABLE,
        message: 'Esta reserva no tiene saldo pendiente',
      });
    }
    const billed = decimalToCents(reservation.totalAmount ?? null) ?? 0;
    const covered = await this.reservationCoverage(manager, reservation.id, billed);
    const lotName = reservation.space.parkingLot?.name ?? 'Estacionamiento';
    const days = reservation.days ?? 1;
    return {
      type: ObligationType.RES_BALANCE,
      id: reservation.id,
      key: obligationKey(ObligationType.RES_BALANCE, reservation.id),
      parkingLotId: reservation.space.parkingLotId,
      parkingLotName: reservation.space.parkingLot?.name ?? '',
      reservationId: reservation.id,
      occupancyId: null,
      vehiclePlate: reservation.vehiclePlate?.toUpperCase() ?? null,
      concept: `Saldo de reserva sin ingreso (${days} jornada${days === 1 ? '' : 's'}) · ${lotName}`,
      billedAmountCents: billed,
      coveredAmountCents: covered,
      amountCents: Math.max(0, billed - covered),
      payerUserIds: reservation.client?.userId ? [reservation.client.userId] : [],
    };
  }

  private async resolveOccupancy(manager: EntityManager, id: string): Promise<Obligation> {
    const occupancy = await manager.findOne(Occupancy, {
      where: { id },
      relations: ['space', 'space.parkingLot', 'reservation', 'reservation.client'],
    });
    if (!occupancy) throw new NotFoundException('Estadía no encontrada');

    // El importe existe recién cuando el sistema registró el egreso
    if (!occupancy.isCompleted || occupancy.totalAmount === null || occupancy.totalAmount === undefined) {
      throw new ConflictException({
        code: PaymentErrorCode.NOT_PAYABLE,
        message: 'El vehículo todavía no egresó: el importe final aún no está calculado',
      });
    }
    const billed = decimalToCents(occupancy.totalAmount) ?? 0;

    // D3: si la reserva asociada ya fue pagada, se cobra solo la diferencia
    const covered = await this.reservationCoverage(manager, occupancy.reservationId, billed);

    const payers = new Set<string>();
    if (occupancy.reservation?.client?.userId) payers.add(occupancy.reservation.client.userId);
    // Clientes vinculados por patente (feature de seguimiento); misma regla: solo 'linked'
    const links: { user_id: string }[] = await manager.query(
      `SELECT user_id FROM occupancy_client_links WHERE occupancy_id = $1 AND status = 'linked'`,
      [occupancy.id],
    );
    links.forEach((l) => payers.add(l.user_id));

    const lotName = occupancy.space?.parkingLot?.name ?? 'Estacionamiento';
    return {
      type: ObligationType.OCCUPANCY,
      id: occupancy.id,
      key: obligationKey(ObligationType.OCCUPANCY, occupancy.id),
      parkingLotId: occupancy.space.parkingLotId,
      parkingLotName: lotName,
      reservationId: occupancy.reservationId ?? null,
      occupancyId: occupancy.id,
      vehiclePlate: (occupancy.vehiclePlate || occupancy.reservation?.vehiclePlate || '').toUpperCase() || null,
      concept: covered > 0 ? `Estadía (saldo restante de la reserva) · ${lotName}` : `Estadía · ${lotName}`,
      billedAmountCents: billed,
      coveredAmountCents: covered,
      amountCents: Math.max(0, billed - covered),
      payerUserIds: [...payers],
    };
  }
}
