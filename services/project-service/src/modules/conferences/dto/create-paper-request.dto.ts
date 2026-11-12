import { IsString, MaxLength } from 'class-validator';

/** A paper always belongs to its author's group. */
export class CreatePaperRequestDto {
  @IsString()
  projectId!: string;

  @IsString()
  @MaxLength(300)
  title!: string;
}
