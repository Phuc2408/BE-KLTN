import type { AdminAuditLogDto } from './admin-audit-log.dto';

/** `AdminAuditLogsResponse` in contracts/openapi.yaml. */
export class AdminAuditLogsResponseDto {
  logs!: AdminAuditLogDto[];
  /** Opaque; present only when another page exists. */
  nextCursor?: string;
}
