/** `InvitationActionResponse` in contracts/openapi.yaml. */
export class InvitationActionResponseDto {
  projectId!: string;
  status!: 'accepted' | 'declined';
}
