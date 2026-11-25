# 23 — How to write tests well

> **Companion to [`18-testing.md`](./18-testing.md).** That document says
> *which* tests this project needs — the PRD §15 checklist mapped to filenames.
> This one is about *how* to write one that earns its keep.
>
> **The examples here are illustrative, not committed specs.** Most of them
> cannot run today — see Part 2. They cite real files and real behaviour, but
> none has been executed. Treat them as patterns to adapt, not code to paste.

---

## Part 1 — Why bother

Skip the slogans. Here is what a test actually buys you, in this repository.

### A test is an executable claim about behaviour

`POST /auth/reset-password` returns **one identical error message** whether the
token is unknown, expired, or already consumed. That is not tidiness — it is a
security property. A distinct message would confirm to an attacker that a token
existed, and roughly when.

Today that property is held in place by a comment and the memory of someone
running curl once. Nothing stops the next person from "improving" the error
messages to be more helpful and quietly removing it.

```ts
it('gives the same error for unknown, expired and consumed tokens', async () => {
  // Now the property has a guard that fails loudly.
});
```

A comment is an aspiration. A test is a requirement.

### The real payoff is change, not correctness

Most people think tests catch bugs. They do, but that is the smaller half.

The larger half: **code with tests can be refactored; code without them can
only be rewritten and re-hoped.** `SessionsService` will eventually gain
refresh-token rotation — that change touches the single most security-sensitive
path in the application. With tests, it is an afternoon. Without them, every
deploy afterwards carries a question nobody can answer.

The value of a test is proportional to how often the code around it changes.

### Tests document intent in a way comments cannot

```
✓ revokes every session when the password changes
✓ keeps the token unconsumed when the password write fails
✓ never puts the refresh token in the response body
```

That output is a specification. It is also checked on every commit, which no
document in this folder is.

### The honest cost

Tests are code. They are read, maintained, and can be wrong.

**A bad test is worse than no test.** It fails for reasons unrelated to the
behaviour it names, so people start ignoring red builds, and then the suite
protects nothing while costing time. Most of this guide is about not writing
those.

---

## Part 2 — Before any of this can run

```
Test Suites: 9 failed, 6 passed, 15 total
Tests:       105 passed, 105 total
```

Every failure is the same error, at **import time**, before any test executes:

> The file contains ESM syntax (import/export) that could not be executed as
> CommonJS.

`@nestjs/passport` ships ESM. The Jest config in `package.json` uses `ts-jest`
with no `transformIgnorePatterns`, so by default nothing in `node_modules` is
transformed — and anything that transitively imports a guard or a strategy dies
on load. That is why the suites that pass are exactly the pure-logic ones
(`form-schema.validator.spec.ts`, `answer-validator.service.spec.ts`), which
import nothing from Nest's runtime.

The fix is configuration, not code:

```jsonc
// package.json → "jest"
"transformIgnorePatterns": [
  "node_modules/(?!(@nestjs/passport|passport|passport-jwt|passport-local)/)"
]
```

Or move the config into `jest.config.ts`, where ESM handling is easier to
express and to comment. Until this is done, the examples below are reading
material. See [`PENDING.md §4`](./PENDING.md).

---

## Part 3 — The shape of a single test

### Arrange, Act, Assert — and keep them apart

```ts
it('returns null for a revoked session', async () => {
  // Arrange
  const session = sessionFactory({ revokedAt: new Date() });
  queryBuilder.getOne.mockResolvedValue(session);

  // Act
  const result = await service.findActive('any-token');

  // Assert
  expect(result).toBeNull();
});
```

Three blocks, blank lines between them. When this fails at 2am, you want to see
the setup, the call and the expectation without parsing anything.

### The name is the most-read line

The name appears in CI output read by someone who has never opened the file.

```ts
it('should work')                                    // ✗ meaningless
it('test findActive')                                // ✗ names the method, not the behaviour
it('returns null when the session was revoked')      // ✓ a sentence about behaviour
```

