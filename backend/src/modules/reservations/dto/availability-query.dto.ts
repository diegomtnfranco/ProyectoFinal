import { IsEnum, Matches } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { VehicleType } from '../../common/enums/vehicle-type.enum';

export class AvailabilityQueryDto {
  @ApiProperty({ enum: VehicleType, example: 'car' })
  @IsEnum(VehicleType)
  vehicleType!: VehicleType;
}

export class ExitOptionsQueryDto extends AvailabilityQueryDto {
  @ApiProperty({ example: '2026-12-01', description: 'Fecha de ingreso elegida (una de las devueltas por /availability)' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'startDate debe tener el formato AAAA-MM-DD' })
  startDate!: string;
}
