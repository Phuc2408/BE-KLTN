/** Answer of `GET /health`, used by Compose health checks. */
export class HealthResponseDto {
  status!: 'ok';
  database!: 'up';
}