Rule of thumb: the name should make sense to someone who does not know the
implementation exists.

### One behaviour per test

Five assertions about one call is fine. Two different scenarios in one `it` is
not — **the first failure hides the second**, and you fix one thing, re-run,
and discover another.

```ts
// ✗ Two scenarios. If the expired case breaks, you never learn about revoked.
it('rejects invalid sessions', async () => {
  expect(await service.findActive(expiredToken)).toBeNull();
  expect(await service.findActive(revokedToken)).toBeNull();
});

// ✓ Two tests. Both report.
it('returns null when the session has expired', ...)
it('returns null when the session was revoked', ...)
```

### Asserting on thrown errors

```ts
// ✗ If it does not throw, the test passes silently — the catch never runs.
try {
  await useCase.execute(dto);
} catch (e) {
  expect(e).toBeInstanceOf(BadRequestException);
}

// ✓ Fails if nothing is thrown.
await expect(useCase.execute(dto)).rejects.toThrow(BadRequestException);

// ✓✓ When the MESSAGE is the contract — as with the shared token error —
//    assert the message, not just the type.
await expect(useCase.execute(dto)).rejects.toThrow(
  'This verification link is invalid or has expired',
);
```

That last distinction matters here. Four different failure branches in
`VerifyEmailUseCase` throw `BadRequestException`; asserting only the type would
pass even if someone made each branch say something different — destroying the
property the test exists to protect.

---

## Part 4 — Mocking

### The mental model

> **Mock what you do not own and cannot control. Never mock the thing you are
> testing.**

| Mock it | Why |
|---|---|
| Database / repositories | Slow, stateful, needs a server |
| Mail provider (`NotificationService`) | Network, costs money, sends real email |
| The clock (`Date.now`) | Otherwise "expires in 30 minutes" is a wall-clock race |
| Config (`AppConfigService`) | So a `.env` change cannot break a test |
| **The class under test** | **Never. You would be testing the mock.** |

If a test needs five mocks, that is usually the design talking — the class has
too many collaborators. Listen to it.

### The basics

```ts
const usersService = {
  findOne: jest.fn(),
  markEmailVerified: jest.fn(),
};

usersService.findOne.mockResolvedValue(user);        // async success
usersService.findOne.mockRejectedValue(new Error()); // async failure
```

### Wiring with Nest's testing module

```ts
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

const module = await Test.createTestingModule({
  providers: [
    SessionsService,                                       // the real thing
    { provide: getRepositoryToken(Session), useValue: repo }, // the fakes
    { provide: AppConfigService, useValue: config },
  ],
}).compile();

service = module.get(SessionsService);
```

`getRepositoryToken(Entity)` is the piece people hunt for: it is how you stand
in for an `@InjectRepository(Session)` dependency.

For a class with few dependencies, plain `new SessionsService(repo, config)`
with `as unknown as Repository<Session>` casts is shorter and just as valid.
Use the testing module when Nest's own resolution is part of what you need.

### Always reset between tests

```ts
beforeEach(() => {
  jest.clearAllMocks();
});
```

Shared mutable state is the number one cause of tests that **pass alone and
fail together** — the worst failure mode there is, because the error points at
an innocent test.

### Mocking a TypeORM transaction — the one that trips everyone

Three use cases here call `dataSource.transaction(cb)`. A naive mock returns
undefined and **never invokes the callback**, so the entire body under test
does not execute and the test passes having checked nothing:

```ts
// ✗ Vacuous. The callback never runs. Everything "passes".
const dataSource = { transaction: jest.fn() };
```

```ts
// ✓ Invoke the callback with a fake EntityManager and return its result.
const manager = {
  createQueryBuilder: jest.fn(),
  update: jest.fn(),
  save: jest.fn(),
  create: jest.fn((_entity, data) => data),
};

const dataSource = {
  transaction: jest.fn(async (cb: (m: typeof manager) => unknown) => cb(manager)),
};
```

