/** `FtisuConfiguration` in contracts/openapi.yaml: public capabilities only. */
export class FtisuConfigurationDto {
  enabled!: boolean;
  directAuthEnabled!: boolean;
  issuer!: string;
  redirectUri!: string;
  accountUrl!: string;
}
