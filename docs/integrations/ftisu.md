# FTISU LMS authentication

This integration connects LaTeX Studio to the external **https://lms.ftisu.vn**
identity provider. It does not implement courses, grading, or other LMS features.
See [canonical auth schema and safe provider rollout](auth-contract.md) for the
FTISU-compatible local API, explicit account linking and primary-provider switch.
Project ownership, sharing, compilation and AI APIs remain local application APIs.

## Registration and activation

The code can run before the OAuth application is registered. In that state
`GET /api/auth/ftisu/config` returns `enabled: false`, the sign-in button is
disabled and local accounts continue working. There are no fake production
credentials or fallback FTISU identities.

Ask the FTISU administrator to register:

- Application: FTISU LaTeX Studio, website, confidential client.
- Flow: Authorization Code + PKCE S256 / OIDC.
- Scopes: `openid profile email`.
- Development redirect URI: `http://localhost:5173/api/auth/ftisu/callback`.
- Development origin: `http://localhost:5173`.
- Production: the equivalent HTTPS origin and exact callback URI.

Put these values in the ignored `deploy/local/.env`, never the FE or Git:

```dotenv
FTISU_ENABLED=true
FTISU_ISSUER=https://lms.ftisu.vn
FTISU_CLIENT_ID=<issued client ID>
FTISU_CLIENT_SECRET=<issued client secret>
FTISU_REDIRECT_URI=http://localhost:5173/api/auth/ftisu/callback
FTISU_TOKEN_ENCRYPTION_KEY=<64 hex characters>
FTISU_DIRECT_AUTH_ENABLED=false
```

Generate the encryption key once:

