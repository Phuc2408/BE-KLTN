import { ArrayMaxSize, IsArray, IsString } from 'class-validator';

/** Students to set on a conference, or to add to a group. */
export class EmailsRequestDto {
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  emails!: string[];
}
