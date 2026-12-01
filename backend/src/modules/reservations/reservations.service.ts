import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, Between, LessThan, MoreThan, Not, In, IsNull, EntityManager } from 'typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DAILY_BILLING, Reservation, ReservationStatus } from './entities/reservation.entity';
import { CreateReservationDto } from './dto/create-reservation.dto';
import { UpdateReservationDto } from './dto/update-reservation.dto';
import { FilterReservationsDto } from './dto/filter-reservations.dto';
import { CreateReservationResultDto, ReservationResponseDto } from './dto/reservation-response.dto';
import { Space, SpaceStatus } from '../spaces/entities/space.entity';
import { ClientProfile } from '../client-profiles/entities/client-profile.entity';
import { ClientVehicle } from '../client-vehicles/entities/client-vehicle.entity';
import { normalizePlate, sqlNormalizedPlate } from '../client-vehicles/plate.util';
import { RatesService } from '../rates/rates.service';
import { UserRole } from '../users/entities/user.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { WebsocketGateway } from '../websocket/websocket.gateway';
import { ParkingLot } from '../parking-lots/entities/parking-lot.entity';
import { VehicleType } from '../common/enums/vehicle-type.enum';
import { BUSINESS_TIME_ZONE } from '../parking-profiles/parking-profiles.constants';
import { PaymentsService } from '../payments/payments.service';
import { ObligationType, PaymentErrorCode, PaymentStatus } from '../payments/payments.constants';
import { centsToPesosNumber as centsToDecimal } from '../payments/money.util';
import {
  DEFAULT_MAX_ADVANCE_DAYS,
  DEPOSIT_PAYMENT_MINUTES,
  DailySettings,
  HOUR_MS,
  SpaceBusy,
  approxInstant,
  bookableRange,
  dailyEntryDays,
  dailyExitDays,
  freeSpaces,
  localDateKey,
  localHourLabel,
  parseDateKey,
  quoteDaily,
  reservationInterval,
  validateApproxHour,
  validateDailyRange,
} from './reservation-schedule';

const toLocalLabel = (ms: number) =>
  `${localDateKey(ms, BUSINESS_TIME_ZONE)} ${localHourLabel(ms, BUSINESS_TIME_ZONE)}`;

/** Fecha local (AAAA-MM-DD) en la que empieza la jornada que contiene `ms` */
const localDay = (ms: number) => localDateKey(ms, BUSINESS_TIME_ZONE);

export const VEHICLE_RESERVATION_OVERLAP = 'VEHICLE_RESERVATION_OVERLAP';

@Injectable()
export class ReservationsService {
  private readonly logger = new Logger(ReservationsService.name);

  constructor(
    @InjectRepository(Reservation)
    private reservationRepository: Repository<Reservation>,
    @InjectRepository(Space)
    private spaceRepository: Repository<Space>,
    @InjectRepository(ClientProfile)
    private clientRepository: Repository<ClientProfile>,
    @InjectRepository(ParkingLot)
    private parkingLotRepository: Repository<ParkingLot>,
    private ratesService: RatesService,
    private notificationsService: NotificationsService,
    private dataSource: DataSource,
    private websocketGateway: WebsocketGateway,
    private paymentsService: PaymentsService,
  ) { }

  // ============================
  // DISPONIBILIDAD (reservas por jornada)
  // ============================

  /** Estados que retienen un espacio en un período */
  static readonly HOLDING_STATUSES = [
    ReservationStatus.PENDING_PAYMENT,
    ReservationStatus.PENDING_CONFIRMATION,
    ReservationStatus.CONFIRMED,
  ];

  private dailySettings(parkingLot: ParkingLot): DailySettings {
    return {
      openTime: parkingLot.openTime,
      closeTime: parkingLot.closeTime,
      timeZone: BUSINESS_TIME_ZONE,
      maxAdvanceDays: parkingLot.settings?.maxAdvanceDays || DEFAULT_MAX_ADVANCE_DAYS,
    };
  }

  /** Seña fija configurada por el dueño (null = no configurada: no se aceptan reservas) */
  private depositFor(parkingLot: ParkingLot): number | null {
    const v = Number(parkingLot.settings?.reservationDepositAmount);
    return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
  }

  private imminentMsFor(parkingLot: ParkingLot): number {
    return (parkingLot.settings?.blockSpaceHoursBefore ?? 2) * HOUR_MS;
  }

  private async loadReservableParkingLot(parkingLotId: string, withOwner = false): Promise<ParkingLot> {
    const parkingLot = await this.parkingLotRepository.findOne({
      where: { id: parkingLotId },
      relations: withOwner ? ['owner', 'owner.user'] : [],
    });
    if (!parkingLot || parkingLot.isActive === false) throw new NotFoundException('Estacionamiento no encontrado');
    if (!parkingLot.settings?.allowOnlineReservations)
      throw new BadRequestException('Este estacionamiento no permite reservas online');
    return parkingLot;
  }

