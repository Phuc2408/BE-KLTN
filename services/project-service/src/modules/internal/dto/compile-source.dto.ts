/** `CompileSource` in contracts/internal/project-service.yaml. */
export class CompileSourceDto {
  projectId!: string;
  /** Path of the main .tex file relative to the project root. */
  mainPath!: string;
  files!: { path: string; content: string }[];
  /** `downloadUrl` is presigned on the internal storage endpoint and expires in minutes. */
  assets!: { path: string; downloadUrl: string }[];
}
