import { ArrayMaxSize, IsArray, IsOptional, IsString } from 'class-validator';

/** Without `ids`, every notice of the caller is marked read. */
export class MarkNotificationsReadRequestDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  ids?: string[];
}
