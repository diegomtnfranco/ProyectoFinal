-- Feature: reservas anticipadas por vehículo y jornada (seña con billetera)
--
-- En desarrollo las columnas las crea TypeORM (synchronize: true) a partir de las entidades.
-- Este script es el respaldo para entornos sin synchronize. Es idempotente y SOLO agrega
-- columnas / amplía una restricción: no altera ni borra datos existentes. Las reservas
-- históricas (por horas) quedan con billing_mode NULL y siguen funcionando igual.
--
-- Uso:  psql -h <host> -U <user> -d <db> -f sql/2026-11-27_daily_reservations.sql

BEGIN;

-- Precio por jornada en la tarifa existente de cada tipo de vehículo (NULL = sin reservas por jornada)
ALTER TABLE rates ADD COLUMN IF NOT EXISTS price_per_day numeric(10,2) NULL;

-- Reservas por jornada
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS client_vehicle_id uuid NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS billing_mode varchar(10) NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS days integer NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS daily_rate numeric(10,2) NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS deposit_amount numeric(10,2) NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS arrival_hour varchar(5) NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS departure_hour varchar(5) NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS no_show boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_reservations_client_vehicle') THEN
    ALTER TABLE reservations
      ADD CONSTRAINT "FK_reservations_client_vehicle"
      FOREIGN KEY (client_vehicle_id) REFERENCES client_vehicles(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Pagos: nueva obligación RES_BALANCE (saldo de una reserva vencida sin ingreso)
ALTER TABLE payments DROP CONSTRAINT IF EXISTS "CHK_payments_obligation_ref";
ALTER TABLE payments ADD CONSTRAINT "CHK_payments_obligation_ref" CHECK (
  ("obligation_type" IN ('RESERVATION', 'RES_BALANCE') AND "reservation_id" IS NOT NULL)
  OR ("obligation_type" = 'OCCUPANCY' AND "occupancy_id" IS NOT NULL)
);

-- La seña se configura en parking_lots.settings (jsonb):
--   settings->>'reservationDepositAmount'  (si falta o es 0, el estacionamiento no acepta reservas)
-- El descuento por reserva programada (settings->>'scheduledReservationDiscountPercent') ya no se usa.

COMMIT;
