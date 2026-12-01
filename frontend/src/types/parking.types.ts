import {  type SpaceStatusType, type UserVehicleType, type ReservationStatusType } from './auth.types';
// ============================================
// PARKING LOT
// ============================================

export interface ParkingLotSettings {
  allowOnlineReservations: boolean;
  cancellationMinutesBefore: number;
  reservationHoldMinutes: number;
  maxReservationHours?: number;
  /** Seña fija (ARS) que el cliente abona con la billetera al reservar. Sin seña no se aceptan reservas */
  reservationDepositAmount?: number;
}

export interface CreateParkingLotDto {
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  openTime: string;
  closeTime: string;
  settings?: Partial<ParkingLotSettings>;
}

export interface UpdateParkingLotDto extends Partial<CreateParkingLotDto> {
  isActive?: boolean;
}

export interface NearbyQueryDto {
  lat: number;
  lng: number;
  radius?: number;
}

// ============================================
// SPACE
// ============================================

export interface SpaceMetadata {
  widthMeters?: number;
  lengthMeters?: number;
  hasEvCharger?: boolean;
  isCovered?: boolean;
  floor?: number;
  zone?: string;
}

export interface Space {
  id: string;
  spaceNumber: string;
  status: SpaceStatusType;
  allowReservations:boolean;
  allowedVehicleTypes: UserVehicleType[];
  isReserved: boolean;
  reservedUntil?: string;
  occupiedSince?: string;
  occupiedByVehiclePlate?: string;
  occupiedByVehicleType?: UserVehicleType;
  metadata?: SpaceMetadata;
  parkingLotId?: string;
  isActive: boolean;
}

export interface CreateSpaceDto {
  parkingLotId: string;
  spaceNumber: string;
  allowedVehicleTypes: UserVehicleType[];
  status?: SpaceStatusType;
  metadata?: SpaceMetadata;
  allowsReservations?: boolean;
}

export interface UpdateSpaceDto extends Partial<CreateSpaceDto> {
  status?: SpaceStatusType;
}

export interface UpdateSpaceStatusDto {
  status: SpaceStatusType;
}

// ============================================
// RATE
// ============================================

