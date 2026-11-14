import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

/**
 * Types and sizes only; the service checks the meaning (an empty name, a
 * deadline that is not a date) so the message the user sees is specific.
 */
export class ConferenceSettingsRequestDto {
  @IsString()
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  website?: string;

  /** yyyy-mm-dd, or null for no deadline. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  deadline?: string | null;

  /** A positive whole number, or null for no limit. */
  @IsOptional()
  maxPages?: unknown;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  templateId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  templateName?: string;

  /** The full main.tex new papers start from. */
  @IsOptional()
  @IsString()
  @MaxLength(500_000)
  templateContent?: string;
}

export class CreateConferenceRequestDto extends ConferenceSettingsRequestDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  reviewerEmails?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  memberEmails?: string[];
}
