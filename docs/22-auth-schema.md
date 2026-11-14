# 22 — Auth schema, connected

## Why

Auth grew one table at a time. `users` shipped first; `auth_tokens` arrived with
password reset and was reused for email verification; `sessions` and
`auth_identities` are designed but unbuilt. Doc 12 describes each entity in
isolation, as TypeScript.

Nothing describes how they *connect* — which flow writes which row, what the
foreign-key graph looks like, which columns are credentials, and what the token
lifecycles are. That gap is about to matter: `POST /auth/refresh` and
`POST /auth/logout` are empty stubs and both depend on `sessions`, and designing
rotation and replay detection against four tables that have never been drawn
together is how subtle mistakes get in.

This document is written from the **live database and the entity source**, not
from doc 12 — which predates the implementation and has drifted (it calls the
column `passwordHash`; the column is `password`). Where the two disagree, the
code wins and the drift is noted.

## Status at a glance

| Table | State | Built by |
|---|---|---|
| `users` | 🟢 Live | Initial schema + `AddUserAuthFields` |
| `auth_tokens` | 🟢 Live | `AddAuthTokens` (and `synchronize` — see Gaps) |
| `sessions` | 🔵 Planned | refresh/logout, not yet started |
| `auth_identities` | 🔵 Planned | Google OAuth, not yet started |

Everything marked 🔵 below is a design, not a description.

## 1. The connected picture

```mermaid
erDiagram
    users ||--o{ auth_tokens : "verification + reset (live)"
    users ||--o{ sessions : "refresh sessions (planned)"
    users ||--o{ auth_identities : "provider links (planned)"
    users ||--o{ forms : "ownership (live)"

    users {
        uuid id PK
        varchar normalized_email UK "lowercased, trimmed"
        varchar password "null for Google-only"
        timestamptz email_verified_at "null until verified"
        enum status "active | suspended"
    }
    auth_tokens {
        uuid id PK
        uuid user_id FK
        enum purpose "email_verification | password_reset"
        varchar token_hash UK "sha256, select:false"
        timestamptz expires_at
        timestamptz consumed_at "null while redeemable"
    }
    sessions {
        uuid id PK
        uuid user_id FK
        varchar refresh_token_hash UK "sha256, select:false"
        uuid family_id "one per login"
        int rotation_count
        timestamptz rotated_at "set when superseded"
        timestamptz expires_at
        timestamptz revoked_at
    }
    auth_identities {
        uuid id PK
        uuid user_id FK
        enum provider "google"
        varchar provider_subject "provider's stable sub"
    }
```

Every edge from `users` is `ON DELETE CASCADE`, and that is deliberate rather
than convenient: an orphaned credential is the dangerous kind of orphan. A
token row or session row that outlives its user is a key to an account that no
longer exists, and the FK is the only thing guaranteeing it cannot happen.

| Relation | FK column | On delete | State |
|---|---|---|---|
| `users → auth_tokens` | `auth_tokens.user_id` | CASCADE | 🟢 live |
| `users → sessions` | `sessions.user_id` | CASCADE | 🔵 planned |
| `users → auth_identities` | `auth_identities.user_id` | CASCADE | 🔵 planned |
| `users → forms` | `forms.created_by` | CASCADE | 🟢 live |

One asymmetry worth knowing: `users` is soft-deleted (`deleted_at`, via
`UsersService.remove` → `softRemove`), so the cascade **does not fire** on a
normal account deletion. A soft-deleted user keeps their tokens and sessions.
That is a live gap, not a design: see Gaps below.

## 2. `users` 🟢

All four of `id` / `created_at` / `updated_at` / `deleted_at` come from
`BaseEntity` (`src/database/base.entity.ts`) and are omitted here.

| Column | Type | Null | What it is for |
|---|---|---|---|
| `first_name` | `varchar` | no | Display name, split so greetings can use the first half |
| `last_name` | `varchar` | no | |
| `email` | `varchar(320)` | no | As the user typed it — what we send mail to |
| `normalized_email` | `varchar(320)` | no | Lowercased and trimmed. **This** is the unique key |
| `password` | `varchar(255)` | **yes** | Argon2id hash. Null means the account has no password |
| `email_verified_at` | `timestamptz` | yes | Null until verified. A timestamp, so "when" is answerable |
| `status` | `users_status_enum` | no | `active` \| `suspended`, default `active` |

**Indexes:** `uq_users_normalized_email` (unique, btree) — on the *normalized*
column, not `email`. Uniqueness on `email` would let `Ada@x.com` and
`ada@x.com` both register. Every lookup path (`findByEmail`,
`findByEmailWithPassword`) lowercases before querying, so the index is always
usable.

**Two non-obvious columns:**