**Sanity check for any transaction mock:** make one assertion inside the
transaction fail on purpose. If the test still passes, your mock is not calling
the callback.

### Mocking a chained query builder

Every token redemption uses this chain:

```ts
manager.createQueryBuilder(AuthToken, 'token')
  .addSelect('token.tokenHash')
  .where(...)
  .andWhere(...)
  .setLock('pessimistic_write')
  .getOne();
```

Each link returns the builder, so the stub returns itself from everything
except the terminator:

```ts
const queryBuilder = {
  addSelect: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  andWhere: jest.fn().mockReturnThis(),
  setLock: jest.fn().mockReturnThis(),
  getOne: jest.fn(),            // the only one that resolves a value
};

manager.createQueryBuilder.mockReturnValue(queryBuilder);
```

Note what this cannot tell you: `setLock('pessimistic_write')` is just a string
to a mock. **No unit test can prove the lock works.** See Part 6.

### Controlling time

```ts
beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
});
afterEach(() => {
  jest.useRealTimers();
});

it('sets the session to expire in exactly 30 days', async () => {
  await service.issue(user);

  expect(repo.create).toHaveBeenCalledWith(
    expect.objectContaining({
      expiresAt: new Date('2026-01-31T00:00:00Z'),
    }),
  );
});
```

Without fake timers you end up writing `expect(diff).toBeGreaterThan(29.9 days)`
— which is a test that tolerates an off-by-one-day bug.

---

## Part 5 — A worked example per layer

Each follows the same arc: **what the layer owns → what is worth asserting →
what to mock → the example → what is deliberately not tested.**

---

### 5.1 Helper — pure functions, zero mocks

**File:** `src/common/helpers/token.helper.ts`

Static methods, no dependencies, no I/O. This is the easiest and highest-value
test in the codebase — and the baseline for everything that follows.

**Worth asserting:** the shape of the output, the relationship between the two
methods, and that two calls differ.

```ts
import { TokenHelper } from './token.helper';

describe('TokenHelper', () => {
  describe('hashToken', () => {
    it('produces 64 hex characters, the width of the token_hash column', () => {
      expect(TokenHelper.hashToken('any-token')).toMatch(/^[0-9a-f]{64}$/);
    });

    it('is deterministic — the same token always hashes the same way', () => {
      // This is what makes lookup-by-hash work at all.
      expect(TokenHelper.hashToken('abc')).toBe(TokenHelper.hashToken('abc'));
    });

    it('produces a different hash for a different token', () => {
      expect(TokenHelper.hashToken('abc')).not.toBe(TokenHelper.hashToken('abd'));
    });
  });

  describe('generate', () => {
    it('returns a hash that matches hashToken of the returned token', () => {
      // The contract between the two halves: issue() stores `hash`,
      // redemption looks up hashToken(raw). If these ever disagree,
      // every email link in the product silently stops working.
      const { token, hash } = TokenHelper.generate();

      expect(hash).toBe(TokenHelper.hashToken(token));
    });

    it('never returns the same token twice', () => {
      const tokens = new Set(
        Array.from({ length: 100 }, () => TokenHelper.generate().token),
      );

      expect(tokens.size).toBe(100);
    });

    it('is URL-safe, so it survives a query string untouched', () => {
      // base64url. A '+' or '/' here would break every emailed link.
      expect(TokenHelper.generate().token).toMatch(/^[A-Za-z0-9_-]+$/);
    });
  });
});
```

**Not tested:** that SHA-256 is correct. Re-implementing the algorithm to check
its output tests Node's crypto module, not your code.

---

### 5.2 Service — mock the repository

**File:** `src/modules/auth/sessions.service.ts`

A service owns data access. Its tests answer: *does it write the right row, and
does it interpret what it reads correctly?*

