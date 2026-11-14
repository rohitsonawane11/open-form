import { IsString, Length } from 'class-validator';

/** POST /auth/verify-email — the emailed token is the whole payload. */
export class VerifyEmailDto {
  @IsString()
  @Length(10, 200)
  token: string;
}
