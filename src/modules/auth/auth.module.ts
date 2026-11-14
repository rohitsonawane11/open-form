import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { APP_GUARD } from '@nestjs/core';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { UsersModule } from '../users/users.module';
import { LocalStrategy } from './strategies/local.strategy';
import { JwtModule } from '@nestjs/jwt';
import { AppConfigModule } from '../../config/config.module';
import { AppConfigService } from '../../config/app-config.service';
import { RegisterUserUseCase } from './use-cases/register-user.use-case';
import { JwtStrategy } from './strategies/jwt.strategy';
import { JwtAuthGuard } from './guards/jwt.guard';
import { ChangePasswordUseCase } from './use-cases/change-password.use-case';
import { NotificationModule } from '../notification/notification.module';
import { ForgotPasswordUseCase } from './use-cases/forgot-password.use-case';
import { AuthToken } from './entities/auth-token.entity';
import { Session } from './entities/session.entity';
import { SessionsService } from './sessions.service';
import { RefreshTokenUseCase } from './use-cases/refresh-token.use-case';
import { ResetPasswordUseCase } from './use-cases/reset-password.use-case';
import { SendVerificationEmailUseCase } from './use-cases/send-verification-email.use-case';
import { VerifyEmailUseCase } from './use-cases/verify-email.use-case';
import { ResendVerificationUseCase } from './use-cases/resend-verification.use-case';

@Module({
  imports: [
    UsersModule,
    NotificationModule,
    TypeOrmModule.forFeature([AuthToken, Session]),
    JwtModule.registerAsync({
      imports: [AppConfigModule],
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        secret: config.getJwtAccessSecret(),
        signOptions: {
          expiresIn: config.getJwtAccessTtl(),
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    LocalStrategy,
    JwtStrategy,
    RegisterUserUseCase,
    ChangePasswordUseCase,
    ForgotPasswordUseCase,
    ResetPasswordUseCase,
    SendVerificationEmailUseCase,
    VerifyEmailUseCase,
    ResendVerificationUseCase,
    SessionsService,
    RefreshTokenUseCase,
    // Authentication is the default for every route in the app; `@Public()`
    // is the opt-out. AuthModule owns this because it owns the strategy.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class AuthModule {}
