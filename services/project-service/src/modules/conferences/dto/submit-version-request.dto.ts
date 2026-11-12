import { IsOptional, IsString, MaxLength } from 'class-validator';

/** Multipart fields next to the `pdf` file. */
export class SubmitVersionRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  /**
   * The page count the browser read. The service counts the pages itself and
   * only falls back to this when it cannot.
   */
  @IsOptional()
  @IsString()
  pageCount?: string;
}