- `password` is nullable **because of Google-only accounts** (PRD §4). Three
  separate flows check for null and refuse: `change-password` ("this account
  signs in with Google"), `forgot-password` (silently sends nothing), and
  `reset-password` (the generic invalid-token error, so holding a token tells
  you nothing about the account type).
- `password` is also `select: false` — a query must ask for it explicitly via
  `findByEmailWithPassword` / `findByIdWithPassword`. It cannot arrive by
  accident.

## 3. `auth_tokens` 🟢

One table serving two flows. They differ only in the enum value and the
lifetime; splitting them would duplicate the single-use machinery.

| Column | Type | Null | What it is for |
|---|---|---|---|
| `user_id` | `uuid` | no | FK → `users.id`, CASCADE |
| `purpose` | `auth_tokens_purpose_enum` | no | `email_verification` \| `password_reset` |
| `token_hash` | `varchar(64)` | no | SHA-256 hex of the emailed token. `select: false` |
| `expires_at` | `timestamptz` | no | 24h for verification, 30m for reset |
| `consumed_at` | `timestamptz` | yes | Null while redeemable. **This column is the single-use rule** |

**Indexes:**

- `uq_auth_tokens_token_hash` (unique) — every redemption is a lookup by this
  value, and uniqueness means a hash collision is a constraint violation rather
  than an ambiguous row.
- `idx_auth_tokens_user_purpose` on `(user_id, purpose)` — serves the
  "retire this user's live tokens of this kind" update that both issuing flows
  run before minting a new one.

**`purpose` is load-bearing in the WHERE clause.** Both redemption queries
filter on it. Without that filter a password-reset token would verify an email
and vice versa — one table means one keyspace, and the purpose column is the
only thing partitioning it. Verified against the running API: a live
`password_reset` token POSTed to `/auth/verify-email` returns the generic 400
and the row stays unconsumed.

## 4. `sessions` 🔵

Design for refresh/logout. Per doc 12 §4, adapted to the helpers that now
exist (`TokenHelper`, not the specced `CryptoService`).

| Column | Type | Null | What it is for |
|---|---|---|---|
| `user_id` | `uuid` | no | FK → `users.id`, CASCADE |
| `refresh_token_hash` | `varchar(64)` | no | SHA-256 of the refresh token. Unique, `select: false` |
| `family_id` | `uuid` | no | All rotations of one login share this |
| `rotation_count` | `int` | no | How many times this family has rotated. Evidence |
| `rotated_at` | `timestamptz` | yes | Set when this row is superseded by its successor |
| `expires_at` | `timestamptz` | no | 30 days (`REFRESH_TTL_DAYS`) |
| `revoked_at` | `timestamptz` | yes | Set on logout, password reset, or replay detection |
| `user_agent` | `varchar(255)` | yes | Coarse evidence for a future session list. Not an audit log |

**Indexes:** `uq_sessions_refresh_token_hash` (unique) — the refresh lookup;
`idx_sessions_family_id` — family-wide revocation;
`idx_sessions_user_id_expires_at` — "this user's live sessions".

`revoked_at` and `rotated_at` are **separate columns on purpose**. Rotated
means "superseded normally, successor exists"; revoked means "killed". A single
`invalid_at` could not tell replay (presenting a rotated token) from an
ordinary expired session, and replay is the signal worth acting on.

## 5. `auth_identities` 🔵

| Column | Type | Null | What it is for |
|---|---|---|---|
| `user_id` | `uuid` | no | FK → `users.id`, CASCADE |
| `provider` | `auth_identities_provider_enum` | no | `google` |
| `provider_subject` | `varchar(255)` | no | The provider's stable subject (Google's `sub`) |

**Constraint:** `uq_auth_identities_provider_subject` on
`(provider, provider_subject)`.

**The rule that matters:** resolve an identity on `provider_subject`, **never**
on the provider's email. A Google account's address can change, and matching on
it is exactly how two different people's accounts get silently merged. PRD §4
is explicit that a Google login must not silently merge into an existing
password account.

## 6. Token lifecycles

What no per-entity doc can show: which rows move, and when.

### Verification token 🟢

```
POST /auth/register
  └─ ONE transaction:  INSERT users
                       UPDATE auth_tokens SET consumed_at = now()   (retire any live ones)
                       INSERT auth_tokens (email_verification, +24h)
  └─ after commit:     email the link   ← failure is logged and swallowed

POST /auth/verify-email   { token }
  └─ ONE transaction, row locked:
       SELECT ... WHERE token_hash = ? AND purpose = 'email_verification' FOR UPDATE
       reject if missing | consumed_at ≠ null | expires_at ≤ now   ← one shared message
       UPDATE auth_tokens SET consumed_at = now()
       UPDATE users       SET email_verified_at = now()

POST /auth/resend-verification   (authenticated, no body)
  └─ already verified → 200, no row, no email
  └─ otherwise → retire + mint + send, as at registration
```

### Reset token 🟢

