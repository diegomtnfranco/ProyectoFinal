# E2E: reservas anticipadas por vehículo y jornada

Levanta la `AppModule` completa contra un PostgreSQL real temporal. No forma
parte de `npm test` y **no agrega dependencias al `package.json`**.

Desde `backend/` (Linux/macOS/WSL, usuario no root):

```bash
npm i --no-save --legacy-peer-deps embedded-postgres "mapped-types-cjs@npm:@nestjs/mapped-types@2.1.0"
node test/scheduled-reservations/pg-server.mjs &     # esperar "PG_READY"
npx jest -c test/scheduled-reservations/jest.config.js --runInBand
kill %1
```

Cubre:
- `GET /api/reservations/availability/:lotId` (público): fechas futuras con precio por jornada y seña;
  sin seña configurada no se aceptan reservas. Sin descuento por reserva programada.
- `GET /api/reservations/availability/:lotId/exits`: fechas de egreso con la cantidad de días y el total.
- `POST /api/reservations`: solo con un vehículo propio (sin patente ni tipo manual), validación de fechas
  y horarios aproximados, superposición del mismo vehículo, competencia por el último espacio.
- Seña con billetera: pendiente de pago sin saldo, pago único con reintentos en paralelo,
  sin Mercado Pago, devolución única al rechazar o vencer sin respuesta, sin devolución si cancela el cliente.
- Vencimiento de la última jornada sin ingreso: saldo total (días − seña) en "Pendientes".
- La reserva no crea ocupaciones ni cambia el estado físico de los espacios; un ingreso QR de hoy
  no consume una reserva de otra fecha.
