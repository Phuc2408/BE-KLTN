/**
 * Answer of `GET /auth/ftisu/verify`: whether FTISU still considers the session
 * active. Never carries the upstream access or refresh token.
 */
export class FtisuVerifyResponseDto {
  success!: true;
  data!: {
    active: boolean;
    /** FTISU's status value, passed through unchanged. */
    status?: TokenVerificationStatus;
  };
}
import type { TokenVerificationStatus } from '../../auth/dto/ftisu-contract.dto';
