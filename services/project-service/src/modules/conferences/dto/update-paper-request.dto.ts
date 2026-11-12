import { IsString, MaxLength } from 'class-validator';

export class UpdatePaperRequestDto {
  @IsString()
  @MaxLength(300)
  title!: string;
}