```ts
describe('SessionsService', () => {
  let service: SessionsService;
  const repo = {
    create: jest.fn((data) => data),
    save: jest.fn(),
    update: jest.fn(),
    createQueryBuilder: jest.fn(),
  };
  const config = { getRefreshTtlDays: jest.fn().mockReturnValue(30) };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SessionsService(
      repo as unknown as Repository<Session>,
      config as unknown as AppConfigService,
    );
  });

  describe('issue', () => {
    // THE security test for this class. If this ever fails, a database dump
    // becomes a set of working credentials.
    it('stores the hash and never the raw token', async () => {
      const token = await service.issue(user);

      const saved = repo.create.mock.calls[0][0];
      expect(saved.refreshTokenHash).toBe(TokenHelper.hashToken(token));
      expect(saved.refreshTokenHash).not.toBe(token);
    });

    it('returns the raw token, which is what goes in the cookie', async () => {
      const token = await service.issue(user);

      expect(typeof token).toBe('string');
      expect(token.length).toBeGreaterThan(20);
    });

    it('truncates an over-long user agent instead of failing the login', async () => {
      // The column is varchar(255). A 300-char header is junk, but it is
      // not the user's fault and must not cost them their session.
      await service.issue(user, 'x'.repeat(300));

      expect(repo.create.mock.calls[0][0].userAgent).toHaveLength(255);
    });

    it('stores null when no user agent was sent', async () => {
      await service.issue(user, undefined);

      expect(repo.create.mock.calls[0][0].userAgent).toBeNull();
    });
  });

  describe('findActive', () => {
    const withRow = (row: Partial<Session> | null) => {
      const qb = {
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue(row),
      };
      repo.createQueryBuilder.mockReturnValue(qb);
      return qb;
    };

    it('returns the session when it is live', async () => {
      withRow(sessionFactory());

      await expect(service.findActive('token')).resolves.not.toBeNull();
    });

    it('returns null for a revoked session even though the hash matched', async () => {
      withRow(sessionFactory({ revokedAt: new Date() }));

      expect(await service.findActive('token')).toBeNull();
    });

    it('returns null for an expired session', async () => {
      withRow(sessionFactory({ expiresAt: new Date(Date.now() - 1000) }));

      expect(await service.findActive('token')).toBeNull();
    });

    it('returns null when no row matches', async () => {
      withRow(null);

      expect(await service.findActive('token')).toBeNull();
    });

    it('looks up by hash, never by the raw token', async () => {
      const qb = withRow(null);

      await service.findActive('raw-token');

      expect(qb.where).toHaveBeenCalledWith(expect.any(String), {
        hash: TokenHelper.hashToken('raw-token'),
      });
    });
  });
});
```

Notice those four `findActive` tests. They are nearly identical in shape and
completely different in meaning — each one pins a separate branch of
`session.isActive`. That is what good coverage looks like: not more lines
executed, but more *decisions* pinned.

**Not tested:** that TypeORM generates correct SQL, or that `varchar(255)`
rejects longer strings. That is the database's job and belongs in Part 6.

---

### 5.3 Use case — the richest example

**File:** `src/modules/auth/use-cases/verify-email.use-case.ts`

A use case orchestrates: it decides the order of operations, the failure
branches, and what happens inside a transaction. Its tests are about
**decisions**, not data access.