  /** Espacios compatibles + reservas activas que los ocupan dentro de [from, to] */
  private async loadSpaceBusy(
    parkingLotId: string,
    vehicleType: VehicleType,
    from: Date,
    to: Date,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<{ spaces: Space[]; busy: SpaceBusy[] }> {
    const candidates = await manager.find(Space, {
      where: { parkingLotId, allowsReservations: true, isActive: true },
    });
    const spaces = candidates
      .filter(sp => sp.status !== SpaceStatus.MAINTENANCE)
      .filter(sp => (sp.allowedVehicleTypes ?? []).includes(vehicleType))
      .sort((a, b) => {
        const numA = parseInt(a.spaceNumber.match(/\d+/)?.[0] || '0');
        const numB = parseInt(b.spaceNumber.match(/\d+/)?.[0] || '0');
        return numA - numB;
      });
    if (spaces.length === 0) return { spaces, busy: [] };

    const reservations = await manager.find(Reservation, {
      where: {
        spaceId: In(spaces.map(sp => sp.id)),
        status: In(ReservationsService.HOLDING_STATUSES),
        startTime: LessThan(to),
        endTime: MoreThan(from),
      },
    });
    const bySpace = new Map<string, Array<{ start: number; end: number }>>();
    for (const r of reservations) {
      if (!bySpace.has(r.spaceId)) bySpace.set(r.spaceId, []);
      bySpace.get(r.spaceId)!.push({ start: new Date(r.startTime).getTime(), end: new Date(r.endTime).getTime() });
    }
    const busy: SpaceBusy[] = spaces.map(sp => ({
      spaceId: sp.id,
      spaceNumber: sp.spaceNumber,
      currentlyOccupied: sp.status === SpaceStatus.OCCUPIED,
      busy: bySpace.get(sp.id) ?? [],
    }));
    return { spaces, busy };
  }

  /** Datos comunes de precio y seña que ve el cliente antes de elegir fechas */
  private async pricingFor(parkingLot: ParkingLot, vehicleType: VehicleType) {
    const daily = await this.ratesService.findDailyPrice(parkingLot.id, vehicleType);
    const depositAmount = this.depositFor(parkingLot);
    let unavailableReason: string | null = null;
    if (!daily) unavailableReason = 'Este estacionamiento no tiene precio por jornada para este tipo de vehículo';
    else if (!depositAmount) unavailableReason = 'Este estacionamiento todavía no configuró la seña para reservas';
    return { daily, depositAmount, unavailableReason };
  }

  /**
   * GET /reservations/availability/:parkingLotId?vehicleType=car
   * Fechas de ingreso habilitadas: futuras (hoy solo si la jornada no empezó),
   * dentro de la anticipación máxima y con al menos un espacio libre la jornada completa.
   */
  async getAvailability(parkingLotId: string, vehicleType: VehicleType, nowMs = Date.now()) {
    const parkingLot = await this.loadReservableParkingLot(parkingLotId);
    const settings = this.dailySettings(parkingLot);
    const { daily, depositAmount, unavailableReason } = await this.pricingFor(parkingLot, vehicleType);
    const { first, last } = bookableRange(nowMs, settings);
    const horizonEnd = reservationInterval(last, last, settings).end;

    let days: Array<{ date: string; freeSpaces: number }> = [];
    if (!unavailableReason) {
      const { busy } = await this.loadSpaceBusy(parkingLotId, vehicleType, new Date(nowMs), new Date(horizonEnd));
      days = busy.length > 0 ? dailyEntryDays(nowMs, settings, busy, this.imminentMsFor(parkingLot)) : [];
    }

    return {
      parkingLotId,
      parkingLotName: parkingLot.name,
      address: parkingLot.address,
      openTime: settings.openTime?.slice(0, 5),
      closeTime: settings.closeTime?.slice(0, 5),
      timeZone: settings.timeZone,
      vehicleType,
      pricePerDay: daily ? daily.pricePerDay : null,
      depositAmount,
      reservable: !unavailableReason,
      unavailableReason,
      maxAdvanceDays: settings.maxAdvanceDays,
      firstDate: first,
      lastDate: last,
      days,
    };
  }

  /**
   * GET /reservations/availability/:parkingLotId/exits?vehicleType=car&startDate=AAAA-MM-DD
   * Fechas de egreso posibles para el ingreso elegido, con el importe total.
   */
  async getExitOptions(parkingLotId: string, vehicleType: VehicleType, startDate: string, nowMs = Date.now()) {
    const parkingLot = await this.loadReservableParkingLot(parkingLotId);
    const settings = this.dailySettings(parkingLot);
    const entryError = validateDailyRange(nowMs, startDate, startDate, settings);
    if (entryError) throw new BadRequestException(entryError);
    const { daily, depositAmount, unavailableReason } = await this.pricingFor(parkingLot, vehicleType);
    if (unavailableReason) throw new BadRequestException(unavailableReason);

    const { last } = bookableRange(nowMs, settings);
    const { start } = reservationInterval(startDate, startDate, settings);
    const { end } = reservationInterval(startDate, last, settings);
    const { busy } = await this.loadSpaceBusy(parkingLotId, vehicleType, new Date(start), new Date(end));

    const days = dailyExitDays(nowMs, startDate, settings, busy, this.imminentMsFor(parkingLot)).map(d => ({
      ...d,
      ...quoteDaily(d.days, daily!.pricePerDay, depositAmount!),
    }));

    return {
      startDate,
      openTime: settings.openTime?.slice(0, 5),
      closeTime: settings.closeTime?.slice(0, 5),
      pricePerDay: daily!.pricePerDay,
      depositAmount,
      days,
    };
  }

  // ============================
  // CREATE (reserva por jornadas + seña)
  // ============================

  /**
   * Crea la reserva para un vehículo del perfil del cliente y cobra la seña con la billetera.
   * - El tipo y la patente salen del vehículo registrado: nunca del cliente.
   * - El espacio se elige dentro de una transacción con bloqueo por estacionamiento y por
   *   vehículo, así dos solicitudes simultáneas no pueden tomar el mismo lugar.
   * - Si la billetera no tiene saldo, la reserva queda "pendiente de pago" durante
   *   DEPOSIT_PAYMENT_MINUTES y el cliente puede reintentar el pago.
   */
  async create(createDto: CreateReservationDto, userId: string): Promise<CreateReservationResultDto> {
    const client = await this.clientRepository.findOne({ where: { userId } });
    if (!client) throw new NotFoundException('Perfil de cliente no encontrado');

    // Propiedad del vehículo: 404 para no revelar vehículos de otros clientes
    const vehicle = await this.dataSource.manager.findOne(ClientVehicle, {
      where: { id: createDto.clientVehicleId, clientProfileId: client.id },
    });
    if (!vehicle) throw new NotFoundException('Vehículo no encontrado en tu perfil');

    const parkingLot = await this.loadReservableParkingLot(createDto.parkingLotId, true);
    const settings = this.dailySettings(parkingLot);
    const nowMs = Date.now();

    const rangeError = validateDailyRange(nowMs, createDto.startDate, createDto.endDate, settings);
    if (rangeError) throw new BadRequestException(rangeError);
    if (createDto.arrivalHour) {
      const e = validateApproxHour('arrival', createDto.startDate, createDto.arrivalHour, settings);
      if (e) throw new BadRequestException(e);
    }
    if (createDto.departureHour) {
      const e = validateApproxHour('departure', createDto.endDate, createDto.departureHour, settings);
      if (e) throw new BadRequestException(e);
    }
    if (createDto.arrivalHour && createDto.departureHour && createDto.startDate === createDto.endDate) {
      const a = approxInstant(createDto.startDate, createDto.arrivalHour, settings)!;
      const d = approxInstant(createDto.endDate, createDto.departureHour, settings)!;
      if (d <= a) throw new BadRequestException('El horario aproximado de salida debe ser posterior al de llegada');
    }

    const { daily, depositAmount, unavailableReason } = await this.pricingFor(parkingLot, vehicle.vehicleType);
    if (unavailableReason) throw new BadRequestException(unavailableReason);

    const { start, end, days } = reservationInterval(createDto.startDate, createDto.endDate, settings);
    const price = quoteDaily(days, daily!.pricePerDay, depositAmount!);
    const startTime = new Date(start);
    const endTime = new Date(end);

    const reservationId = await this.dataSource.transaction(async manager => {
      // Orden fijo de bloqueos: vehículo y luego estacionamiento
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`reservation-vehicle:${normalizePlate(vehicle.plate)}`]);
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`reservation-lot:${parkingLot.id}`]);

