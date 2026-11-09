import { IsOptional, IsString } from 'class-validator';

/** Text fields of the multipart `POST /projects/:projectId/assets`; the file is `file`. */
export class UploadAssetRequestDto {
  /** Folder to upload into; the project root when omitted. */
  @IsOptional()
  @IsString()
  parentId?: string;
}
