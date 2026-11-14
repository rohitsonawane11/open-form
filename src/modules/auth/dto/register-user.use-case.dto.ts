import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsNotEmpty,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';

/** POST /auth/register — password is required here, unlike CreateUserDto. */
export class RegisterUserUseCaseDto {
  @IsString()
  @IsNotEmpty()
  @Length(1, 50)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  firstName: string;

  @IsString()
  @IsNotEmpty()
  @Length(1, 50)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  lastName: string;

  @IsEmail()
  @MaxLength(320)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  email: string;

  @IsString()
  @Length(12, 128)
  password: string;
}
