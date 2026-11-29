# Admin console backend contract and rollout

This change adds backend support only. The client must connect its admin forms
and implement the invitation/reset pages before these features work end to end.
PR #83 was already merged in main; its enrollment changes are preserved.

## Authorization and responses

Base prefix: `/api/<API_VERSION>/admin` (for example `/api/v1/admin`).
Every management/read endpoint below requires a valid active account whose current
role grants `manage:any`. Trainer and student roles have no access by default.
Roles/status and token versions are read from MongoDB on every protected request;
process-local auth cache entries are not trusted. Membership mutations recheck the
actor inside the transaction and serialize through a shared database lock.

Cookie-authenticated security mutations require an `Origin` exactly matching an
entry in `CORS_ALLOWED_ORIGIN`. Include your same-origin frontend there as well.
Non-browser clients can use `Authorization: Bearer <JWT>` without a cookie.
Tokens and passwords belong in JSON request bodies, never query parameters.

Success: `{ success: true, data: ... }`. List responses also include
`pagination: { page, limit, total, pages }`. Lists default to page 1/limit 25,
allow limit 1–100 and page 1–10000, and sort by createdAt descending with `_id`
as a deterministic tie-breaker. All security writes reject unknown body fields.
Every admin mutation below requires a trimmed `reason` of 3–500 characters.

Errors: 400 invalid input/token, 401 unauthenticated/revoked/inactive, 403 RBAC or
untrusted cookie Origin, 404 absent target, 409 lifecycle/uniqueness conflict,
429 rate limit, 502 SMTP failure, 503 missing email or security initialization
configuration, 500 unexpected database/transaction failures. No stack traces,
passwords, reset hashes or bearer tokens are returned by this console.

## Endpoints

| Method and path | Query or JSON body | Behavior |
| --- | --- | --- |
| GET `/users` | `page`, `limit`, optional `search`, `role` (ObjectId), `status` | Directory; escaped literal case-insensitive search across names, username, email; role label populated. All existing account statuses can be filtered. |
| GET `/users/:id` | — | Safe user detail projection. |
| GET `/roles` | — | Available role IDs, names, labels and permissions. Role definitions remain deployment-managed. |
| PATCH `/users/:id/role` | `{ role, reason }` | Assign an existing non-archived role; revoke all prior sessions/reset links. Organization required for the built-in admin role. |
| PATCH `/users/:id/status` | `{ status: "active" \| "suspended", reason }` | Suspend/reactivate a non-archived, non-deleted account; revoke sessions/reset links. |
| POST `/users/:id/revoke-sessions` | `{ reason }` | Increment token version and invalidate pending password reset links. |
| POST `/users/:id/password-reset` | `{ reason }` | Email a one-hour reset link for an active account; immediately revoke prior sessions and old reset links. Never accepts an administrator-supplied replacement password. |
| GET `/trainer-invitations` | `page`, `limit` | Invitation lifecycle records, including expiry timestamps and delivery status. |
| POST `/trainer-invitations` | `{ email, firstname, lastname?, reason }` | Invite a new trainer; normalized email, 48-hour token. Reissuing rotates the previous token. Existing accounts must use role assignment, never this password-creation workflow. |
| POST `/trainer-invitations/:id/resend` | `{ reason }` | Rotate/re-email a pending/sent/failed invitation, including expired ones. Conflicting lifecycle changes fail instead of resurrecting a revoked token. |
| POST `/trainer-invitations/:id/revoke` | `{ reason }` | Revoke a pending/sent/failed invitation. |
| GET `/audit-logs` | `page`, `limit`, optional `actor` (ObjectId), `target` | Security events with actor, action, target, timestamps and whitelisted change details/reason. |

Account self-demotion and self-suspension are rejected. A database lock prevents
concurrent administrator changes from eliminating all active administrators.
Archived/deleted/pending-deletion accounts cannot be reactivated through this API.

Two public, rate-limited token-consumption endpoints use the same admin prefix:

- POST `/trainer-invitations/accept`: `{ token, username, password }` creates an
  active trainer with the invitation's email/name and configured trainer role.
- POST `/security/reset-password`: `{ token, password }` changes the eligible
  account password, revokes old sessions and requires a fresh login.