```ts
describe('VerifyEmailUseCase', () => {
  let useCase: VerifyEmailUseCase;

  const usersService = { markEmailVerified: jest.fn() };
  const queryBuilder = {
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getOne: jest.fn(),
  };
  const manager = {
    createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
    update: jest.fn(),
  };
  const dataSource = {
    transaction: jest.fn(async (cb) => cb(manager)),   // MUST invoke the callback
  };

  const INVALID = 'This verification link is invalid or has expired';
  const dto = { token: 'raw-token' };

  beforeEach(() => {
    jest.clearAllMocks();
    useCase = new VerifyEmailUseCase(usersService as any, dataSource as any);
  });

  describe('the happy path', () => {
    it('consumes the token and marks the user verified', async () => {
      const record = { id: 'tok-1', userId: 'user-1', consumedAt: null,
                       expiresAt: new Date(Date.now() + 60_000) };
      queryBuilder.getOne.mockResolvedValue(record);

      await useCase.execute(dto);

      // Assert WHAT, not merely THAT. "update was called" would pass even if
      // it consumed the wrong row or wrote the wrong column.
      expect(manager.update).toHaveBeenCalledWith(
        AuthToken,
        'tok-1',
        { consumedAt: expect.any(Date) },
      );
      expect(usersService.markEmailVerified).toHaveBeenCalledWith('user-1', manager);
    });

    it('passes the transaction manager down, so both writes commit together', async () => {
      queryBuilder.getOne.mockResolvedValue(validRecord());

      await useCase.execute(dto);

      // The second argument being `manager` is the whole point: without it
      // the user update would run outside the transaction and a rollback
      // would leave a consumed token and an unverified user.
      expect(usersService.markEmailVerified).toHaveBeenCalledWith(
        expect.any(String),
        manager,
      );
    });
  });

  // Four branches, ONE message. This group is the security property.
  describe('rejection', () => {
    it('rejects an unknown token', async () => {
      queryBuilder.getOne.mockResolvedValue(null);

      await expect(useCase.execute(dto)).rejects.toThrow(INVALID);
    });

    it('rejects a token that was already consumed', async () => {
      queryBuilder.getOne.mockResolvedValue(
        validRecord({ consumedAt: new Date() }),
      );

      await expect(useCase.execute(dto)).rejects.toThrow(INVALID);
    });

    it('rejects an expired token', async () => {
      queryBuilder.getOne.mockResolvedValue(
        validRecord({ expiresAt: new Date(Date.now() - 1000) }),
      );

      await expect(useCase.execute(dto)).rejects.toThrow(INVALID);
    });

    it('never marks a user verified when the token is rejected', async () => {
      queryBuilder.getOne.mockResolvedValue(null);

      await expect(useCase.execute(dto)).rejects.toThrow();
      expect(usersService.markEmailVerified).not.toHaveBeenCalled();
    });
  });

  // Without this clause, a password-reset token would verify an email.
  it('only ever looks for an email_verification token', async () => {
    queryBuilder.getOne.mockResolvedValue(null);

    await expect(useCase.execute(dto)).rejects.toThrow();

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('purpose'),
      { purpose: AuthTokenPurpose.EMAIL_VERIFICATION },
    );
  });
});
```

Two things to take from this example:

**Assert the arguments, not the call.** `expect(manager.update).toHaveBeenCalled()`
proves a line exists. `toHaveBeenCalledWith(AuthToken, 'tok-1', {...})` proves
it was *right*. The first survives almost any bug.

**The negative assertion earns its place.** `markEmailVerified` not being
called on the rejection path is the actual requirement — "rejects" is only half
of it.

---

### 5.4 Controller — thin code, thin test

**File:** `src/modules/auth/auth.controller.ts`

Controllers here hold no logic: they unpack the request, delegate, and shape
the response. So the test asks only: *does it delegate with the right
arguments, and is the response shaped correctly?*

`login` is the one worth testing, because it has an actual rule.

