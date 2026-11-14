import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { UsersService } from '../../users/users.service';
import { RegisterUserUseCaseDto } from '../dto/register-user.use-case.dto';
import { PasswordHelper } from '../../../common';
import { UserMapper } from '../../users/mappers/user.mapper';
import type { UserResponseDto } from '../../users/dto/user-response.dto';
import { SendVerificationEmailUseCase } from './send-verification-email.use-case';

@Injectable()
export class RegisterUserUseCase {
  private readonly logger = new Logger(RegisterUserUseCase.name);

  constructor(
    private usersService: UsersService,
    private dataSource: DataSource,
    private sendVerificationEmail: SendVerificationEmailUseCase,
  ) {}

  async execute(dto: RegisterUserUseCaseDto): Promise<UserResponseDto> {
    // Outside the transaction on purpose: argon2 costs ~19MB and real CPU
    // time, and a pooled connection should not be held open through it.
    const hashedPassword = await PasswordHelper.hashPassword(dto.password);

    const { user, verificationToken } = await this.dataSource.transaction(
      async (manager) => {
        // Courtesy check only — two concurrent registrations can both pass it.
        // The unique index on normalized_email is the actual guarantee, and
        // UsersService.create maps its 23505 to the same 409.
        const existing = await this.usersService.findByEmail(
          dto.email,
          manager,
        );
        if (existing !== null) {
          throw new ConflictException('Email is already registered');
        }

        const user = await this.usersService.create(
          {
            firstName: dto.firstName,
            lastName: dto.lastName,
            email: dto.email,
            password: hashedPassword,
          },
          manager,
        );

        // PRD §4: the user and their verification token are written together.
        // This second write is what makes the transaction here earn its keep.
        const verificationToken = await this.sendVerificationEmail.issue(
          user.id,
          manager,
        );

        return { user, verificationToken };
      },
    );

    this.logger.log(`Registered user ${user.id}`);

    // After commit. Awaiting is safe because send() swallows its own
    // failures — the account exists either way, so a mail outage must not
    // turn a successful registration into a 500.
    await this.sendVerificationEmail.send(user, verificationToken);

    return UserMapper.toResponse(user);
  }
}
