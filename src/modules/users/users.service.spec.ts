import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { User } from './entities/user.entity';
import { UsersService } from './users.service';

describe('UsersService', () => {
  let service: UsersService;
  let repository: {
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
    findOneBy: jest.Mock;
    softRemove: jest.Mock;
  };

  const publicUser = {
    id: 'user-id',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'Ada@Example.com',
    normalizedEmail: 'ada@example.com',
  } as User;

  beforeEach(async () => {
    repository = {
      create: jest.fn((user: User) => user),
      save: jest.fn(),
      find: jest.fn(),
      findOneBy: jest.fn(),
      softRemove: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: getRepositoryToken(User), useValue: repository },
      ],
    }).compile();

    service = module.get<UsersService>(UsersService);
  });

  it('creates a user with the provided password and returns the public record', async () => {
    repository.save.mockResolvedValue(publicUser);

    const result = await service.create({
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: ' Ada@Example.com ',
      password: 'correct-horse-battery',
    });

    const createdUser = (repository.create.mock.calls as [User][])[0][0];
    expect(createdUser.password).toBe('correct-horse-battery');
    expect(createdUser.email).toBe('Ada@Example.com');
    expect(createdUser.normalizedEmail).toBe('ada@example.com');
    expect(result).toBe(publicUser);
    expect(result.password).toBeUndefined();
  });

  it('creates a user without a password', async () => {
    repository.save.mockResolvedValue(publicUser);

    await service.create({
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
    });

    expect(repository.create).toHaveBeenCalledWith({
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      normalizedEmail: 'ada@example.com',
      password: null,
    });
  });

  it('lists users', async () => {
    repository.find.mockResolvedValue([publicUser]);

    await expect(service.findAll()).resolves.toEqual([publicUser]);
  });

  it('finds a user by normalized email', async () => {
    repository.findOneBy.mockResolvedValueOnce(publicUser);
    repository.findOneBy.mockResolvedValueOnce(null);

    await expect(service.findByEmail(' ADA@EXAMPLE.COM ')).resolves.toBe(
      publicUser,
    );
    expect(repository.findOneBy).toHaveBeenCalledWith({
      normalizedEmail: 'ada@example.com',
    });
    await expect(
      service.findByEmail('missing@example.com'),
    ).resolves.toBeNull();
  });

  it('throws when a user is missing', async () => {
    repository.findOneBy.mockResolvedValue(null);

    await expect(service.findOne('missing-id')).rejects.toThrow(
      'User not found',
    );
  });

  it('updates the display name only', async () => {
    repository.findOneBy.mockResolvedValue({ ...publicUser });
    repository.save.mockImplementation((user: User) => Promise.resolve(user));

    const result = await service.updateProfile(publicUser.id, {
      firstName: 'Augusta',
    });

    const savedUser = (repository.save.mock.calls as [User][])[0][0];
    expect(savedUser.firstName).toBe('Augusta');
    expect(savedUser.lastName).toBe('Lovelace');
    expect(result.firstName).toBe('Augusta');
  });

  it('cannot change the email through a profile update', async () => {
    // The email is normalised on create to make the unique index meaningful;
    // a profile patch must not be able to route around that.
    repository.findOneBy.mockResolvedValue({ ...publicUser });
    repository.save.mockImplementation((user: User) => Promise.resolve(user));

    await service.updateProfile(publicUser.id, {
      firstName: 'Augusta',
      // @ts-expect-error -- not on UpdateUserDto; proving it is ignored.
      email: 'attacker@example.com',
    });

    const savedUser = (repository.save.mock.calls as [User][])[0][0];
    expect(savedUser.email).toBe(publicUser.email);
    expect(savedUser.normalizedEmail).toBe(publicUser.normalizedEmail);
  });

  it('cannot set a password through a profile update', async () => {
    // The previous update() assigned dto.password straight to the column with
    // no hashing. UpdateUserDto has no password field at all now.
    repository.findOneBy.mockResolvedValue({ ...publicUser });
    repository.save.mockImplementation((user: User) => Promise.resolve(user));

    await service.updateProfile(publicUser.id, {
      // @ts-expect-error -- not on UpdateUserDto; proving it is ignored.
      password: 'plaintext-should-never-land',
    });

    const savedUser = (repository.save.mock.calls as [User][])[0][0];
    expect(savedUser.password).not.toBe('plaintext-should-never-land');
  });

  it('never returns the password hash in a profile response', async () => {
    repository.findOneBy.mockResolvedValue({ ...publicUser });

    const result = await service.getProfile(publicUser.id);

    expect(result).not.toHaveProperty('password');
    expect(result).not.toHaveProperty('normalizedEmail');
  });

  it('soft deletes an existing user', async () => {
    repository.findOneBy.mockResolvedValue(publicUser);

    await service.remove(publicUser.id);

    expect(repository.softRemove).toHaveBeenCalledWith(publicUser);
  });
});