export interface Rate {
  id: string;
  parkingLotId: string;
  vehicleType: UserVehicleType;
  pricePerHour: number;
  /** Precio por jornada completa para reservas anticipadas (null = sin reservas por jornada) */
  pricePerDay?: number | null;
  rateType: 'hourly' | 'daily' | 'weekly';
  startTime?: string;
  endTime?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateRateDto {
  parkingLotId: string;
  vehicleType: UserVehicleType;
  pricePerHour: number;
  pricePerDay?: number | null;
  rateType?: 'hourly' | 'daily' | 'weekly';
  startTime?: string;
  endTime?: string;
}

export interface UpdateRateDto extends Partial<CreateRateDto> {
  isActive?: boolean;
}

export interface ApplicableRateQueryDto {
  parkingLotId: string;
  vehicleType: UserVehicleType;
  dateTime: string;
}

// ============================================
// RESERVATION
// ============================================

export interface Reservation {
  id: string;
  spaceId: string;
  spaceNumber: string;
  parkingLotId: string;
  parkingLotName: string;
  vehicleType: UserVehicleType;
  vehiclePlate: string;
  startTime: string;
  endTime: string;
  status: ReservationStatusType;
  totalAmount?: number;
  createdAt: string;
  clientName?: string;
  expiresAt?: string;
  avatarUrl?: string;
  parkingLotAddress?: string;
  /** 'YYYY-MM-DD HH:mm' en hora local del estacionamiento */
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

// ============================================
// RESERVAS POR JORNADA: FECHAS HABILITADAS
// ============================================

export interface ReservationEntryDay {
  date: string; // 'YYYY-MM-DD' (hora local del estacionamiento)
  freeSpaces: number;
}

export interface ReservationExitDay {
  date: string; // 'YYYY-MM-DD'
  days: number;
  freeSpaces: number;
  dailyRate: number;
  totalAmount: number;
  depositAmount: number;
}

export interface ReservationAvailability {
  parkingLotId: string;
  parkingLotName: string;
  address: string;
  openTime: string;
  closeTime: string;
  timeZone: string;
  vehicleType: UserVehicleType;
  pricePerDay: number | null;
  depositAmount: number | null;
  /** false si falta el precio por jornada o la seña */
  reservable: boolean;
  unavailableReason: string | null;
  maxAdvanceDays: number;
  firstDate: string;
  lastDate: string;
  days: ReservationEntryDay[];
}

export interface ReservationExitOptions {
  startDate: string;
  openTime: string;
  closeTime: string;
  pricePerDay: number;
  depositAmount: number;
  days: ReservationExitDay[];
}

/** El tipo de vehículo y la patente salen del vehículo registrado (clientVehicleId) */
export interface CreateReservationDto {
  parkingLotId: string;
  clientVehicleId: string;
  startDate: string;
  endDate: string;
  arrivalHour?: string;
  departureHour?: string;
}

export interface DepositResult {
  /** paid = seña cobrada; pending = sin saldo (la reserva espera el pago); failed = error */
  status: 'paid' | 'pending' | 'failed';
  code?: string;
  amountCents?: number;
  balanceCents?: number;
  message: string;
}

export interface CreateReservationResult {
  reservation: Reservation;
  deposit: DepositResult;
}

export interface UpdateReservationDto {
  status?: ReservationStatusType;
  cancellationReason?: string;
}

export interface FilterReservationsDto {
  clientId?: string;
  spaceId?: string;
  status?: ReservationStatusType;
  vehicleType?: UserVehicleType;
  startDate?: string;
  endDate?: string;
}

// ============================================
// OCCUPANCY
// ============================================

// export interface Occupancy {
//   id: string;
//   spaceId: string;
//   spaceNumber: string;
//   vehiclePlate: string;
//   vehicleType: UserVehicleType;
//   checkInTime: string;
//   checkOutTime?: string;
//   checkedInBy: string;
//   checkedOutBy?: string;
//   totalAmount?: number;
//   isCompleted: boolean;
//   reservationId?: string;  // ← AGREGO
// }

export interface CheckInDto {
  spaceId: string;
  vehiclePlate: string;
  vehicleType: UserVehicleType;
  reservationId?: string;
  /** Opcional: servicios solicitados ('catalog:<code>' | 'custom:<uuid>') */
  serviceKeys?: string[];
}

export interface CheckOutDto {
  spaceId: string;
  /** El personal recibió el pago en el lugar. Sin marcar, el egreso queda con el pago pendiente */
  paymentReceived?: boolean;
}

export interface ActiveOccupancy {
  id: string;
  spaceId: string;
  space: {
    id: string;
    spaceNumber: string;
    status: SpaceStatusType;
  };
  vehiclePlate: string;
  vehicleType: UserVehicleType;
  checkInTime: string;
  checkedInBy: string;
  totalAmount?: number;
  isCompleted?: boolean;  // ← AGREGO
  hasReservation: boolean;   // ← AGREGO
  reservationId?: string;    // ← AGREGO
}

// ============================================
// PARKING EMPLOYEE
// ============================================

export interface ParkingEmployee {
  id: string;
  userId: string;
  parkingLotId: string;
  name: string;
  employeeCode: string;
  position?: string;
  isActive: boolean;
  parkingLot?: {
    id: string;
    name: string;
  };
}

export interface CreateEmployeeDto {
  email: string;
  password: string;
  name: string;
  parkingLotId: string;
  employeeCode?: string;
  position?: string;
}

export interface UpdateEmployeeDto {
  name?: string;
  position?: string;
  isActive?: boolean;
  employeeCode?: string;
}

export interface EmployeeParkingLotResponse {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  openTime: string;
  closeTime: string;
  stats: {
    totalSpaces: number;
    availableSpaces: number;
    occupiedSpaces: number;
    reservedSpaces: number;
    maintenanceSpaces: number;
  };
  spaces: Array<{
    id: string;
    spaceNumber: string;
    status: SpaceStatusType;
    allowedVehicleTypes: UserVehicleType[];
    isReserved: boolean;
    reservedUntil?: string;
    occupiedSince?: string;
    occupiedByVehiclePlate?: string;
    metadata?: SpaceMetadata;
  }>;
}


// ParkingLot (sin stats - para búsqueda cercana)
export interface ParkingLot {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  openTime: string;
  closeTime: string;
  settings: ParkingLotSettings;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  imageUrl?: string;
}

// ParkingLotWithStats (con stats - para dashboard del dueño)
export interface ParkingLotWithStats extends ParkingLot {
  stats: {
    totalSpaces: number;
    availableSpaces: number;
    occupiedSpaces: number;
    reservedSpaces: number;
    maintenanceSpaces: number;
  };
  spaces?: Space[];
  rates?: Rate[];
}

// // Occupancy (respuesta completa del servicio)
// export interface Occupancy {
//   id: string;
//   spaceId: string;
//   vehiclePlate: string;
//   vehicleType: UserVehicleType;
//   checkInTime: string;
//   checkOutTime?: string;
//   checkedInBy: string;
//   checkedOutBy?: string;
//   totalAmount?: number;
//   isCompleted: boolean;
// }

// ActiveOccupancy (para mostrar en UI - tiene información del espacio)
export interface ActiveOccupancy {
  id: string;
  spaceId: string;
  space: {
    id: string;
    spaceNumber: string;
    status: SpaceStatusType;
  };
  vehiclePlate: string;
  vehicleType: UserVehicleType;
  checkInTime: string;
  checkedInBy: string;
  totalAmount?: number;
}

export interface ParkingLotNearbyResponseDto {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  distance: number;