```ts
describe('AuthController.login', () => {
  const authService = { login: jest.fn() };
  const res = { cookie: jest.fn(), clearCookie: jest.fn() };

  it('puts the refresh token in the cookie and NOT in the body', async () => {
    authService.login.mockResolvedValue({
      access_token: 'access-abc',
      refreshToken: 'refresh-xyz',
    });

    const body = await controller.login(
      { user, headers: { 'user-agent': 'Firefox' } } as any,
      res as any,
    );

    // The rule: a refresh token in a response body is readable by JavaScript,
    // which defeats the entire reason the cookie is HttpOnly.
    expect(body).toEqual({ access_token: 'access-abc' });
    expect(JSON.stringify(body)).not.toContain('refresh-xyz');

    expect(res.cookie).toHaveBeenCalledWith(
      'refresh_token',
      'refresh-xyz',
      expect.objectContaining({ httpOnly: true }),
    );
  });

  it('passes the user agent through, so the session records the device', async () => {
    authService.login.mockResolvedValue({ access_token: 'a', refreshToken: 'r' });

    await controller.login(
      { user, headers: { 'user-agent': 'Firefox' } } as any,
      res as any,
    );

    expect(authService.login).toHaveBeenCalledWith(user, 'Firefox');
  });
});
```

**Not tested:** that `@Public()` makes the route public, that the DTO rejects a
bad email, that the response envelope wraps the body. Those are the guard, the
validation pipe and the interceptor — framework behaviour, verified in Part 6
where they actually run.

If a controller test ever needs elaborate setup, that is a signal the
controller has logic in it that belongs in a use case.

---

### 5.5 Guard — mock the Reflector and the context

**File:** `src/modules/auth/guards/jwt.guard.ts`

The guard is nine lines and carries a real decision: `@Public()` short-circuits,
everything else delegates to Passport. Fake the `ExecutionContext` — it is an
interface, and you only need the two methods the guard calls.

```ts
describe('JwtAuthGuard', () => {
  const reflector = { getAllAndOverride: jest.fn() };
  const guard = new JwtAuthGuard(reflector as unknown as Reflector);

  const context = {
    getHandler: () => 'handler',
    getClass: () => 'class',
  } as unknown as ExecutionContext;

  it('allows the request when the route is @Public()', () => {
    reflector.getAllAndOverride.mockReturnValue(true);

    expect(guard.canActivate(context)).toBe(true);
  });

  it('checks the handler before the controller', () => {
    // getAllAndOverride, not get: @Public() must work on a whole controller,
    // and a handler must be able to override it. The ORDER of this array is
    // the behaviour — handler first wins.
    reflector.getAllAndOverride.mockReturnValue(undefined);
    jest.spyOn(AuthGuard('jwt').prototype, 'canActivate').mockReturnValue(true);

    guard.canActivate(context);

    expect(reflector.getAllAndOverride).toHaveBeenCalledWith(
      IS_PUBLIC_KEY,
      ['handler', 'class'],
    );
  });

  it('delegates to Passport when there is no @Public() metadata', () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);
    const superCanActivate = jest
      .spyOn(AuthGuard('jwt').prototype, 'canActivate')
      .mockReturnValue(true);

    guard.canActivate(context);

    expect(superCanActivate).toHaveBeenCalled();
  });
});
```

That middle test is the subtle one. `get` instead of `getAllAndOverride` would
pass the other two tests and silently break `@Public()` on a controller class —
exactly the kind of bug that reaches production because it only shows up on one
route.

---

### 5.6 Strategy — it is just an async method

**File:** `src/modules/auth/strategies/jwt.strategy.ts`

Passport strategies look framework-ish, but `validate()` is an ordinary method.
Construct the class, call it, assert.

