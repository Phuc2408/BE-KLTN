import type { UserDto } from './user.dto';

/** `UserProfileResponse` in contracts/openapi.yaml. */
export class UserProfileResponseDto {
  success!: true;
  message!: string;
  data!: UserDto;
}
