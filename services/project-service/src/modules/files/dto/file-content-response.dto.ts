/** `FileContentResponse` in contracts/openapi.yaml. */
export class FileContentResponseDto {
  nodeId!: string;
  fileName!: string;
  content!: string;
  /** Relative path of the latest compiled PDF, or empty when none exists. */
  pdfUrl!: string;
  /** First error lines of the latest failed compile, or empty. */
  lastError!: string;
  /** Send back as `baseRevision` when saving, to detect concurrent edits. */
  revision?: number;
}
