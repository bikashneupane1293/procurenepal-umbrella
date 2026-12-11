import { IsString, IsNotEmpty, IsOptional, IsDateString, IsIn } from 'class-validator';

export class CreateCompanyDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsString()
  @IsNotEmpty()
  slug: string;

  @IsString()
  @IsOptional()
  panVat?: string;

  @IsString()
  @IsOptional()
  licenseClass?: string;

  @IsDateString()
  @IsOptional()
  licenseExpiry?: string;

  @IsString()
  @IsOptional()
  address?: string;

  // Task 28 follow-up — GENERAL (default, the main group's own companies) or TENDER_ONLY (exists
  // only to be combined in a JV or checked for qualification; hidden from every other module).
  @IsIn(['GENERAL', 'TENDER_ONLY'])
  @IsOptional()
  scope?: 'GENERAL' | 'TENDER_ONLY';
}
