import type { AdminAuditAction } from '../admin.repository';

/** `AdminAuditLog` in contracts/openapi.yaml. */
export class AdminAuditLogDto {
  id!: string;
  action!: AdminAuditAction;
  actorName!: string;
  actorEmail!: string;
  targetUserId!: string;
  targetName!: string;
  targetEmail!: string;
  detail?: string;
  createdAt!: string;
}
