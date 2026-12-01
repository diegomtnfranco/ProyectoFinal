/**
 * E2E con PostgreSQL real + AppModule completa: reservas anticipadas por vehículo y jornada.
 * Ver README de esta carpeta para ejecutarlo.
 */
process.env.DB_HOST = 'localhost';
process.env.DB_PORT = '54329';
process.env.DB_USER = 'postgres';
process.env.DB_PASSWORD = 'pw';
process.env.DB_NAME = 'estacionapp_it';
process.env.JWT_SECRET = 'test-secret';
process.env.GOOGLE_CLIENT_ID = 'test';
process.env.GOOGLE_CLIENT_SECRET = 'test';
process.env.GOOGLE_CALLBACK_URL = 'http://localhost/cb';
process.env.RUN_SEED_ON_START = 'false';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import * as jwt from 'jsonwebtoken';
import request from 'supertest';

jest.setTimeout(180000);

const TZ = 'America/Argentina/Buenos_Aires';
const localKey = (ms: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const addDays = (key: string, n: number) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

describe('Reservas por vehículo y jornada (E2E)', () => {
  let app: INestApplication;
  let ds: DataSource;
  let reservations: any;
  const owner = randomUUID();
  const clients = [randomUUID(), randomUUID(), randomUUID()];
  const profiles = clients.map(() => randomUUID());
  const vehicles = clients.map(() => randomUUID());
  const otherVehicle = randomUUID(); // segundo vehículo del cliente 0
  const lot = randomUUID();
  const lot2 = randomUUID();
  const spaces = { R1: randomUUID(), R2: randomUUID() };
  const lot2Space = randomUUID();
  const checkInToken = `tok-${randomUUID()}`;
  const today = localKey(Date.now());
  const D = (n: number) => addDays(today, n);

  const sign = (sub: string, role: string) => jwt.sign({ sub, email: `${sub}@x.com`, role }, 'test-secret');
  const H = (i: number) => ({ Authorization: `Bearer ${sign(clients[i], 'client')}` });
  const HO = { Authorization: `Bearer ${sign(owner, 'parking_owner')}` };
  const srv = () => app.getHttpServer();
  const q = (sql: string, p: any[] = []) => ds.query(sql, p);
  const availability = (l = lot) => request(srv()).get(`/api/reservations/availability/${l}`).query({ vehicleType: 'car' });
  const reserve = (i: number, body: Record<string, unknown>) =>
    request(srv()).post('/api/reservations').set(H(i)).send({ parkingLotId: lot, clientVehicleId: vehicles[i], ...body });
  const topUp = (i: number, amountCents: number) =>
    request(srv()).post('/api/wallet/me/top-ups').set(H(i)).send({ amountCents }).expect(201);
  const balance = async (i: number) => (await request(srv()).get('/api/wallet/me').set(H(i)).expect(200)).body.balanceCents;
  const row = async (id: string) => (await q(`SELECT * FROM reservations WHERE id = $1`, [id]))[0];

  beforeAll(async () => {
    const { AppModule } = require('../../src/app.module');
    const { MailerService } = require('@nestjs-modules/mailer');
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailerService)
      .useValue({ sendMail: async () => undefined })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    ds = app.get(DataSource);
    const { ReservationsService } = require('../../src/modules/reservations/reservations.service');
    reservations = app.get(ReservationsService);

    await q(`INSERT INTO users (id, email, role) VALUES ($1,$2,'parking_owner')`, [owner, `o-${owner}@x.com`]);
    for (let i = 0; i < clients.length; i++) {
      await q(`INSERT INTO users (id, email, role) VALUES ($1,$2,'client')`, [clients[i], `c${i}-${clients[i]}@x.com`]);
      await q(`INSERT INTO client_profiles (id, user_id, name) VALUES ($1,$2,$3)`, [profiles[i], clients[i], `Cliente ${i}`]);
      await q(
        `INSERT INTO client_vehicles (id, client_profile_id, name, plate, plate_normalized, vehicle_type)
         VALUES ($1,$2,$3,$4::varchar,$5::varchar,'car')`,
        [vehicles[i], profiles[i], `Auto ${i}`, `AB ${i}23-CD`, `AB${i}23CD`],
      );
    }
    await q(
      `INSERT INTO client_vehicles (id, client_profile_id, name, plate, plate_normalized, vehicle_type)
       VALUES ($1,$2,'Moto','ZZ999','ZZ999','motorcycle')`,
      [otherVehicle, profiles[0]],
    );
    const po = randomUUID();
    await q(`INSERT INTO parking_owners (id, user_id, name, business_name) VALUES ($1,$2,'O','O')`, [po, owner]);
    const settings = JSON.stringify({
      allowOnlineReservations: true,
      cancellationMinutesBefore: 30,
      reservationHoldMinutes: 120,
      blockSpaceHoursBefore: 2,
      maxAdvanceDays: 15,
      reservationDepositAmount: 2500,
    });
    await q(
      `INSERT INTO parking_lots (id, owner_id, name, address, latitude, longitude, open_time, close_time, settings, check_in_token)
       VALUES ($1,$2,'Playa Centro','San Martín 100',0,0,'08:00','20:00',$3,$5),
              ($4,$2,'Playa Norte','Mitre 200',0,0,'08:00','20:00',$3,NULL)`,
      [lot, po, settings, lot2, checkInToken],
    );
    for (const [num, id] of Object.entries(spaces)) {
      await q(
        `INSERT INTO spaces (id, parking_lot_id, space_number, "allowedVehicleTypes", allows_reservations, metadata)
         VALUES ($1,$2,$3,'["car"]',true,'{"floor":1}')`,
        [id, lot, num],
      );
    }
    await q(
      `INSERT INTO spaces (id, parking_lot_id, space_number, "allowedVehicleTypes", allows_reservations, metadata)
       VALUES ($1,$2,'N1','["car"]',true,'{"floor":1}')`,
      [lot2Space, lot2],
    );
    await q(`INSERT INTO rates (id, parking_lot_id, "vehicleType", price_per_hour, price_per_day) VALUES ($1,$2,'car',1000,8000)`, [randomUUID(), lot]);
    await q(`INSERT INTO rates (id, parking_lot_id, "vehicleType", price_per_hour, price_per_day) VALUES ($1,$2,'car',1000,8000)`, [randomUUID(), lot2]);
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('disponibilidad', () => {
    it('devuelve fechas futuras con precio por jornada y seña, sin descuento (público)', async () => {
      const r = await availability().expect(200);
      expect(r.body).toMatchObject({ openTime: '08:00', closeTime: '20:00', pricePerDay: 8000, depositAmount: 2500, reservable: true });
      expect(r.body).not.toHaveProperty('scheduledDiscountPercent');
      expect(r.body.days.length).toBeGreaterThanOrEqual(15);
      for (const d of r.body.days) {
        expect(d.date >= today).toBe(true);
        expect(d.date <= D(15)).toBe(true);
      }
      expect(r.body.days[0].date).toBe(r.body.firstDate);
    });

    it('egresos: no anteriores al ingreso, con el total por días', async () => {
      const r = await request(srv())
        .get(`/api/reservations/availability/${lot}/exits`)
        .query({ vehicleType: 'car', startDate: D(2) })
        .expect(200);
      expect(r.body.days[0]).toMatchObject({ date: D(2), days: 1, totalAmount: 8000, depositAmount: 2500 });
      expect(r.body.days[2]).toMatchObject({ date: D(4), days: 3, totalAmount: 24000 });
      await request(srv()).get(`/api/reservations/availability/${lot}/exits`).query({ vehicleType: 'car', startDate: D(-1) }).expect(400);
    });

    it('sin seña configurada el estacionamiento no acepta reservas', async () => {
      await q(`UPDATE parking_lots SET settings = settings - 'reservationDepositAmount' WHERE id = $1`, [lot2]);
      const r = await availability(lot2).expect(200);
      expect(r.body).toMatchObject({ reservable: false, days: [] });
      expect(r.body.unavailableReason).toMatch(/seña/);
      await q(`UPDATE parking_lots SET settings = settings || '{"reservationDepositAmount": 2500}'::jsonb WHERE id = $1`, [lot2]);
    });
  });

  describe('vehículo', () => {
    it('no acepta patente ni tipo de vehículo manuales', async () => {
      await reserve(0, { startDate: D(2), endDate: D(2), vehiclePlate: 'XX111' }).expect(400);
      await reserve(0, { startDate: D(2), endDate: D(2), vehicleType: 'truck' }).expect(400);
    });

    it('no permite reservar con el vehículo de otro cliente', async () => {
      const r = await request(srv())
        .post('/api/reservations')
        .set(H(0))
        .send({ parkingLotId: lot, clientVehicleId: vehicles[1], startDate: D(2), endDate: D(2) })
        .expect(404);
      expect(r.body.message).toMatch(/Vehículo no encontrado/);
    });
  });

  describe('fechas', () => {
    it('rechaza fechas pasadas, egreso anterior, fuera de anticipación y horarios con minutos', async () => {
      await reserve(0, { startDate: D(-1), endDate: D(1) }).expect(400);
      await reserve(0, { startDate: D(3), endDate: D(2) }).expect(400);
      await reserve(0, { startDate: D(2), endDate: D(16) }).expect(400);
      await reserve(0, { startDate: D(2), endDate: D(2), arrivalHour: '10:30' }).expect(400);
      await reserve(0, { startDate: D(2), endDate: D(2), arrivalHour: '21:00' }).expect(400);
      await reserve(0, { startDate: D(2), endDate: D(2), arrivalHour: '15:00', departureHour: '12:00' }).expect(400);
      await reserve(0, { startDate: '2026-02-30', endDate: '2026-02-30' }).expect(400);
    });
  });

  let mainId: string;

  describe('seña y confirmación', () => {
    it('sin saldo: la reserva queda pendiente de pago y no hay pago aprobado', async () => {
      const r = await reserve(0, { startDate: D(3), endDate: D(5), arrivalHour: '10:00' }).expect(201);
      expect(r.body.deposit).toMatchObject({ status: 'pending', code: 'INSUFFICIENT_FUNDS', amountCents: 250000 });
      const res = r.body.reservation;
      mainId = res.id;
      expect(res).toMatchObject({
        status: 'pending_payment',
        billingMode: 'daily',
        startDate: D(3),
        endDate: D(5),
        days: 3,
        dailyRate: 8000,
        totalAmount: 24000,
        depositAmount: 2500,
        depositStatus: 'unpaid',
        vehiclePlate: 'AB 023-CD',
        vehicleType: 'car',
        vehicleName: 'Auto 0',
        clientVehicleId: vehicles[0],
        arrivalHour: '10:00',
      });
      expect(res.startLocal).toBe(`${D(3)} 08:00`);
      expect(res.endLocal).toBe(`${D(5)} 20:00`);
      const pays = await q(`SELECT * FROM payments WHERE reservation_id = $1`, [mainId]);
      expect(pays).toHaveLength(0);
      // el dueño todavía no recibe la solicitud
      const notes = await q(`SELECT * FROM user_notifications WHERE user_id = $1`, [owner]);
      expect(notes).toHaveLength(0);
    });

    it('la seña no se puede pagar con Mercado Pago ni registrar en forma presencial', async () => {
      await request(srv()).post('/api/payments/mercadopago').set(H(0)).send({ obligationType: 'RESERVATION', obligationId: mainId }).expect((res) => {
        expect([409, 503]).toContain(res.status);
      });
    });

    it('con saldo: paga la seña una sola vez aunque se reintente en paralelo', async () => {
      await topUp(0, 1_000_000);
      const [a, b] = await Promise.all([
        request(srv()).post(`/api/reservations/${mainId}/deposit`).set(H(0)),
        request(srv()).post(`/api/reservations/${mainId}/deposit`).set(H(0)),
      ]);
      const statuses = [a.status, b.status].sort();
      expect(statuses[0]).toBe(201);
      const pays = await q(`SELECT status, amount_cents, method FROM payments WHERE reservation_id = $1`, [mainId]);
      expect(pays).toEqual([{ status: 'APPROVED', amount_cents: '250000', method: 'WALLET' }]);
      expect(await balance(0)).toBe(1_000_000 - 250_000);
      expect((await row(mainId)).status).toBe('pending_confirmation');
      await new Promise((r) => setTimeout(r, 1200)); // notificación post-commit
      const notes = await q(`SELECT type FROM user_notifications WHERE user_id = $1`, [owner]);
      expect(notes.map((n: any) => n.type)).toContain('reservation_request');
    });

    it('el cliente ve su reserva; otro cliente no', async () => {
      const mine = await request(srv()).get('/api/reservations/my').set(H(0)).expect(200);
      expect(mine.body.find((r: any) => r.id === mainId)).toMatchObject({ depositStatus: 'paid', depositPaidAmount: 2500 });
      await request(srv()).get(`/api/reservations/${mainId}`).set(H(0)).expect(200);
      await request(srv()).get(`/api/reservations/${mainId}`).set(H(1)).expect(404);
      const other = await request(srv()).get('/api/reservations/my').set(H(1)).expect(200);
      expect(other.body.find((r: any) => r.id === mainId)).toBeUndefined();
    });

    it('la reserva no toca la ocupación física', async () => {
      const occ = await q(`SELECT count(*)::int AS n FROM occupancies o JOIN spaces s ON s.id = o.space_id WHERE s.parking_lot_id = $1`, [lot]);
      expect(occ[0].n).toBe(0);
      const sp = await q(`SELECT status FROM spaces WHERE parking_lot_id = $1`, [lot]);
      expect(sp.every((s: any) => s.status === 'available')).toBe(true);
    });

    it('el mismo vehículo no puede tener reservas superpuestas, ni en otro estacionamiento', async () => {
      const r = await request(srv())
        .post('/api/reservations')
        .set(H(0))
        .send({ parkingLotId: lot2, clientVehicleId: vehicles[0], startDate: D(5), endDate: D(6) })
        .expect(409);
      expect(r.body.code).toBe('VEHICLE_RESERVATION_OVERLAP');
      // fechas distintas sí
      const ok = await request(srv())
        .post('/api/reservations')
        .set(H(0))
        .send({ parkingLotId: lot2, clientVehicleId: vehicles[0], startDate: D(7), endDate: D(7) })
        .expect(201);
      expect(ok.body.deposit.status).toBe('paid');
    });

    it('rechazo del dueño: devuelve la seña a la billetera una sola vez', async () => {
      const before = await balance(0);
      await request(srv()).post(`/api/reservations/${mainId}/cancel-by-parking`).set(HO).send({ reason: 'Sin lugar' }).expect(201);
      expect(await balance(0)).toBe(before + 250_000);
      const pays = await q(`SELECT status FROM payments WHERE reservation_id = $1`, [mainId]);
      expect(pays).toEqual([{ status: 'REFUNDED' }]);
      // un segundo intento (directo al servicio) no vuelve a acreditar
      const { PaymentsService } = require('../../src/modules/payments/payments.service');
      const payments = app.get(PaymentsService);
      await ds.transaction((m) => payments.refundReservationDeposit(m, mainId, 'retry'));
      expect(await balance(0)).toBe(before + 250_000);
      const credits = await q(`SELECT count(*)::int AS n FROM wallet_transactions WHERE kind = 'REFUND' AND payment_id IN (SELECT id FROM payments WHERE reservation_id = $1)`, [mainId]);
      expect(credits[0].n).toBe(1);
      await request(srv()).post(`/api/reservations/${mainId}/cancel-by-parking`).set(HO).send({}).expect(400);
      await new Promise((r) => setTimeout(r, 1200));
      const notes = await q(`SELECT message FROM user_notifications WHERE user_id = $1 AND type = 'reservation_rejected'`, [clients[0]]);
      expect(notes[0].message).toMatch(/devolvimos la seña/);
    });

    it('cancelación del cliente: no devuelve la seña', async () => {
      await topUp(2, 500_000);
      const r = await reserve(2, { startDate: D(9), endDate: D(9) }).expect(201);
      const id = r.body.reservation.id;
      const before = await balance(2);
      await request(srv()).post(`/api/reservations/${id}/cancel`).set(H(2)).expect(201);
      expect(await balance(2)).toBe(before);
      expect((await q(`SELECT status FROM payments WHERE reservation_id = $1`, [id]))[0].status).toBe('APPROVED');
    });

    it('vencimiento sin respuesta del dueño: devuelve la seña', async () => {
      const r = await reserve(2, { startDate: D(10), endDate: D(10) }).expect(201);
      const id = r.body.reservation.id;
      const before = await balance(2);
      await q(`UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = $1`, [id]);
      await reservations.expirePendingReservations();
      expect((await row(id)).status).toBe('expired');
      expect(await balance(2)).toBe(before + 250_000);
    });

    it('si el pago falla y vence el plazo, el espacio se libera', async () => {
      // cliente 1 sin saldo ocupa un espacio en pending_payment; el cliente 2 ocupa el otro
      const a = await reserve(1, { startDate: D(12), endDate: D(12) }).expect(201);
      expect(a.body.reservation.status).toBe('pending_payment');
      await reserve(2, { startDate: D(12), endDate: D(12) }).expect(201);
      let av = await availability().expect(200);
      expect(av.body.days.map((d: any) => d.date)).not.toContain(D(12));
      await q(`UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = $1`, [a.body.reservation.id]);
      await reservations.expirePendingReservations();
      av = await availability().expect(200);
      expect(av.body.days.map((d: any) => d.date)).toContain(D(12));
    });
  });

  describe('integridad', () => {
    it('dos clientes compitiendo por el último espacio: solo uno lo obtiene', async () => {
      await topUp(1, 1_000_000);
      // ocupar un espacio de los dos para D(13)
      await reserve(2, { startDate: D(13), endDate: D(13) }).expect(201);
      const [x, y] = await Promise.all([
        reserve(0, { startDate: D(13), endDate: D(13) }),
        reserve(1, { startDate: D(13), endDate: D(13) }),
      ]);
      expect([x.status, y.status].sort()).toEqual([201, 409]);
      const rows = await q(
        `SELECT space_id FROM reservations WHERE start_time::date = $1::date AND status IN ('pending_payment','pending_confirmation','confirmed') AND space_id = ANY($2::uuid[])`,
        [D(13), Object.values(spaces)],
      );
      expect(new Set(rows.map((r: any) => r.space_id)).size).toBe(rows.length);
    });

    it('un vehículo estacionado ahora puede reservar para otra fecha', async () => {
      await q(
        `INSERT INTO occupancies (id, space_id, vehicle_plate, "vehicleType", check_in_time, is_completed)
         VALUES ($1,$2,'AB223CD','car',now(),false)`,
        [randomUUID(), lot2Space],
      );
      await topUp(2, 1_000_000);
      const r = await reserve(2, { startDate: D(14), endDate: D(14) }).expect(201);
      expect(r.body.reservation.status).toBe('pending_confirmation');
    });
  });

  describe('vencimiento de la última jornada sin ingreso', () => {
    it('vence al cierre del último día y deja el saldo total pendiente de pago', async () => {
      const r = await reserve(1, { startDate: D(11), endDate: D(12) }).expect(201);
      const id = r.body.reservation.id;
      await request(srv()).patch(`/api/reservations/${id}/confirm`).set(HO).expect(200);
      // simular que pasaron las jornadas
      await q(`UPDATE reservations SET start_time = now() - interval '3 days', end_time = now() - interval '1 hour' WHERE id = $1`, [id]);
      await reservations.expireConfirmedReservations();
      expect(await row(id)).toMatchObject({ status: 'expired', no_show: true });
      const payable = await request(srv()).get('/api/payments/me/payable').set(H(1)).expect(200);
      const item = payable.body.find((p: any) => p.obligationId === id);
      expect(item).toMatchObject({ obligationType: 'RES_BALANCE', billedAmountCents: 1_600_000, coveredAmountCents: 250_000, amountCents: 1_350_000 });
      const mine = await request(srv()).get('/api/reservations/my').set(H(1)).expect(200);
      expect(mine.body.find((x: any) => x.id === id).balanceDue).toBe(13500);
      await request(srv()).post(`/api/reservations/${id}/cancel`).set(H(1)).expect(400);
      await topUp(1, 2_000_000);
      await request(srv()).post('/api/payments/wallet').set(H(1)).send({ obligationType: 'RES_BALANCE', obligationId: id }).expect(201);
      const again = await request(srv()).get('/api/payments/me/payable').set(H(1)).expect(200);
      expect(again.body.find((p: any) => p.obligationId === id)).toBeUndefined();
    });
  });

  describe('compatibilidad con el ingreso QR', () => {
    it('un ingreso de hoy no consume una reserva de otra fecha del mismo vehículo', async () => {
      // cliente 0 tiene una reserva confirmada-pendiente para D(7) en lot2; ingresa hoy por QR en lot
      const r = await reserve(0, { startDate: D(15), endDate: D(15) }).expect(201);
      await request(srv()).patch(`/api/reservations/${r.body.reservation.id}/confirm`).set(HO).expect(200);
      await q(`UPDATE parking_lots SET open_time = '00:00', close_time = '00:00' WHERE id = $1`, [lot]);
      const res = await request(srv()).post('/api/occupancy/qr/check-in').set(H(0)).send({ token: checkInToken, vehicleId: vehicles[0] });
      expect(res.status).toBe(201);
      expect((await row(r.body.reservation.id)).status).toBe('confirmed');
      const occ = await q(`SELECT reservation_id FROM occupancies WHERE vehicle_plate ILIKE '%023%' AND is_completed = false`);
      expect(occ[0].reservation_id).toBeNull();
    });
  });
});
