import { IsString, MaxLength } from 'class-validator';

export class GroupNameRequestDto {
  @IsString()
  @MaxLength(120)
  name!: string;
}