      // Un mismo vehículo no puede tener dos reservas superpuestas (en ningún estacionamiento)
      const overlap: { id: string }[] = await manager.query(
        `SELECT r.id FROM reservations r
          WHERE r.status = ANY($1::reservations_status_enum[])
            AND r.start_time < $2 AND r.end_time > $3
            AND (r.client_vehicle_id = $4 OR ${sqlNormalizedPlate('r.vehicle_plate')} = $5)
          LIMIT 1`,
        [ReservationsService.HOLDING_STATUSES, endTime, startTime, vehicle.id, normalizePlate(vehicle.plate)],
      );
      if (overlap.length) {
        throw new ConflictException({
          code: VEHICLE_RESERVATION_OVERLAP,
          message: 'Este vehículo ya tiene una reserva para esas fechas',
        });
      }

      const { spaces, busy } = await this.loadSpaceBusy(parkingLot.id, vehicle.vehicleType, startTime, endTime, manager);
      if (spaces.length === 0)
        throw new BadRequestException('No hay espacios reservables para este tipo de vehículo');
      const free = freeSpaces(busy, start, end, nowMs, this.imminentMsFor(parkingLot));
      if (free.length === 0) throw new ConflictException('No hay espacios disponibles para las fechas seleccionadas');

      const expiresAt = new Date(nowMs + DEPOSIT_PAYMENT_MINUTES * 60_000);
      if (expiresAt > startTime) expiresAt.setTime(start);
      const blockSpaceAt = new Date(start - (parkingLot.settings.blockSpaceHoursBefore ?? 2) * HOUR_MS);

