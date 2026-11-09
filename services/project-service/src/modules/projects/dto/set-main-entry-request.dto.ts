import { IsString } from 'class-validator';

export class SetMainEntryRequestDto {
  @IsString()
  nodeId!: string;
}