```
POST /auth/forgot-password   { email }
  └─ no account | no password (Google-only) | suspended → return silently
  └─ ONE transaction:  retire live reset tokens, INSERT one (+30m)
  └─ email, NOT awaited   ← a ~500ms send on the account-exists branch alone
                             would make response time an enumeration oracle

POST /auth/reset-password   { token, password, confirmPassword }
  └─ same locked single-use redemption as verify-email, purpose = 'password_reset'
  └─ UPDATE auth_tokens SET consumed_at;  UPDATE users SET password = argon2(new)
  └─ after commit: "your password was changed" notice
```

Every failure in both redemption paths — unknown, expired, already consumed,
and (for reset) "that account has no password" — returns **one identical
message**. A specific one would confirm a token existed, and when.

### Refresh token family 🔵

```
login / google callback
  └─ INSERT sessions (family_id = new uuid, rotation_count = 0, +30d)
  └─ refresh token in an HttpOnly cookie; the raw value is never stored

POST /auth/refresh   (cookie)
  └─ ONE transaction, row locked on refresh_token_hash:
       not found                → 401
       rotated_at ≠ null        → REPLAY. Revoke the ENTIRE family, 401, log a warning
       not active (expired/revoked) → 401
       otherwise:  UPDATE old SET rotated_at = now()
                   INSERT new (same family_id, rotation_count + 1)
                   issue a fresh access token

POST /auth/logout   (cookie)
  └─ UPDATE sessions SET revoked_at = now() WHERE refresh_token_hash = ?
  └─ clear the cookie
```

**Why the whole family dies on replay:** an already-rotated hash means two
parties hold tokens descended from one login. There is no way to tell which is
the attacker — the legitimate user may be the one holding the stale copy — so
the only safe move is to end the family and force a fresh sign-in.

**Why the row lock:** two concurrent refreshes must not both rotate. Without
`FOR UPDATE` both read the same unrotated row, both succeed, and the family
forks into two valid branches — which then looks exactly like replay the next
time either is used.

## 7. Credentials and serialization

| Column | Algorithm | `select: false` | May appear in a response |
|---|---|---|---|
| `users.password` | Argon2id | ✅ | **Never** |
| `auth_tokens.token_hash` | SHA-256 | ✅ | **Never** |
| `sessions.refresh_token_hash` 🔵 | SHA-256 | ✅ | **Never** |

`UserResponseDto` (`src/modules/users/dto/user-response.dto.ts`) is the worked
example: it omits `password` and `normalized_email`, and converts
`email_verified_at` to a boolean because the client needs the fact, not the
timestamp. `UserMapper.toResponse` is the only sanctioned path from entity to
response.

**Why two algorithms.** Argon2id for passwords: low entropy, chosen by humans,
so guessing must be made expensive — memory-hard and deliberately slow
(`PasswordHelper`, ~19MB). SHA-256 for tokens: 256 bits of randomness from
`randomBytes(32)`, so there is nothing to brute-force, and verification is an
indexed lookup on every email link — it must be fast (`TokenHelper`). Using
Argon2 for tokens would buy nothing and cost a slow query; using SHA-256 for
passwords would be a vulnerability.

**The raw value is never stored, anywhere.** It exists in the email (or the
cookie) and in the request that redeems it. A dump of `auth_tokens` or
`sessions` yields nothing redeemable.

## 8. Gaps

Stated plainly, because a schema doc that reads as complete when it is not is
worse than no doc.

**Access tokens carry `sub` only — by decision.** Doc 13 specs a `sid` claim
validated per request; we are not doing that. The consequence: revoking a
session — on logout, on password reset, on replay detection — stops future
*refreshes* but leaves the current access token valid for the rest of its
15-minute TTL. Logout is eventually-consistent, and PRD §4's "successful
password reset revokes existing sessions" will be satisfied for refresh tokens
only. Revisit by adding `sid` to the payload and a session check in
`JwtStrategy`, which already reads the database on every request.

**Soft delete defeats the cascade.** `users` carries `deleted_at` and
`UsersService.remove` soft-deletes, so `ON DELETE CASCADE` never fires on
normal account deletion. A soft-deleted user's tokens and sessions survive, and
nothing currently filters on the user's `deleted_at` when redeeming one. Either
hard-delete, or revoke dependents explicitly on soft delete.

**`synchronize: true`.** `src/database/data-source.options.ts` sets it true in
every environment, directly contradicting the comment above it — and the
`migrations` table does not exist in the dev database at all. The entire schema
came from synchronize; the migration files have never been executed. Treat them
as untested until a migration actually runs.

**No expired-row cleanup.** `auth_tokens` accumulates consumed and expired rows
forever, and `sessions` will do the same. Neither is correctness-critical — the
queries filter — but both grow unbounded.

**No account-wide session list or "sign out everywhere".** `user_agent` is
stored for it; nothing reads it yet.

## See also

- Doc 12 — the entity classes (note the `passwordHash` drift)
- Doc 13 — endpoint-by-endpoint auth behaviour
- Doc 06 — error codes, including `TOKEN_INVALID` / `EMAIL_NOT_VERIFIED`
- Doc 11 — the per-route throttlers protecting the mail-sending endpoints