      const reservation = manager.create(Reservation, {
        clientId: client.id,
        spaceId: free[0].spaceId,
        clientVehicleId: vehicle.id,
        vehicleType: vehicle.vehicleType,
        vehiclePlate: vehicle.plate,
        startTime,
        endTime,
        status: ReservationStatus.PENDING_PAYMENT,
        billingMode: DAILY_BILLING,
        days: price.days,
        dailyRate: price.dailyRate,
        depositAmount: price.depositAmount,
        totalAmount: price.totalAmount,
        baseAmount: price.totalAmount,
        isScheduled: false,
        appliedRateId: daily!.rate.id,
        arrivalHour: createDto.arrivalHour ?? null,
        departureHour: createDto.departureHour ?? null,
        expiresAt,
        blockSpaceAt,
        noShow: false,
      });
      const saved = await manager.save(reservation);
      return saved.id;
    });

    const deposit = await this.chargeDeposit(reservationId, userId);
    return { reservation: await this.findOneForRequester(reservationId, userId, UserRole.CLIENT), deposit };
  }

  /**
   * POST /reservations/:id/deposit — reintenta el pago de la seña con la billetera
   * (reservas que quedaron "pendientes de pago" por falta de saldo).
   */
  async payDeposit(reservationId: string, userId: string): Promise<CreateReservationResultDto> {
    const reservation = await this.reservationRepository.findOne({ where: { id: reservationId }, relations: ['client'] });
    if (!reservation || reservation.client?.userId !== userId) throw new NotFoundException(`Reserva con ID ${reservationId} no encontrada`);
    if (reservation.billingMode !== DAILY_BILLING || reservation.status !== ReservationStatus.PENDING_PAYMENT)
      throw new ConflictException({ code: PaymentErrorCode.NOT_PAYABLE, message: 'La reserva no tiene una seña pendiente de pago' });
    const deposit = await this.chargeDeposit(reservationId, userId);
    if (deposit.status !== 'paid') {
      throw new UnprocessableEntityException({
        code: deposit.code ?? PaymentErrorCode.NOT_PAYABLE,
        message: deposit.message,
        balanceCents: deposit.balanceCents,
        amountCents: deposit.amountCents,
      });
    }
    return { reservation: await this.findOneForRequester(reservationId, userId, UserRole.CLIENT), deposit };
  }

  /** Cobra la seña con la billetera. No lanza por saldo insuficiente: lo informa */
  private async chargeDeposit(reservationId: string, userId: string): Promise<CreateReservationResultDto['deposit']> {
    try {
      const { payment, walletBalanceCents } = await this.paymentsService.payWithWallet(
        userId,
        ObligationType.RESERVATION,
        reservationId,
        `deposit:${reservationId}`,
      );
      await this.notifyNewRequest(reservationId);
      return {
        status: 'paid',
        amountCents: payment.amountCents,
        balanceCents: walletBalanceCents,
        message: 'Seña abonada con tu billetera. La reserva espera la confirmación del estacionamiento.',
      };
    } catch (err: any) {
      const body = typeof err?.getResponse === 'function' ? err.getResponse() : null;
      const code = body?.code as string | undefined;
      if (code === PaymentErrorCode.INSUFFICIENT_FUNDS) {
        return {
          status: 'pending',
          code,
          amountCents: body.amountCents,
          balanceCents: body.balanceCents,
          message: `Saldo insuficiente en la billetera. Cargá saldo y pagá la seña antes de ${DEPOSIT_PAYMENT_MINUTES} minutos para mantener la reserva.`,
        };
      }
      this.logger.warn(`No se pudo cobrar la seña de ${reservationId}: ${err?.message ?? err}`);
      return {
        status: 'failed',
        code: code ?? 'DEPOSIT_FAILED',
        message: body?.message ?? 'No se pudo cobrar la seña. La reserva no quedó confirmada.',
      };
    }
  }

  /** Mail y evento en tiempo real al dueño: recién cuando la seña está paga */
  private async notifyNewRequest(reservationId: string): Promise<void> {
    const r = await this.reservationRepository.findOne({
      where: { id: reservationId },
      relations: ['client', 'space', 'space.parkingLot', 'space.parkingLot.owner', 'space.parkingLot.owner.user'],
    });
    if (!r) return;
    try {
      const email = r.space?.parkingLot?.owner?.user?.email;
      if (email) {
        await this.notificationsService.sendNewReservationNotification(email, {
          reservationId: r.id,
          spaceNumber: r.space.spaceNumber,
          startTime: r.startTime,
          endTime: r.endTime,
          vehiclePlate: r.vehiclePlate,
        });
      }
    } catch (error) {
      this.logger.error(`No se pudo enviar el mail de nueva reserva ${r.id}: ${error}`);
    }
    this.websocketGateway.emitNewReservation(r.space.parkingLotId, {
      id: r.id,
      spaceNumber: r.space.spaceNumber,
      startTime: r.startTime,
      endTime: r.endTime,
      vehiclePlate: r.vehiclePlate,
      clientName: r.client?.name,
    });
  }

  // ============================
  // CONFIRMAR RESERVA (con reasignación)
  // ============================
  async confirmReservation(id: string, userId: string, userRole: UserRole): Promise<ReservationResponseDto> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const reservation = await queryRunner.manager.findOne(Reservation, {
        where: { id },
        relations: ['client', 'client.user', 'space', 'space.parkingLot', 'space.parkingLot.owner'],
      });
      if (!reservation) throw new NotFoundException(`Reserva con ID ${id} no encontrada`);
      if (![UserRole.PARKING_OWNER, UserRole.PARKING_EMPLOYEE, UserRole.ADMIN].includes(userRole))
        throw new ForbiddenException('No tienes permiso para confirmar reservas');
      if (reservation.status !== ReservationStatus.PENDING_CONFIRMATION)
        throw new BadRequestException(`La reserva no puede ser confirmada (estado actual: ${reservation.status})`);
      if (reservation.startTime < new Date())
        throw new BadRequestException('No se puede confirmar una reserva cuya hora de inicio ya pasó');

      let wasReassigned = false;
      let oldSpaceNumber = reservation.space.spaceNumber;

      if (reservation.space.status === SpaceStatus.OCCUPIED) {
        const alternative = await this.findAlternativeSpaceWithinTransaction(reservation, queryRunner.manager);
        if (alternative) {
          await this.reassignReservationWithinTransaction(reservation, alternative, queryRunner.manager);
          wasReassigned = true;
          oldSpaceNumber = reservation.space.spaceNumber;
          // Recargar la reserva actualizada
          const reloaded = await queryRunner.manager.findOne(Reservation, {
            where: { id: reservation.id },
            relations: ['space'],
          });
          if (reloaded) reservation.space = reloaded.space;
        } else {
          await this.handleBlockingConflict(reservation, reservation.space);
          await queryRunner.commitTransaction();
          return this.mapToResponseDto(reservation);
        }
      }

      reservation.status = ReservationStatus.CONFIRMED;
      reservation.updatedAt = new Date();
      await queryRunner.manager.save(reservation);

      const now = new Date();
      if (reservation.blockSpaceAt && reservation.blockSpaceAt <= now && reservation.space.status === SpaceStatus.AVAILABLE) {
        reservation.space.status = SpaceStatus.RESERVED;
        reservation.space.isReserved = true;
        reservation.space.reservedUntil = reservation.startTime;
        await queryRunner.manager.save(reservation.space);
        this.websocketGateway.emitSpaceUpdate(reservation.space.parkingLotId, reservation.space.id, SpaceStatus.RESERVED);
        this.websocketGateway.emitParkingAvailability(reservation.space.parkingLotId);

      }

      await queryRunner.commitTransaction();



      const finalReservation = await this.reservationRepository.findOne({
        where: { id: reservation.id },
        relations: ['client', 'client.user', 'space', 'space.parkingLot'],
      });
      if (!finalReservation) throw new NotFoundException(`Reserva ${id} no encontrada después de confirmar`);

      // Notificaciones
      const clientEmail = finalReservation.client?.user?.email;
      const clientId = finalReservation.client?.user?.id;
      if (clientEmail) {
        if (wasReassigned) {
          await this.notificationsService.sendSpaceChangedNotification(clientEmail, {
            reservationId: finalReservation.id,
            oldSpaceNumber,
            newSpaceNumber: finalReservation.space.spaceNumber,
            startTime: finalReservation.startTime,
            endTime: finalReservation.endTime,
          });
        } else {
          await this.notificationsService.sendReservationConfirmedNotification(clientEmail, {
            reservationId: finalReservation.id,
            spaceNumber: finalReservation.space.spaceNumber,
            startTime: finalReservation.startTime,
            endTime: finalReservation.endTime,
          });
        }
      }
      if (clientId) {
        this.websocketGateway.emitReservationConfirmed(clientId, {
          id: finalReservation.id,
          spaceNumber: finalReservation.space.spaceNumber,
          startTime: finalReservation.startTime,
          endTime: finalReservation.endTime,
        });
      }
      if (wasReassigned && finalReservation.space?.parkingLot?.owner?.user?.email) {
        await this.notificationsService.sendSpaceChangedNotification(
          finalReservation.space.parkingLot.owner.user.email,
          { reservationId: finalReservation.id, oldSpaceNumber, newSpaceNumber: finalReservation.space.spaceNumber },
        );
      }
      // Emitir evento de actualización de reserva
      if (clientId) {
        this.websocketGateway.emitReservationUpdate(clientId, {
          id: finalReservation.id,
          status: finalReservation.status,
          spaceNumber: finalReservation.space?.spaceNumber,
        });
      }

      return this.mapToResponseDto(finalReservation);
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`[CONFIRM] Error confirmando reserva ${id}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  // ============================
  // REASIGNACIÓN (ATÓMICA CON UPDATE)
  // ============================
  private async reassignReservationWithinTransaction(
    reservation: Reservation,
    newSpace: Space,
    manager: EntityManager,
  ): Promise<void> {
    const oldSpace = reservation.space;

    const parkingLot = await manager.findOne(ParkingLot, { where: { id: newSpace.parkingLotId } });
    const blockHours = parkingLot?.settings?.blockSpaceHoursBefore ?? 2;
    const newBlockAt = new Date(reservation.startTime);
    newBlockAt.setHours(newBlockAt.getHours() - blockHours);

    const updateResult = await manager.update(Reservation, reservation.id, {
      spaceId: newSpace.id,
      blockSpaceAt: newBlockAt,
    });

    // Actualizar objeto en memoria
    reservation.spaceId = newSpace.id;
    reservation.blockSpaceAt = newBlockAt;

    newSpace.status = SpaceStatus.RESERVED;
    newSpace.isReserved = true;
    newSpace.reservedUntil = reservation.startTime;
    await manager.save(newSpace);

    if (oldSpace.status === SpaceStatus.RESERVED) {
      oldSpace.status = SpaceStatus.AVAILABLE;
      oldSpace.isReserved = false;
      oldSpace.reservedUntil = null;
      await manager.save(oldSpace);
    }
    this.websocketGateway.emitSpaceUpdate(oldSpace.parkingLotId, oldSpace.id, SpaceStatus.AVAILABLE);
    this.websocketGateway.emitSpaceUpdate(newSpace.parkingLotId, newSpace.id, SpaceStatus.RESERVED);

  }

  // ============================
  // CANCELACIONES, CRON, MÉTODOS AUXILIARES
  // ============================
  async cancelByClient(id: string, userId: string): Promise<ReservationResponseDto> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const reservation = await queryRunner.manager.findOne(Reservation, {
        where: { id },
        relations: ['client', 'client.user', 'space', 'space.parkingLot', 'space.parkingLot.owner'],
      });
      if (!reservation) throw new NotFoundException(`Reserva con ID ${id} no encontrada`);
      const client = await queryRunner.manager.findOne(ClientProfile, { where: { userId } });
      if (!client || reservation.clientId !== client.id)
        throw new ForbiddenException('No puedes cancelar una reserva que no te pertenece');

      if (reservation.status === ReservationStatus.COMPLETED)
        throw new BadRequestException('No se puede cancelar una reserva ya completada');
      if ([ReservationStatus.CANCELLED_BY_CLIENT, ReservationStatus.CANCELLED_BY_PARKING].includes(reservation.status))
        throw new BadRequestException('La reserva ya fue cancelada');
      if (reservation.status === ReservationStatus.EXPIRED)
        throw new BadRequestException('La reserva ya venció');

      // La seña no se devuelve cuando cancela el cliente (regla vigente de cancelaciones)
      reservation.status = ReservationStatus.CANCELLED_BY_CLIENT;
      reservation.cancelledAt = new Date();
      reservation.cancellationReason = 'Cancelado por el cliente';
      await queryRunner.manager.save(reservation);

      const space = reservation.space;
      if (space && space.status === SpaceStatus.RESERVED) {
        space.status = SpaceStatus.AVAILABLE;
        space.isReserved = false;
        space.reservedUntil = null;
        await queryRunner.manager.save(space);
      }

      await queryRunner.commitTransaction();

      if (space?.parkingLotId) {
        this.websocketGateway.emitReservationCancelled(
          reservation.space?.parkingLot?.owner?.userId,
          { id: reservation.id, spaceNumber: space.spaceNumber, cancelledBy: 'client', reason: 'Cancelado por el cliente' },
        );
        this.websocketGateway.emitSpaceUpdate(space.parkingLotId, reservation.spaceId, SpaceStatus.AVAILABLE);
      }

      // Emitir evento de actualización de reserva
      if (reservation.client?.user?.id) {
        this.websocketGateway.emitReservationUpdate(reservation.client.user.id, {
          id: reservation.id,
          status: reservation.status,
        });
      }

      return this.mapToResponseDto(reservation);
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async cancelByParking(id: string, userId: string, userRole: UserRole, reason?: string): Promise<ReservationResponseDto> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const reservation = await queryRunner.manager.findOne(Reservation, {
        where: { id },
        relations: ['client', 'client.user', 'space', 'space.parkingLot', 'space.parkingLot.owner'],
      });
      if (!reservation) throw new NotFoundException(`Reserva con ID ${id} no encontrada`);
      if (![UserRole.PARKING_OWNER, UserRole.PARKING_EMPLOYEE, UserRole.ADMIN].includes(userRole))
        throw new ForbiddenException('No tienes permiso para cancelar reservas');
      if (reservation.status === ReservationStatus.COMPLETED)
        throw new BadRequestException('No se puede cancelar una reserva ya completada');
      if (!ReservationsService.HOLDING_STATUSES.includes(reservation.status))
        throw new BadRequestException(`La reserva no se puede cancelar (estado actual: ${reservation.status})`);

      reservation.status = ReservationStatus.CANCELLED_BY_PARKING;
      reservation.cancelledAt = new Date();
      reservation.cancellationReason = reason || 'Cancelado por el estacionamiento';
      await queryRunner.manager.save(reservation);

      // Rechazo del estacionamiento: la seña vuelve a la billetera del cliente (una sola vez)
      if (reservation.billingMode === DAILY_BILLING) {
        await this.paymentsService.refundReservationDeposit(queryRunner.manager, reservation.id, 'reservation_cancelled_by_parking');
      }

      const space = reservation.space;
      if (space && space.status === SpaceStatus.RESERVED) {
        space.status = SpaceStatus.AVAILABLE;
        space.isReserved = false;
        space.reservedUntil = null;
        await queryRunner.manager.save(space);
      }

      await queryRunner.commitTransaction();

      if (reservation.client?.user?.email) {
        await this.notificationsService.sendReservationCancelledNotification(
          reservation.client.user.email,
          { reservationId: reservation.id, spaceNumber: space?.spaceNumber || 'N/A', reason: reservation.cancellationReason },
        );
      }
      if (reservation.client?.user?.id) {
        this.websocketGateway.emitReservationCancelled(
          reservation.client.user.id,
          { id: reservation.id, spaceNumber: space?.spaceNumber || 'N/A', cancelledBy: 'parking', reason: reservation.cancellationReason },
        );
      }
      if (space?.parkingLotId) {
        this.websocketGateway.emitSpaceUpdate(space.parkingLotId, reservation.spaceId, SpaceStatus.AVAILABLE);
      }

      return this.mapToResponseDto(reservation);
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async findAll(filters?: FilterReservationsDto): Promise<ReservationResponseDto[]> {
    const where: any = {};
    if (filters?.clientId) where.clientId = filters.clientId;
    if (filters?.spaceId) where.spaceId = filters.spaceId;
    if (filters?.status) where.status = filters.status;
    if (filters?.vehicleType) where.vehicleType = filters.vehicleType;
    if (filters?.startDate && filters?.endDate) {
      where.startTime = Between(new Date(filters.startDate), new Date(filters.endDate));
    }
    const reservations = await this.reservationRepository.find({
      where,
      relations: ['client', 'space', 'space.parkingLot', 'clientVehicle'],
      order: { createdAt: 'DESC' },
    });
    return this.toDtos(reservations);
  }

  async findOne(id: string): Promise<ReservationResponseDto> {
    const reservation = await this.reservationRepository.findOne({
      where: { id },
      relations: ['client', 'space', 'space.parkingLot', 'appliedRate', 'clientVehicle'],
    });
    if (!reservation) throw new NotFoundException(`Reserva con ID ${id} no encontrada`);
    return (await this.toDtos([reservation]))[0];
  }

  /**
   * GET /reservations/:id con control de pertenencia:
   * cliente -> solo sus reservas; dueño -> solo reservas de sus estacionamientos;
   * admin -> sin cambios. Responde 404 en lugar de 403 para no revelar ids ajenos.
   */
  async findOneForRequester(id: string, userId: string, userRole: UserRole): Promise<ReservationResponseDto> {
    const reservation = await this.reservationRepository.findOne({
      where: { id },
      relations: ['client', 'space', 'space.parkingLot', 'space.parkingLot.owner', 'appliedRate', 'clientVehicle'],
    });
    if (!reservation) throw new NotFoundException(`Reserva con ID ${id} no encontrada`);
    const allowed =
      userRole === UserRole.ADMIN ||
      (userRole === UserRole.CLIENT && reservation.client?.userId === userId) ||
      (userRole === UserRole.PARKING_OWNER && reservation.space?.parkingLot?.owner?.userId === userId);
    if (!allowed) throw new NotFoundException(`Reserva con ID ${id} no encontrada`);
    return (await this.toDtos([reservation]))[0];
  }

  async findMyReservations(userId: string): Promise<ReservationResponseDto[]> {
    const client = await this.clientRepository.findOne({ where: { userId } });
    if (!client) throw new NotFoundException('Perfil de cliente no encontrado');
    const reservations = await this.reservationRepository.find({
      where: { clientId: client.id },
      relations: ['client', 'space', 'space.parkingLot', 'clientVehicle'],
      order: { createdAt: 'DESC' },
    });
    return this.toDtos(reservations);
  }

  async findByParkingLot(parkingLotId: string, userId: string, userRole: UserRole): Promise<ReservationResponseDto[]> {
    if (![UserRole.PARKING_OWNER, UserRole.PARKING_EMPLOYEE, UserRole.ADMIN].includes(userRole))
      throw new ForbiddenException('No tienes permiso para ver estas reservas');
    const reservations = await this.reservationRepository.find({
      where: { space: { parkingLotId } },
      relations: ['client', 'space', 'space.parkingLot', 'client.user', 'clientVehicle'],
      order: { startTime: 'ASC' },
    });
    return this.toDtos(reservations);
  }

  async update(id: string, updateDto: UpdateReservationDto, userId: string, userRole: UserRole): Promise<ReservationResponseDto> {
    if (userRole !== UserRole.ADMIN) throw new ForbiddenException('No tienes permiso para modificar reservas');
    const reservation = await this.reservationRepository.findOne({ where: { id }, relations: ['space'] });
    if (!reservation) throw new NotFoundException(`Reserva con ID ${id} no encontrada`);
    Object.assign(reservation, updateDto);
    await this.reservationRepository.save(reservation);
    return this.mapToResponseDto(reservation);
  }

  async remove(id: string, userId: string, userRole: UserRole): Promise<void> {
    if (userRole !== UserRole.ADMIN) throw new ForbiddenException('No tienes permiso para eliminar reservas');
    const result = await this.reservationRepository.delete(id);
    if (result.affected === 0) throw new NotFoundException(`Reserva con ID ${id} no encontrada`);
  }

  async changeSpace(reservationId: string, newSpaceId: string, userId: string, userRole: UserRole): Promise<ReservationResponseDto> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const reservation = await queryRunner.manager.findOne(Reservation, {
        where: { id: reservationId },
        relations: ['space', 'space.parkingLot'],
      });
      if (!reservation) throw new NotFoundException('Reserva no encontrada');
      if (![UserRole.ADMIN, UserRole.PARKING_OWNER, UserRole.PARKING_EMPLOYEE].includes(userRole))
        throw new ForbiddenException('No tienes permiso para cambiar el espacio de una reserva');

      const newSpace = await queryRunner.manager.findOne(Space, {
        where: { id: newSpaceId, parkingLotId: reservation.space.parkingLotId },
      });
      if (!newSpace) throw new NotFoundException('Espacio no encontrado en este estacionamiento');
      if (!newSpace.allowedVehicleTypes.includes(reservation.vehicleType))
        throw new BadRequestException(`El espacio no admite vehículos tipo ${reservation.vehicleType}`);
      if (newSpace.status !== SpaceStatus.AVAILABLE)
        throw new ConflictException('El espacio no está disponible');

      const oldSpace = reservation.space;
      reservation.spaceId = newSpace.id;
      await queryRunner.manager.save(reservation);

      newSpace.status = SpaceStatus.RESERVED;
      newSpace.isReserved = true;
      newSpace.reservedUntil = reservation.endTime;
      await queryRunner.manager.save(newSpace);

      if (oldSpace.status === SpaceStatus.RESERVED) {
        oldSpace.status = SpaceStatus.AVAILABLE;
        oldSpace.isReserved = false;
        oldSpace.reservedUntil = null;
        await queryRunner.manager.save(oldSpace);
      }

      await queryRunner.commitTransaction();

      this.websocketGateway.emitSpaceUpdate(oldSpace.parkingLotId, oldSpace.id, SpaceStatus.AVAILABLE);
      this.websocketGateway.emitSpaceUpdate(newSpace.parkingLotId, newSpace.id, SpaceStatus.RESERVED);

      return this.mapToResponseDto(reservation);
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  // ============================
  // CRON JOBS
  // ============================
  @Cron(CronExpression.EVERY_5_MINUTES)
  async expirePendingReservations() {
    const now = new Date();
    const expired = await this.reservationRepository.find({
      where: {
        status: In([ReservationStatus.PENDING_CONFIRMATION, ReservationStatus.PENDING_PAYMENT]),
        expiresAt: LessThan(now),
      },
      select: ['id'],
    });
    for (const { id } of expired) {
      try {
        await this.expirePending(id);
      } catch (error) {
        this.logger.error(`[CRON] No se pudo vencer la reserva pendiente ${id}: ${error}`);
      }
    }
  }

  /**
   * Vence una reserva pendiente. Si el estacionamiento no respondió a tiempo y la
   * seña estaba paga, se devuelve a la billetera (una sola vez), igual que un rechazo.
   */
  async expirePending(id: string): Promise<void> {
    let notify: { email?: string; spaceNumber?: string } | null = null;
    await this.dataSource.transaction(async manager => {
      const r = await manager.findOne(Reservation, { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!r || !r.expiresAt || r.expiresAt >= new Date()) return;
      if (r.status !== ReservationStatus.PENDING_CONFIRMATION && r.status !== ReservationStatus.PENDING_PAYMENT) return;
      const wasAwaitingOwner = r.status === ReservationStatus.PENDING_CONFIRMATION;
      r.status = ReservationStatus.EXPIRED;
      await manager.save(r);
      if (wasAwaitingOwner && r.billingMode === DAILY_BILLING) {
        await this.paymentsService.refundReservationDeposit(manager, r.id, 'reservation_expired_unanswered');
      }
      if (wasAwaitingOwner) {
        const full = await manager.findOne(Reservation, { where: { id }, relations: ['client', 'client.user', 'space'] });
        notify = { email: full?.client?.user?.email, spaceNumber: full?.space?.spaceNumber };
      }
    });
    const n = notify as { email?: string; spaceNumber?: string } | null;
    if (n?.email) {
      await this.notificationsService
        .sendReservationExpiredNotification(n.email, { reservationId: id, spaceNumber: n.spaceNumber || 'N/A' })
        .catch(e => this.logger.error(`[CRON] Mail de vencimiento ${id}: ${e}`));
    }
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async blockSpacesForUpcomingReservations() {
    const now = new Date();
    const reservationsToBlock = await this.reservationRepository.find({
      where: {
        status: ReservationStatus.CONFIRMED,
        blockSpaceAt: LessThan(now),
        startTime: MoreThan(now),
      },
      relations: ['space', 'space.parkingLot', 'client', 'client.user'],
    });

    for (const reservation of reservationsToBlock) {
      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();

      try {
        const reloaded = await queryRunner.manager.findOne(Reservation, {
          where: { id: reservation.id },
          relations: ['space', 'space.parkingLot', 'client', 'client.user'],
        });
        if (!reloaded) continue;

        const space = reloaded.space;
        if (!space) continue;

        if (space.status === SpaceStatus.AVAILABLE) {
          space.status = SpaceStatus.RESERVED;
          space.isReserved = true;
          space.reservedUntil = reloaded.startTime;
          await queryRunner.manager.save(space);
          await queryRunner.commitTransaction();
          this.websocketGateway.emitSpaceUpdate(space.parkingLotId, space.id, SpaceStatus.RESERVED);
        }
        else if (space.status === SpaceStatus.OCCUPIED) {
          const alternative = await this.findAlternativeSpaceWithinTransaction(reloaded, queryRunner.manager);
          if (alternative) {
            await this.reassignReservationWithinTransaction(reloaded, alternative, queryRunner.manager);
            const updatedRes = await queryRunner.manager.findOne(Reservation, {
              where: { id: reloaded.id },
              relations: ['space'],
            });
            await queryRunner.commitTransaction();
            if (updatedRes?.client?.user?.email) {
              await this.notificationsService.sendSpaceChangedNotification(
                updatedRes.client.user.email,
                {
                  reservationId: updatedRes.id,
                  oldSpaceNumber: space.spaceNumber,
                  newSpaceNumber: updatedRes.space.spaceNumber,
                  startTime: updatedRes.startTime,
                  endTime: updatedRes.endTime,
                },
              );
            }
            this.websocketGateway.emitSpaceUpdate(space.parkingLotId, space.id, SpaceStatus.AVAILABLE);
            this.websocketGateway.emitSpaceUpdate(alternative.parkingLotId, alternative.id, SpaceStatus.RESERVED);
          } else {
            await this.handleBlockingConflict(reloaded, space);
            await queryRunner.commitTransaction();
          }
        } else {
          await queryRunner.commitTransaction();
        }
      } catch (error) {
        await queryRunner.rollbackTransaction();
      } finally {
        await queryRunner.release();
      }
    }
  }

  /**
   * Reservas confirmadas sin ingreso:
   * - Por horas (históricas): vencen 10 minutos después del inicio.
   * - Por jornadas: vencen al cierre de la última jornada reservada. Se adeuda el
   *   total de todos los días menos la seña (obligación RES_BALANCE en "Pendientes").
   * Al vencer se libera el espacio si estaba bloqueado. Nunca se registra un ingreso.
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async expireConfirmedReservations() {
    const now = new Date();
    const gracePeriod = 10 * 60 * 1000; // 10 minutos
    const legacy = await this.reservationRepository.find({
      where: {
        status: ReservationStatus.CONFIRMED,
        billingMode: IsNull(),
        startTime: LessThan(new Date(now.getTime() - gracePeriod)),
      },
      select: ['id'],
    });
    const daily = await this.reservationRepository.find({
      where: { status: ReservationStatus.CONFIRMED, billingMode: DAILY_BILLING, endTime: LessThan(now) },
      select: ['id'],
    });
    for (const { id } of [...legacy, ...daily]) {
      try {
        await this.expireConfirmed(id);
      } catch (error) {
        this.logger.error(`[CRON] No se pudo vencer la reserva confirmada ${id}: ${error}`);
      }
    }
  }

  async expireConfirmed(id: string): Promise<void> {
    let done: Reservation | null = null;
    await this.dataSource.transaction(async manager => {
      const locked = await manager.findOne(Reservation, { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!locked || locked.status !== ReservationStatus.CONFIRMED) return;
      const r = (await manager.findOne(Reservation, { where: { id }, relations: ['space', 'client', 'client.user'] }))!;
      const isDaily = r.billingMode === DAILY_BILLING;
      const due = isDaily ? new Date(r.endTime) : new Date(new Date(r.startTime).getTime() + 10 * 60 * 1000);
      if (due >= new Date()) return;
      r.status = ReservationStatus.EXPIRED;
      if (isDaily) r.noShow = true;
      await manager.save(r);
      if (r.space && r.space.status === SpaceStatus.RESERVED) {
        r.space.status = SpaceStatus.AVAILABLE;
        r.space.isReserved = false;
        r.space.reservedUntil = null;
        await manager.save(r.space);
      }
      done = r;
    });
    const r = done as Reservation | null;
    if (!r) return;
    if (r.space) this.websocketGateway.emitSpaceUpdate(r.space.parkingLotId, r.space.id, r.space.status);
    if (r.client?.user?.email) {
      await this.notificationsService
        .sendReservationConfirmedExpiredNotification(r.client.user.email, {
          reservationId: r.id,
          spaceNumber: r.space?.spaceNumber || 'N/A',
        })
        .catch(e => this.logger.error(`[CRON] Mail de vencimiento ${r.id}: ${e}`));
    }
  }

  // ============================
  // MÉTODOS AUXILIARES
  // ============================
  private async findAlternativeSpaceWithinTransaction(
    reservation: Reservation,
    manager: EntityManager,
  ): Promise<Space | null> {
    const availableSpaces = await manager.find(Space, {
      where: {
        parkingLotId: reservation.space.parkingLotId,
        status: SpaceStatus.AVAILABLE,
        allowsReservations: true,
        isActive: true,
      },
    });
    const compatible = availableSpaces.filter(space =>
      space.allowedVehicleTypes.includes(reservation.vehicleType),
    );
    const spaceIds = compatible.map(s => s.id);
    const conflicting = await manager.find(Reservation, {
      where: {
        spaceId: In(spaceIds),
        status: In(ReservationsService.HOLDING_STATUSES),
        id: Not(reservation.id),
        startTime: LessThan(reservation.endTime),
        endTime: MoreThan(reservation.startTime),
      },
    });
    const conflictingIds = new Set(conflicting.map(r => r.spaceId));
    const free = compatible.filter(space => !conflictingIds.has(space.id));
    return free.length > 0 ? free[0] : null;
  }

  private async handleBlockingConflict(reservation: Reservation, blockedSpace: Space): Promise<void> {
    if (reservation.space?.parkingLot?.owner?.user?.email) {
      await this.notificationsService.sendSpaceConflictNotification(
        reservation.space.parkingLot.owner.user.email,
        {
          reservationId: reservation.id,
          spaceNumber: blockedSpace.spaceNumber,
          startTime: reservation.startTime,
          endTime: reservation.endTime,
          occupiedBy: blockedSpace.occupiedByVehiclePlate || 'vehículo desconocido',
        },
      );
    }
    if (reservation.client?.user?.email) {
      await this.notificationsService.sendReservationPendingNotification(
        reservation.client.user.email,
        {
          reservationId: reservation.id,
          spaceNumber: blockedSpace.spaceNumber,
          startTime: reservation.startTime,
        },
      );
    }
  }

  /** Mapea reservas junto con el estado de su seña (una sola consulta a payments) */
  private async toDtos(reservations: Reservation[]): Promise<ReservationResponseDto[]> {
    const dailyIds = reservations.filter(r => r.billingMode === DAILY_BILLING).map(r => r.id);
    const deposits = await this.paymentsService.depositSummaries(dailyIds);
    const balances = new Set<string>();
    const noShowIds = reservations.filter(r => r.noShow).map(r => r.id);
    if (noShowIds.length) {
      const rows: { reservation_id: string }[] = await this.dataSource.query(
        `SELECT reservation_id FROM payments WHERE obligation_type = $1 AND status = $2 AND reservation_id = ANY($3::uuid[])`,
        [ObligationType.RES_BALANCE, PaymentStatus.APPROVED, noShowIds],
      );
      rows.forEach(row => balances.add(row.reservation_id));
    }
    return reservations.map(r => {
      const dto = this.mapToResponseDto(r);
      if (r.billingMode !== DAILY_BILLING) return dto;
      const dep = deposits.get(r.id);
      dto.depositStatus = dep ? (dep.status === PaymentStatus.REFUNDED ? 'refunded' : 'paid') : 'unpaid';
      dto.depositPaidAmount = dep ? centsToDecimal(dep.amountCents) : 0;
      if (r.noShow) {
        const total = Number(r.totalAmount ?? 0);
        const paid = dep && dep.status === PaymentStatus.APPROVED ? centsToDecimal(dep.amountCents) : 0;
        dto.balanceDue = balances.has(r.id) ? 0 : Math.max(0, Math.round((total - paid) * 100) / 100);
      }
      return dto;
    });
  }

  private mapToResponseDto(reservation: Reservation): ReservationResponseDto {
    const iso = (date: Date | undefined | null): string | undefined => (date ? new Date(date).toISOString() : undefined);
    const isDaily = reservation.billingMode === DAILY_BILLING;
    const startMs = new Date(reservation.startTime).getTime();
    const endMs = new Date(reservation.endTime).getTime();
    return {
      id: reservation.id,
      spaceId: reservation.spaceId,
      spaceNumber: reservation.space?.spaceNumber || '',
      parkingLotId: reservation.space?.parkingLot?.id || '',
      parkingLotName: reservation.space?.parkingLot?.name || '',
      vehicleType: reservation.vehicleType,
      vehiclePlate: reservation.vehiclePlate,
      startTime: iso(reservation.startTime)!,
      endTime: iso(reservation.endTime)!,
      status: reservation.status,
      totalAmount: reservation.totalAmount != null ? Number(reservation.totalAmount) : undefined,
      createdAt: iso(reservation.createdAt)!,
      expiresAt: iso(reservation.expiresAt),
      clientName: reservation.client?.name,
      avatarUrl: reservation.client?.user?.avatarUrl || '',
      parkingLotAddress: reservation.space?.parkingLot?.address,
      startLocal: reservation.startTime ? toLocalLabel(startMs) : undefined,
      endLocal: reservation.endTime ? toLocalLabel(endMs) : undefined,
      billingMode: isDaily ? 'daily' : 'hourly',
      clientVehicleId: reservation.clientVehicleId ?? null,
      vehicleName: reservation.clientVehicle?.name ?? null,
      ...(isDaily
        ? {
            startDate: localDay(startMs),
            // el cierre puede caer al día siguiente (jornada nocturna): la fecha de egreso es la de la última jornada
            endDate: localDay(startMs + ((reservation.days ?? 1) - 1) * 24 * HOUR_MS),
            days: reservation.days ?? 1,
            dailyRate: reservation.dailyRate != null ? Number(reservation.dailyRate) : undefined,
            depositAmount: reservation.depositAmount != null ? Number(reservation.depositAmount) : undefined,
            arrivalHour: reservation.arrivalHour ?? null,
            departureHour: reservation.departureHour ?? null,
            noShow: reservation.noShow,
            openTime: reservation.space?.parkingLot?.openTime?.slice(0, 5),
            closeTime: reservation.space?.parkingLot?.closeTime?.slice(0, 5),
          }
        : {}),
    };
  }
}
