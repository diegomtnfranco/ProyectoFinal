import { IsDateString, IsEnum, IsOptional, IsString } from 'class-validator';
import { VehicleType } from '../../common/enums/vehicle-type.enum';
import { ReservationStatus } from '../entities/reservation.entity';

/** Edición administrativa (solo admin). Campos explícitos: no depende del DTO de creación */
export class UpdateReservationDto {
  @IsEnum(VehicleType)
  @IsOptional()
  vehicleType?: VehicleType;

  @IsString()
  @IsOptional()
  vehiclePlate?: string;

  @IsDateString()
  @IsOptional()
  startTime?: string;

  @IsDateString()
  @IsOptional()
  endTime?: string;

  @IsEnum(ReservationStatus)
  @IsOptional()
  status?: ReservationStatus;

  @IsString()
  @IsOptional()
  cancellationReason?: string;
}