```powershell
rtk proxy node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Keep the key stable and back it up securely. Changing it without a migration
invalidates encrypted login transactions and stored provider sessions.
`INTERNAL_API_TOKEN` must match between gateway and identity-service.
When changing the frontend origin, update `FRONTEND_URL`, `CORS_ORIGINS`,
`FTISU_REDIRECT_URI` and the allowlist at FTISU together. Use the same hostname
throughout login (do not mix localhost and 127.0.0.1).

Rebuild/restart only the changed services, preserving the detector GPU settings:

```powershell
rtk proxy docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml -f deploy/local/compose.gpu.yaml up -d --build identity-service api-gateway
```

The identity image runs migrations `003-ftisu-identity.cjs` and `004-auth-contract.cjs` at startup. The migrations
adds provider metadata to accounts and an encrypted FTISU session table; it does
not replace existing account IDs, projects or local password hashes.

## Session model

1. The browser navigates to `/api/auth/ftisu/start?next=/editor/<projectId>`.
2. Identity creates random state/nonce/verifier in an encrypted HttpOnly,
   SameSite=Lax, ten-minute cookie and redirects to the discovered authorize URL.
3. Callback validates the browser transaction, state, response issuer, PKCE,
   ES256 ID-token signature, audience, expiry, nonce and subject. Optional
   `at_hash`/`azp` claims are checked when present.
4. The account is identified by `(issuer, sub)`. A verified email is required.
   An email collision with another account produces `FTISU_ACCOUNT_LINK_REQUIRED`;
   there is deliberately no automatic merge based only on email.
5. Provider tokens are AES-256-GCM encrypted in PostgreSQL. The browser receives
   only a random HttpOnly `ftisu_session` cookie and a non-secret provider hint.
   Production cookies are Secure; HTTP cookies are allowed only for local development.
6. For a cookie-authenticated request, gateway resolves the session through the
   private identity endpoint. Identity checks upstream userinfo and local account
   status, refreshes expiring tokens under a per-session advisory lock, synchronizes
   roles, then issues a server-to-server local bearer for existing services.
   Gateway removes FTISU cookies before proxying to non-FTISU endpoints; only
   identity's `/api/auth/ftisu/*` endpoints receive those browser cookies.
   No upstream or local bearer is returned to the browser for FTISU sign-in.

Ordinary token reads and upstream userinfo/account API calls hold no database
transaction or row lock. Refresh rotation is serialized per session by a
PostgreSQL advisory lock, so only one process spends the single-use refresh
token; it holds no row lock during the provider call, and stores the new tokens
only if the session is still active. FTISU requires a new `refresh_token` on
every refresh and a complete TokenSet including `scope`. Missing or unchanged
refresh tokens are rejected; a consumed token is never reused.

Short local transactions lock the FTISU identity, then the account, then the
session row, the order administrator bans and session revocation also use, and
recheck revocation/expiry/ban before returning a profile or issuing a bearer. A
stale access-token failure cannot revoke a newer token generation;
authentication retries against that generation. An account action that overlaps
a refresh does not overwrite the identity that refresh synchronized.

No positive userinfo cache is used: remote session revocation and role changes
are checked on each protected cookie request. This costs additional FTISU calls
and can encounter its rate limits. Upstream failure returns an error, never a
local-auth fallback. Ambiguous refresh failure invalidates the local session
instead of automatically replaying a possibly consumed refresh token.

Unsafe cookie-authenticated writes require an allowed Origin at gateway; FTISU
account writes additionally require exactly the configured frontend Origin at
identity. The private resolver is not routed through `/api` and requires the
internal service credential. Keep internal services unexposed.

## Roles and account management

- FTISU `Admin` -> application `admin`.
- FTISU `Lecturer` -> application `user`, academicRole `advisor`.
- FTISU `Student` -> application `user`, academicRole `student`.
- FTISU `Staff` -> application `user` with no implied Student/Lecturer role.
- Project owner/editor/viewer memberships remain local and project-specific.
- FTISU names/email/roles are read from FTISU, not editable through local profile APIs.
- Local password login/reset cannot take over an FTISU-managed account.
- Local bans and administrator session revocation invalidate local FTISU sessions.
  They do not ban the central LMS account or log it out of every other application.
- Application logout revokes the FTISU application token and clears the local
  cookie. It does not claim to erase the central LMS browser login cookie.
  If upstream revoke fails, local logout still takes effect and reports an error.

Role mapping is an explicit policy of this application; change it deliberately
if LMS administrators should have different privileges in LaTeX Studio.

## Supported capabilities

| Capability | Application endpoint / UI |
|---|---|
| Discovery, authorize, token exchange, JWKS | Backend automatically; button on login/register |
| Provider userinfo, local mapped profile | `/auth/ftisu/session`, existing `/users/profile` |
| Explicit local account linking | Profile → Liên kết FTISU; `POST /auth/ftisu/link/start` proves both identities and preserves the local UUID/projects |
| Refresh token rotation | Server automatic; `POST /auth/ftisu/refresh` |
| Revoke/logout | `POST /auth/ftisu/logout`, existing logout buttons |
| FTISU `/auth/me` | `GET /auth/ftisu/me` |
| Confidential introspection | `GET /auth/ftisu/verify`, profile page |
| FTISU password recovery | Forgot-password UI; `POST /auth/ftisu/forgot-password` |
| Password reset | FE page `/auth/ftisu/reset-password?token=...`; API `POST /auth/ftisu/reset-password` with `{ token, new_password, confirm_password }` |
| Change password | Profile UI; `POST /auth/ftisu/change-password` |
| Direct login/student registration | FE page `/auth/ftisu/direct`; APIs `POST /auth/ftisu/login` and `POST /auth/ftisu/register`, only when explicitly enabled |

API paths above are relative to `/api`; FE page paths are relative to the website
origin. There is no `/api/auth/ftisu/direct` API. Normally use the password reset
link supplied in FTISU's own email.
The optional direct-login/register mode requires **both** the application's
`FTISU_DIRECT_AUTH_ENABLED=true` and corresponding permission granted by FTISU.
Registration may still be closed or await email verification/administrative approval.
Public password recovery/reset bodies follow FTISU's published schema and do not
receive the confidential client's secret.

## Verification

Automated local integration (build identity/gateway first; existing development
PostgreSQL and core gateway must be running):

```powershell
rtk proxy node services/identity-service/test/ftisu-integration.mjs
```

The test starts isolated identity/gateway processes and an ES256 fake FTISU
provider bound to loopback. It uses real PostgreSQL transactions and project
APIs, cleans up its own test identity/project, and never contacts real FTISU or
prints tokens. It does not prove real FTISU registration, permissions or live login.

After registration, manually verify:

1. Open `http://localhost:5173/auth/login`; the FTISU button becomes available.
2. Start from the LaTeX Studio button, not by opening LMS login directly.
3. Complete FTISU login/consent and return to LaTeX Studio.
4. Reload, open a project, save, compile and scan AI.
5. Check FTISU role/profile and session status on `/profile`.
6. Logout; protected pages must require sign-in again.
7. Test cancellation, expired callback and a role removal with the administrator.

Do not publish live-test success until these checks pass with the registered client.

Official references:
- https://lms.ftisu.vn/api/docs/integration-guide
- https://lms.ftisu.vn/api/v1/openapi.json
- https://lms.ftisu.vn/.well-known/openid-configuration
