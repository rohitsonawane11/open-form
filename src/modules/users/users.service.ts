import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { CreateUserDto } from './dto/create-user.dto';
import { User } from './entities/user.entity';
import { handleUniqueConstraintError } from '../../common/helpers/database-error.helper';
import { NotFoundError } from '../../common/errors/domain.exception';
import type { UpdateUserDto } from './dto/update-user.dto';
import type { UserResponseDto } from './dto/user-response.dto';
import { UserMapper } from './mappers/user.mapper';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  async create(
    createUserDto: CreateUserDto,
    manager?: EntityManager,
  ): Promise<User> {
    const email = createUserDto.email.trim();
    const user = this.repo(manager).create({
      firstName: createUserDto.firstName,
      lastName: createUserDto.lastName,
      email,
      normalizedEmail: email.toLowerCase(),
      password: createUserDto.password ?? null,
    });

    return this.saveUser(user, manager);
  }

  findAll(): Promise<User[]> {
    return this.userRepository.find();
  }

  findByEmail(email: string, manager?: EntityManager): Promise<User | null> {
    return this.repo(manager).findOneBy({
      normalizedEmail: email.trim().toLowerCase(),
    });
  }

  findByEmailWithPassword(
    email: string,
    manager?: EntityManager,
  ): Promise<User | null> {
    return this.repo(manager)
      .createQueryBuilder('user')
      .addSelect('user.password')
      .where('user.normalizedEmail = :email', {
        email: email.trim().toLowerCase(),
      })
      .getOne();
  }

  /**
   * Keyed on id rather than email because an authenticated caller is
   * identified by `AuthUser.sub`. Same `addSelect` as findByEmailWithPassword:
   * the column is `select: false`, so it has to be asked for.
   */
  findByIdWithPassword(
    id: string,
    manager?: EntityManager,
  ): Promise<User | null> {
    return this.repo(manager)
      .createQueryBuilder('user')
      .addSelect('user.password')
      .where('user.id = :id', { id })
      .getOne();
  }

  async findOne(id: string, manager?: EntityManager): Promise<User> {
    const user = await this.repo(manager).findOneBy({ id });
    if (!user) {
      throw new NotFoundError('User not found');
    }

    return user;
  }

  /** GET /users/me */
  async getProfile(id: string): Promise<UserResponseDto> {
    return UserMapper.toResponse(await this.findOne(id));
  }

  /**
   * PATCH /users/me — PRD §5: display name only.
   *
   * Replaces the previous general-purpose `update()`, which accepted an email
   * change (bypassing the normalisation that makes the unique index meaningful)
   * and assigned `password` straight to the column WITHOUT hashing, relying on
   * every caller to have hashed it first.
   */
  async updateProfile(
    id: string,
    dto: UpdateUserDto,
    manager?: EntityManager,
  ): Promise<UserResponseDto> {
    const user = await this.findOne(id, manager);

    // `!== undefined`, not truthiness — the DTO already rejects empty strings.
    if (dto.firstName !== undefined) user.firstName = dto.firstName;
    if (dto.lastName !== undefined) user.lastName = dto.lastName;

    return UserMapper.toResponse(await this.saveUser(user, manager));
  }

  /**
   * Takes an ALREADY HASHED password — the name says so because the column is
   * written verbatim. Hashing stays with the caller that has the plaintext
   * (ChangePasswordUseCase), which is also the only place a current-password
   * check can happen. See updateProfile above for why this is not a patch.
   */
  async updatePassword(
    id: string,
    hashedPassword: string,
    manager?: EntityManager,
  ): Promise<void> {
    const user = await this.findOne(id, manager);
    user.password = hashedPassword;
    await this.saveUser(user, manager);
  }

  /**
   * PRD §4. A timestamp rather than a flag — the column already answers
   * "when", and User.isEmailVerified derives the boolean from it.
   */
  async markEmailVerified(id: string, manager?: EntityManager): Promise<void> {
    const user = await this.findOne(id, manager);
    user.emailVerifiedAt = new Date();
    await this.saveUser(user, manager);
  }

  async remove(id: string, manager?: EntityManager): Promise<boolean> {
    const user = await this.findOne(id, manager);
    await this.repo(manager).softRemove(user);
    return true;
  }

  /**
   * Work done inside a `dataSource.transaction()` has to go through that
   * callback's `EntityManager`: the injected repository is bound to the default
   * connection, so a rollback would not undo writes made through it. Callers
   * already in a transaction pass their manager; everyone else gets the
   * injected repository and an implicit single-statement transaction.
   */
  private repo(manager?: EntityManager): Repository<User> {
    return manager ? manager.getRepository(User) : this.userRepository;
  }

  private async saveUser(user: User, manager?: EntityManager): Promise<User> {
    try {
      return await this.repo(manager).save(user);
    } catch (error: unknown) {
      handleUniqueConstraintError(error);
    }
  }
}
