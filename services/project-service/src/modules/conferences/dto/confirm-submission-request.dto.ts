import { IsUUID } from 'class-validator';

/** Never infer the submitted PDF from whichever version happens to be latest. */
export class ConfirmSubmissionRequestDto {
  @IsUUID()
  versionId!: string;
}