  openTime: string;
  closeTime: string;

  rates:{
  id: string;
  vehicleType: UserVehicleType;
  price: number;
  }[];

  availability: {
    total: number;
    available: number;
    occupied: number;
    reserved: number;
  };

  imageUrl?: string;
}


// ✅ ACTUALIZAR Occupancy (unificar las dos definiciones)
export interface Occupancy {
  id: string;
  spaceId: string;
  reservationId?: string;
  vehiclePlate: string;
  vehicleType: UserVehicleType;
  checkInTime: string;
  checkOutTime?: string;
  checkedInBy?: string;
  checkedOutBy?: string;
  totalAmount?: number;
  isCompleted: boolean;
  isAnonymous?: boolean;
  checkedInViaQr?: boolean;
  checkedOutViaQr?: boolean;
  createdAt?: string;
  updatedAt?: string;
  // Relaciones
  space?: {
    id: string;
    spaceNumber: string;
    parkingLot?: {
      id: string;
      name: string;
      address: string;
      phone?: string;
    };
  };
  reservation?: {
    id: string;
    vehiclePlate?: string;
    client?: {
      name?: string;
    };
  };
}

export interface CheckOutResponseDto{
  occupancy: Occupancy;
  rate:{
    id: string;
    vehicleType: UserVehicleType;
    pricePerHour: number;
  }
  /** Resultado del cobro en el egreso del personal (dueño/empleado) */
  checkout?: {
    paymentStatus: 'APPROVED' | 'PENDING' | 'COVERED';
    paymentReceived: boolean;
    billedAmountCents: number;
    coveredAmountCents: number;
    amountCents: number;
    paymentId: string | null;
    checkoutRequestId: string | null;
  };
}

// ✅ AGREGAR respuesta para checkout anónimo
export interface AnonymousCheckOutResponse {
  success: boolean;
  message: string;
  spaceNumber: string;
  vehiclePlate: string;
  totalAmount: number;
  hours: number;
  checkInTime: string;
  checkOutTime: string;
  parkingLot: {
    id: string;
    name: string;
    address: string;
    phone?: string;
  };
  rate:{
    id: string;
    vehicleType: UserVehicleType;
    pricePerHour: number;
  }
  /** Desglose (horas, noches, servicios) calculado por el backend */
  breakdown?: import('./occupancy-services.types').ChargeBreakdown;
}

// ✅ AGREGAR respuesta para check-in anónimo
export interface AnonymousCheckInResponse {
  success: boolean;
  message: string;
  spaceNumber: string;
  vehiclePlate: string;
  checkInTime: string;
}