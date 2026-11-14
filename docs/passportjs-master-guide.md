# Passport.js: from your first request to confident debugging

A detailed learning handbook for the **Open Form NestJS backend**, based on its source and installed dependencies inspected on **8 October 2026**.

This guide assumes you know Node.js and focuses on Passport, NestJS, and authentication boundaries. Read the explanations, follow one request with a debugger, then complete the exercises. The goal is to understand and explain the behavior yourself; reading alone cannot replace implementing and testing it.

**Scope:** every line of the current core Passport integration is annotated below. Supporting user persistence and password code are explained too. New examples show how to complete the flow. This is a documentation artifact: proposed fixes in this guide have not been applied to the application.

**Critical finding:** the current `AuthService.validateUser()` only checks whether an email exists. A nonempty wrong password can authenticate an existing account. The current `access_token` value is an ordinary object, not a JWT. Fix these before relying on the login endpoint.

## Contents

1. [How to study this guide](#1-how-to-study-this-guide)
2. [The vocabulary and responsibilities](#2-the-vocabulary-and-responsibilities)
3. [Your actual repository today](#3-your-actual-repository-today)
4. [Follow one login request](#4-follow-one-login-request)
5. [Every line of the current integration](#5-every-line-of-the-current-integration)
6. [Problems in this repository and repair order](#6-problems-in-this-repository-and-repair-order)
7. [A complete local credential boundary](#7-a-complete-local-credential-boundary)
8. [Issue and verify access JWTs](#8-issue-and-verify-access-jwts)
9. [What Passport and Nest do internally](#9-what-passport-and-nest-do-internally)
10. [Plain Express and the done callback](#10-plain-express-and-the-done-callback)
11. [Persistent login with server sessions](#11-persistent-login-with-server-sessions)
12. [JWTs, refresh tokens and logout](#12-jwts-refresh-tokens-and-logout)
13. [Google, OAuth and OpenID Connect](#13-google-oauth-and-openid-connect)
14. [Authentication versus authorization](#14-authentication-versus-authorization)
15. [Customization without breaking the contract](#15-customization-without-breaking-the-contract)
16. [A systematic debugging method](#16-a-systematic-debugging-method)
17. [Symptom-to-fix reference](#17-symptom-to-fix-reference)
18. [Tests that prove authentication works](#18-tests-that-prove-authentication-works)
19. [Security and operational design](#19-security-and-operational-design)
20. [Practice labs with expected outcomes](#20-practice-labs-with-expected-outcomes)
21. [Self-assessment and answers](#21-self-assessment-and-answers)
22. [Function and option reference](#22-function-and-option-reference)
23. [Source map and further reading](#23-source-map-and-further-reading)

## 1. How to study this guide

| Pass   | Read  | Do before moving on                                                           |
| ------ | ----- | ----------------------------------------------------------------------------- |
| First  | 2–5   | Explain which function runs first and where `req.user` comes from.            |
| Second | 6–8   | Implement in a learning branch; reject wrong passwords and verify a real JWT. |
| Third  | 9–13  | Compare Nest with Express; draw both session and JWT request flows.           |
| Fourth | 14–19 | Diagnose deliberately broken requests and write meaningful assertions.        |
| Fifth  | 20–23 | Complete the labs without copying the answer, then teach the flow aloud.      |

Your Node.js knowledge is the starting point. The next sections briefly establish authentication vocabulary and the TypeScript/framework syntax that matters. When a term is unfamiliar, connect it to an actual value: an email is a string in `req.body`, a principal is a safe object in `req.user`, and a token is a string sent in an HTTP header.

Code conventions:

- **Current snapshot** means literal repository code at inspection time, including defects.
- **Proposed implementation** means an example to apply deliberately, with stated prerequisites.
- **Conceptual sketch** means an algorithm or integration pattern, not a complete pasteable feature.
- A numbered `text` block shows source line numbers. Copy code from the file or an unnumbered TypeScript block; do not paste the numbers.
- Line tables explain blank lines and closing delimiters too. Repeated punctuation has the same meaning; it does not hide a Passport operation.

## 2. The vocabulary and responsibilities

### 2.1 The question authentication answers

A request arrives with a claim: “I am this account.” Authentication checks evidence supporting that claim. A password, a session cookie, and a bearer token are different kinds of evidence.

After the check, your server needs a useful identity object. We will call it a **principal**, for example:

```json
{
  "id": "a-user-uuid",
  "email": "learner@example.test",
  "firstName": "Test",
  "lastName": "User"
}
```

A principal should contain what downstream code needs, without a password, password hash, provider access token, or refresh token.

**Authorization** is the next question: may this identity perform this action on this resource? Being logged in does not mean owning every form.

### 2.2 Who owns what?

| Component                | Responsibility                                                | Example in this project              |
| ------------------------ | ------------------------------------------------------------- | ------------------------------------ |
| HTTP framework           | Parse HTTP and call application code                          | Nest using its Express adapter       |
| Passport core            | Coordinate named authentication strategies                    | `passport`                           |
| Strategy package         | Extract credentials and implement mechanism-specific steps    | `passport-local`, `passport-jwt`     |
| Nest adapter             | Connect strategies to dependency injection and guards         | `@nestjs/passport`                   |
| Your strategy class      | Configure a strategy and supply application validation        | `LocalStrategy`                      |
| Guard                    | Run authentication before the controller and accept or reject | `LocalAuthGuard`                     |
| Auth service             | Check credentials; later issue your application tokens        | `AuthService`                        |
| Users service            | Query and persist users                                       | `UsersService`                       |
| Password helper          | Create and verify password hashes                             | `PasswordHelper`                     |
| JWT service              | Sign or verify JWTs                                           | `JwtService`, once wired up          |
| Session middleware/store | Persist browser login state across requests                   | Not configured in the current source |
| Resource service         | Enforce ownership and business permissions                    | Forms service, once implemented      |

Passport is authentication middleware with replaceable strategies. It delegates application data access to your code. [Passport overview](https://www.passportjs.org/concepts/authentication/).

### 2.3 Strategy, guard, service: a useful analogy

The **guard** controls entry to the route and starts the check. The **strategy** knows which kind of credential is being presented. Your **service** decides whether that credential belongs to an acceptable account. The controller only runs after the guard succeeds.

This analogy has a limit: a Passport guard actively performs authentication; it does more than inspect an already-set boolean.

### 2.4 HTTP does not remember the last request

Setting `req.user` affects one request object. When a later request arrives, it has a new request object. The server must identify it again using a token, a session cookie, or another credential.

```text
Request A: POST /auth/login  -> checks email + password -> principal A
Request B: GET /auth/me      -> checks bearer token     -> principal B
```

Principal A and principal B may represent the same account. They are not the same request-scoped variable. An `AuthService` singleton must never store “the current user” in an instance field, because requests from different people share that service.

### 2.5 Password hashing, signing and encryption

| Operation               | What it does                                                                | What it does not do                                               |
| ----------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Argon2 password hashing | Produces a deliberately expensive, salted representation for verification   | It does not let you recover the original password.                |
| JWT signing             | Lets a verifier detect tampering and check the signer through a trusted key | An ordinary signed JWT does not hide its payload.                 |
| Encryption              | Hides plaintext from someone without the decryption key                     | Encryption alone does not establish the account making a request. |
| Base64url encoding      | Encodes bytes in a URL-friendly alphabet                                    | It provides no secrecy or authenticity.                           |

To verify a password, use `argon2.verify(storedHash, submittedPassword)`. Do not hash the submitted password again and compare hash strings: a new random salt normally produces a different string.

### 2.6 TypeScript syntax you will see

- `import { X } from 'package'` retrieves a named export. Importing a class alone does not instantiate it.
- `@Injectable()` adds Nest metadata so dependencies can be resolved. The class still needs an appropriate provider registration.
- `constructor(private authService: AuthService)` declares a constructor parameter and an instance field in one statement. Nest supplies the service instance.
- `extends Base` inherits methods and behavior. An empty subclass can therefore do substantial work.
- `super(options)` calls the parent constructor. A derived constructor must call it before accessing `this`.
- `AuthGuard('local')` and `PassportStrategy(Strategy)` are function calls that return classes. You extend those returned classes.
- `async` returns a promise. `await` waits for completion without blocking the entire Node event loop while I/O is pending.
- `Promise<User | null>` describes a future result that is either a user or no user. It does not perform runtime validation.
- `throw` stops the normal path. In an asynchronous function it rejects the returned promise.
- `return null` is an expected negative result here; a thrown database error is an operational failure.
- `@Request()` asks Nest to inject the HTTP request object. It is unrelated to the browser's `fetch` `Request` class.
- `any` turns off useful type checking at that boundary. It does not make untrusted input safe.

## 3. Your actual repository today

### 3.1 Installed versions used for the source analysis

| Package            | Installed version |
| ------------------ | ----------------- |
| `@nestjs/core`     | 11.2.7            |
| `@nestjs/passport` | 12.0.0            |
| `passport`         | 0.7.0             |
| `passport-local`   | 1.0.0             |
| `passport-jwt`     | 4.0.1             |
| `@nestjs/jwt`      | 12.0.2            |
| `argon2`           | 0.45.1            |
| `typeorm`          | 1.1.1             |

These are installed versions read from `node_modules`, not claims about the latest release. `package.json` uses version ranges, so the manifest alone is insufficient for reproducing behavior. Re-check after dependency changes.

### 3.2 What exists and what is only planned

| Capability                               | Current source status                                                        |
| ---------------------------------------- | ---------------------------------------------------------------------------- |
| Email/password extraction                | Implemented with `passport-local`                                            |
| Local guard                              | Attached to `POST /auth/login`                                               |
| User lookup                              | Implemented using `normalizedEmail`                                          |
| Password verification in login           | **Missing**                                                                  |
| Argon2 helper                            | Implemented, but not called from login or user persistence                   |
| Actual access JWT creation               | **Missing**; `access_token` is a plain object                                |
| JWT strategy and protected profile route | Not present in current `src`                                                 |
| Passport sessions                        | Not configured                                                               |
| Google strategy                          | Package installed; strategy not present in current `src`                     |
| DTO validation before authentication     | Missing                                                                      |
| Route prefix `/api/v1`                   | Not set in current `main.ts`                                                 |
| Refresh rotation and revocation          | Described in existing build documentation; not implemented in current source |

The existing [auth build chapter](./13-auth.md) describes a larger target design. This handbook explains the actual smaller implementation and how its Passport pieces fit together. Do not assume a feature exists because the build plan contains a code sample.

Current route: `http://localhost:3000/auth/login`, assuming no `PORT` override. Nest's default successful POST status is **201** unless you add `@HttpCode(200)` or otherwise override it. The proposed login example below uses 200.

### 3.3 File map

```text
src/main.ts                                  Starts Nest; currently no global ValidationPipe
src/app.module.ts                            Imports AuthModule and global config
src/modules/auth/auth.module.ts              Wires services and LocalStrategy
src/modules/auth/guards/local-auth.guard.ts   Selects strategy name 'local'
src/modules/auth/strategies/local.strategy.ts Extracted email/password -> application validation
src/modules/auth/auth.service.ts             User lookup; placeholder token response
src/modules/auth/auth.controller.ts          Login route; generated CRUD placeholders
src/modules/auth/dto/login.dto.ts             Validation metadata, not executed automatically
src/modules/users/users.module.ts            Provides/exports UsersService
src/modules/users/users.service.ts           User reads/writes
src/modules/users/entities/user.entity.ts    Password column hidden from normal selects
src/common/helpers/password.helper.ts        Argon2 hash and verification functions
```

## 4. Follow one login request

### 4.1 Initialization happens before any request

1. `bootstrap()` creates the Nest application.
2. Nest reads `AppModule`, then its imported modules.
3. `UsersModule` provides `UsersService` and its repository dependency.
4. `AuthModule` provides `AuthService`, which depends on that users service.
5. Nest constructs `LocalStrategy` because it appears in `providers`.
6. `PassportStrategy(Strategy)` registers this instance with Passport. The base local strategy calls itself `'local'`.
7. The controller route and its guard metadata are available for incoming requests.

A class can compile successfully and still never register if its module is not imported or its provider is missing.

### 4.2 The request path

```mermaid
sequenceDiagram
    participant Client
    participant Guard as LocalAuthGuard
    participant Local as passport-local
    participant Strategy as LocalStrategy.validate
    participant Auth as AuthService.validateUser
    participant DB as UsersService / database
    participant Route as AuthController.login
    Client->>Guard: POST /auth/login with JSON email/password
    Guard->>Local: passport.authenticate('local', callback)
    Local->>Local: Extract configured fields
    Local->>Strategy: email, password
    Strategy->>Auth: validateUser({ email, password })
    Auth->>DB: findByEmail(email)
    DB-->>Auth: User or null
    Note over Auth: Current bug: password is never compared
    Auth-->>Strategy: User or null
    Strategy-->>Guard: Successful user, or error through wrapper
    Guard->>Guard: handleRequest; assign req.user
    Guard->>Route: Continue if successful
    Route-->>Client: AuthService.login(req.user) result
```

The Nest adapter maps the returned strategy result onto the request. Configuring `usernameField: 'email'` changes the extracted field; the verification method still receives positional arguments. [Nest Passport integration](https://docs.nestjs.com/recipes/passport).

### 4.3 Values at each boundary

| Point              | Example value                                                       | Trust level                                                   |
| ------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------- |
| Incoming body      | `{ email: 'Learner@Example.test', password: 'a submitted secret' }` | Entirely untrusted                                            |
| Local extraction   | Two runtime values named email and password                         | Still untrusted; extraction is not DTO validation             |
| Normalized lookup  | `learner@example.test`                                              | Suitable lookup key after shape checks; not proof of identity |
| Database result    | A `User` entity, usually without hidden `password`                  | Account record; identity still needs credential verification  |
| Verified principal | `{ id, email, firstName, lastName }`                                | Authenticated for this request after proper checks            |
| Signed token       | `header.payload.signature`                                          | A bearer credential; must be verified on subsequent requests  |

### 4.4 Failure branches matter as much as success

- Missing email/password: local extraction can fail **before** your strategy's `validate()` runs.
- Unknown email: your service returns `null`; the strategy throws an unauthorized exception.
- Wrong nonempty password: the **current service incorrectly returns the account**.
- Database outage: the lookup rejects; the wrapper forwards the exception, and the guard throws it. Do not convert every outage into “wrong password.”
- Successful local check: the guard makes `req.user` available. It does not automatically create your JWT.

In the installed local package, missing credentials carry a suggested status of 400. The installed Nest guard's default `handleRequest()` ignores that status and throws `UnauthorizedException` when no user exists, normally resulting in **401**. A deliberate pre-authentication input validator can instead reject malformed bodies with **400**.

### 4.5 Why a DTO does not automatically protect this flow

The relevant Nest order is middleware → guards → interceptors before handler → pipes → controller/service → interceptors after handler. Thus a parameter `ValidationPipe` runs after a Passport guard has already tried authentication. [Nest request lifecycle](https://docs.nestjs.com/faq/request-lifecycle).

Your `LoginDto` is a class with decorator metadata, but `{ email, password }` in the strategy is a plain object. Passing it to a method typed `LoginDto` does not instantiate the class or run its decorators. The current `main.ts` also has no global validation pipe.

To validate before a local guard, put explicit validation in an earlier guard/middleware or inside the credential-validation boundary. Chapter 7 shows an explicit guard that also prevents the local strategy's query-string fallback.

## 5. Every line of the current integration

The following blocks are literal snapshots. Line numbers refer to each linked file **at inspection time**. If you edit the application later, trust the symbols and current source rather than stale line numbers.

For punctuation: a closing `}` ends the surrounding block; `);` closes a call; `})` commonly closes an options object and decorator call. Neither authenticates a user by itself. Blank lines are visual separation.

### 5.1 `auth.module.ts`

Source: [src/modules/auth/auth.module.ts](../src/modules/auth/auth.module.ts).

```text
  1 | import { Module } from '@nestjs/common';
  2 | import { AuthService } from './auth.service';
  3 | import { AuthController } from './auth.controller';
  4 | import { UsersModule } from '../users/users.module';
  5 | import { PassportModule } from '@nestjs/passport';
  6 | import { LocalStrategy } from './strategies/local.strategy';
  7 |
  8 | @Module({
  9 |   imports: [UsersModule, PassportModule],
 10 |   controllers: [AuthController],
 11 |   providers: [AuthService, LocalStrategy],
 12 | })
 13 | export class AuthModule {}
```

| Line | Explanation                                                                                                |
| ---- | ---------------------------------------------------------------------------------------------------------- |
| 1    | Imports the decorator that describes a Nest module.                                                        |
| 2    | Imports the application service token/class used for dependency injection or registration.                 |
| 3    | Imports the HTTP controller that this module owns.                                                         |
| 4    | Imports the module exporting UsersService, so AuthService can inject it.                                   |
| 5    | Imports the Nest integration module; this alone does not choose or construct LocalStrategy.                |
| 6    | Imports your concrete strategy class for provider registration.                                            |
| 7    | Blank line: separates related statements; no runtime effect.                                               |
| 8    | Starts Nest module metadata. The arrays below describe dependency visibility and route ownership.          |
| 9    | Makes the users module and Passport integration available in this module context.                          |
| 10   | Asks Nest to construct the controller and register its decorated routes.                                   |
| 11   | Constructs these providers. Constructing LocalStrategy is what registers the local strategy with Passport. |
| 12   | Closes the decorator configuration object and decorator call.                                              |
| 13   | Exports the module class. AppModule imports it to include this dependency graph.                           |

### 5.2 `local-auth.guard.ts`

Source: [src/modules/auth/guards/local-auth.guard.ts](../src/modules/auth/guards/local-auth.guard.ts).

```text
  1 | import { Injectable } from '@nestjs/common';
  2 | import { AuthGuard } from '@nestjs/passport';
  3 |
  4 | @Injectable()
  5 | export class LocalAuthGuard extends AuthGuard('local') {}
```

| Line | Explanation                                                                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Imports the Nest provider decorator; this import does not instantiate a provider.                                                                                                           |
| 2    | Imports a class factory, not an already-created local guard.                                                                                                                                |
| 3    | Blank line: separates related statements; no runtime effect.                                                                                                                                |
| 4    | Adds Nest injectable metadata. Nest can resolve constructor dependencies when this class is registered/used in its dependency graph.                                                        |
| 5    | Calls AuthGuard with the registered strategy name, then inherits its canActivate/handleRequest methods. Empty braces do not mean empty behavior. The name must match Passport registration. |

### 5.3 `local.strategy.ts`

Source: [src/modules/auth/strategies/local.strategy.ts](../src/modules/auth/strategies/local.strategy.ts).

```text
  1 | // auth/passport/local.strategy.ts
  2 |
  3 | import { Strategy } from 'passport-local';
  4 | import { PassportStrategy } from '@nestjs/passport';
  5 | import { Injectable, UnauthorizedException } from '@nestjs/common';
  6 | import { AuthService } from '../auth.service';
  7 |
  8 | @Injectable()
  9 | export class LocalStrategy extends PassportStrategy(Strategy) {
 10 |   constructor(private authService: AuthService) {
 11 |     super({ usernameField: 'email' }); // Use 'email' as the username field
 12 |   }
 13 |
 14 |   async validate(email: string, password: string): Promise<any> {
 15 |     const user = await this.authService.validateUser({ email, password });
 16 |     if (!user) {
 17 |       throw new UnauthorizedException('Invalid email or password');
 18 |     }
 19 |     return user; // Attach user to request object
 20 |   }
 21 | }
```

| Line | Explanation                                                                                                                                                                                    |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | A location comment only; the actual file lives under src/modules/auth/strategies.                                                                                                              |
| 2    | Blank line: separates related statements; no runtime effect.                                                                                                                                   |
| 3    | Imports the local credential extraction strategy. A Strategy from passport-jwt would have different options and validate arguments.                                                            |
| 4    | Imports the adapter factory that connects a Passport verify callback to your validate method.                                                                                                  |
| 5    | Imports dependency-injection metadata and the exception normally rendered as HTTP 401.                                                                                                         |
| 6    | Imports the application credential-validation dependency.                                                                                                                                      |
| 7    | Blank line: separates related statements; no runtime effect.                                                                                                                                   |
| 8    | Adds Nest injectable metadata. Nest can resolve constructor dependencies when this class is registered/used in its dependency graph.                                                           |
| 9    | Builds a Nest-adapted subclass of the local strategy. Without an explicit name, passport-local supplies local.                                                                                 |
| 10   | Nest injects AuthService. TypeScript stores it as this.authService.                                                                                                                            |
| 11   | Configures extraction of email instead of username. passwordField remains password. The installed local strategy also falls back to query parameters; Chapter 7 deliberately blocks that path. |
| 12   | Closes the surrounding method, conditional, or class block shown above.                                                                                                                        |
| 13   | Blank line: separates related statements; no runtime effect.                                                                                                                                   |
| 14   | Called through the adapter after extraction. Arguments are positional runtime values; these types do not validate them. Promise<any> loses information about the returned principal.           |
| 15   | Creates a plain object and waits for the service. No class-validator decorator runs merely because the object matches LoginDto structurally.                                                   |
| 16   | Checks for null or another falsy authentication result.                                                                                                                                        |
| 17   | Rejects the promise. The adapter passes the exception through Passport to the guard, which throws it into Nest error handling.                                                                 |
| 18   | Closes the surrounding method, conditional, or class block shown above.                                                                                                                        |
| 19   | Returns the result to the adapter. More precisely, the guard later assigns this value to req.user; this line does not directly mutate the request.                                             |
| 20   | Closes the surrounding method, conditional, or class block shown above.                                                                                                                        |
| 21   | Closes the surrounding method, conditional, or class block shown above.                                                                                                                        |

### 5.4 `login.dto.ts`

Source: [src/modules/auth/dto/login.dto.ts](../src/modules/auth/dto/login.dto.ts).

```text
  1 | import { IsEmail, IsNotEmpty, IsString } from 'class-validator';
  2 |
  3 | export class LoginDto {
  4 |   @IsEmail()
  5 |   email: string;
  6 |   @IsString()
  7 |   @IsNotEmpty()
  8 |   password: string;
  9 | }
```

| Line | Explanation                                                                                                                   |
| ---- | ----------------------------------------------------------------------------------------------------------------------------- |
| 1    | Imports decorators that describe validation rules; an explicit validator or pipe must execute them.                           |
| 2    | Blank line: separates related statements; no runtime effect.                                                                  |
| 3    | Defines a runtime class to carry validation metadata. The current flow uses only its TypeScript shape.                        |
| 4    | Registers email-format validation metadata. This executes only when a validation mechanism is actually invoked.               |
| 5    | Declares a compile-time string property. It neither normalizes the value nor validates a network request.                     |
| 6    | Registers a runtime string check for class-validator; a TypeScript string annotation alone has no such effect.                |
| 7    | Registers a check against empty string, null and undefined. Whitespace-only strings are not rejected by this decorator alone. |
| 8    | Declares a compile-time password property; it does not hash, compare, or redact it.                                           |
| 9    | Closes the surrounding method, conditional, or class block shown above.                                                       |

### 5.5 `auth.service.ts`

Source: [src/modules/auth/auth.service.ts](../src/modules/auth/auth.service.ts).

```text
  1 | import { Injectable } from '@nestjs/common';
  2 | import { CreateAuthDto } from './dto/create-auth.dto';
  3 | import { UpdateAuthDto } from './dto/update-auth.dto';
  4 | import { UsersService } from '../users/users.service';
  5 | import { LoginDto } from './dto/login.dto';
  6 | import { User } from '../users/entities/user.entity';
  7 |
  8 | @Injectable()
  9 | export class AuthService {
 10 |   constructor(private usersService: UsersService) {}
 11 |   async validateUser(loginDto: LoginDto) {
 12 |     const user = await this.usersService.findByEmail(loginDto.email);
 13 |     if (!user) return null;
 14 |     return user;
 15 |   }
 16 |   login(user: User) {
 17 |     const payload = {
 18 |       sub: user.id,
 19 |       firstName: user.firstName,
 20 |       lastName: user.lastName,
 21 |     };
 22 |     const access_token = payload;
 23 |     return { message: 'Login successful', access_token };
 24 |   }
 25 |   create(createAuthDto: CreateAuthDto) {
 26 |     return 'This action adds a new auth';
 27 |   }
 28 |
 29 |   findAll() {
 30 |     return `This action returns all auth`;
 31 |   }
 32 |
 33 |   findOne(id: number) {
 34 |     return `This action returns a #${id} auth`;
 35 |   }
 36 |
 37 |   update(id: number, updateAuthDto: UpdateAuthDto) {
 38 |     return `This action updates a #${id} auth`;
 39 |   }
 40 |
 41 |   remove(id: number) {
 42 |     return `This action removes a #${id} auth`;
 43 |   }
 44 | }
```

| Line | Explanation                                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | Imports the Nest provider decorator; this import does not instantiate a provider.                                                    |
| 2    | Imports a generated CRUD input type; it is not the login credential DTO.                                                             |
| 3    | Imports a generated CRUD update DTO; it has no role in Passport credential verification.                                             |
| 4    | Imports the application user-query service used by authentication.                                                                   |
| 5    | Imports the input type. Using it in a signature is not runtime validation.                                                           |
| 6    | Imports the database entity type. A database entity is not automatically a safe response/principal.                                  |
| 7    | Blank line: separates related statements; no runtime effect.                                                                         |
| 8    | Adds Nest injectable metadata. Nest can resolve constructor dependencies when this class is registered/used in its dependency graph. |
| 9    | Defines your application authentication service, separate from Passport mechanics.                                                   |
| 10   | Receives and stores UsersService through Nest dependency injection.                                                                  |
| 11   | Begins application verification. This method name is your convention; Passport only knows the strategy validate method.              |
| 12   | Looks up the normalized email. The supplied password is never used anywhere in this method.                                          |
| 13   | Reports an expected failed lookup to the strategy.                                                                                   |
| 14   | BUG: returns success solely because the account exists. There must be password verification before this return.                      |
| 15   | Closes the surrounding method, conditional, or class block shown above.                                                              |
| 16   | Builds the login response after the guard succeeds. This application method is different from Passport request.logIn.                |
| 17   | Starts a plain JavaScript object intended to become token claims.                                                                    |
| 18   | Uses the subject claim name for the user UUID; an object property alone supplies no authenticity.                                    |
| 19   | Copies a display field. In a future JWT it would be visible to anyone holding the token and could become stale.                      |
| 20   | Copies another display field; consider keeping mutable profile data out of access tokens.                                            |
| 21   | Closes the object/type declaration and terminates the statement.                                                                     |
| 22   | BUG: assigns the object to another variable. No serialization, signing, expiry, or cryptographic verification is involved.           |
| 23   | Returns a JSON-serializable object. The property name access_token does not make its value a credential.                             |
| 24   | Closes the surrounding method, conditional, or class block shown above.                                                              |
| 25   | Generated CRUD stub. Its argument is unused; this is not registration.                                                               |
| 26   | Returns a literal string; creates neither a user nor a session.                                                                      |
| 27   | Closes the surrounding method, conditional, or class block shown above.                                                              |
| 28   | Blank line: separates related statements; no runtime effect.                                                                         |
| 29   | Generated stub, unrelated to current-user lookup.                                                                                    |
| 30   | Returns a static template string; no database work occurs.                                                                           |
| 31   | Closes the surrounding method, conditional, or class block shown above.                                                              |
| 32   | Blank line: separates related statements; no runtime effect.                                                                         |
| 33   | Generated numeric-id stub. Real user ids in this project are UUID strings.                                                           |
| 34   | Interpolates the number into text; it does not authenticate or load an account.                                                      |
| 35   | Closes the surrounding method, conditional, or class block shown above.                                                              |
| 36   | Blank line: separates related statements; no runtime effect.                                                                         |
| 37   | Generated stub; does not update credentials or verify old passwords.                                                                 |
| 38   | Returns a message with no persistence operation.                                                                                     |
| 39   | Closes the surrounding method, conditional, or class block shown above.                                                              |
| 40   | Blank line: separates related statements; no runtime effect.                                                                         |
| 41   | Generated stub; this is not logout or session revocation.                                                                            |
| 42   | Returns text; no session/token/account is removed.                                                                                   |
| 43   | Closes the surrounding method, conditional, or class block shown above.                                                              |
| 44   | Closes the surrounding method, conditional, or class block shown above.                                                              |

### 5.6 `auth.controller.ts`

Source: [src/modules/auth/auth.controller.ts](../src/modules/auth/auth.controller.ts).

```text
  1 | import {
  2 |   Body,
  3 |   Controller,
  4 |   Delete,
  5 |   Get,
  6 |   Param,
  7 |   Patch,
  8 |   Post,
  9 |   Request,
 10 |   UseGuards,
 11 | } from '@nestjs/common';
 12 | import { AuthService } from './auth.service';
 13 | import { CreateAuthDto } from './dto/create-auth.dto';
 14 | import { UpdateAuthDto } from './dto/update-auth.dto';
 15 | import { LocalAuthGuard } from './guards/local-auth.guard';
 16 |
 17 | @Controller('auth')
 18 | export class AuthController {
 19 |   constructor(private readonly authService: AuthService) {}
 20 |
 21 |   @Post('login')
 22 |   @UseGuards(LocalAuthGuard)
 23 |   login(@Request() req: any) {
 24 |     return this.authService.login(req.user);
 25 |   }
 26 |   @Post()
 27 |   create(@Body() createAuthDto: CreateAuthDto) {
 28 |     return this.authService.create(createAuthDto);
 29 |   }
 30 |
 31 |   @Get()
 32 |   findAll() {
 33 |     return this.authService.findAll();
 34 |   }
 35 |
 36 |   @Get(':id')
 37 |   findOne(@Param('id') id: string) {
 38 |     return this.authService.findOne(+id);
 39 |   }
 40 |
 41 |   @Patch(':id')
 42 |   update(@Param('id') id: string, @Body() updateAuthDto: UpdateAuthDto) {
 43 |     return this.authService.update(+id, updateAuthDto);
 44 |   }
 45 |
 46 |   @Delete(':id')
 47 |   remove(@Param('id') id: string) {
 48 |     return this.authService.remove(+id);
 49 |   }
 50 | }
```

| Line | Explanation                                                                                                             |
| ---- | ----------------------------------------------------------------------------------------------------------------------- |
| 1    | Starts a multi-line named import from Nest.                                                                             |
| 2    | Imports a decorator that injects parsed request body data into a handler argument.                                      |
| 3    | Imports the decorator establishing a shared route prefix.                                                               |
| 4    | Imports the HTTP DELETE route decorator.                                                                                |
| 5    | Imports the HTTP GET route decorator.                                                                                   |
| 6    | Imports the decorator for reading route parameters.                                                                     |
| 7    | Imports the HTTP PATCH route decorator.                                                                                 |
| 8    | Imports the HTTP POST route decorator.                                                                                  |
| 9    | Imports the Nest request-parameter decorator.                                                                           |
| 10   | Imports the decorator attaching guards to a handler/controller.                                                         |
| 11   | Completes the named import from Nest common APIs.                                                                       |
| 12   | Imports the application service token/class used for dependency injection or registration.                              |
| 13   | Imports a generated CRUD input type; it is not the login credential DTO.                                                |
| 14   | Imports a generated CRUD update DTO; it has no role in Passport credential verification.                                |
| 15   | Imports the named local authentication guard subclass.                                                                  |
| 16   | Blank line: separates related statements; no runtime effect.                                                            |
| 17   | Prefixes these routes with /auth. Current bootstrap adds no /api/v1 prefix.                                             |
| 18   | Defines the route-handler class.                                                                                        |
| 19   | Injects AuthService. readonly prevents field reassignment in TypeScript; it does not make the service object immutable. |
| 20   | Blank line: separates related statements; no runtime effect.                                                            |
| 21   | Registers POST /auth/login. Its default success status is 201 in the current implementation.                            |
| 22   | Runs local authentication before handler execution and before handler parameter pipes.                                  |
| 23   | Injects the request after guard success. any hides missing/incorrect req.user types.                                    |
| 24   | Passes the guard-produced user to the application response builder. Nest serializes the returned result.                |
| 25   | Closes the surrounding method, conditional, or class block shown above.                                                 |
| 26   | Maps POST at the controller prefix; this is the generated placeholder route, not /login.                                |
| 27   | Receives input for POST /auth, a generated placeholder endpoint.                                                        |
| 28   | Delegates to the placeholder create method; no real signup occurs.                                                      |
| 29   | Closes the surrounding method, conditional, or class block shown above.                                                 |
| 30   | Blank line: separates related statements; no runtime effect.                                                            |
| 31   | Maps the following handler to GET at the controller prefix. No Passport guard is applied here.                          |
| 32   | Handler for GET /auth; not a profile endpoint.                                                                          |
| 33   | Returns the placeholder service result.                                                                                 |
| 34   | Closes the surrounding method, conditional, or class block shown above.                                                 |
| 35   | Blank line: separates related statements; no runtime effect.                                                            |
| 36   | Maps a GET route with an id path parameter. This decorator does not authorize access.                                   |
| 37   | Reads the route id as a string.                                                                                         |
| 38   | Unary plus attempts numeric conversion. A UUID becomes NaN; this generated pattern does not fit actual user ids.        |
| 39   | Closes the surrounding method, conditional, or class block shown above.                                                 |
| 40   | Blank line: separates related statements; no runtime effect.                                                            |
| 41   | Maps PATCH with an id parameter; no local guard protects this generated handler.                                        |
| 42   | Reads path and body for the generated PATCH route.                                                                      |
| 43   | Calls the update stub after numeric coercion; not a password-change implementation.                                     |
| 44   | Closes the surrounding method, conditional, or class block shown above.                                                 |
| 45   | Blank line: separates related statements; no runtime effect.                                                            |
| 46   | Maps DELETE with an id parameter; no authentication is implied by the HTTP verb.                                        |
| 47   | Reads the path parameter for the generated DELETE route.                                                                |
| 48   | Calls the remove stub; it cannot log a user out.                                                                        |
| 49   | Closes the surrounding method, conditional, or class block shown above.                                                 |
| 50   | Closes the surrounding method, conditional, or class block shown above.                                                 |

### 5.7 `password.helper.ts`

Source: [src/common/helpers/password.helper.ts](../src/common/helpers/password.helper.ts).

```text
  1 | import * as argon2 from 'argon2';
  2 |
  3 | export interface PasswordHashOptions {
  4 |   memoryCost?: number;
  5 |   timeCost?: number;
  6 |   parallelism?: number;
  7 | }
  8 |
  9 | export class PasswordHelper {
 10 |   static hashPassword(
 11 |     password: string,
 12 |     options: PasswordHashOptions = {},
 13 |   ): Promise<string> {
 14 |     return argon2.hash(password, {
 15 |       type: argon2.argon2id,
 16 |       memoryCost: options.memoryCost ?? 19456,
 17 |       timeCost: options.timeCost ?? 2,
 18 |       parallelism: options.parallelism ?? 1,
 19 |     });
 20 |   }
 21 |
 22 |   static async comparePassword(
 23 |     password: string,
 24 |     hash: string,
 25 |   ): Promise<boolean> {
 26 |     try {
 27 |       return await argon2.verify(hash, password);
 28 |     } catch {
 29 |       return false;
 30 |     }
 31 |   }
 32 | }
```

| Line | Explanation                                                                                                                                           |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Imports the password-hashing library namespace.                                                                                                       |
| 2    | Blank line: separates related statements; no runtime effect.                                                                                          |
| 3    | Declares optional tuning settings. This interface disappears at runtime.                                                                              |
| 4    | Optional memory cost in KiB for Argon2.                                                                                                               |
| 5    | Optional number of Argon2 passes/iterations.                                                                                                          |
| 6    | Optional Argon2 lane count.                                                                                                                           |
| 7    | Closes the surrounding method, conditional, or class block shown above.                                                                               |
| 8    | Blank line: separates related statements; no runtime effect.                                                                                          |
| 9    | Defines a utility class with static methods; no injected instance is needed.                                                                          |
| 10   | Begins a class-level hashing method called as PasswordHelper.hashPassword(...).                                                                       |
| 11   | Accepts the plaintext password only for the duration of verification/hashing.                                                                         |
| 12   | Uses an empty options object if the caller provides none.                                                                                             |
| 13   | The hashing call returns a promise for an encoded Argon2 hash string.                                                                                 |
| 14   | Starts asynchronous hashing; the library generates a salt and encodes parameters into the result.                                                     |
| 15   | Selects the Argon2id variant.                                                                                                                         |
| 16   | Uses a supplied non-null value or 19,456 KiB (19 MiB). Nullish coalescing is not validation: zero would pass through.                                 |
| 17   | Defaults to two passes; benchmark changes under realistic login concurrency.                                                                          |
| 18   | Defaults to one lane.                                                                                                                                 |
| 19   | Closes the options object and the function call.                                                                                                      |
| 20   | Closes the surrounding method, conditional, or class block shown above.                                                                               |
| 21   | Blank line: separates related statements; no runtime effect.                                                                                          |
| 22   | Begins a class-level asynchronous verification method. Its argument order differs from argon2.verify.                                                 |
| 23   | Accepts the plaintext password only for the duration of verification/hashing.                                                                         |
| 24   | Receives the stored encoded hash as the second helper argument.                                                                                       |
| 25   | Resolves to success/failure rather than returning an account.                                                                                         |
| 26   | Starts an error-catching block around the Argon2 call.                                                                                                |
| 27   | Uses the hash first, plaintext second. await keeps a rejection inside this try/catch.                                                                 |
| 28   | Catches errors such as malformed hashes. This prevents accidental successful authentication, but also hides the error reason from the caller.         |
| 29   | Treats verification errors as a failed password check. Add sanitized operational metrics if corrupted stored hashes must be distinguished internally. |
| 30   | Closes the surrounding method, conditional, or class block shown above.                                                                               |
| 31   | Closes the surrounding method, conditional, or class block shown above.                                                                               |
| 32   | Closes the surrounding method, conditional, or class block shown above.                                                                               |

### 5.8 `user.entity.ts`

Source: [src/modules/users/entities/user.entity.ts](../src/modules/users/entities/user.entity.ts).

```text
  1 | import { Column, Entity, Index } from 'typeorm';
  2 | import { BaseEntity } from '../../../database/base.entity';
  3 |
  4 | @Entity('users')
  5 | export class User extends BaseEntity {
  6 |   @Column({ type: 'varchar', name: 'first_name' })
  7 |   firstName: string;
  8 |
  9 |   @Column({ type: 'varchar', name: 'last_name' })
 10 |   lastName: string;
 11 |
 12 |   @Column({ type: 'varchar', length: 320 })
 13 |   email: string;
 14 |
 15 |   @Index('uq_users_normalized_email', { unique: true })
 16 |   @Column({ type: 'varchar', name: 'normalized_email', length: 320 })
 17 |   normalizedEmail: string;
 18 |
 19 |   @Column({
 20 |     type: 'varchar',
 21 |     name: 'password',
 22 |     length: 255,
 23 |     nullable: true,
 24 |     select: false,
 25 |   })
 26 |   password: string | null;
 27 | }
```

| Line | Explanation                                                                                                                              |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Imports database mapping decorators.                                                                                                     |
| 2    | Imports the shared UUID/timestamp/soft-delete columns.                                                                                   |
| 3    | Blank line: separates related statements; no runtime effect.                                                                             |
| 4    | Maps this class to the users table.                                                                                                      |
| 5    | Inherits id, createdAt, updatedAt and deletedAt. id is a UUID string.                                                                    |
| 6    | Maps firstName to the first_name text column.                                                                                            |
| 7    | Declares the given-name property.                                                                                                        |
| 8    | Blank line: separates related statements; no runtime effect.                                                                             |
| 9    | Maps lastName to the last_name text column.                                                                                              |
| 10   | Declares the surname property.                                                                                                           |
| 11   | Blank line: separates related statements; no runtime effect.                                                                             |
| 12   | Maps the display email to a bounded varchar column.                                                                                      |
| 13   | Declares a compile-time string property. It neither normalizes the value nor validates a network request.                                |
| 14   | Blank line: separates related statements; no runtime effect.                                                                             |
| 15   | Declares database uniqueness for the normalized login identifier; applying the schema/migration is still necessary.                      |
| 16   | Maps the lookup key to normalized_email.                                                                                                 |
| 17   | Stores the application-normalized email used during lookup.                                                                              |
| 18   | Blank line: separates related statements; no runtime effect.                                                                             |
| 19   | Starts the password-column options.                                                                                                      |
| 20   | Stores the encoded value as text. The database does not hash it automatically.                                                           |
| 21   | The SQL column is literally password; this guide keeps that name in examples but stores only hashes there.                               |
| 22   | Sets storage length; ensure chosen encoded hash formats fit before migration.                                                            |
| 23   | Allows accounts without a local password, such as a future provider-only account.                                                        |
| 24   | Omits the column from ordinary TypeORM selects. Explicit addSelect is needed during login. It does not redact objects already in memory. |
| 25   | Closes the decorator configuration object and decorator call.                                                                            |
| 26   | Models a nullable property. Because hidden selects omit it, runtime reads may be undefined too; account for that in credential lookup.   |
| 27   | Closes the surrounding method, conditional, or class block shown above.                                                                  |

### 5.9 `users.module.ts`

Source: [src/modules/users/users.module.ts](../src/modules/users/users.module.ts).

```text
  1 | import { Module } from '@nestjs/common';
  2 | import { TypeOrmModule } from '@nestjs/typeorm';
  3 | import { User } from './entities/user.entity';
  4 | import { UsersService } from './users.service';
  5 |
  6 | @Module({
  7 |   imports: [TypeOrmModule.forFeature([User])],
  8 |   controllers: [],
  9 |   providers: [UsersService],
 10 |   exports: [UsersService],
 11 | })
 12 | export class UsersModule {}
```

| Line | Explanation                                                                                       |
| ---- | ------------------------------------------------------------------------------------------------- |
| 1    | Imports the decorator that describes a Nest module.                                               |
| 2    | Imports Nest integration for repository providers.                                                |
| 3    | Imports the entity whose repository will be registered.                                           |
| 4    | Imports the users service provider.                                                               |
| 5    | Blank line: separates related statements; no runtime effect.                                      |
| 6    | Starts Nest module metadata. The arrays below describe dependency visibility and route ownership. |
| 7    | Registers the injectable repository for this entity in the users module.                          |
| 8    | No users HTTP controller is currently owned by this module.                                       |
| 9    | Constructs and provides the users service.                                                        |
| 10   | Makes the provider visible to importing modules such as AuthModule.                               |
| 11   | Closes the decorator configuration object and decorator call.                                     |
| 12   | Exports the Nest module class.                                                                    |

### 5.10 Supporting user-service functions

Source: [users.service.ts](../src/modules/users/users.service.ts). These functions are ordinary application code called around Passport; Passport does not generate them.

| Function or statement                               | Detailed effect and authentication consequence                                                                                                                                                             |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@InjectRepository(User)`                           | Requests the repository token registered by `TypeOrmModule.forFeature([User])`. Missing that registration causes a dependency-injection error before requests run.                                         |
| `private readonly userRepository: Repository<User>` | Stores the injected repository. It queries/persists entity instances; it is not a password verifier.                                                                                                       |
| `create(createUserDto)`                             | Trims email, copies profile fields, computes lowercase `normalizedEmail`, copies the password or null, creates an entity, and saves it. **It currently does not hash the password.**                       |
| `email.trim()`                                      | Removes surrounding whitespace. Check runtime input type before calling it.                                                                                                                                |
| `email.toLowerCase()`                               | Implements this application's chosen account-identifier normalization policy. Use the same policy on creation, updates, and login; do not invent provider-specific dot/plus rewriting.                     |
| `password: createUserDto.password ?? null`          | Copies supplied text unchanged; nullish coalescing merely supplies null for absent input. It does not transform the password into a hash.                                                                  |
| `repository.create({...})`                          | Builds an entity in memory. No INSERT has happened yet.                                                                                                                                                    |
| `await repository.save(user)`                       | Writes the entity and waits for completion. Unique constraints may reject duplicate normalized emails. It does not call PasswordHelper automatically.                                                      |
| `return savedUser`                                  | Returns the in-memory saved entity, which may still contain its password field despite `select: false`. Map it to a safe response before sending it over HTTP.                                             |
| `findAll()`                                         | Loads ordinary user entities; the hidden password column is normally omitted. It does not provide authorization to list users.                                                                             |
| `findByEmail(email)`                                | Executes `findOneBy({ normalizedEmail: email.trim().toLowerCase() })`. Returns an entity or null, omits hidden password, and does no verification.                                                         |
| `findOne(id)`                                       | Queries a UUID string and throws `NotFoundException` if absent. This is suitable for some resource endpoints; using it directly in JWT validation can accidentally expose 404 instead of a deliberate 401. |
| `update(id, dto)`                                   | Loads the user, conditionally changes names/email/password, saves, and re-reads. Email normalization is updated together. Password is currently assigned unchanged.                                        |
| `field !== undefined` checks                        | Distinguish an omitted update field from a supplied value. Runtime validation must still reject disallowed types and values.                                                                               |
| `updateUserDto.password != null`                    | Deliberately matches neither null nor undefined. Any other supplied value reaches the assignment unless an earlier validator rejects it.                                                                   |
| `return this.findOne(id)` after save                | Re-reads without the hidden password column. This does not fix plaintext storage.                                                                                                                          |
| `remove(id)`                                        | Loads and soft-removes the row, then returns true. Ordinary queries generally exclude soft-deleted rows; custom queries using `withDeleted()` can change that.                                             |

`CreateUserDto` allows an optional password, which can support future provider-only accounts. A local signup route needs its own required-password policy. `BaseEntity` supplies a UUID primary key and a soft-delete timestamp. Neither class has a password-hashing hook in the inspected source.

### 5.11 Bootstrap and configuration lines that affect authentication

The current `bootstrap()` calls `NestFactory.create(AppModule)`, then listens on `process.env.PORT ?? 3000`. The default Express body parser is therefore available for normal JSON requests, but no explicit global `ValidationPipe`, Passport session middleware, CORS policy, or route prefix is configured there.

`AppModule` loads `ConfigModule.forRoot({ isGlobal: true, validationSchema: ... })`. Its **active inline schema** validates database settings and `NODE_ENV`. There is also a richer [env.validation.ts](../src/config/env.validation.ts), but this file is not imported into that `forRoot()` call. Editing the unused schema alone does not make JWT settings fail fast at startup.

## 6. Problems in this repository and repair order

These findings come from source inspection. They are not claims that a deployed instance was attacked or that a live database was inspected.

| Priority | Problem                                                | Why it happens                                             | Repair and proof                                                                                                                                                                 |
| -------- | ------------------------------------------------------ | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | Wrong nonempty passwords can succeed                   | `validateUser` returns an existing user without comparison | Retrieve the hash explicitly, verify it with Argon2, reject failure. Prove it with a known-user/wrong-password test.                                                             |
| 2        | User writes do not hash passwords                      | `create`/`update` copy the DTO value                       | Hash on each plaintext password write. Audit existing data securely and require resets where appropriate. Prove a persisted value differs from plaintext and verifies correctly. |
| 3        | Password omitted during normal login lookup            | Entity sets `select: false`                                | Add a dedicated credential lookup using `.addSelect('user.password')`; keep other reads unchanged.                                                                               |
| 4        | `access_token` is a plain object                       | Payload is never signed                                    | Inject JwtService, call `signAsync`, configure a matching JWT strategy, test tampering/expiry.                                                                                   |
| 5        | Input decorators are not executed                      | Plain object plus no earlier validator                     | Validate before the local guard and require body credentials. Reject arrays/objects and query-only credentials.                                                                  |
| 6        | Unsafe result types                                    | `any` and full entities are passed through                 | Define a principal and explicitly pick fields. Check responses and `req.user` for absent secrets.                                                                                |
| 7        | JWT environment validation is inactive                 | Separate schema is not connected                           | Extend the schema actually used in AppModule; use `getOrThrow` where secrets are required.                                                                                       |
| 8        | Generated auth endpoints mislead readers               | CRUD generator stubs remain                                | Remove/replace deliberately when implementing real auth routes. Their numeric IDs also do not match UUID users.                                                                  |
| 9        | Auth unit-test providers are incomplete                | AuthService now needs UsersService                         | Supply a mock UsersService. With the proposed code, also mock JwtService.                                                                                                        |
| 10       | Future session/revocation expectations are unsupported | Packages/docs exist without runtime implementation         | Choose persistence design and implement its actual storage, guards, and tests.                                                                                                   |

### A safe order for learning the fixes

1. Define the safe principal and explicit credential lookup.
2. Hash passwords on creation and password change; handle existing accounts deliberately.
3. Verify passwords and add negative tests.
4. Validate login input before Passport extracts credentials.
5. Add signed access tokens and a JWT-protected profile route.
6. Add refresh/session lifecycle, authorization, abuse limits and production checks according to requirements.

Do not “fix” verification by comparing plaintext database values or by accepting either plaintext or hashes indefinitely. That preserves the original storage weakness. In a learning database, create fresh disposable fixtures through the corrected hashing path. For real accounts, handle remediation and password resets through a controlled process.

## 7. A complete local credential boundary

The following proposed files form one coherent learning implementation when combined with Chapter 8. They keep your current SQL column name `password`, but that column must hold **only an encoded password hash or null**. A rename to `passwordHash` can improve clarity later, with a migration.

This example implements local login plus short-lived access JWTs. It deliberately identifies the additional production lifecycle work in Chapters 12 and 19. It does not claim to implement the full target in `13-auth.md`.

### 7.1 A safe principal

**New file:** `src/modules/auth/auth-user.ts`.

```ts
import type { Request } from 'express'; // A type-only import; no runtime dependency initialization.
import type { User } from '../users/entities/user.entity'; // Entity shape used as input.

export interface AuthUser {
  // The identity available to downstream application code.
  id: string; // Stable local account UUID.
  email: string; // Useful profile identifier, not proof by itself.
  firstName: string; // Profile field for this example's /auth/me response.
  lastName: string; // Profile field for this example's /auth/me response.
}

export type AuthenticatedRequest = Request & { user: AuthUser }; // Use only after a guard.

export function toAuthUser(user: User): AuthUser {
  // Explicitly project a DB entity.
  return {
    // An allowlist avoids leaking future sensitive entity fields.
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
  };
}
```

An intersection type says the authenticated request has both ordinary Express request members and a required `user`. The type does not execute a guard. Using this type on an unguarded route would assert something the runtime has not established.

Why explicitly pick fields instead of `const { password, ...user } = entity`? Removing one known secret can accidentally expose a later-added secret. An allowlist makes the intended response contract visible.

### 7.2 Read credentials only where needed

**Add inside the existing `UsersService` class:**

```ts
findForAuthentication(email: string): Promise<User | null> { // Dedicated sensitive lookup.
  return this.userRepository // Use the already-injected repository.
    .createQueryBuilder('user') // Assign the SQL/entity alias used below.
    .addSelect('user.password') // Opt in to the hidden password column for this query only.
    .where('user.normalizedEmail = :email', { // Bind data through a parameter.
      email: email.trim().toLowerCase(), // Match the application's signup normalization.
    })
    .getOne(); // Execute; resolve with an entity or null.
}

findForPrincipal(id: string): Promise<User | null> { // JWT/session revalidation lookup.
  return this.userRepository.findOneBy({ id }); // Return null on absence, without resource-style 404.
}
```

The alias `user` in `.addSelect('user.password')` must match the query-builder alias. `password` is the entity property. Use parameter binding instead of string interpolation for email input. Ordinary queries exclude soft-deleted rows unless you explicitly request them; preserve that behavior for authentication.

A later active/suspended-account field belongs in these eligibility checks. The inspected entity has no such field, so the example does not reference one that cannot compile.

### 7.3 Hash on every plaintext password write

**Add this import to `UsersService`:**

```ts
import { PasswordHelper } from '../../common/helpers/password.helper';
```

**Replace the password property in `create()`'s `repository.create({...})` object:**

```ts
password: createUserDto.password == null // No local password for a provider-only account.
  ? null
  : await PasswordHelper.hashPassword(createUserDto.password), // Store encoded Argon2id only.
```

**Replace the password assignment in `update()`'s existing conditional:**

```ts
if (updateUserDto.password != null) {
  // An omitted password leaves the current hash alone.
  user.password = await PasswordHelper.hashPassword(updateUserDto.password); // Hash new plaintext.
}
```

These are context-specific replacement fragments, not full files. Keep hashing at one intentional boundary. Do not add a second entity hook that hashes an already-hashed value again. A password-change endpoint must separately authenticate the action and apply any current-password/recent-login requirements. A general profile DTO should not silently permit password changes.

After `save`, return `toAuthUser(savedUser)` at an appropriate response boundary. A `select: false` column can still exist on the object you just saved.

Argon2id with 19 MiB memory, two iterations and one lane is one baseline profile documented by OWASP. Your helper uses those defaults. Benchmark on deployment hardware and under concurrent logins before increasing cost or setting rate limits. [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).

### 7.4 Define the login input contract

**Replace:** `src/modules/auth/dto/login.dto.ts`.

```ts
import { IsEmail, IsNotEmpty, IsString, MaxLength } from 'class-validator'; // Runtime rules.

export class LoginDto {
  // Must be instantiated and validated to execute these rules.
  @IsString() // Reject arrays, numbers and objects.
  @IsEmail() // Require an email-shaped identifier.
  @MaxLength(320) // Keep the identifier within the storage limit.
  email: string;

  @IsString() // A password must be text.
  @IsNotEmpty() // Reject the empty string, null and undefined.
  @MaxLength(128) // Matches the existing account-creation upper limit in this repository.
  password: string;
}
```

Do not trim, lowercase, or silently truncate the password. Spaces and case can be intentional parts of it. The email lookup normalizes email separately. This validator rejects email with surrounding whitespace; if you want to accept that input, add an explicit email-only transform and test the contract.

Do not apply a new signup minimum length to every login automatically: an account with an older accepted password must still have a migration/reset path. The maximum here reflects this project's existing 128-character registration limit; revisit it if historical accounts used a different policy. Also limit HTTP request body size to bound work before field validation.

### 7.5 Run validation before Passport

**New file:** `src/modules/auth/guards/login-input.guard.ts`.

```ts
import { BadRequestException, Injectable } from '@nestjs/common'; // Runtime Nest APIs.
import type { CanActivate, ExecutionContext } from '@nestjs/common'; // Compile-time contracts.
import type { Request } from 'express'; // Express request shape.
import { plainToInstance } from 'class-transformer'; // Creates a DTO instance.
import { validate } from 'class-validator'; // Explicitly runs its decorators.
import { LoginDto } from '../dto/login.dto'; // The accepted login body.

@Injectable()
export class LoginInputGuard implements CanActivate {
  // Runs before LocalAuthGuard.
  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Nest awaits the result.
    const req = context.switchToHttp().getRequest<Request>(); // Get this HTTP request.
    const body: unknown = req.body; // Treat network data as unknown.
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      // Require an object body.
      throw new BadRequestException('Invalid login body'); // Do not reflect submitted values.
    }
    const dto = plainToInstance(LoginDto, body); // No implicit string conversion is enabled.
    const errors = await validate(dto, {
      // Execute property rules now, before Passport.
      whitelist: true, // Recognize only decorated input properties.
      forbidNonWhitelisted: true, // Reject extra properties instead of quietly accepting them.
      forbidUnknownValues: true, // Reject objects without appropriate validation metadata.
      validationError: { target: false, value: false }, // Keep secrets out of error structures.
    });
    if (errors.length > 0) {
      // Any failed rule stops authentication.
      throw new BadRequestException('Invalid login body'); // Fixed, non-secret error response.
    }
    req.body = dto; // Both required fields now exist in the body; no query fallback is needed.
    return true; // Permit the next guard to run, not an authentication success by itself.
  }
}
```

`@UseGuards(LoginInputGuard, LocalAuthGuard)` is the explicit ordering used later. A query-only login request fails this first guard because required body fields are missing. This matters because the installed `passport-local` falls back to `req.query`; passwords in URLs can be retained in access logs and browser history.

A global `ValidationPipe` remains useful for ordinary DTO-based endpoints, but does not replace this earlier login boundary. If another route invokes LocalAuthGuard without LoginInputGuard, it does not inherit this body's validation guarantees. Keep the pair together, compose a decorator, or move validation into a shared boundary as the app grows.

### 7.6 A typed local strategy

**Replace:** `src/modules/auth/strategies/local.strategy.ts`.

```ts
import { Injectable, UnauthorizedException } from '@nestjs/common'; // Provider and failure response.
import { PassportStrategy } from '@nestjs/passport'; // Nest callback adapter.
import { Strategy } from 'passport-local'; // Email/password mechanism after field configuration.
import { AuthService } from '../auth.service'; // Application credential checks.
import type { AuthUser } from '../auth-user'; // Safe authenticated principal.

@Injectable()
export class LocalStrategy extends PassportStrategy(Strategy, 'local') {
  // Explicit registry name.
  constructor(private readonly authService: AuthService) {
    // Inject the verification service.
    super({ usernameField: 'email', passwordField: 'password' }); // Map body field names.
  }

  async validate(email: string, password: string): Promise<AuthUser> {
    // Called after extraction.
    const user = await this.authService.validateUser({ email, password }); // Verify credentials.
    if (!user) {
      // Expected failure, whether unknown account or wrong secret.
      throw new UnauthorizedException('Invalid email or password'); // Same public message.
    }
    return user; // The Nest guard assigns this safe object to req.user.
  }
}
```

`AuthGuard('local')` matches the explicit `'local'` here. The TypeScript class could be renamed and still work if the registry name remains the same. Returning `{ user }` would instead make `req.user` contain a nested object with a `user` property; return the principal shape you intend.

### 7.7 Credential validation and token issuance service

**Replace the learning implementation of:** `src/modules/auth/auth.service.ts`. This removes the generated CRUD stubs, so use the matching controller from Chapter 8. All imports are included.

```ts
import { Injectable } from '@nestjs/common'; // Nest provider metadata.
import { JwtService } from '@nestjs/jwt'; // Signing service configured by AuthModule.
import { PasswordHelper } from '../../common/helpers/password.helper'; // Argon2 utility.
import { UsersService } from '../users/users.service'; // Database access dependency.
import { toAuthUser } from './auth-user'; // Explicit safe projection.
import type { AuthUser } from './auth-user'; // Principal contract.
import type { LoginDto } from './dto/login.dto'; // Compile-time input shape.

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService, // Provided/exported by UsersModule.
    private readonly jwtService: JwtService, // Provided by configured JwtModule.
  ) {}

  async validateUser(loginDto: LoginDto): Promise<AuthUser | null> {
    // Credential boundary.
    if (
      typeof loginDto.email !== 'string' ||
      typeof loginDto.password !== 'string'
    ) {
      return null; // Defend internal callers that bypass the HTTP validation guard.
    }
    const user = await this.usersService.findForAuthentication(loginDto.email); // Includes hash.
    if (
      !user ||
      typeof user.password !== 'string' ||
      user.password.length === 0
    ) {
      return null; // Unknown account, missing hash, or provider-only account cannot use local login.
    }
    const valid = await PasswordHelper.comparePassword(
      loginDto.password,
      user.password,
    );
    if (!valid) {
      // Never treat the mere existence of an account as authentication.
      return null;
    }
    return toAuthUser(user); // No password/hash enters req.user.
  }

  async login(user: AuthUser): Promise<{ access_token: string }> {
    // Runs after local success.
    const access_token = await this.jwtService.signAsync({ sub: user.id }); // Config adds expiry etc.
    return { access_token }; // Return the signed compact token string, not its payload object.
  }
}
```

The lookup and Argon2 verification are awaited. A forgotten `await` on `comparePassword()` leaves a truthy Promise object, which can accidentally authorize every password. The explicit boolean branch avoids that mistake.

This teaching version returns quickly for unknown accounts and missing hashes. That can produce timing differences compared with a real Argon2 verification. For a production login flow, consider verifying a precomputed dummy hash with the same cost on those negative paths, in addition to generic messages and throttling. Generate that dummy hash once under controlled configuration; do not generate it for every failed request. No timing mitigation eliminates the need to control abuse and benchmark load.

## 8. Issue and verify access JWTs

### 8.1 There are two independent paths

```text
POST /auth/login
  body -> input guard -> local strategy -> password verification -> JwtService.signAsync

GET /auth/me
  Authorization header -> JWT strategy -> cryptographic checks -> account lookup -> req.user
```

The first route issues a credential. The second verifies a presented credential. Installing `passport-jwt` does not create tokens; calling `JwtService.signAsync` does not attach a guard to any route.

### 8.2 Make configuration required at startup

Add these entries to the **active Joi schema in `AppModule`**, or refactor to a shared schema and actually import it:

```ts
JWT_ACCESS_SECRET: Joi.string().min(32).required(), // Require configured signing material.
JWT_ISSUER: Joi.string().required(), // Exact issuer identifier used by signer and verifier.
JWT_AUDIENCE: Joi.string().required(), // Exact identifier of the intended API recipient.
```

A minimum character length is only a coarse check; use a cryptographically random secret. For local development, generate one with `openssl rand -hex 32`, then store it in a gitignored environment file. Do not paste it into a controller, commit it, or log it.

Use the same issuer/audience settings in both directions, for example `JWT_ISSUER=open-form-auth` and `JWT_AUDIENCE=open-form-api`. An issuer is an identifier; it need not be a live URL in this example. An audience distinguishes a credential meant for this API from one intended for a different recipient.

### 8.3 Configure the module and register the strategy

**Replace:** `src/modules/auth/auth.module.ts`.

```ts
import { Module } from '@nestjs/common'; // Module metadata.
import { ConfigModule, ConfigService } from '@nestjs/config'; // Environment configuration.
import { JwtModule } from '@nestjs/jwt'; // Provides configured JwtService.
import { PassportModule } from '@nestjs/passport'; // Nest Passport integration.
import { UsersModule } from '../users/users.module'; // Exports UsersService.
import { AuthController } from './auth.controller'; // Routes from section 8.5.
import { AuthService } from './auth.service'; // Credential checks and token issuance.
import { LoginInputGuard } from './guards/login-input.guard'; // Early body validation.
import { LocalAuthGuard } from './guards/local-auth.guard'; // Existing local guard.
import { JwtAuthGuard } from './guards/jwt-auth.guard'; // New bearer guard.
import { LocalStrategy } from './strategies/local.strategy'; // Local strategy provider.
import { JwtStrategy } from './strategies/jwt.strategy'; // JWT strategy provider.

@Module({
  imports: [
    UsersModule,
    PassportModule.register({ session: false }), // Explicitly choose this token-based flow.
    JwtModule.registerAsync({
      // Build signing options through dependency injection.
      imports: [ConfigModule], // Make configuration available in the dynamic module.
      inject: [ConfigService], // Supply this dependency to the factory below.
      useFactory: (config: ConfigService) => ({
        // Return module options at startup.
        secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'), // Required shared signing key.
        signOptions: {
          algorithm: 'HS256' as const, // Explicit symmetric signing algorithm.
          expiresIn: 900, // Numeric seconds: 15 minutes. Avoid ambiguous numeric strings.
          issuer: config.getOrThrow<string>('JWT_ISSUER'), // Adds iss.
          audience: config.getOrThrow<string>('JWT_AUDIENCE'), // Adds aud.
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    LocalStrategy,
    JwtStrategy,
    LoginInputGuard,
    LocalAuthGuard,
    JwtAuthGuard,
  ],
  exports: [JwtAuthGuard, PassportModule], // Useful when other feature modules use this guard.
})
export class AuthModule {}
```

`session: false` controls Passport login-session behavior; it does not create JWTs, revoke JWTs, or prohibit your application from later storing refresh-token records. The installed Nest adapter already defaults to false; writing it explicitly documents the architecture.

For routes in another feature module, import AuthModule as needed for exported providers. Avoid importing AuthModule back into UsersModule while AuthModule imports UsersModule; that creates a circular dependency. Move shared policies/providers into a smaller module when necessary.

### 8.4 Verify the access token and build a current principal

**New file:** `src/modules/auth/strategies/jwt.strategy.ts`.

```ts
import { Injectable, UnauthorizedException } from '@nestjs/common'; // Provider and failure response.
import { ConfigService } from '@nestjs/config'; // Required verification configuration.
import { PassportStrategy } from '@nestjs/passport'; // Adapter from verify callback to validate.
import { ExtractJwt, Strategy } from 'passport-jwt'; // Bearer extraction and JWT verification.
import { isUUID } from 'class-validator'; // Runtime UUID shape check for the database id.
import { UsersService } from '../../users/users.service'; // Current account lookup.
import { toAuthUser } from '../auth-user'; // Safe projection.
import type { AuthUser } from '../auth-user'; // Returned principal type.

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService,
    private readonly usersService: UsersService,
  ) {
    super({
      // The base strategy verifies before calling validate.
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(), // Read Authorization: Bearer ...
      secretOrKey: config.getOrThrow<string>('JWT_ACCESS_SECRET'), // Match the signer.
      algorithms: ['HS256'], // Restrict acceptable algorithms explicitly.
      issuer: config.getOrThrow<string>('JWT_ISSUER'), // Require expected iss.
      audience: config.getOrThrow<string>('JWT_AUDIENCE'), // Require expected aud.
      ignoreExpiration: false, // Check exp when present.
    });
  }

  async validate(payload: unknown): Promise<AuthUser> {
    // Payload already passed crypto checks.
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new UnauthorizedException(); // Reject malformed application payload shape.
    }
    const claims = payload as Record<string, unknown>; // Narrow individual values below.
    if (typeof claims.sub !== 'string' || !isUUID(claims.sub)) {
      throw new UnauthorizedException(); // Prevent invalid UUID input reaching Postgres.
    }
    if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) {
      throw new UnauthorizedException(); // Require expiry; ignoreExpiration:false alone doesn't require exp.
    }
    const user = await this.usersService.findForPrincipal(claims.sub); // Recheck account presence.
    if (!user) {
      throw new UnauthorizedException(); // Deleted/missing account is no longer accepted.
    }
    return toAuthUser(user); // A current safe identity becomes req.user.
  }
}
```

`validate()` is not where you decode an untrusted bearer token yourself. In the installed `passport-jwt`, extraction and signature/claim verification run first. Invalid or expired tokens can fail without ever reaching your breakpoint inside `validate()`.

The library checks expiration if an `exp` claim exists; this example also requires the claim explicitly. The UUID check prevents malformed signed subjects from generating database syntax errors. Account lookup allows deletion to take effect before token expiry. It still does not implement per-session revocation, suspension fields, password-change invalidation, or token versioning; add the relevant state checks when those features exist.

The strategy's `jwtFromRequest`, `secretOrKey`, algorithm, issuer, audience and expiration options are documented in the [Passport JWT reference](https://www.passportjs.org/packages/passport-jwt/).

**New file:** `src/modules/auth/guards/jwt-auth.guard.ts`.

```ts
import { Injectable } from '@nestjs/common'; // Marks the guard for Nest injection.
import { AuthGuard } from '@nestjs/passport'; // Class factory wrapping Passport authentication.

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {} // Select the exact JWT registry name.
```

### 8.5 Login and a protected profile route

**Replace the learning implementation of:** `src/modules/auth/auth.controller.ts`.

```ts
import {
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common'; // HTTP APIs.
import { AuthService } from './auth.service'; // Credential issuance service.
import type { AuthenticatedRequest } from './auth-user'; // Guard-established request shape.
import { LoginInputGuard } from './guards/login-input.guard'; // Input checks first.
import { LocalAuthGuard } from './guards/local-auth.guard'; // Password verification second.
import { JwtAuthGuard } from './guards/jwt-auth.guard'; // Bearer verification on later requests.

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login') // POST /auth/login under current bootstrap.
  @HttpCode(200) // Explicit login response status, replacing Nest's POST default 201.
  @UseGuards(LoginInputGuard, LocalAuthGuard) // Listed order matters.
  login(@Req() req: AuthenticatedRequest) {
    return this.authService.login(req.user); // Nest waits for the returned promise.
  }

  @Get('me') // GET /auth/me: a new request must prove identity again.
  @UseGuards(JwtAuthGuard)
  me(@Req() req: AuthenticatedRequest) {
    return req.user; // A safe projection, not a password-bearing database entity.
  }
}
```

The login route is public with respect to existing bearer tokens but protected by input and local-credential guards. If you later install a global JWT guard, it must explicitly skip the login route; otherwise someone needs an access token before they can obtain one.

### 8.6 Manual verification after applying the proposed implementation

Prerequisites: application builds, a disposable account exists with a valid stored Argon2 hash, the database is available, JWT configuration is set, and the app is running. The current scaffold does not expose a working signup endpoint, so use a controlled fixture or implement registration first. Do not assume `POST /auth` creates an account.

```bash
# Substitute a disposable fixture account; keep real credentials out of shell history.
curl -i http://localhost:3000/auth/login \
  -H 'Content-Type: application/json' \
  --data '{"email":"learner@example.test","password":"learning-password-123"}'

# Must return 401 even though the email exists.
curl -i http://localhost:3000/auth/login \
  -H 'Content-Type: application/json' \
  --data '{"email":"learner@example.test","password":"wrong-password"}'

# Must return 400 with LoginInputGuard enabled.
curl -i http://localhost:3000/auth/login \
  -H 'Content-Type: application/json' \
  --data '{"email":["learner@example.test"],"password":"wrong-password"}'

# Must return 401: no access token.
curl -i http://localhost:3000/auth/me

# Replace the placeholder with the signed token from the first successful response.
curl -i http://localhost:3000/auth/me \
  -H 'Authorization: Bearer <access_token>'
```

A successful login should return a string with three dot-separated parts. That shape is only a sanity check; a forged string can have the same shape. Prove verification by changing one character and observing rejection, and by using a signed expired token in a test.

## 9. What Passport and Nest do internally

This chapter is based on the **installed source**, not an assumption about what a guard probably does. Read these files in your editor with source stepping enabled. Never patch `node_modules` as the application fix; changes disappear on reinstall and can hide the real problem.

### 9.1 `PassportStrategy(Strategy, name)` builds a class

In `node_modules/@nestjs/passport/dist/passport/passport.strategy.js`, the exported factory returns a class extending the strategy you provided. Its constructor creates an asynchronous verify callback, passes that callback to the parent constructor, and registers the instance with a Passport instance.

Conceptual equivalent, simplified for explanation:

```ts
// Pseudocode: this explains the adapter; do not add it to your app.
function PassportStrategy(BaseStrategy, name) {
  return class extends BaseStrategy {
    constructor(...options) {
      const verify = async (...args) => {
        const done = args[args.length - 1]; // Passport supplies the completion callback last.
        try {
          const result = await this.validate(...args); // Your application hook.
          done(null, result); // Report a successful result or a falsy failed result.
        } catch (error) {
          done(error, null); // Preserve exceptions as errors.
        }
      };
      super(...options, verify); // Give the strategy its configuration and verify function.
      passport.use(name ?? this.name, this); // Register this constructed instance.
    }
  };
}
```

The actual installed implementation has extra behavior: if your `validate()` returns an array, it spreads that array into the arguments after `done(null, ...)`. This can support returning a user and `info`. It also optionally sets callback arity for strategies that inspect function length. Therefore returning an arbitrary array of users is not equivalent to returning one principal object.

The callback closure is created before the parent constructor finishes, but `this.validate` is accessed when the callback later runs. Your normal subclass dependency fields have been assigned by then. Do not call asynchronous authentication logic in a strategy constructor.

### 9.2 `passport.use()` stores a named strategy

The registry lookup is a string lookup. For your current base strategy, `this.name` is `'local'`. With an explicit second factory argument, Nest calls `passport.use(explicitName, instance)`.

Consequences:

- Renaming a class from `LocalStrategy` to `EmailStrategy` does not rename its registry key.
- `AuthGuard('email')` cannot find a strategy registered only as `'local'`.
- Registering another instance under the same name can replace the earlier entry in that Passport instance.
- Registering in a different Passport instance than the guard uses produces a missing-strategy symptom.
- Passport strategies are normally application-wide instances. Do not store per-request credentials on `this`.

### 9.3 `AuthGuard('local')` builds and memoizes a guard class

In `node_modules/@nestjs/passport/dist/auth.guard.js`, the exported `AuthGuard` is a memoized factory. It returns a Nest mixin class with these relevant methods:

| Method                                            | What it does in the installed adapter                                                                                         |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `canActivate(context)`                            | Combines options, obtains request/response, invokes Passport, runs `handleRequest`, assigns the resulting user, returns true. |
| `getRequest(context)`                             | By default calls `context.switchToHttp().getRequest()`.                                                                       |
| `getResponse(context)`                            | By default calls `context.switchToHttp().getResponse()`.                                                                      |
| `getAuthenticateOptions(context)`                 | Extension hook for per-request Passport options; default returns undefined.                                                   |
| `handleRequest(err, user, info, context, status)` | Throws `err` if present, otherwise throws unauthorized if no user, otherwise returns the user.                                |
| `logIn(request)`                                  | Wraps callback-based `request.logIn` in a promise. Used explicitly when establishing a Passport login session.                |

`canActivate()` merges defaults, module options, and per-request authentication options in that order. Defaults include `session: false` and `property: 'user'`. After successful handling, the guard writes to `request[configuredProperty]`.

This answers a common question precisely: **in this Nest integration, the guard performs the assignment that makes your returned principal available as `req.user`.**

### 9.4 The Nest guard supplies a custom Passport callback

The adapter wraps `passport.authenticate(type, options, callback)` in a promise. Inside its callback it stores `info` in `request.authInfo` and resolves the result of `handleRequest`. If `handleRequest` throws, the wrapper rejects the promise.

Supplying this custom callback changes Passport's normal success path. Passport hands control to the callback instead of automatically doing the ordinary success response/session flow. That is why merely enabling `session: true` does not make the Nest guard automatically call `req.logIn()` for you.

For a stateless local/JWT API, this behavior is useful: the guard establishes request identity and the controller decides what to return.

### 9.5 What the local strategy actually verifies

Read `node_modules/passport-local/lib/strategy.js`:

1. Constructor stores field names, verify callback, and `passReqToCallback`.
2. `authenticate(req, options)` looks for username/email and password in the body, then in the query string.
3. Falsy missing credentials trigger `fail(...)` immediately.
4. It calls the verify callback with `(username, password, verified)` or `(req, username, password, verified)`.
5. The `verified` function chooses `error`, `fail`, or `success` based on the callback result.

There is **no database query and no password hashing** in this strategy implementation. Those are supplied by your verify function, which Nest maps to `validate()`.

### 9.6 What the JWT strategy actually verifies

Read `node_modules/passport-jwt/lib/strategy.js`:

1. Constructor requires a token extractor and a key or key provider.
2. `authenticate()` invokes the extractor.
3. No token causes immediate failure.
4. It obtains the verification key.
5. It invokes its JWT verifier with the configured verification options.
6. A token verification error causes failure before your application validation.
7. Only a verified payload reaches the application's verify callback.
8. The callback result becomes strategy success, expected failure, or error.

`secretOrKeyProvider(req, rawToken, done)` is an advanced extension for dynamic keys. Unverified token headers may help select from a trusted key set, but they must not authorize arbitrary file reads, SQL fragments, or network requests. Key selection is followed by actual signature and claim verification.

### 9.7 The five strategy completion actions

Passport's authentication middleware provides actions on the per-request strategy object:

| Action                    | Meaning                                               | Typical mechanism                                   |
| ------------------------- | ----------------------------------------------------- | --------------------------------------------------- |
| `success(user, info)`     | Authentication established a user                     | Correct password or valid accepted JWT              |
| `fail(challenge, status)` | Authentication did not establish a user               | Missing token, wrong credentials                    |
| `error(err)`              | Something exceptional failed                          | Database failure or an application-thrown exception |
| `redirect(url, status)`   | Send the browser elsewhere to continue authentication | OAuth provider authorization page                   |
| `pass()`                  | Continue without setting a new authenticated user     | Session middleware when no login session exists     |

You usually do not call these from a Nest `validate()` method. Return a principal/null or throw, and let the adapter/strategy translate the outcome. A custom raw Passport strategy implements `authenticate()` and uses these methods directly.

## 10. Plain Express and the done callback

Understanding ordinary Passport makes Nest's adapter feel much less mysterious.

### 10.1 Raw local-strategy registration

The following is a **plain Express integration sketch**, not a Nest replacement file. `accounts` represents an application repository with `findForAuthentication(email)`, and `safeUser` projects safe fields. Provide these dependencies before using it. Add early input validation and throttling at the route boundary.

```js
const passport = require('passport'); // Shared authenticator/strategy registry.
const LocalStrategy = require('passport-local').Strategy; // Raw strategy constructor.
const argon2 = require('argon2'); // Hash verification library.

passport.use(
  'local',
  new LocalStrategy(
    // Register under a chosen lookup name.
    { usernameField: 'email' }, // Read email; password uses its default field name.
    async (email, password, done) => {
      // You write the callback Nest normally adapts for you.
      try {
        const user = await accounts.findForAuthentication(email); // Must explicitly select the hash.
        if (!user || typeof user.password !== 'string') {
          return done(null, false); // Expected failure; no principal.
        }
        const matches = await argon2.verify(user.password, password); // Hash first, input second.
        if (!matches) {
          return done(null, false); // Wrong password is not a database error.
        }
        return done(null, safeUser(user)); // Success with safe principal.
      } catch (err) {
        return done(err); // Tell Passport about operational failure.
      }
    },
  ),
);
```

`done` is a completion function supplied by Passport. Returning from this callback only ends your JavaScript function; calling `done` tells Passport the outcome. The `return` before `done` prevents subsequent statements from calling it a second time.

| Raw callback result       | Interpretation                 | Rough Nest counterpart                                                     |
| ------------------------- | ------------------------------ | -------------------------------------------------------------------------- |
| `done(null, user)`        | Success                        | `return user` from `validate()`                                            |
| `done(null, false)`       | Expected failed authentication | `return null/false`; default guard rejects                                 |
| `done(null, false, info)` | Failure plus internal detail   | Returning a supported tuple is possible; a custom guard may inspect `info` |
| `done(error)`             | Error                          | Throwing from `validate()`                                                 |

Do not both call `done` and return a user in an ordinary Nest `validate()` method. The adapter already calls `done` for you. Mixing the two styles can complete authentication twice.

### 10.2 Middleware order and a stateless route

Conceptual Express route after your body validator and strategy are configured:

```js
app.use(express.json()); // Parse JSON into req.body before credential extraction.
app.use(express.urlencoded({ extended: false })); // Parse HTML form bodies if you support them.
app.use(passport.initialize()); // Install Passport request helpers/integration.

app.post(
  '/login',
  validateLoginBody, // Application validator: implement it before using this sketch.
  passport.authenticate('local', { session: false }), // Reject failure or populate req.user.
  (req, res) => res.json({ user: req.user }), // Runs on success; this does not itself issue a JWT.
);
```

The installed Passport supports stateless authentication without requiring the explicit initialize middleware in every integration. Nevertheless, this is the conventional explicit Express setup. Nest's Passport guard handles its stateless path, so do not copy raw Express boilerplate into Nest simply because a tutorial includes it.

### 10.3 Custom authenticate callbacks transfer responsibility

When you write `passport.authenticate('local', options, callback)`, your callback owns success/failure response handling. If you want a persistent login session, call `req.logIn(user, callback)` and handle its errors before responding. If you want tokens, sign and return them through your application service. Nest's guard internally uses a custom callback for the same reason: it needs to integrate with Nest's request and exception flow.

A hanging request often means you forgot to call `done`, forgot to send a response from a custom callback, or forgot to call the next middleware. A “headers already sent” error often means two completion paths both ran.

## 11. Persistent login with server sessions

This is an **alternative persistence design** to the Chapter 8 access-token example. Learn it so you can choose and debug deliberately. The current application does not have `express-session` configured.

### 11.1 The two pieces of persistent state

With `express-session`, the browser normally stores an opaque session ID cookie. The server-side store holds the session data. Passport stores your chosen serialized identity inside that session; `deserializeUser` restores a principal on later requests. [Passport sessions](https://www.passportjs.org/concepts/authentication/sessions/).

```text
Browser cookie:       session identifier S
Server session store: S -> { passport: { user: 'local-user-uuid' }, ... }
Database:             local-user-uuid -> current account record
```

`serializeUser()` is not JSON.stringify of the entire response and is not JWT signing. It chooses the value stored as Passport's session identity. `deserializeUser()` turns that value back into the current authenticated principal.

### 11.2 Middleware setup and prerequisites

For a separate Express/Nest-session exercise, add `express-session` and its types to that exercise's dependencies. Select a supported production store with the concurrency/expiry behavior your app needs. The following is a **configuration fragment** with application-provided `sessionStore` and a validated `config` object:

```js
app.use(
  session({
    // Must run before Passport session restoration.
    name: 'openform.sid', // Cookie name; use the same name when clearing it.
    secret: config.sessionSecret, // High-entropy secret used to sign the session ID cookie.
    store: sessionStore, // Shared server-side persistence for multiple app instances.
    resave: false, // Appropriate when the selected store supports the expected touch behavior.
    saveUninitialized: false, // Avoid saving a brand-new untouched session.
    cookie: {
      httpOnly: true, // Browser JavaScript cannot directly read the cookie.
      secure: config.isProduction, // Require HTTPS in production.
      sameSite: 'lax', // Evaluate against your frontend topology and OAuth redirects.
      maxAge: 30 * 60 * 1000, // Example browser lifetime in milliseconds, not JWT seconds.
    },
  }),
);
app.use(passport.initialize()); // Add Passport request helpers.
app.use(passport.session()); // Restore a user from the session when available.
```

The default `MemoryStore` is for development and does not provide a production multi-process store. `express-session` stores session data on the server, and `cookie-parser` is not a prerequisite for it. For secure cookies behind a proxy, configure trust for the actual proxy topology so HTTPS is detected correctly. [Express session middleware](https://expressjs.com/en/resources/middleware/session/).

A cookie lifetime and store TTL must agree with your intended idle/absolute lifetime policy. `maxAge` alone does not define every server-side expiry and revocation rule.

### 11.3 Serialize and deserialize, line by line

**Raw Passport sketch using application-provided `accounts` and `safeUser`:**

```js
passport.serializeUser((user, done) => {
  // Called when establishing a login session.
  done(null, user.id); // Persist only the stable local identifier under session.passport.user.
});

passport.deserializeUser(async (id, done) => {
  // Called on requests carrying saved login state.
  try {
    const user = await accounts.findForPrincipal(id); // Query current account state.
    if (!user) {
      return done(null, false); // Missing/deleted account no longer yields a principal.
    }
    return done(null, safeUser(user)); // Restored request.user is a safe current identity.
  } catch (err) {
    return done(err); // Store/database failure is an operational error.
  }
});
```

Do not serialize the whole database entity, the password hash, or third-party tokens. Storing only an ID means later requests need a user lookup. Storing additional display fields reduces some lookups but introduces staleness. Decide which account-state checks must remain current even if profile data is cached.

In Nest, `PassportSerializer` from `@nestjs/passport` registers callbacks forwarding to your subclass's `serializeUser` and `deserializeUser` methods. Register that subclass as a provider. It is an adapter for these same two operations, not an independent session store.

### 11.4 The Nest session-login trap

For a Nest session-based local login you need all of these:

1. Session middleware before Passport session restoration.
2. `passport.initialize()` and `passport.session()` configured for the HTTP app.
3. A registered serializer/deserializer provider.
4. Passport module/guard options enabling session persistence.
5. After successful `super.canActivate(context)`, an explicit `await super.logIn(request)` to create the login session.
6. A separate protected-route guard that rejects when the restored request is unauthenticated.

This is an **algorithm sketch**, because exact guard typings and middleware imports depend on the chosen session setup. In the installed adapter `canActivate()` authenticates and assigns the user, but does not itself invoke its `logIn()` helper. Also, the helper uses the guard's module options; a per-request `session: true` authenticate option alone should not be assumed to configure that helper.

For a simple session guard, `req.isAuthenticated()` checks whether the request has a truthy principal. It does not cryptographically verify an arbitrary cookie itself. Correct middleware restoration must happen first.

The built-in Passport session strategy calls `pass()` when no login state exists. That allows public pages to render. Consequently installing `passport.session()` does **not** protect every route: a route-level guard must still reject unauthenticated access where required.

### 11.5 Session fixation and logout

The installed Passport 0.7 session manager regenerates the session during login and logout. Session regeneration gives the authenticated interaction a fresh session identifier. The login path also saves session state before completing, reducing redirect-before-save races.

`req.logout(callback)` removes Passport login state. Use a callback and handle errors; older tutorial code omitting the callback can fail with current Passport. Prefer a state-changing POST/DELETE logout route. [Passport logout](https://www.passportjs.org/concepts/authentication/logout/).

If your product intends to clear the entire session, call the session middleware's destroy operation after logout and clear the cookie with matching name/path/domain settings. Destroying everything also removes non-authentication session data, so make that a deliberate product choice. A protected cookie-authenticated logout endpoint needs CSRF protection just like other relevant state-changing routes.

### 11.6 Session debugging checklist

Follow the chain in order:

```text
Login accepted?
  -> req.logIn completed?
  -> serializeUser completed?
  -> server store write succeeded?
  -> Set-Cookie response header exists?
  -> browser accepted the cookie?
  -> browser sent Cookie on next request?
  -> shared store read succeeded?
  -> deserializeUser returned a principal?
  -> route guard checked that principal?
```

If login succeeds only on one server instance, check a shared store and consistent session secrets. If login is lost after a restart, inspect store persistence and key stability. If it fails only in a browser, inspect cookie rejection reasons, CORS credentials, domain/path, SameSite, Secure, and proxy HTTPS detection.

## 12. JWTs, refresh tokens and logout

### 12.1 What an access JWT contains

For an ordinary compact signed JWT, the three sections are header, payload and signature. The first two are Base64url-encoded JSON. Anyone holding the token can normally decode those parts, which is why passwords, private notes and provider credentials must not be included.

| Claim | Meaning                              | Validation decision                                                                                             |
| ----- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `sub` | Subject, commonly your local user ID | Require an expected shape and map to an acceptable account.                                                     |
| `iss` | Issuer                               | Compare to the configured trusted issuer.                                                                       |
| `aud` | Intended recipient(s)                | Require this API's configured audience.                                                                         |
| `exp` | Expiration time                      | NumericDate in seconds since Unix epoch; reject expired tokens and require the claim if your contract needs it. |
| `iat` | Issued-at time                       | Usually added by the signing library; not a replacement for expiry.                                             |
| `nbf` | Not-before time                      | Reject use before the permitted time, allowing only deliberate bounded clock tolerance.                         |
| `jti` | Token identifier                     | Useful only when your application gives it meaning, such as a revocation record.                                |
| `sid` | Application session identifier       | A custom application convention; check the corresponding record if you promise session revocation.              |

A decoded payload is not a verified payload. `jwt.decode()` is suitable for inspection, not authentication. Restrict algorithms and validate context-specific issuer/audience/token purpose to reduce substitution and algorithm-confusion risks. [JWT best current practices, RFC 8725](https://www.rfc-editor.org/rfc/rfc8725).

### 12.2 Symmetric versus asymmetric keys

With HS256, the same secret signs and verifies; every verifier that knows it can also mint tokens. This can be adequate inside one trusted backend boundary.

With an asymmetric algorithm such as RS256, the signer holds a private key and verifiers use a public key. That can separate issuance privileges from verification. Pin accepted algorithms and manage key rotation deliberately. Do not switch algorithms just to resolve a configuration error.

A key identifier such as `kid` can select among trusted keys. Treat it as untrusted routing input until verification; never construct arbitrary filesystem paths or fetch attacker-chosen URLs from it.

### 12.3 Token expiry does not equal logout

Deleting a token from browser memory stops that browser from presenting it. A copied token can remain valid until expiry unless the server checks revocation state.

Common designs:

| Design                            | Benefit                               | Cost/limitation                                                       |
| --------------------------------- | ------------------------------------- | --------------------------------------------------------------------- |
| Short access expiry only          | Simple verification                   | Stolen access tokens remain usable during the remaining lifetime.     |
| Check session ID on every request | Immediate session revocation          | Requires a store lookup/cache consistency policy.                     |
| Check account token version       | Revoke a user's older tokens together | Coarser than individual device/session revocation.                    |
| Token denylist by `jti`           | Individual token rejection            | Storage and cleanup until token expiry; consistency across instances. |

Your existing build plan uses access-token session IDs plus session-state checks. Chapter 8's smaller example only checks current user existence. Document this difference to avoid promising immediate logout invalidation before it is implemented.

`req.logout()` operates on Passport login-session state. It does not invalidate a standalone JWT that another request can still verify.

### 12.4 Refresh tokens are a separate credential

An access token authorizes API requests. A refresh token obtains replacement access tokens under a longer-lived session policy. A refresh token need not be a JWT; a high-entropy opaque random token is often sufficient.

For opaque random refresh tokens, a server can store a cryptographic digest and compare digests on presentation. These tokens have machine-generated entropy, unlike human passwords, so their storage/lookup requirements differ from password hashing. Do not use a fast general-purpose hash as a replacement for Argon2 on human passwords.

Conceptual refresh algorithm:

1. Receive the refresh credential through the designated cookie/body boundary and enforce its CSRF policy if cookie-based.
2. Hash it for lookup without logging the token.
3. Begin a database transaction and lock or atomically consume the active refresh record.
4. Verify expiry, revocation, associated account, and session family state.
5. If this credential was already consumed, apply the documented replay policy.
6. Generate a replacement refresh credential and access JWT.
7. Store the replacement digest and mark the old credential consumed atomically.
8. Commit before sending the successful response/cookie.

Two concurrent refresh requests must not both successfully consume the same credential. A client can reduce accidental duplication with a single in-flight refresh promise, but the server still needs atomicity.

A subtle transaction bug: if replay detection revokes the token family and then throws inside a transaction callback, the throw may roll back the very revocation you intended. Commit the revocation decision, then return/throw the client-facing failure outside the transaction as appropriate. Test persisted state after replay, not just the HTTP status.

### 12.5 Distinguish token purposes

Access, refresh, password-reset, email-verification, and provider ID tokens should not be accepted interchangeably. Distinct keys can help, but explicit purpose/audience/issuer validation also matters. Sharing a key does not automatically prove a refresh token will be accepted as access; the problem is insufficiently separated verification rules.

The comment in the repository's unused environment schema claims sharing secrets alone causes refresh tokens to be accepted as access tokens. Treat that as an oversimplification: evaluate the whole verifier, including key, algorithm, audience, purpose and endpoint expectations.

### 12.6 Browser storage and transport

A bearer access token in JavaScript-accessible storage can be stolen by script running in the page. An HttpOnly cookie prevents direct JavaScript reading, but browsers automatically attach cookies under their rules, so cookie-based actions need CSRF defenses. HttpOnly does not make XSS harmless: malicious script may still send authenticated requests.

An architecture with in-memory access tokens and an HttpOnly refresh cookie has two distinct boundaries: header authentication for API access and cookie/CSRF handling for refresh/logout. A server-session browser app has a different tradeoff. Choose based on your client types and deployment topology rather than assuming every application needs both tokens and sessions.

## 13. Google, OAuth and OpenID Connect

### 13.1 Separate provider identity from your local account

A user authenticated by Google still needs a local account identity in Open Form. The provider profile is evidence used to find/link that account. Your forms and permissions should reference your own user UUID.

OAuth 2.0 is an authorization framework. OpenID Connect adds an authentication layer and ID tokens. `passport-google-oauth20` delegates the authorization-code exchange and profile retrieval to its underlying OAuth implementation; your application must still apply account-linking and session/token policies. Google documents the server-side code flow and callback requirements. [Google web-server OAuth flow](https://developers.google.com/identity/protocols/oauth2/web-server).

### 13.2 Follow the full redirect journey

```mermaid
sequenceDiagram
    participant Browser
    participant API as Your API
    participant Google
    participant DB as Your account database
    Browser->>API: GET /auth/google
    API-->>Browser: Redirect to provider with state and flow parameters
    Browser->>Google: Login/consent
    Google-->>Browser: Redirect to registered callback with code/state
    Browser->>API: GET /auth/google/callback?code=...&state=...
    API->>API: Verify flow binding and callback state
    API->>Google: Exchange code using configured client credentials/PKCE
    Google-->>API: Provider token response
    API->>Google: Retrieve provider profile when strategy requires it
    Google-->>API: Provider identity/profile
    API->>DB: Find/link local account under explicit policy
    DB-->>API: Safe local principal
    API-->>Browser: Establish app login, then redirect to allowed frontend URL
```

The start route often ends in a redirect before any account exists on `req.user`. The callback route uses the strategy again, but now the request contains an authorization code. That is why “my controller is not running on the first route” can be expected.

### 13.3 Strategy configuration and callback arguments

The installed Google package sets its default strategy name to `'google'`. A Nest class would extend `PassportStrategy(GoogleStrategy, 'google')` and register as a provider, just like the local/JWT examples.

| Option / argument       | Meaning                                          | Frequent mistake                                            |
| ----------------------- | ------------------------------------------------ | ----------------------------------------------------------- |
| `clientID`              | Provider-issued identifier for your OAuth client | Using an identifier from another environment/client type.   |
| `clientSecret`          | Backend-held client credential                   | Sending it to frontend code or logging it.                  |
| `callbackURL`           | Server endpoint allowed in provider settings     | Scheme, host, port, path or prefix mismatch.                |
| `scope`                 | Requested provider permissions                   | Requesting unnecessary API access just for login.           |
| `state` / state store   | Bind callback to an initiated browser flow       | Disabling checks to make a missing-session error disappear. |
| PKCE verifier/challenge | Bind code redemption to the initiating flow      | Assuming a strategy version automatically enables it.       |
| `accessToken`           | Credential for the provider's API                | Treating it as your application's access token.             |
| `refreshToken`          | Optional provider refresh credential             | Assuming Google returns one on every login.                 |
| `profile`               | Provider identity/profile data                   | Returning the entire object as your application principal.  |

A common Nest method shape is `validate(accessToken, refreshToken, profile)`. With `passReqToCallback: true`, request becomes the first argument. Some underlying strategies inspect callback arity to decide whether to include extra token-response parameters; inspect the installed package before changing signatures. Do not blindly add a raw `done` callback to a Nest method.

### 13.4 Flow binding is required even for a JWT application

Your API may use `session: false` for authenticated requests and still need temporary server-side state for an OAuth redirect flow. In common Passport OAuth2 setups, enabling the built-in state/PKCE session store requires session middleware. A custom store can change that requirement, but must preserve one-time, browser-bound validation.

If you see a state-store/session-support error, implement the required temporary flow storage. Turning state off removes a security property rather than solving storage.

Use authorization-code flows with appropriate PKCE and callback binding. Avoid insecure redirect handling and protect refresh credentials according to client capabilities. [OAuth 2.0 security best current practice, RFC 9700](https://www.rfc-editor.org/rfc/rfc9700).

For OIDC, `nonce` and ID-token validation are additional concepts; `state` and `nonce` are not interchangeable names for the same check. If your application consumes an ID token, verify its signature, issuer, audience, expiry and nonce according to the flow. Use the stable provider subject identifier for identity mapping. [Google OpenID Connect documentation](https://developers.google.com/identity/openid-connect/openid-connect).

### 13.5 Linking accounts safely

Store a unique association such as `(provider, providerSubject) -> localUserId`. Email is a mutable attribute, and provider email claims require interpretation. Do not automatically attach an arbitrary incoming provider profile to an existing local account solely because an email string matches.

A clear linking policy might require an already-authenticated local session plus a fresh provider authentication, or a separately verified account-recovery/linking flow. Enforce database uniqueness so concurrent callbacks cannot create conflicting associations. A provider-only account with a null local password must fail local-password login until a separate password-creation flow is authorized.

On successful provider authentication, issue **your** local session or access/refresh credentials. Avoid putting long-lived tokens in redirect query strings. Use a secure session cookie or a deliberately designed short-lived, one-time exchange mechanism. Redirect destinations must be allowlisted to avoid turning the callback into an open redirect.

### 13.6 Google-specific diagnosis

| Symptom                                       | Check                                                                                                                   |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Redirect URI mismatch                         | Compare exact callback URL in provider settings, environment, proxy/public origin and route prefix.                     |
| State verification failed                     | Cookie continuity, SameSite behavior, shared flow store, initiation/callback host consistency, expiry and one-time use. |
| Callback receives provider error              | User denial, consent/test-user setup and requested scopes; do not assume an application password problem.               |
| `validate` never runs                         | Failure during state validation, code exchange or profile retrieval precedes application validation.                    |
| No refresh token on later login               | Provider policy can omit it; never overwrite a previously stored valid provider refresh credential with undefined.      |
| Duplicate local users                         | Missing unique provider association, unsafe email linking or a race during account creation.                            |
| Login succeeds but browser appears signed out | Your local persistence/cookie/token handoff failed after provider authentication.                                       |

## 14. Authentication versus authorization

### 14.1 A valid token establishes an identity

Suppose user A owns form F and user B sends a perfectly valid JWT. Passport can correctly authenticate B while the application must deny B access to F. Putting `JwtAuthGuard` on the route solves the identity check, not the ownership check.

Use the authenticated principal's ID in the resource query/mutation predicate. For a mutation, prefer an atomic predicate such as “update where form ID equals F and owner ID equals authenticated user ID.” A separate ownership read followed by an unconstrained update can become incorrect if state changes between operations.

The project documentation chooses 404 for another user's private resources to avoid disclosing their existence. That is a product/API policy; generic insufficient-permission cases often use 403. An absent/invalid credential normally uses 401.

### 14.2 Keep trusted and untrusted identities separate

Never accept an `ownerId` from a JSON body as proof of ownership. The body is supplied by the caller. Use `req.user.id` from successful authentication to determine the actor, then validate which target resources that actor may access.

Role claims in a JWT can become stale. If a role is removed, an old signed token may still carry it until expiry. Decide whether sensitive operations use current database permissions, a token version, or another revocation mechanism. A valid signature only proves that the signed claims have not been altered under the trusted signing scheme.

### 14.3 Authorization layers

| Layer                               | Example rule                                       | Why it belongs there                                              |
| ----------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------- |
| Authentication guard                | Require accepted access JWT                        | Every protected request needs a trustworthy actor.                |
| Account-policy guard                | Require verified email / recent MFA                | Shared policy across a group of operations.                       |
| Resource service/database predicate | Require ownership or membership                    | Needs resource state and should protect every service entry path. |
| Business transaction                | Prevent deletion of a locked or finalized resource | Depends on current domain state and concurrency.                  |

Do not make the local strategy responsible for every permission in the product. It checks local credentials; resource-specific authorization needs its own context.

## 15. Customization without breaking the contract

### 15.1 `passReqToCallback`

For local authentication, `super({ usernameField: 'email', passReqToCallback: true })` changes the method arguments to `validate(req, email, password)`. It is useful when verification needs request context such as a verified tenant routing decision.

If you add the option and leave `validate(email, password)`, your `email` parameter actually receives the request object. That often surfaces later as `email.trim is not a function`. The root cause is a shifted callback signature, not necessarily malformed email input.

For JWT, enabling the same option changes the callback to `validate(req, payload)`. For Google it similarly prepends the request. The arguments after it depend on that strategy's contract.

Treat tenant IDs, IP headers and device labels in the request as untrusted until their own boundary checks succeed. Request access is not a grant of trust.

### 15.2 Custom strategy names

Two distinct local entry points might register `'local-user'` and `'local-admin'`. Their guards must use the exact corresponding strings. The strings are not filenames and are not automatically inferred from class names.

Use separate names when configuration/verification policies differ meaningfully. Do not add duplicate providers under the same name and depend on construction order.

### 15.3 `handleRequest` customization

A custom guard can inspect `err`, `user`, `info`, `context` and `status`. Keep these invariants:

1. An error must not silently become successful authentication.
2. A missing principal must not be replaced by a default administrator or anonymous principal on a protected route.
3. Public error messages must not include credentials or sensitive internal details.
4. Internal logs/metrics can use a sanitized category to distinguish expected failure from outages.
5. Preserve unexpected operational errors as observable failures.

In the installed adapter, `info` can hold JWT verification errors while `err` is empty. Therefore logging only `err` can miss why a token was rejected. Conversely, returning raw `info.message` to every client can reveal library internals. Map known categories to your stable API error contract.

The default Nest guard does not automatically honor every status suggested by a Passport strategy. If you need a distinct 400 input error, enforce it deliberately at the input boundary.

### 15.4 Default strategies and public routes

`PassportModule.register({ defaultStrategy: 'jwt' })` allows `AuthGuard()` with no explicit name to choose JWT. An explicit `AuthGuard('local')` still identifies the local strategy for the login route. Missing default configuration plus a nameless guard causes a configuration problem.

A global JWT guard can reduce forgotten route protection, but it needs an explicit public-route metadata check for login, registration, health endpoints and provider callbacks as appropriate. A `@Public()` decorator does nothing until a guard reads its metadata, commonly with Nest's `Reflector`.

A locally decorated guard is not a mechanism for bypassing a rejecting global guard: global guards run earlier. Make the skip decision in the global guard itself.

### 15.5 Multiple strategies are generally alternatives

`AuthGuard(['jwt', 'api-key'])` is a strategy chain, typically trying alternatives according to Passport's outcome rules. It is not “JWT **and** API key both required.” Errors and redirects can interrupt the sequence; inspect the actual mechanism before relying on fallback semantics.

For “must pass two independent requirements,” use explicitly ordered guards or one policy guard implementing both requirements. Even then, check principal consistency if multiple mechanisms can assign `req.user`.

### 15.6 Optional authentication needs a precise policy

A public page may personalize content when a valid credential is present. Decide separately what happens when credentials are absent and when credentials are present but invalid. Treating all invalid credentials as anonymous can hide expired sessions and confuse caching or audit records.

An optional-auth guard must not swallow database outages or application exceptions accidentally. Document the decision table and test all three states: absent, valid, invalid.

### 15.7 Request-scoped dependencies

Passport keeps named strategy instances. A request-scoped dependency can change how Nest instantiates providers, and a strategy that is not constructed/registered when expected can appear “unknown.” Keep the strategy itself stable and prefer normal providers unless a real requirement needs request scope.

If per-request resolution is necessary, use Nest's supported context-resolution facilities and the HTTP request passed via `passReqToCallback`; test registration and concurrency explicitly. Do not put a request object in a singleton field as a workaround.

### 15.8 GraphQL and WebSockets

The default Passport guard's `getRequest()` uses an HTTP execution context. A GraphQL guard needs to obtain the HTTP request from the GraphQL context configured by your server. WebSocket authentication needs a clearly defined handshake/message boundary and identity lifetime.

Overriding request extraction can make the adapter see credentials, but it does not decide token refresh, connection revocation, subscription authorization or message-level permissions. A long-lived connection established before account revocation needs its own policy.

### 15.9 API keys and custom strategies

An API key usually identifies a credential record with scope, ownership, expiry and revocation, not automatically a human browser session. A custom strategy can extract a key from a designated header and validate it against a hashed record. Keep extraction, secret comparison, principal construction and resource permissions explicit.

If you implement a raw strategy, `authenticate(req, options)` must eventually call a completion action such as `success`, `fail`, or `error`. Returning a JavaScript object from `authenticate` does not itself authenticate the request. In contrast, Nest's `validate` is intentionally return-value based because the adapter translates it.

## 16. A systematic debugging method

### 16.1 Start with the last boundary that definitely succeeded

Do not begin by rewriting all authentication configuration. Find the first missing transition:

```text
Server starts
  -> request matches route
  -> JSON/body parsed
  -> input guard passes
  -> Passport guard selects strategy
  -> strategy extracts credential
  -> mechanism checks pass
  -> application validate runs
  -> account/hash lookup succeeds
  -> principal returned
  -> guard assigns request user
  -> controller executes
  -> token/session creation succeeds
  -> client receives and stores credential
  -> next request presents credential
  -> next request authentication succeeds
```

For a local login, password checking is inside application validation. For JWT, signature/expiry checks occur before it. For OAuth, state, code exchange and profile retrieval can precede it. Knowing the mechanism changes where to place the first breakpoint.

### 16.2 Useful breakpoints in this repository

| Breakpoint                                    | What to inspect without copying secrets                                               |
| --------------------------------------------- | ------------------------------------------------------------------------------------- |
| `LoginInputGuard.canActivate` after adding it | Body type, presence of expected keys, number of validation failures.                  |
| `LocalStrategy.validate`                      | Whether called, argument types, whether request-first callback configuration matches. |
| `AuthService.validateUser` before lookup      | Normalization policy and expected call path.                                          |
| After credential query                        | Record found, password field present as a string, account eligibility.                |
| After password comparison                     | Boolean outcome; never log plaintext/hash.                                            |
| `AuthGuard.handleRequest` in the dependency   | Whether `err`, user, and `info` are present; sanitized error type.                    |
| `AuthController.login`                        | Whether `req.user` has the expected safe shape.                                       |
| `JwtStrategy.validate`                        | Whether crypto checks were passed and the claim shape is acceptable.                  |
| Serializer/deserializer in a session exercise | Stable ID, store behavior and safe restored user.                                     |

A breakpoint in a controller cannot explain a guard rejection if the controller is never entered. Move it earlier along the chain.

### 16.3 Terminal commands that locate the code

Run from this repository root:

```bash
rg -n 'PassportStrategy|AuthGuard|validateUser|UseGuards' src
rg -n 'password|select: false|normalizedEmail' src/modules/users src/common/helpers
rg -n 'PassportModule|JwtModule|ConfigModule' src
rg -n 'canActivate|handleRequest|request\[|passport.authenticate' node_modules/@nestjs/passport/dist/auth.guard.js
rg -n 'validateResult|done\(|passportInstance.use' node_modules/@nestjs/passport/dist/passport/passport.strategy.js
rg -n 'authenticate|_usernameField|_verify|Missing credentials' node_modules/passport-local/lib/strategy.js
rg -n '_jwtFromRequest|JwtVerifier|_verify' node_modules/passport-jwt/lib/strategy.js
npm run start:debug -- --watch
```

Use an IDE Node inspector attachment compatible with your environment. Breakpoints and logs should use disposable local requests. Avoid enabling broad request-body or authorization-header logging even while debugging.

### 16.4 Minimal useful authentication telemetry

A useful structured event has a request ID, route, strategy, coarse outcome, safe failure category, and elapsed time. Examples of categories: `missing_credentials`, `invalid_credentials`, `invalid_token`, `expired_token`, `account_unavailable`, `dependency_failure`.

Do not log complete request objects, cookies, JWTs, OAuth codes, refresh tokens, password hashes, or plaintext passwords. Avoid collecting email/IP data beyond the actual operational need. An error name or short allowlisted category is usually enough to distinguish a token-expiry issue from a database outage.

### 16.5 Reproduce one variable at a time

Use a fixed disposable account and change exactly one property per request: password, body shape, Authorization scheme, token character, issuer, expiry, then account existence. Record the expected status before sending it. This turns debugging into a falsifiable check rather than a sequence of guesses.

When a request works in curl but not the browser, the password verifier has probably already been demonstrated. Inspect browser transport: preflight, allowed origin, credential mode, cookies, header forwarding, mixed HTTP/HTTPS and redirects. When it works locally but not across replicas, inspect shared config, clock, store and database connectivity.

## 17. Symptom-to-fix reference

| Symptom                                                   | Most useful first location                    | Likely cause                                                                       | Concrete repair/check                                                                                         |
| --------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `Unknown authentication strategy "local"`                 | AuthModule providers and strategy constructor | Strategy never instantiated, wrong registry name, different Passport instance      | Register/import provider; align name; inspect duplicate installations/instances if registration is confirmed. |
| Unknown JWT strategy                                      | AuthModule and JwtStrategy                    | Package installed but provider absent                                              | Create/register the concrete strategy, then exercise a guarded route.                                         |
| Nest cannot resolve AuthService dependencies              | AuthModule/UsersModule                        | Missing import/export/provider                                                     | Export UsersService from UsersModule and import that module; mock it in tests.                                |
| Nest cannot resolve User repository                       | UsersModule                                   | Missing `forFeature([User])` or database module                                    | Register repository in the module that owns UsersService.                                                     |
| `JwtService` dependency missing                           | AuthModule                                    | JWT package installed without configured module                                    | Import `JwtModule.registerAsync(...)`; don't just list JwtService manually.                                   |
| `validate()` never executes for local login               | Input guard/local extractor                   | Missing fields, wrong content type, earlier guard rejection                        | Inspect body parsing and field names before debugging password comparison.                                    |
| `validate()` never executes for JWT                       | Extractor/verifier                            | Missing bearer token, bad signature, expiry, issuer/audience mismatch              | Inspect sanitized `info`; align verification settings.                                                        |
| Existing email accepts any password                       | AuthService.validateUser                      | Password is never compared, or a Promise was treated as truthy                     | Add real hash verification and `await`; test known-user/wrong-password.                                       |
| Correct password always fails                             | Credential query and helper arguments         | Hash omitted by `select: false`, plaintext stored, double hash, reversed arguments | Explicitly select hash, fix writes, call helper with plaintext first/hash second.                             |
| `email.trim is not a function`                            | Local callback signature and input guard      | Non-string input or `passReqToCallback` argument shift                             | Validate body and match the method signature to options.                                                      |
| LoginDto decorators appear ignored                        | Guard/pipe ordering                           | Plain object never validated; pipes execute later                                  | Instantiate/validate before Passport or enforce boundary in a shared validator.                               |
| Password can be accepted from URL query                   | Installed local extractor                     | Body/query fallback                                                                | Require complete credentials in validated body before invoking local strategy.                                |
| Controller gets undefined user                            | Controller guards/custom guard property       | Route unguarded, wrong request object, guard skipped, alternate property           | Confirm successful authentication and the configured property; don't read body.user.                          |
| `req.user.user.id` required unexpectedly                  | Strategy return                               | Returned `{ user }` wrapper                                                        | Return the principal directly or deliberately update the principal contract.                                  |
| Passport reports missing credentials but Nest returns 401 | Default guard.handleRequest                   | Strategy status not propagated                                                     | Use deliberate early 400 validation or a tested custom status policy.                                         |
| Login is 201 rather than 200                              | Controller decorator                          | Nest default POST behavior                                                         | Add `@HttpCode(200)` if that is your API contract.                                                            |
| `/api/v1/auth/login` returns 404                          | main.ts and route table                       | Prefix exists in docs but not bootstrap                                            | Use current `/auth/login` or intentionally implement the prefix everywhere.                                   |
| Response token is an object / `[object Object]`           | AuthService.login                             | Plain payload assigned to access_token                                             | Use `signAsync` and assert response field is a string.                                                        |
| `jwt malformed` / invalid signature                       | Client storage and signing config             | Wrong token value, modified token, quoted JSON, key/algorithm mismatch             | Send only the token string and compare configured signer/verifier metadata.                                   |
| Token expires immediately                                 | Sign options and clock                        | Milliseconds/seconds confusion or duration string interpretation                   | Use explicit numeric seconds; inspect exp/iat numerically in a local test.                                    |
| Token accepted without expiry                             | JWT policy                                    | Default verifier only checks exp if supplied                                       | Require exp in application claims validation and test absence.                                                |
| Deleted user still accepted                               | JWT validate method                           | Returning payload directly without account check                                   | Query current eligible account or enforce documented revocation state.                                        |
| Logout does not invalidate JWT                            | Token lifecycle                               | Only client token removed or req.logout called                                     | Implement short lifetime and/or session/version/denylist checks.                                              |
| Login session requires session support                    | Middleware/order                              | Persistent login invoked without session middleware                                | Configure actual session support, or select the intended stateless flow.                                      |
| Serialize-user error                                      | Serializer registration                       | Persistent login has no serializer                                                 | Register serializer/deserializer provider; return/callback exactly once.                                      |
| Cookie exists but deserialize never runs                  | Middleware/request                            | Missing passport.session or cookie not arriving                                    | Inspect middleware order and actual Cookie header/store key.                                                  |
| Browser does not send cookie                              | Browser network panel                         | Domain/path, Secure, SameSite, credentials mode                                    | Align public URLs and cookie settings; use HTTPS where required.                                              |
| Session survives only one server                          | Session store/config                          | Per-process MemoryStore or inconsistent secrets                                    | Shared store and consistent key configuration.                                                                |
| `req#logout requires a callback function`                 | Logout handler                                | Older tutorial API usage                                                           | Supply callback and handle failure before responding.                                                         |
| Duplicate callbacks / headers already sent                | Verify/custom callback                        | Both `done` and return-style adapter usage; multiple response branches             | Use one completion style, return after completion, handle errors once.                                        |
| Database outage looks like bad credentials                | Catch-all handler                             | All errors mapped to null/401                                                      | Preserve operational errors; keep public credential messages generic.                                         |
| Hash appears in signup response                           | Response serialization                        | select:false mistaken for redaction                                                | Explicit response allowlist; test saved-entity responses too.                                                 |
| Google state failure                                      | Flow store/cookie                             | State lost, expired, replayed or browser binding mismatch                          | Fix flow storage and cookie continuity; retain state verification.                                            |
| OAuth works but app login does not                        | Callback controller                           | Provider login never became local persistence                                      | Map local principal and establish your app session/token handoff.                                             |
| Refresh race creates two valid successors                 | Refresh transaction                           | Non-atomic consume-and-replace                                                     | Row lock or compare-and-swap; test parallel requests.                                                         |
| Replay returns 401 but old family still works             | Transaction boundary                          | Revocation rolled back by thrown exception                                         | Commit revocation before surfacing failure; assert database state.                                            |
| Every route including login demands JWT                   | Global guard                                  | Public metadata not read                                                           | Implement explicit public-route bypass in global guard.                                                       |
| A role change is ignored                                  | Authorization policy                          | Old role claim still trusted                                                       | Revalidate roles/version or accept/document bounded staleness.                                                |
| ESM-related import/Jest failure before any test runs      | Package metadata, tsconfig, runner            | Module-format/runtime incompatibility                                              | Inspect installed versions and ESM support; fix runner/runtime alignment before debugging Passport logic.     |

A status code alone does not identify the failing layer. For example, 401 might mean no header, expired token, missing account, wrong password, or a custom policy rejection. Use the boundary trace and sanitized internal category to distinguish them.

## 18. Tests that prove authentication works

### 18.1 What the current tests miss

The current auth specs only check that a service/controller is defined. Their testing modules also omit the newly required UsersService dependency, so dependency-injection setup can fail before assertions run. The password-helper test verifies hashing behavior in isolation, but it cannot prove that login actually invokes that helper.

A mocked guard is useful for testing controller response formatting. It does not prove strategy registration, credential extraction, verification, or guard execution. Keep at least one HTTP integration path with real guards/strategies.

### 18.2 A unit test for the proposed credential service

**Proposed replacement:** `src/modules/auth/auth.service.spec.ts`, after applying Chapters 7–8 and configuring a test runner compatible with your installed modules.

```ts
import { Test } from '@nestjs/testing'; // Construct Nest's dependency graph for this unit.
import { JwtService } from '@nestjs/jwt'; // Injection token for the signer mock.
import { AuthService } from './auth.service'; // Proposed implementation under test.
import { UsersService } from '../users/users.service'; // Injection token for lookup mock.
import { PasswordHelper } from '../../common/helpers/password.helper'; // Real Argon2 behavior.

const fixture = {
  // Disposable fixture; the id has the same UUID shape as the real entity.
  id: '11111111-1111-4111-8111-111111111111',
  email: 'learner@example.test',
  firstName: 'Test',
  lastName: 'User',
};

describe('AuthService credential boundary', () => {
  let service: AuthService; // Fresh service instance per test.
  let hash: string; // One real encoded hash for this suite.
  const users = { findForAuthentication: jest.fn() }; // Stub only the database boundary.
  const jwt = { signAsync: jest.fn() }; // Signing behavior is covered separately below.

  beforeAll(async () => {
    hash = await PasswordHelper.hashPassword('learning-password-123'); // Hash once for speed.
  });

  beforeEach(async () => {
    users.findForAuthentication.mockReset(); // Avoid carrying responses between cases.
    jwt.signAsync.mockReset();
    const moduleRef = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: UsersService, useValue: users }, // Resolve the actual constructor dependency.
        { provide: JwtService, useValue: jwt },
      ],
    }).compile();
    service = moduleRef.get(AuthService); // The constructed provider is what we exercise.
  });

  it('accepts the correct password and returns only the principal', async () => {
    users.findForAuthentication.mockResolvedValue({
      ...fixture,
      password: hash,
    });
    const result = await service.validateUser({
      email: fixture.email,
      password: 'learning-password-123',
    });
    expect(result).toEqual(fixture); // A returned hash or extra entity field fails this assertion.
  });

  it('rejects a wrong password for an existing account', async () => {
    users.findForAuthentication.mockResolvedValue({
      ...fixture,
      password: hash,
    });
    await expect(
      service.validateUser({
        email: fixture.email,
        password: 'wrong-password',
      }),
    ).resolves.toBeNull(); // This is the current repository's critical missing guarantee.
  });

  it('rejects an unknown account', async () => {
    users.findForAuthentication.mockResolvedValue(null);
    await expect(
      service.validateUser({
        email: 'missing@example.test',
        password: 'learning-password-123',
      }),
    ).resolves.toBeNull();
  });

  it('rejects a provider-only account without a local hash', async () => {
    users.findForAuthentication.mockResolvedValue({
      ...fixture,
      password: null,
    });
    await expect(
      service.validateUser({
        email: fixture.email,
        password: 'learning-password-123',
      }),
    ).resolves.toBeNull();
  });

  it('preserves a database failure as an error', async () => {
    const failure = new Error('database unavailable'); // Synthetic operational failure.
    users.findForAuthentication.mockRejectedValue(failure);
    await expect(
      service.validateUser({
        email: fixture.email,
        password: 'learning-password-123',
      }),
    ).rejects.toBe(failure); // An outage must not become successful login or a null lookup.
  });
});
```

Every test varies a meaningful boundary: password correctness, account existence, password capability, or dependency failure. Real Argon2 catches reversed verification arguments and forgotten verification. A mock database keeps this a small unit test. Do not claim this also proves SQL selected the hidden column; that needs repository/integration coverage.

### 18.3 Verify signing with the real signer

Add a focused signing/strategy integration test that checks:

1. A real `JwtService` signs a token with test-only secret, issuer, audience and short expiry.
2. Verification with the matching settings succeeds and `sub` is the fixture UUID.
3. A changed token character fails.
4. A token signed with a different key fails.
5. A signed expired token fails without using a long test sleep.
6. Wrong issuer, wrong audience, disallowed algorithm and missing expiry are rejected under your policy.
7. A cryptographically valid token for a deleted user fails the application check.

To construct an expired fixture, sign a payload with an explicit past `exp` and avoid simultaneously supplying a conflicting `expiresIn`. Testing a fabricated invalid string alone is weaker: it can prove parsing fails while leaving claim-validation behavior untested.

### 18.4 HTTP test matrix

Run these against a test application with real guards/strategies and controlled database fixtures:

| Request / state                         | Expected result for the proposed implementation            |
| --------------------------------------- | ---------------------------------------------------------- |
| Correct email/password                  | 200; access_token is a signed string; no hash in response. |
| Existing email/wrong password           | 401; no access token.                                      |
| Unknown email                           | 401 with the same public credential-error message.         |
| Account with null password              | 401 for local login.                                       |
| Missing email or password               | 400 from LoginInputGuard.                                  |
| Email is array/object/number            | 400 before query or Argon2 work.                           |
| Extra login property                    | 400 because forbidNonWhitelisted is enabled.               |
| Credentials only in query string        | 400; credentials are required in body.                     |
| `/auth/me` without bearer credential    | 401.                                                       |
| Valid token for existing user           | 200 with safe principal.                                   |
| Tampered/expired/wrong-context token    | 401.                                                       |
| Signed token with invalid UUID sub      | 401 without a Postgres UUID parsing error.                 |
| Signed token without exp                | 401 under the explicit application contract.               |
| Valid token after account soft deletion | 401 when ordinary account query no longer finds it.        |
| Database unavailable during validation  | Operational failure; no successful principal/token.        |

For future session integration, use a Supertest agent so the test client retains cookies. A sequence of unrelated requests without a cookie jar cannot prove session restoration. For OAuth, test flow-state storage/callback validation and use a controlled provider stub; do not put real provider credentials in CI.

### 18.5 Commands and their limits

```bash
npm run build
npm test -- --runInBand src/common/helpers/password.helper.spec.ts
npm test -- --runInBand src/modules/auth/auth.service.spec.ts
npm run test:e2e
```

The auth test and end-to-end commands require the proposed tests and their setup to be applied; the current scaffold may fail or lack meaningful authentication assertions. These are verification instructions, not a claim that the current application passes them.

If a test runner fails while loading ESM dependencies, resolve the runner/runtime configuration first. The installed `@nestjs/passport` package declares `type: module`; older CommonJS-oriented tutorial setups may not run it correctly. Do not “fix” that by bypassing the strategy in every test.

### 18.6 Regression tests for persistence and concurrency

When implementing refresh/session features, verify effects in storage as well as response codes:

- A successful password reset revokes the intended existing sessions.
- Logout revokes exactly the intended current session unless “logout all” was requested.
- Concurrent refresh attempts cannot create two independent active successors from one token.
- Replayed refresh credentials revoke the expected family and the revocation survives transaction completion.
- A database error midway through rotation cannot leave a usable old/new pair contrary to the policy.
- A successful password update stores one valid new hash and old credentials fail.
- Sensitive columns stay absent from every public response, including freshly saved entities.

## 19. Security and operational design

Passport is one part of authentication. Reliable behavior also depends on input boundaries, credential lifecycle, storage, transport and observability.

### 19.1 Threat-to-control map

| Failure/threat                | Relevant control                                                                | Evidence to collect in tests                                                      |
| ----------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Password guessing             | Per-account and per-origin/IP-aware throttling, appropriate backoff, monitoring | Repeated failures are limited without allowing trivial permanent account lockout. |
| Credential stuffing           | Abuse detection, throttling, appropriate MFA policy                             | Common attack patterns trigger controls across replicas.                          |
| User enumeration              | Generic public responses plus considered timing behavior                        | Existing and missing accounts have the same intended public failure contract.     |
| Database password disclosure  | Argon2id hashes, safe access policies, no plaintext writes                      | Stored values are encoded hashes and public responses omit them.                  |
| Hash leakage in API responses | Explicit safe projection                                                        | Both query-returned and freshly saved entities are tested.                        |
| Token theft through XSS       | Minimize script-accessible credentials, prevent XSS, use bounded lifetimes      | No long-lived token appears in rendered HTML or application logs.                 |
| Cookie-authenticated CSRF     | Flow-appropriate CSRF validation, origin checks and SameSite defense            | Cross-origin state-changing requests fail the intended policy.                    |
| Session fixation              | Regenerate session at login/privilege changes as required                       | Old identifier cannot act as the new authenticated session.                       |
| OAuth login/account confusion | Browser-bound state/PKCE, verified identity mapping and controlled linking      | Forged/replayed callbacks and unintended linking fail.                            |
| Stale JWT permissions         | Account/session/version checks or explicitly bounded staleness                  | Role removal/revocation behaves according to policy.                              |
| Refresh replay                | Atomic rotation plus family policy                                              | Reuse is detected and persisted revocation is verified.                           |
| Dependency outage             | Fail closed and preserve sanitized operational errors                           | No token issued while required store/DB checks fail.                              |

Generic login errors, throttling and reauthentication for sensitive actions are useful complementary controls; a generic message alone does not prevent account enumeration through other endpoints or timing. [OWASP authentication guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html).

For cookie-based actions, SameSite is a supporting defense and needs to be evaluated with the actual request flow. Use appropriate CSRF tokens and/or strict origin-based validation as part of the application design. CORS settings alone are not a complete CSRF policy. [OWASP CSRF prevention guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).

### 19.2 Password change and account recovery

A password change normally requires a trusted current identity plus a policy for verifying the current secret or recent strong authentication. A password reset uses a separate short-lived, purpose-bound, one-time credential. Neither flow should accept an arbitrary user ID from an unauthenticated request as authorization.

Hash the new password at the same write boundary as signup. Revoke existing sessions according to policy, notify the account owner where appropriate, and consume the reset credential atomically. A reset token accepted as a normal access token is a token-purpose separation failure.

### 19.3 MFA changes the meaning of success

If your product adds multi-factor authentication, a correct password may establish only a partially authenticated flow. Do not issue a full-access principal/token before the required second factor succeeds. Use an explicit limited-purpose intermediate state with expiry and attempt controls. Sensitive routes must distinguish that state from completed authentication.

An ordinary `LocalStrategy` success must therefore match your actual authentication policy. “Password verified” and “all required factors completed” can be different milestones.

### 19.4 Availability and capacity

Argon2 consumes memory and CPU intentionally. At roughly 19 MiB per configured operation, high concurrency can put pressure on memory even if individual verifications are fast. Control concurrency/abuse and measure the actual process behavior, worker utilization and tail latency. Native async work is not free just because the JavaScript call returns a promise.

Database and session-store timeouts should be bounded. Avoid turning outages into indefinite request hangs. Use a consistent deployment secret/key set across replicas, synchronize clocks, and test rolling key rotation before relying on it in an incident.

### 19.5 Configuration and dependency hygiene

Validate required configuration at startup so a missing key fails immediately. Keep development and production credentials distinct. Inspect the lockfile and installed versions when behavior differs from documentation. A package appearing in dependencies only means code is available; it says nothing about registered strategies, applied middleware or complete account policies.

Do not introduce a fallback signing secret such as `process.env.JWT_SECRET || 'secret'`. Missing production configuration should stop startup. Treat changes to strategy versions, module format and verification defaults as changes requiring the relevant focused tests.

## 20. Practice labs with expected outcomes

Use a learning branch and disposable local fixtures. Each lab has a concrete completion condition. Do not test credentials against accounts you do not control.

### Lab 1 — Explain the current flaw before changing it

**Task:** Trace a login for an existing disposable email with a wrong nonempty password through the current source.

**Prediction:** The lookup returns a user; no comparison runs; the local strategy accepts it; the controller returns its current placeholder response.

**Finish when:** You can point to the precise missing check and explain why changing the controller cannot fix credential verification happening earlier.

### Lab 2 — Strategy names are registry keys

**Task:** In the learning copy, change the guard to `AuthGuard('email-local')` but leave the provider registered as `'local'`.

**Prediction:** Authentication reports an unknown strategy before application validation.

**Repair:** Register the provider as `'email-local'` too, or restore the guard name.

**Finish when:** You can explain why renaming only the class or filename does not solve it.

### Lab 3 — Hidden credential column

**Task:** After implementing verification, accidentally use ordinary `findByEmail` instead of the dedicated credential query.

**Prediction:** An account is found, but the hash is omitted and local login fails.

**Repair:** Explicitly select the hidden column only in the credential query.

**Finish when:** You can verify the presence/type of the hash in the debugger without logging its contents and explain why public reads should still omit it.

### Lab 4 — Promise truthiness

**Task:** In a unit-test exercise, remove `await` from the password comparison and examine the value assigned to `valid`.

**Prediction:** It is a Promise object, which is truthy regardless of the eventual comparison result. Type checking/linting may catch some variants; the wrong-password regression test should fail if the bug reaches runtime.

**Repair:** Await verification and preserve the boolean decision.

**Finish when:** The wrong-password test fails for the broken implementation and passes after repair.

### Lab 5 — Validation order

**Task:** Send a login body with `email` as an array, first through the current flow, then through LoginInputGuard followed by LocalAuthGuard.

**Prediction:** The current path can reach code expecting a string and fail improperly; the corrected path rejects with 400 before lookup.

**Finish when:** A spy proves no database query occurred for malformed input.

### Lab 6 — Request identity lifetime

**Task:** Login successfully, then request `/auth/me` without sending the returned access token.

**Prediction:** The second request fails with 401 despite successful login.

**Repair:** Send the bearer token. Explain why `req.user` from the first request does not persist by itself.

### Lab 7 — Signature versus payload

**Task:** Decode your disposable access token locally, change its subject, and reassemble it without a valid new signature.

**Prediction:** The JWT guard rejects it before application `validate()` runs.

**Finish when:** You can distinguish decoding from verification and explain why the token's three-part shape is insufficient evidence.

### Lab 8 — Valid signature, unacceptable account

**Task:** Issue a token, then soft-delete the disposable user.

**Prediction:** The proposed JWT strategy passes cryptographic verification but fails the current-account lookup with 401.

**Finish when:** You can identify both layers of validation and describe the limitation of returning payload directly.

### Lab 9 — Browser session restoration

**Task:** In a separate session exercise, serialize only the user ID and use a client with a cookie jar. Inspect login and subsequent requests.

**Prediction:** Serializer runs when establishing login; deserializer runs on requests with saved login state; a protected-route guard rejects an anonymous request.

**Finish when:** You can locate the browser identifier, server session record and restored principal as three different values.

### Lab 10 — Session middleware is not route authorization

**Task:** Add `passport.session()` but omit the protected-route guard in the session exercise.

**Prediction:** Anonymous requests can pass middleware and reach the route.

**Repair:** Add an explicit guard checking restored authentication where required.

### Lab 11 — Operational error versus invalid credentials

**Task:** Make the user lookup reject with a synthetic database error.

**Prediction:** No token is issued; the internal failure remains observable as an operational error.

**Finish when:** Your tests distinguish null account, false password comparison and thrown dependency failure.

### Lab 12 — Ownership

**Task:** Create users A and B and a form owned by A. Authenticate B and attempt to mutate A's form.

**Prediction:** Authentication succeeds, ownership enforcement rejects with the project's chosen private-resource response (404).

**Finish when:** The database mutation predicate includes both resource ID and authenticated owner ID.

### Lab 13 — Refresh concurrency

**Task:** After implementing refresh storage, submit two parallel refresh requests with the same disposable credential.

**Prediction:** They do not both create independent valid successors. The precise second outcome follows your documented replay/race policy.

**Finish when:** Assertions inspect final records, not just two HTTP responses.

### Lab 14 — Teach the flow without the code

Explain out loud, in order: provider construction, strategy registration, guard selection, extraction, verify/validate, principal return, request assignment, controller execution, credential issuance, and the next request's independent verification.

**Finish when:** You can also name a failure that stops at each boundary and the file you would inspect first.

## 21. Self-assessment and answers

Try answering before reading the explanation column.

| Question                                                                       | Answer and reason                                                                                                                                                       |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who calls `LocalStrategy.validate()`?                                          | The verify callback created by Nest's PassportStrategy adapter, after passport-local extracts credentials. Your controller does not call it directly.                   |
| Why can an empty guard class authenticate?                                     | It inherits `canActivate` and related behavior from the class returned by AuthGuard('local').                                                                           |
| What is the meaning of `'local'`?                                              | A registry key used to choose a Passport strategy instance.                                                                                                             |
| Does Passport compare passwords automatically?                                 | No. Your verify/validate boundary must look up the stored hash and verify the submitted password.                                                                       |
| Does `Promise<AuthUser>` validate runtime input?                               | No. TypeScript types are erased; explicit runtime validation is needed.                                                                                                 |
| Does LoginDto run when a plain object is passed to `validateUser`?             | No. Its decorators need an invoked validation mechanism.                                                                                                                |
| Why can a pipe be too late?                                                    | Guards execute before controller parameter pipes. Passport reads credentials in the guard phase.                                                                        |
| Who assigns req.user in this Nest flow?                                        | The Nest Passport guard assigns the successful handleRequest result to the configured request property.                                                                 |
| Can `validate` return a safe custom object?                                    | Yes. That object becomes the principal; it need not be the whole database entity.                                                                                       |
| What if `validate` returns true?                                               | A boolean is not a useful principal; the guard can accept the truthy result and set req.user to true, breaking downstream assumptions. Return a defined identity shape. |
| Does `select: false` prevent response leaks?                                   | Only normal select behavior is affected. A saved/in-memory entity can still contain the field; explicitly project responses.                                            |
| Why does a correct password sometimes fail after adding Argon2?                | The hash may be omitted, plaintext may be stored, hashing may happen twice, or verify arguments may be reversed. Trace the stored credential boundary.                  |
| Why is `access_token = payload` insufficient?                                  | It creates an ordinary object alias. There is no signature, serialized credential or expiry enforcement.                                                                |
| Can you read a signed JWT's payload?                                           | Usually yes. Signing does not encrypt the payload.                                                                                                                      |
| Can an expired token reach JWT validate?                                       | Normally not with expiration checking enabled. Verification rejects it first.                                                                                           |
| Does `ignoreExpiration: false` require an exp claim?                           | No. Require expiry explicitly if that is your application contract.                                                                                                     |
| Does a valid JWT prove an account is still active?                             | No. Add current account/session policy checks where required.                                                                                                           |
| Does `req.logout()` revoke all JWTs?                                           | No. It handles Passport login-session state; token revocation is an application design.                                                                                 |
| What are serializeUser and deserializeUser for?                                | Storing an identity representation in a login session and restoring a principal from it on later requests.                                                              |
| Is passport.session enough to protect a route?                                 | No. It can pass anonymous requests; a route still needs an authentication requirement.                                                                                  |
| Does setting session:true in Nest create persistence automatically?            | No. Middleware/store/serializer and explicit session login through req.logIn are also needed in this custom-callback guard flow.                                        |
| Why distinguish done(null,false) from done(error)?                             | Expected invalid credentials and operational failures need different internal handling and monitoring.                                                                  |
| Should Nest validate call done manually?                                       | Ordinarily no. Return or throw; the Nest adapter completes the callback.                                                                                                |
| Why can a Google strategy authenticate a user without authorizing form access? | Provider identity still needs mapping to a local account, followed by resource permissions.                                                                             |
| Are Google access tokens your application's JWTs?                              | No. They are credentials for the provider; your application issues its own credentials.                                                                                 |
| Can state checks be disabled to fix a session error?                           | That removes flow binding. Implement the appropriate state/PKCE storage and cookie continuity instead.                                                                  |
| Is a multi-strategy guard an MFA implementation?                               | No. A strategy chain generally represents alternatives, not proof that all factors succeeded.                                                                           |
| Why test wrong password for a known email specifically?                        | Unknown-email rejection can pass even when every password for a known account is incorrectly accepted.                                                                  |
| Why can replay revocation disappear?                                           | Throwing inside a transaction may roll back the revocation write. Assert committed state.                                                                               |
| When should you step into node_modules?                                        | After locating a boundary where observed behavior differs from your expectation, to inspect the exact installed adapter/strategy contract.                              |

You are ready to work independently when you can explain these answers, implement the local/JWT flow without blindly copying it, and diagnose the deliberately broken labs from evidence.

## 22. Function and option reference

### 22.1 Passport core and request helpers

| API                                                | Purpose                                                                                            | Common misuse                                                                        |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `passport.use(name?, strategy)`                    | Register a concrete strategy instance                                                              | Confusing class import with registration.                                            |
| `passport.unuse(name)`                             | Remove a registered strategy                                                                       | Calling it during normal requests and breaking concurrent authentication.            |
| `passport.authenticate(name, options?, callback?)` | Create middleware that authenticates with named mechanism(s)                                       | Assuming a custom callback still performs all default login/response behavior.       |
| `passport.authorize(...)`                          | Associate an additional account using Passport's authorization flow, commonly exposing req.account | Confusing it with application roles/permission authorization.                        |
| `passport.initialize()`                            | Install Passport request integration/helpers                                                       | Expecting it to authenticate every request by itself.                                |
| `passport.session()`                               | Restore identity through the built-in session strategy                                             | Expecting it to reject every anonymous request.                                      |
| `passport.serializeUser(fn)`                       | Register session identity serialization                                                            | Storing password hashes or the whole entity.                                         |
| `passport.deserializeUser(fn)`                     | Register session principal restoration                                                             | Returning stale/deleted users without policy checks.                                 |
| `req.logIn(user, options?, callback)`              | Set identity and optionally establish login-session state                                          | Confusing it with your AuthService.login token builder.                              |
| `req.logout(options?, callback)`                   | Clear Passport login state                                                                         | Expecting standalone bearer-token revocation.                                        |
| `req.isAuthenticated()`                            | Check for a truthy current request principal                                                       | Calling it before credential/session restoration and expecting it to verify a token. |
| `req.isUnauthenticated()`                          | Inverse of the request authentication check                                                        | Treating it as a database/account eligibility query.                                 |
| `req.user`                                         | Current request principal, by convention                                                           | Assuming it persists into a later request without a credential.                      |
| `req.authInfo`                                     | Authentication information exposed by the integration                                              | Returning unfiltered internal details to clients.                                    |

### 22.2 Nest adapter and application functions

| API                                             | Caller                                      | Return/behavior contract                                                             |
| ----------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------ |
| `PassportStrategy(Base, name?, callbackArity?)` | Your class declaration                      | Returns an adapter class; constructed instances register strategies.                 |
| `AuthGuard(name?)`                              | Your guard declaration or decorator usage   | Returns a Nest guard class.                                                          |
| `validate(...)`                                 | Nest-generated verify callback              | Return principal/falsy failure as supported, or throw; arguments depend on strategy. |
| `canActivate(context)`                          | Nest guard pipeline                         | Allow request or reject; Passport implementation also establishes identity.          |
| `handleRequest(...)`                            | Passport guard wrapper                      | Return accepted principal or throw.                                                  |
| `getRequest(context)`                           | Guard                                       | Supply the correct transport request containing credentials.                         |
| `getAuthenticateOptions(context)`               | Guard                                       | Return per-request Passport authenticate options.                                    |
| `PassportSerializer`                            | Your serializer subclass construction       | Registers serialization/deserialization method adapters.                             |
| `AuthService.validateUser(dto)`                 | Your LocalStrategy                          | Your application contract: verified principal or null; not a Passport API.           |
| `AuthService.login(user)`                       | Your controller                             | Your application contract: issue app credentials; not req.logIn.                     |
| `JwtService.signAsync(payload, options?)`       | Your auth service                           | Promise for a signed token string.                                                   |
| `JwtService.verifyAsync(token, options?)`       | Explicit application verification/test code | Promise for verified payload; requires appropriate options.                          |
| `JwtService.decode(token)`                      | Inspection code                             | Decodes without establishing authenticity.                                           |
| `PasswordHelper.hashPassword(plain, options?)`  | Password write boundary                     | Promise for encoded Argon2id hash.                                                   |
| `PasswordHelper.comparePassword(plain, hash)`   | Credential verifier                         | Promise<boolean>; current helper converts Argon2 exceptions to false.                |

### 22.3 Strategy and authentication options

| Option                                | Location                            | Meaning                                                                                    |
| ------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------ |
| `usernameField` / `passwordField`     | Local strategy constructor          | Map request field names; defaults are username/password.                                   |
| `passReqToCallback`                   | Strategy constructor                | Prepend request to the verification method arguments.                                      |
| `jwtFromRequest`                      | JWT strategy constructor            | Function extracting a raw token string or null.                                            |
| `secretOrKey`                         | JWT strategy constructor            | Fixed trusted verification key.                                                            |
| `secretOrKeyProvider`                 | JWT strategy constructor            | Callback-based dynamic key retrieval; do not also supply fixed key.                        |
| `algorithms`                          | JWT verification                    | Explicit allowed algorithm list.                                                           |
| `issuer` / `audience`                 | JWT signing/verification options    | Add/require contextual claims; configure matching values.                                  |
| `ignoreExpiration`                    | JWT verification                    | Whether expiry is ignored; keep false for ordinary access-token verification.              |
| `defaultStrategy`                     | Nest Passport module                | Strategy selection for guards without an explicit name.                                    |
| `property`                            | Nest Passport module                | Request property used for the principal; defaults to user.                                 |
| `session`                             | Authenticate/module options         | Whether login-session persistence is requested in the relevant flow.                       |
| `scope`                               | OAuth authenticate/strategy options | Provider permissions requested for the redirect flow.                                      |
| `successRedirect` / `failureRedirect` | Passport authenticate options       | Redirect behavior in default middleware flows; custom callbacks can change responsibility. |

Options belong to different layers. Setting a JWT signing option on PassportModule does not necessarily configure JwtService. Setting a local strategy option on a controller decorator does not configure its constructor. Always identify which component actually reads the option.

## 23. Source map and further reading

### 23.1 Read the exact installed implementation

The analysis of call order, registry behavior, callback translation and request assignment in this handbook was checked against these local dependency files:

| File relative to repository root                                     | Search for                                                   | What to learn                                                 |
| -------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------- |
| `node_modules/@nestjs/passport/dist/passport/passport.strategy.js`   | `PassportStrategy`, `validateResult`, `passportInstance.use` | How return/throw becomes done and registration.               |
| `node_modules/@nestjs/passport/dist/auth.guard.js`                   | `canActivate`, `handleRequest`, `createPassportContext`      | How Nest invokes Passport and assigns the principal.          |
| `node_modules/@nestjs/passport/dist/options.js`                      | `defaultOptions`                                             | Installed session/property defaults.                          |
| `node_modules/@nestjs/passport/dist/passport/passport.serializer.js` | `serializeUser`, `deserializeUser`                           | Nest's session serialization adapter.                         |
| `node_modules/passport-local/lib/strategy.js`                        | `authenticate`, `_verify`, `Missing credentials`             | Field extraction, query fallback and outcome handling.        |
| `node_modules/passport-jwt/lib/strategy.js`                          | `JwtVerifier`, `_jwtFromRequest`, `_verify`                  | Extraction and verification before application validation.    |
| `node_modules/passport/lib/authenticator.js`                         | `use`, `authenticate`, `serializeUser`                       | Registry and middleware dispatch APIs.                        |
| `node_modules/passport/lib/middleware/authenticate.js`               | `strategy.success`, `callback`, `req.logIn`                  | Default versus custom-callback success handling.              |
| `node_modules/passport/lib/http/request.js`                          | `logIn`, `logout`, `isAuthenticated`                         | Request helpers and callback requirements.                    |
| `node_modules/passport/lib/sessionmanager.js`                        | `regenerate`, `save`                                         | Session establishment/logout persistence behavior.            |
| `node_modules/passport/lib/strategies/session.js`                    | `deserialize`, `pass`                                        | Why session restoration can allow anonymous requests through. |
| `node_modules/passport-google-oauth20/lib/strategy.js`               | `name`, `userProfile`                                        | Google mechanism defaults and profile retrieval.              |

With pnpm, transitive dependencies may live under `node_modules/.pnpm` rather than at the top-level path. Resolve them relative to the package that imports them when stepping into dependencies. A missing top-level `node_modules/passport-oauth2` directory does not prove the Google strategy has no OAuth2 dependency.

### 23.2 Official references used for verification

The explanations of this repository are original analysis of its source. External references below support the relevant framework/protocol behavior and are linked near the corresponding discussion too.

| Reference                                                                                                                      | Use it for                                                 |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| [Passport concepts](https://www.passportjs.org/concepts/authentication/)                                                       | Core middleware/strategy/session concepts.                 |
| [Nest Passport integration](https://docs.nestjs.com/recipes/passport)                                                          | Nest class adapters, strategy providers and guards.        |
| [Passport local package](https://www.passportjs.org/packages/passport-local/)                                                  | Local strategy options and callback contract.              |
| [Passport JWT package](https://www.passportjs.org/packages/passport-jwt/)                                                      | Extractors and verification options.                       |
| [Nest request lifecycle](https://docs.nestjs.com/faq/request-lifecycle)                                                        | Middleware, guards, interceptors, pipes and handlers.      |
| [Passport sessions](https://www.passportjs.org/concepts/authentication/sessions/)                                              | Serialization/deserialization and persistent login.        |
| [Passport logout](https://www.passportjs.org/concepts/authentication/logout/)                                                  | Callback-based logout API.                                 |
| [Express session middleware](https://expressjs.com/en/resources/middleware/session/)                                           | Stores, cookies, proxy requirements and lifecycle options. |
| [Google OAuth web-server flow](https://developers.google.com/identity/protocols/oauth2/web-server)                             | Authorization redirects and code exchange.                 |
| [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)                                  | ID-token validation and identity claims.                   |
| [JWT best current practices](https://www.rfc-editor.org/rfc/rfc8725)                                                           | Algorithm, claim and token-purpose separation.             |
| [OAuth security best current practice](https://www.rfc-editor.org/rfc/rfc9700)                                                 | Modern OAuth flow and credential protections.              |
| [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)                     | Argon2id profiles and password-storage design.             |
| [OWASP authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)                         | Login abuse controls and error behavior.                   |
| [OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) | Cookie-authenticated state-changing request protection.    |

### 23.3 Your final working checklist

- [ ] I can trace a request from guard selection to req.user assignment.
- [ ] I can explain the different jobs of Passport, its strategies and my auth service.
- [ ] I verify a stored hash and never authenticate from email existence alone.
- [ ] I know why hidden columns and response redaction are separate concerns.
- [ ] I validate credentials before the local strategy uses untrusted field values.
- [ ] I can issue a real token and prove tampered/expired/wrong-context tokens fail.
- [ ] I know which account/session state my API checks after signature verification.
- [ ] I can explain and implement either token persistence or Passport login sessions.
- [ ] I can distinguish provider authentication, local account linking and resource authorization.
- [ ] I can locate the first failing boundary without logging secrets.
- [ ] I have tests for wrong passwords, malformed input, missing accounts and dependency failures.
- [ ] I can explain what logout revokes and what remains valid until expiry.
- [ ] I have completed the labs and can reproduce the expected failures and repairs.

### 23.4 Verification of this handbook

During preparation, the proposed implementation and service-test example were extracted into a temporary TypeScript overlay covering 11 files, including the user-service changes. The overlay produced **no TypeScript diagnostics** against this repository's installed dependencies and compiler settings. Application source files were not replaced.

A separate temporary runtime harness passed **16 checks** using the real local/JWT strategies and guards, LoginInputGuard, Argon2 hashing/verification, and JwtService. It covered successful login/principal projection, token issuance and reuse, wrong passwords, unknown accounts, malformed/extra/query-only input, missing bearer credentials, tampering, expiry, missing expiry, malformed subject, wrong issuer/audience, and removal of the account. User/database access was mocked. The harness transpiled the examples to CommonJS for the installed Node runtime.

This verifies the demonstrated guard/strategy logic, not a live Postgres deployment, real HTTP transport, browser cookies, the Jest runner, Google callbacks, or refresh/session storage. Those require the explicit integration setup and tests described in the relevant chapters. The nine annotated source snapshots, internal section links, local file links and Markdown code-fence balance were also checked.