Tokens are 32 cryptographically random bytes encoded as 64 hex characters. Only
SHA-256 hashes are stored. Explicit database expiry checks apply independently of
cleanup jobs. Consumption and its audit event commit atomically; concurrent
replays have one winner. Passwords require at least 12 characters and at most
72 UTF-8 bytes (bcrypt's limit); usernames allow 3–60 letters/digits/`_.-`.

## Email and lifecycle behavior

Set the existing SMTP_HOST, SMTP_PORT, SMTP_EMAIL, SMTP_PASSWORD, FROM_NAME and
FROM_EMAIL, plus:

```dotenv
TRAINER_INVITE_URL=https://your-client.example/accept-trainer-invitation
ADMIN_PASSWORD_RESET_URL=https://your-client.example/reset-password
CORS_ALLOWED_ORIGIN=https://your-client.example
```

URLs must be absolute HTTPS, without credentials/query/fragment. Plain HTTP is
allowed only for localhost outside production. Links never use the incoming Host
or Origin. The email includes `#token=<hex>`; the client reads the fragment,
removes it from browser history, and POSTs it in the JSON body to the corresponding
public endpoint. Do not install third-party scripts/analytics on token pages.

States: `pending` (persisted, delivery unconfirmed), `sent` (SMTP accepted and
recorded), `failed`, `accepted` (single-use consumption), `revoked`. An invitation
is effectively expired whenever `expiresAt <= now`, even if stored state is
`sent`; the UI must derive an expired label. A new explicit invitation can replace
a revoked/expired record; resend cannot replace a revoked/accepted record.
Only `sent` tokens can be consumed. SMTP failure records an audit event, marks the
token failed, and returns 502. Missing configuration fails before admin mutation.
Email is sent once through the existing Nodemailer configuration. SMTP acceptance
is not inbox delivery confirmation. A crash after persistence/delivery can leave
a pending record: use resend to rotate and recover. There is no automatic queue,
webhook delivery tracking or retry worker in this change.

Audit events include role/status/session actions, token issuance, delivery
success/failure and successful consumption; self password changes are also
recorded. Unauthenticated forgot-password requests have no actor rather than
falsely attributing them to the account owner. Tokens, hashes, passwords and SMTP
exception strings are excluded. No audit edit/delete endpoint is exposed; this is
application-level append-only history, not a tamper-evident external ledger.
Read requests and denied/invalid requests are not persisted as security events.

## Compatibility and deliberate restrictions

- Public registration now strictly accepts student profile credentials only and
  resolves the existing `student` role server-side. Supplied role/status/version
  fields are rejected. Login password hashes are no longer serialized.
- `PUT /auth/account/update` and legacy `PUT /auth/user/:id` accept only names,
  username, avatar and location. Email/password/role/status/audit metadata cannot
  be mass assigned. Email changes need a separate verified-email workflow.
- Legacy admin `POST /auth/user` and `DELETE /auth/user/:id` return 409, directing
  callers to student registration/trainer invitation or audited suspension.
  This closes arbitrary privileged creation and the old hard-delete-of-actor bug.
- Legacy role-definition POST/PUT/DELETE return 409 for administrators (403 for
  other roles). User role assignment remains supported. Allowing those old
  unaudited writes would bypass membership/session/last-admin safeguards.
- `/auth/update-password` checks the current password, hashes the new password,
  revokes prior sessions and records an audit event atomically; its response
  supplies a fresh cookie for the caller.
- `/auth/forgot-password` returns the same success message for unknown/ineligible
  addresses and failed/missing SMTP. It uses the new reset lifecycle; requesting
  self-service recovery does not revoke sessions before proof of token possession.
  Admin reset initiation does revoke sessions immediately.
- Legacy `PUT /auth/reset-password/:resetToken` remains an alias for consuming
  newly issued reset tokens. Prefer the JSON-body endpoint; application access
  logs redact legacy reset URLs. Proxies must redact this legacy path too.
  Old pre-deployment reset links no longer work. Request a new link. Completion
  requires login rather than automatically authenticating the reset request.

## Deployment and verification

1. Use a MongoDB replica set or sharded cluster with transactions enabled. A
   standalone MongoDB server is unsupported; writes fail closed without audit
   atomicity. The test suite starts a temporary MongoDB 7 replica set.
2. Back up the database. Before rollout, inspect existing email records for mixed
   case/whitespace and resolve normalized duplicates. New writes normalize email;
   no silent migration of historical addresses is performed. Preserve unique
   email and username indexes. Verify the seeded student/trainer/admin roles and
   that at least one active account has a role granting `manage:any`.
3. Build and run `node dist/module/admin/admin.console/initialize.js` against the
   target DB_URI. The idempotent command verifies transaction-capable topology,
   initializes missing tokenVersion fields to 0, creates token/audit indexes and
   inserts the shared membership lock. It does not seed or elevate accounts.
4. Configure SMTP/trusted client URLs/allowed origins; deploy matching client
   token pages and forms with these contracts. Invalidate legacy tokens without a
   version through the new protection checks. Clients must handle 401 by login.
5. Run `npm ci`, `npm run build`, `npm test`. Initialize the i18n submodule first
   (`git submodule update --init --recursive`). CI performs these checks on Node
   22 with submodules initialized. No lint script exists in this repository.
6. Smoke-test real email, trusted-cookie origins, invite acceptance, password
   reset, role changes and cross-instance session revocation in staging before
   production rollout. Unit/integration tests mock SMTP and do not prove delivery.

Deferred: tccp-client implementation, bootcamp/course CRUD changes (existing APIs
remain), permanent account deletion/recovery, verified email changes, role
permission-definition editing, MFA/step-up authentication, automatic delivery
retries, delivery webhooks, external tamper-evident audit export and retention
policy/jobs. The 20-per-15-minute security limiter is process-local by IP; set a
shared edge/store limit for multi-instance deployments and configure trusted
proxy handling to fit the deployment. The application-wide limiter also applies.

## Validation evidence for this PR

Local verification on 29 November 2026 used Node 24.22.1: `npm run build`
passed; `npm test` passed all 26 tests in 9 suites, including 17 admin integration
cases and 2 mail-utility cases. Database tests used temporary MongoDB 7.0.14
(WiredTiger; a replica set for transaction coverage). SMTP was mocked. `git diff
--check` passed. The new CI workflow targets Node 22; its remote result must be
checked independently. The bootcamp constant extraction removes a model/route
circular import exposed by the existing course tests; bootcamp behavior and the
merged enrollment fixes are unchanged.

`npm audit --omit=dev --json` reports 21 production dependency findings: 5 low,
4 moderate, 8 high and 4 critical. Critical reports name form-data, mongoose,
proxy-addr and shell-quote. Broad dependency remediation is deferred rather than
silently bundling unrelated upgrades. Nodemailer is now an explicit dependency
at 10.6.1 instead of relying on the old indirect 6.9.9 installation. This feature
verification is not a claim that the entire existing server is deployment-ready.