```ts
describe('JwtStrategy.validate', () => {
  const usersService = { findOne: jest.fn() };
  const config = { getJwtAccessSecret: () => 'test-secret' };
  const strategy = new JwtStrategy(config as any, usersService as any);

  it('returns the AuthUser shape for a live user', async () => {
    usersService.findOne.mockResolvedValue(
      userFactory({ id: 'u1', firstName: 'Ada', emailVerifiedAt: new Date() }),
    );

    await expect(strategy.validate({ sub: 'u1' })).resolves.toEqual({
      sub: 'u1',
      firstName: 'Ada',
      lastName: expect.any(String),
      emailVerified: true,
    });
  });

  it('rejects a suspended user', async () => {
    // The reason the strategy reads the database at all: suspension must take
    // effect on the next request, not when the token happens to expire.
    usersService.findOne.mockResolvedValue(
      userFactory({ status: UserStatus.SUSPENDED }),
    );

    await expect(strategy.validate({ sub: 'u1' })).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects a token for a user who no longer exists', async () => {
    usersService.findOne.mockRejectedValue(new NotFoundError());

    await expect(strategy.validate({ sub: 'gone' })).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('reads emailVerified from the database, not from the token', async () => {
    // A token signed before verification must not report emailVerified: false
    // forever. This is why the strategy does a lookup instead of trusting
    // claims — and this test is what keeps it that way.
    usersService.findOne.mockResolvedValue(
      userFactory({ emailVerifiedAt: new Date() }),
    );

    const result = await strategy.validate({ sub: 'u1' });

    expect(result.emailVerified).toBe(true);
  });
});
```

---

## Part 6 — What mocks cannot prove

Every example above shares one blind spot: **the database was imaginary.** Some
of this system's most important behaviour lives precisely there.

| Behaviour | Why a unit test cannot reach it |
|---|---|
| **Row locks.** `setLock('pessimistic_write')` keeping two simultaneous redemptions from both succeeding | To a mock it is a string. Only two real concurrent requests can prove it |
| **Unique constraints.** `uq_users_normalized_email` preventing duplicate registration | The pre-check in the use case is only a nicer message. The index is the guarantee |
| **`ON DELETE CASCADE`** | Postgres enforces it; a mock has no referential integrity |
| **`select: false`** actually withholding `password` | Only a real query proves the column stays out |
| **The pipeline** — guard, validation pipe, envelope interceptor, exception filter together | None of them run in a unit test |

That last row is worth dwelling on. Every hand-verified claim this session —
"both responses are byte-identical", "logout then refresh gives 401" — is an
integration claim. None is currently protected by anything.

### The shape of an integration test

```ts
describe('POST /auth/reset-password (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],          // the REAL graph, real Postgres
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(validationOptions)); // as main.ts does
    await app.init();
  });

  afterAll(() => app.close());

  it('gives byte-identical responses for unknown, expired and consumed tokens', async () => {
    const bodies = await Promise.all(
      [unknownToken, expiredToken, consumedToken].map((token) =>
        request(app.getHttpServer())
          .post('/api/v1/auth/reset-password')
          .send({ token, password: 'x'.repeat(14), confirmPassword: 'x'.repeat(14) })
          .expect(400)
          .then((r) => ({ ...r.body, meta: { ...r.body.meta, requestId: undefined } })),
      ),
    );

    expect(bodies[0]).toEqual(bodies[1]);
    expect(bodies[1]).toEqual(bodies[2]);
  });

  it('accepts only one of two simultaneous redemptions of the same token', async () => {
    // THE test that no mock can replace.
    const results = await Promise.all([redeem(token), redeem(token)]);

    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 400)).toHaveLength(1);
  });
});
```

Setup for the test database — a `postgres-test` service on port 5433 with
tmpfs, plus `.env.test` — is already drafted in
[`18-testing.md §1`](./18-testing.md); do not duplicate it. `test/` already
holds e2e specs worth reading as local precedent —
`response-envelope.e2e-spec.ts` and `validation-pipe.e2e-spec.ts` — plus
`test/jest-e2e.json`, which is a separate Jest config from the unit one.

### How many of each

```
          ╱  e2e  ╲          few     slow, broad, vague failures
        ╱ integration ╲      some    real DB, real pipeline
      ╱     unit        ╲    many    fast, precise failures
```

Not dogma — a consequence of cost. A unit test fails in 50ms and names the
method. An e2e test fails in 10s and says "expected 200, got 400", leaving you
to find out why. Write the unit test for *logic*, the e2e test for *wiring and
the database*.

