export const NOTIFICATION_RETENTION_DAYS = 90;
export const OCCUPANCY_COOLDOWN_MINUTES = 10;
/** Espera para leer datos ya confirmados después de un evento de TypeORM (que ocurre antes del commit) */
export const POST_COMMIT_DELAY_MS = 500;

export const NotificationType = {
  CLOSING_SOON: 'closing_soon',
  RATE_REDUCTION: 'rate_reduction',
  AVAILABILITY: 'availability',
  RESERVATION_REQUEST: 'reservation_request',
  RESERVATION_CANCELLED_BY_CLIENT: 'reservation_cancelled_by_client',
  RESERVATION_CONFIRMED: 'reservation_confirmed',
  RESERVATION_REJECTED: 'reservation_rejected',
  RESERVATION_CANCELLED_BY_PARKING: 'reservation_cancelled_by_parking',
  /** Al cliente: la reserva venció (sin respuesta del estacionamiento o sin ingreso) */
  RESERVATION_EXPIRED: 'reservation_expired',
  PAYMENT_APPROVED: 'payment_approved',
  PAYMENT_REJECTED: 'payment_rejected',
  PAYMENT_PENDING: 'payment_pending',
  /** Al dueño y empleados: un cliente pidió salir pagando en efectivo */
  CHECKOUT_CASH_REQUESTED: 'checkout_cash_requested',
  /** Al cliente: el personal registró el egreso y el pago quedó pendiente */
  CHECKOUT_UNPAID: 'checkout_unpaid',
} as const;
export type NotificationTypeValue =
  (typeof NotificationType)[keyof typeof NotificationType];

export const NOTIFICATION_CATEGORY: Record<NotificationTypeValue, string> = {
  closing_soon: 'Cierre',
  rate_reduction: 'Tarifas',
  availability: 'Disponibilidad',
  reservation_request: 'Reservas',
  reservation_cancelled_by_client: 'Reservas',
  reservation_confirmed: 'Reservas',
  reservation_rejected: 'Reservas',
  reservation_cancelled_by_parking: 'Reservas',
  reservation_expired: 'Reservas',
  payment_approved: 'Pagos',
  payment_rejected: 'Pagos',
  payment_pending: 'Pagos',
  checkout_cash_requested: 'Pagos',
  checkout_unpaid: 'Pagos',
};

export const addDays = (date: Date, days: number) =>
  new Date(date.getTime() + days * 86_400_000);
