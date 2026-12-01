import { IsOptional, IsUUID, Matches } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HOUR = /^([01]\d|2[0-3]):00$/;

/**
 * Reserva anticipada por jornadas. El tipo de vehículo y la patente NO se reciben:
 * salen del vehículo registrado en el perfil (clientVehicleId). Con la validación
 * global (forbidNonWhitelisted) enviar vehiclePlate o vehicleType responde 400.
 */
export class CreateReservationDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  parkingLotId!: string;

  @ApiProperty({ format: 'uuid', description: 'Vehículo del perfil del cliente autenticado' })
  @IsUUID()
  clientVehicleId!: string;

  @ApiProperty({ example: '2026-12-01', description: 'Fecha de ingreso (hora local del estacionamiento)' })
  @Matches(DATE, { message: 'startDate debe tener el formato AAAA-MM-DD' })
  startDate!: string;

  @ApiProperty({ example: '2026-12-03', description: 'Fecha de egreso (última jornada reservada)' })
  @Matches(DATE, { message: 'endDate debe tener el formato AAAA-MM-DD' })
  endDate!: string;

  @ApiPropertyOptional({ example: '10:00', description: 'Horario aproximado de llegada (opcional, hora en punto)' })
  @IsOptional()
  @Matches(HOUR, { message: 'arrivalHour debe ser una hora en punto (HH:00)' })
  arrivalHour?: string;

  @ApiPropertyOptional({ example: '18:00', description: 'Horario aproximado de salida (opcional, hora en punto)' })
  @IsOptional()
  @Matches(HOUR, { message: 'departureHour debe ser una hora en punto (HH:00)' })
  departureHour?: string;
}