---

## Part 7 — What NOT to test

The section that saves the most time.

### Do not assert that a mock was called, and stop there

```ts
expect(repo.save).toHaveBeenCalled();                   // ✗ proves a line exists
expect(repo.save).toHaveBeenCalledWith({ userId: 'u1' }); // ✓ proves it was right
```

The first version passes when you save the wrong entity, the wrong id, or the
wrong columns. It tests that you wrote code, not that the code works.

### Do not test the framework

```ts
// ✗ This tests class-validator. It is already tested.
it('rejects an invalid email', () => {
  expect(validate(plainToClass(ForgotPasswordDto, { email: 'nope' }))).not.toEqual([]);
});
```

Same for: Nest routing a `@Post()`, TypeORM generating SQL, Passport parsing a
Bearer header. If it breaks, it is a dependency upgrade problem, and a unit
test is the wrong place to find out.

The exception: when you have configured the framework in a non-obvious way —
`forbidNonWhitelisted` stripping an injected `userId`, say. Then you are
testing **your configuration**, which is yours to get wrong. `test/validation-pipe.e2e-spec.ts`
does exactly this, correctly.

### Do not test private methods

If you find yourself writing `service['privateThing']()`, either the behaviour
is reachable through the public surface — test it there — or the private method
wants to be its own unit with its own public surface.

### Do not write tautologies

```ts
// ✗ The literal appears in both files. One edit changes both. It can never fail.
it('returns the greeting', () => {
  expect(service.greet()).toBe('Hello');
});
```

Ask of every test: **what bug would make this fail?** If there is no answer,
delete it.

### Do not chase a coverage number

Coverage measures lines executed, not behaviour verified. 100% coverage with
`expect(result).toBeDefined()` everywhere proves nothing. An honest 70% that
pins every branch of `session.isActive` and every rejection path in token
redemption is worth more than 95% padded with getters.

Use coverage as a *finder* — "the expiry branch is never executed, is that
deliberate?" — never as a target.

### Do not test what TypeScript already proved

```ts
// ✗ It cannot be anything else. The compiler said so.
expect(typeof result.access_token).toBe('string');
```

---

## Part 8 — The checklist

Before committing a test:

1. **Would it fail if the behaviour broke?** Comment out a line of the
   implementation. If the test still passes, it is testing nothing.
2. **Would it survive a refactor that preserves behaviour?** If renaming a
   private method breaks it, it is coupled to implementation, not behaviour.
3. **Does the name describe behaviour?** Someone reading CI output should
   understand what broke without opening the file.
4. **Is every mock justified?** Each one is a thing you are *not* verifying.
   Five mocks means five assumptions.
5. **Is there exactly one reason it can fail?** If two, split it.
6. **Does it leak into the next test?** `jest.clearAllMocks()` in `beforeEach`,
   no shared mutable fixtures.

### Where to start in this repo

In order, highest value first:

1. **`TokenHelper`** — pure, no mocks, and the `generate`/`hashToken` contract
   underpins every email link in the product.
2. **`SessionsService.findActive`** — four branches, each a way to let a dead
   session back in.
3. **`VerifyEmailUseCase` / `ResetPasswordUseCase`** — the shared error message
   is a security property with nothing currently protecting it.
4. **`JwtAuthGuard`** — nine lines standing between every route and the public.
5. **The e2e concurrency test** — the one thing still unverified anywhere
   ([`PENDING.md §6`](./PENDING.md)).

None of these can run until Part 2 is done.

---

## See also

- [`18-testing.md`](./18-testing.md) — which tests the PRD requires, and the
  test-database setup
- [`22-auth-schema.md`](./22-auth-schema.md) — the behaviour these auth tests
  would be pinning
- [`PENDING.md`](./PENDING.md) — §4 the Jest failure, §6 what is built but
  unverified
