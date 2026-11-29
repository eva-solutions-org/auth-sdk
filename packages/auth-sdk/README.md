# @eva_solutions/auth-sdk

> Official TypeScript client for the EVA Auth Service — secure cookie-based auth with JWT ES256, JWKS rotation, S2S signing, and webhooks.

[![npm version](https://img.shields.io/npm/v/@eva_solutions/auth-sdk)](https://www.npmjs.com/package/@eva_solutions/auth-sdk)
[![npm downloads](https://img.shields.io/npm/dm/@eva_solutions/auth-sdk)](https://www.npmjs.com/package/@eva_solutions/auth-sdk)
[![license MIT](https://img.shields.io/npm/l/@eva_solutions/auth-sdk)](./LICENSE)
[![CI status](https://github.com/eva-solutions-org/auth-sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/eva-solutions-org/auth-sdk/actions/workflows/ci.yml)
[![Provenance](https://img.shields.io/badge/Provenance-%E2%9C%93-blue)](https://docs.npmjs.com/generating-provenance-statements)
[![bundle size](https://img.shields.io/bundlephobia/minzip/@eva_solutions/auth-sdk)](https://bundlephobia.com/package/@eva_solutions/auth-sdk)

---

`@eva_solutions/auth-sdk` is the official TypeScript client for the EVA Auth Service. It handles the full authentication lifecycle — OTP login, secure cookie-based session management, automatic token refresh, and JWT verification with ES256 + JWKS rotation — so application code stays clean.

The SDK bridges two transport layers: HttpOnly cookies between the React frontend and the Hono backend, and custom headers between the backend and the EVA Auth Service. Neither layer is visible to consumers.

It ships as tree-shakeable ESM + CJS with TypeScript declarations, sourcemaps, and zero runtime dependencies on heavy frameworks. Pick only the entry points you need.

## Features

- JWT verification with ES256 + automatic JWKS rotation (10 min cache, 30 s refetch cooldown)
- Secure HttpOnly cookie session management — no tokens exposed to JavaScript
- React hooks for client-side auth state (`useAuth`, `useUser`, `useSessions`, `useEmpresas`)
- Hono middleware and pre-built auth routes for server-side route protection
- S2S (service-to-service) client with automatic HMAC canonical signing
- Webhook event verification (HMAC-SHA256 with timestamp window)
- Built-in error handling with `Result<T>` pattern — no thrown exceptions for business flows
- Tree-shakeable ESM + CJS + `.d.ts` with declaration maps and sourcemaps
- 9 independent entry points — import only what your runtime needs
- Typed extra JWT claims via optional Zod schema (`extraClaimsSchema`)
- One npm package for every environment — the Auth Service URL is set at boot with `configureEvaAuth({ authUrl })`

---

## Installation

```bash
pnpm add @eva_solutions/auth-sdk
# or
npm install @eva_solutions/auth-sdk
# or
yarn add @eva_solutions/auth-sdk
```

**Optional peer dependencies** — install only the peers you need:

```bash
pnpm add hono              # required for @eva_solutions/auth-sdk/hono
pnpm add react             # required for @eva_solutions/auth-sdk/react
pnpm add @hono/zod-openapi # required for @eva_solutions/auth-sdk/hono-openapi
```

---

## Quick Start

### Server — Hono

```ts
import { Hono } from 'hono';
import { configureEvaAuth } from '@eva_solutions/auth-sdk';
import { evaAuth, evaAuthRoutes } from '@eva_solutions/auth-sdk/hono';

configureEvaAuth({ authUrl: process.env.AUTH_URL }); // once at boot, before the first request

const app = new Hono();

app.route('/auth', evaAuthRoutes()); // pre-built login / logout / me routes
app.use('/api/*', evaAuth());         // protect routes — verifies JWT, auto-refreshes

app.get('/api/me', (c) => {
  const { id, sessionId } = c.var.evaPayload;
  return c.json({ id, sessionId });
});
```

> `authUrl` is required before the first request that needs the Auth Service. If it is missing, those calls throw a configuration error (HTTP 500, never 401). See [Configuration](#configuration) below.

Typed extra JWT claims:

```ts
import { z } from 'zod';
import { evaAuth } from '@eva_solutions/auth-sdk/hono';

const auth = evaAuth({
  extraClaimsSchema: z.object({
    phone: z.string(),
    empresaId: z.string().uuid(),
  }),
});

app.use('/api/*', auth);
```

### Client — React

```tsx
import { useState } from 'react';
import { EvaAuthProvider, useAuth, useUser } from '@eva_solutions/auth-sdk/react';

function App() {
  return (
    <EvaAuthProvider basePath="/auth">
      <Profile />
    </EvaAuthProvider>
  );
}

function Profile() {
  const { isAuthenticated, isLoading, login, logout } = useAuth();
  const { data: user } = useUser();
  // Two-step OTP login: keep the challengeId in memory between the steps.
  const [challengeId, setChallengeId] = useState<string>();

  if (isLoading) return <p>Loading...</p>;
  if (!isAuthenticated) {
    const phone = '+1555000000';
    return challengeId ? (
      <button onClick={() => login.verify({ phone, code: '123456', challengeId })}>
        Verify code
      </button>
    ) : (
      <button
        onClick={async () => {
          const res = await login.getCode({ phone });
          if (res.ok) setChallengeId(res.data.challengeId);
        }}
      >
        Sign in
      </button>
    );
  }

  return (
    <div>
      <p>Hello, {user?.name}</p>
      <button onClick={logout}>Sign out</button>
    </div>
  );
}
```

> **OTP login needs a `challengeId`.** `get-code` returns `{ data: { message, challengeId } }` and `/login` (and `login.verify`) requires that `challengeId` together with the code. Keep it in memory between the two calls; a new `get-code` invalidates the previous one. A login without it fails with `400`. Coming from 2.x? See the [migration guide](../../docs/migration.md#8-login-otp-requiere-challengeid).

### Generic Runtime (non-Hono backends)

```ts
import { verifyRequest } from '@eva_solutions/auth-sdk/generic';

const result = await verifyRequest(request); // standard Web API Request

if (!result.ok) {
  return new Response('Unauthorized', { status: 401 });
}

const { payload, newCookies } = result.data;
// payload.id, payload.sessionId
// newCookies: string[] | undefined — forward to Set-Cookie if present
```

### Native apps (Tauri, Capacitor)

A packaged app (`http://tauri.localhost`, `https://tauri.localhost` with `useHttpsScheme`, `tauri://localhost`, `capacitor://localhost`, `https://localhost` / `http://localhost` on Capacitor Android) is another site for the BFF, so its `SameSite=Lax` cookies never travel. Native mode lets such an app use the same BFF with tokens in the body instead of cookies. It is **off by default**: without the option the `X-Eva-Client` header is ignored and everything behaves exactly as before.

```ts
const nativeClients = { origins: ['tauri://localhost', 'http://tauri.localhost'] };

app.route('/auth', evaAuthRoutes({ nativeClients }));
app.use('/api/*', evaAuth({ nativeClients }));
// or, without Hono:
const result = await verifyRequest(request, { nativeClients });
// result.data.accessToken, result.data.transport: 'cookie' | 'bearer'
```

Your BFF's CORS must allow the `x-eva-client` and `authorization` request headers for those origins.

`nativeClients.origins` accepts only packaged-app origins, and throws at construction otherwise: a custom scheme (`tauri://localhost`, `capacitor://localhost`), or http(s) whose host is `localhost` or `tauri.localhost` (any port): `http://tauri.localhost`, `https://tauri.localhost` (`useHttpsScheme`), `https://localhost` / `http://localhost` (Capacitor Android, `androidScheme`). Any other http(s) host (a website), or a special non-app scheme (`ws`, `wss`, `ftp`, `file`), throws, because it would receive the tokens in the response body, within reach of its JavaScript. `allowedOrigins` (cookie CSRF) has no such restriction. Mind that `localhost` can also be a local web server on the same machine; without the token it gets nothing. The option is read once (the result is kept per object): changing `origins` afterwards has no effect.

A request that sends `X-Eva-Client: native` is accepted only with no `Origin` or one listed in `origins` (a web `Origin` gets `403`), and it never reads or writes a cookie:

| Route | Native request | Response |
|---|---|---|
| `POST /login` | same body as the cookie mode | `{ data: { user: { id }, accessToken, refreshToken, expiresIn } }` |
| `POST /refresh` | `{ "refreshToken": "<current>" }` | same shape; the refresh token rotates |
| `POST /logout` | `{ "refreshToken": "<current>" }` | `{ data: { message } }` |
| `GET /me` | `Authorization: Bearer <accessToken>` | `{ data: EvaUser }` |

`expiresIn` is the lifetime in seconds left on the access token. Every native response carries `Cache-Control: no-store`. `POST /get-code` is unchanged. The other session routes (`/empresas`, `/sessions`, `PATCH`/`DELETE /me`, `/empresa-activa`) answer `400` in native mode; they never fall back to cookies. This exclusion is deliberate: those routes will be added when a consumer needs them. `evaAuth()` and `verifyRequest()` authenticate a native request by its Bearer token only: no Bearer (or an invalid or expired one) is `401`, an unreachable JWKS is `503`, and there is no implicit refresh. A `Bearer` without the native header is ignored.

**What the native client must do.** Auth accepts the previous refresh token for only 10 s after a rotation; a reused one past that window deletes the session.

- Send one refresh request at a time.
- Persist the new pair in secure storage **before** using it.
- Refresh only in the foreground and with network.
- After an uncertain refresh (see the table), retry once immediately with the **same** token.
- If the retry also fails, **keep the stored token** and try again later with backoff. Ask for a new OTP only for a dead session (401 from Auth, 403 `Cuenta no activa` / `Producto no habilitado`, or 400 `Formato de refresh token inválido`). Keeping the token never makes things worse: Auth derives the successor deterministically from the presented token, and a token presented after its 10 s grace window gets a 401, which is the dead-session answer you would act on anyway; the `503` of the BFF's time budget and the limiter's never reached the rotation.

**Timeouts.** `POST /refresh` is the only route with a tight budget: set the client HTTP timeout to **4 s per attempt**. The BFF spends at most **3 s in total** on a native refresh (the wait for the IP-forwarding service token, up to 2 s, counts against the 3 s that Auth gets; if too little is left it answers `503` without calling Auth; the native refresh is not deduplicated, so it never waits for another request), so it always answers before the client gives up at 4 s and the immediate retry (4 s more) stays inside the 10 s window, counted from the first send. `POST /login`, `POST /logout` and `GET /me` can wait up to 2 s for the service token plus 10 s for Auth, so their client timeout must be **above 12 s** (for example 15 s); a 4 s timeout there would cut healthy requests.

Every native response, errors included, carries `Cache-Control: no-store`. A 429 carries the `Retry-After` (seconds) that Auth sent, when it sent one.

**What to do with each status, per route.**

`POST /refresh`

| Status | Meaning | Client action |
|---|---|---|
| 200 | New pair | Save the pair in secure storage **before** using it. |
| 503, network error, timeout, 500, 502 | Uncertain: Auth may have rotated before failing, and inside its 10 s grace window it returns the same successor for the same token | One immediate retry with the **same** token, inside 10 s from the first send. If it fails again, **keep the token** and retry later with backoff; do not ask for an OTP (a later 401 will say if the session died). |
| 429 | Rate limited. Auth answers 429 **before** rotating, so the token is intact | On a **first** attempt, wait `Retry-After` (up to 60 s) and retry with the same token. If the 429 arrives on the **retry** of an uncertain attempt and the wait does not fit in the 10 s, keep the token and retry later with backoff. A 429 from the backend-wide cap hits every user of the BFF at once: back off with some jitter and do not loop. |
| 401, and 403 `Cuenta no activa` / `Producto no habilitado` | Dead session: Auth already deleted it | Delete the stored tokens and ask for a new OTP. This is what `isDefinitiveRejection` does in cookie mode. |
| 400 `Formato de refresh token inválido` (from Auth, or from the BFF for a token with characters that cannot go in a header) | The stored token is unusable | Delete the stored tokens and ask for a new OTP. |
| 403 `origin_not_allowed`, 400 `No se pudo determinar la IP del cliente` (rate limiter), the BFF's own 400 and 401 for an invalid body | **Not** a dead session: Auth deleted nothing. Configuration, a transient limiter problem, or a client bug | Do not delete tokens and do not ask for an OTP because of these. Fix the client or the BFF configuration (`No se pudo determinar la IP del cliente`: retry later). |

`GET /me` and your routes protected by `evaAuth()`

| Status | Meaning | Client action |
|---|---|---|
| 200 | OK | Use the response. |
| 401 | The access token expired (or is invalid) | Do **one** refresh (table above) and retry the request **once**. Ask for a new OTP only if the refresh fails with a dead session. |
| 429 | Rate limited | Wait `Retry-After`, then retry. |
| 404 | `Usuario no encontrado` | Do not retry. Do one refresh: if it reports a dead session, ask for a new OTP; otherwise show the error. |
| 500, 502, 503, network error, timeout | Auth or the JWKS is unreachable; the session is not dead | Retry later; keep the tokens. |
| 400 `No se pudo determinar la IP del cliente` (rate limiter) | Auth could not tell the caller's IP; transient | Keep the tokens and retry later. |
| 403 `origin_not_allowed` | BFF misconfiguration | Do not retry (see below). |

`POST /login`

| Status | Meaning | Client action |
|---|---|---|
| 200 | Session created | Save the pair in secure storage. |
| 401 | Wrong code or invalid challenge | Re-enter the code or request another; there are no tokens to delete. |
| 400, 403 | Product or company rejected (`Producto no disponible`, `No perteneces a esa empresa`) | Show the reason to the person; do not retry. |
| 429 with `Retry-After` | Rate limited | Wait `Retry-After`. |
| 429 without `Retry-After` | Too many wrong OTP attempts | Request a new code. |
| 503, 500, 502, network error | Auth unreachable | Retry later (a login has no rotated token to protect). |

`POST /logout`

| Status | Meaning | Client action |
|---|---|---|
| 200, 401 | Logged out (or the session was already dead) | Delete the stored tokens. |
| 429 | Rate limited | Wait `Retry-After`; delete the tokens locally meanwhile. |
| 400 | Malformed body or token (client bug) | Delete the tokens locally and fix the client. |
| 403 `Cuenta no activa` / `Producto no habilitado` | Auth already deleted the session | Delete the stored tokens. |
| 403 `origin_not_allowed` | BFF misconfiguration: the session was **not** revoked on the server | Fix the configuration; delete the tokens locally if the person asked to log out. |
| 503, 500, 502, network error | Auth unreachable | Delete the tokens locally and retry the revocation later while you still have the refresh token. |

**The 401 of the BFF.** A `/refresh` or `/logout` body without `refreshToken` gets a 401 from the BFF, not from Auth. It carries the `tokenNotFound` message of `errorMessages` (`Token de acceso no encontrado` by default), while Auth's 401 says `Token inválido`, `Sesión expirada` and similar. A client that always sends the token it stored never sees the BFF one; if it does, it is a client bug, not a dead session.

**The three 400 of `/refresh`.** The BFF's own 400 (invalid body), the limiter's `No se pudo determinar la IP del cliente` and `Formato de refresh token inválido` (from Auth, or from the BFF for a token with invalid characters) all carry `code: bad_request`; only the message tells them apart (compare it by exact equality with the text Auth sends), and only the last one means the stored token is dead.

**403 `origin_not_allowed`.** A 403 whose `error.code` is `origin_not_allowed` comes from the BFF, not from Auth: the app's `Origin` is not in `nativeClients.origins` (or a web page used the native header). It is a configuration error, not a session state: never retry it and never delete tokens because of it. A 403 from Auth carries another code. The code exists only with `errorWire: 'api'` (the default); with `errorWire: 'string'` the body is `{ error: message }` and carries no code, so tell it apart by its message or by testing it in development.

**Your handlers behind `evaAuth({ nativeClients })`.** In native mode the middleware verifies the Bearer token but does not expose it, and the cookies are not the session: a handler must never read the token from the cookies. If it needs the access token, read `Authorization: Bearer` (or use `verifyRequest`, whose `data.accessToken` and `data.transport` give it).

**Security notes.** A Tauri origin does not authenticate the app: it is a public client and any process can send that header. Native mode adds no authority a stolen token would not already give; the protection is the token itself. Keep the refresh token in the native layer (OS keychain or keystore), not in the WebView's JavaScript. Tokens are never logged by the SDK.

### Service-to-Service (service tokens)

```ts
import { createS2SClient, createServiceTokenProvider } from '@eva_solutions/auth-sdk/s2s';

// The provider asks Auth for a service token (HMAC-signed request), caches it,
// renews it 30 s early and de-duplicates concurrent requests.
const tokenProvider = createServiceTokenProvider({
  authUrl: 'https://auth.example.com',
  clientId: 'my-service',
  secretHex: process.env.AUTH_CLIENT_SECRET_HEX!,
  audience: 'auth-api',
});

// Every call goes out as `Authorization: Bearer <token>`; after a 401 the token is
// invalidated and the call is retried once.
const s2s = createS2SClient({ baseUrl: 'https://auth.example.com', tokenProvider });
const user = await s2s.getUser('user-id-123');
```

Verifying a service token you receive (no `product` needed):

```ts
import { serviceTokenAuth } from '@eva_solutions/auth-sdk/hono';

app.use('/v1/internal/*', serviceTokenAuth({ audience: 'whatsapp-api', requiredScope: 'messages:send:text' }));
// c.var.serviceClientId (sub), c.var.serviceClientSlug (client_id), c.var.serviceScopes
```

User sessions are per product: call `configureEvaAuth({ authUrl, product: 'whatsapp-panel' })` at boot. Cookies become `eva_<product>_access_token` / `eva_<product>_refresh_token`.

Low-level signing (when you need manual control). `signS2SHeaders` returns the four
required headers (`x-eva-client-id`, `x-eva-timestamp`, `x-eva-nonce`, `x-eva-signature`);
each call generates a fresh nonce:

```ts
import { signS2SHeaders } from '@eva_solutions/auth-sdk/s2s';

const bodyBytes = new TextEncoder().encode(JSON.stringify({ ids: ['user-id-123'] }));
const headers = await signS2SHeaders({
  method: 'POST',
  path: '/api/v1/internal/users/batch',
  bodyBytes,
  clientId: 'my-service',
  secretHex: process.env.S2S_SECRET!,
});

await fetch('https://auth.example.com/api/v1/internal/users/batch', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: bodyBytes,
});
```

### Verifying inbound S2S requests

If your service receives requests signed via `signS2SHeaders` or `signS2SRequest` (only the Auth token endpoint and `/admin` still use HMAC),
use the server-side verification primitives to authenticate them.

#### Hono middleware (recommended for Hono apps)

```ts
import { Hono } from 'hono'
import { s2sAuth, requireScope } from '@eva_solutions/auth-sdk/hono'

const app = new Hono()

app.use('*', s2sAuth({
  secretStore: async (clientId) => {
    const client = await db.serviceClients.findBySlug(clientId)
    return client?.secret ?? null
  },
  scopesOf: async (clientId) => {
    const client = await db.serviceClients.findBySlug(clientId)
    return client?.scopes ?? []
  },
  onAuth: (clientId, scopes) => {
    logger.info({ clientId, scopes }, 's2s authenticated')
  },
}))

app.use('/admin/*', requireScope('admin'))

app.post('/internal/users', async (c) => {
  const clientId = c.get('s2sClientId')
  // ... handle request
})
```

On verification failure: responds with HTTP 401 and body `{ error: { code, message } }`.
On scope failure: responds with HTTP 403 and body `{ error: { code: 'insufficient_scope', required: '<scope>' } }`.

**Multi-scope (v1.1.0+)**:

```ts
// AND — all scopes must be present
app.get('/admin/audit', s2sAuth(opts), requireScope({ all: ['admin', 'audit'] }), handler)
// 403 if missing any: { error: { code: 'insufficient_scope', requiredAll: [...], missing: [...] } }

// OR — at least one scope must be present
app.get('/data', s2sAuth(opts), requireScope({ any: ['data:read', 'data:write'] }), handler)
// 403 if none: { error: { code: 'insufficient_scope', requiredAny: [...] } }
```

Setup-time validation: empty arrays, empty objects, and mixed `{ all, any }` throw `TypeError` immediately when constructing the middleware.

#### Framework-agnostic (Web API Request)

```ts
import { verifyS2SRequest } from '@eva_solutions/auth-sdk/s2s'

const result = await verifyS2SRequest(request, {
  secretStore: async (clientId) => lookupSecret(clientId),
})

if (!result.ok) {
  return new Response(JSON.stringify({ error: result.error }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  })
}

const { clientId } = result.data
```

#### Replay protection (built-in)

Provide a `replayCache` callback to `verifyS2SRequest` (or `s2sAuth`) for atomic
nonce-based replay protection (every S2S request carries a unique `x-eva-nonce`; the SDK passes the key `${clientId}:${nonce}` and a TTL of `2 * timestampWindowSeconds + 1`, 241 s by default):

```ts
import { Redis } from 'ioredis'
const redis = new Redis(/* ... */)

const replayCache = {
  async setIfAbsent(key: string, ttlSeconds: number): Promise<boolean> {
    const result = await redis.set(key, '1', 'EX', ttlSeconds, 'NX')
    return result === 'OK' // null when key existed (replay detected)
  },
}

const result = await verifyS2SRequest(request, { secretStore, replayCache })
if (!result.ok) return /* handle */
```

The `replayCache.setIfAbsent` callback is **store-agnostic** — wrap Redis, Memcached, an
in-memory `Map`, or any backend that can atomically check-and-set with TTL.

> **Note**: the `replayCache` store should be **shared across all instances of your
> service** for the same `clientId`/secret pair to prevent cross-instance replay.

If `setIfAbsent` rejects (e.g. store unreachable), the error propagates — the SDK
treats store failure as **fail-closed** (no degraded mode).

#### Performance benchmarks (optional)

For empirical timing data of `verifyS2SRequest`, run the on-demand benchmark:

```bash
pnpm exec vitest bench tests/perf/s2s-timing.bench.ts
```

This benchmark is not part of CI by default — use it locally to capture
baseline timing and detect performance regressions when modifying
`verifyS2SRequest` or `buildS2SCanonicalString`.

---

### Webhook Verification

```ts
import { verifyWebhookSignature } from '@eva_solutions/auth-sdk/webhooks';

const isValid = await verifyWebhookSignature({
  payload: req.body,          // raw string body
  signature: req.headers['x-eva-signature']!,
  secret: process.env.WEBHOOK_SECRET!,
  timestamp: req.headers['x-eva-timestamp']!,
});

if (!isValid) return new Response('Forbidden', { status: 403 });
```

---

## Configuration

```ts
import { configureEvaAuth } from '@eva_solutions/auth-sdk';

// Call once at application boot, before the first request
configureEvaAuth({
  authUrl: 'https://auth.example.com',  // required — Auth Service URL (see below)
  cookieDomain: '.example.com',         // share cookies across subdomains
  errorWire: 'api',                     // 'api' (default) | 'string' (legacy 0.x compat)
  errorMessages: {                      // optional — override SDK error messages
    authRequired: 'Authentication required',
  },
});
```

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `authUrl` | `string` | — (required) | Base URL of the Auth Service. Immutable once set. |
| `cookieDomain` | `string` | `undefined` | Cookie `Domain` attribute — use `'.example.com'` for subdomain sharing. |
| `errorWire` | `'api' \| 'string'` | `'api'` | Wire shape for 4xx responses. `'api'` emits `{ error: { code, message } }`. `'string'` emits `{ error: string }` (legacy). |
| `errorMessages` | `Partial<EvaErrorMessages>` | built-in defaults | Granular override of SDK error messages (16 keys). Unknown keys throw. |

The Auth Service URL is configured at runtime with `authUrl`, once at boot, before the first request that needs the Auth Service. One package serves every environment.

- Accepted: `https://host` (a path is allowed), or `http` only on loopback (`localhost`, `127.0.0.1`, `[::1]`).
- Rejected (throws, without echoing the value): remote `http`, malformed values, userinfo, query and fragment.
- Immutable: the same value again is a no-op, a different value throws.
- If it is missing, the calls that need it throw a configuration error (`EvaAuthConfigError`): answer **500**, never 401.
- Auth cookies are always `Secure`. Safari drops them on `http://localhost`, so use https in local development.

For full configuration details see [docs/configuration.md](../../docs/configuration.md).

---

## Entry Points

The SDK exports 9 independent entry points. Import only what your runtime needs.

| Import | Description | Required peer |
|--------|-------------|---------------|
| `@eva_solutions/auth-sdk` | Core: client factory, JWT verify, JWKS, error system, types, constants | — |
| `@eva_solutions/auth-sdk/hono` | `evaAuth()` middleware, `evaAuthRoutes()`, helpers, cookies | `hono >=4.12.19` |
| `@eva_solutions/auth-sdk/react` | `EvaAuthProvider`, `useAuth`, `useUser`, `useSessions`, `useEmpresas`, `authFetch` | `react >=19.2.6` |
| `@eva_solutions/auth-sdk/generic` | `verifyRequest()`, `setTokenCookies()`, `clearTokenCookies()` — Web API `Request` | — |
| `@eva_solutions/auth-sdk/hono-openapi` | `evaAuthOpenAPIRoutes()` — OpenAPI 3.1 variant with `/doc` | `hono >=4.12.19`, `@hono/zod-openapi >=1.4.0` |
| `@eva_solutions/auth-sdk/webhooks` | `verifyWebhookSignature()`, `EVENT_CODES`, webhook types | — |
| `@eva_solutions/auth-sdk/admin` | `createAdminClient()` — service clients and user management | — |
| `@eva_solutions/auth-sdk/s2s` | `createS2SClient()`, `signS2SHeaders()`, `signS2SRequest()` — HMAC S2S signing | — |
| `@eva_solutions/auth-sdk/contracts` | Shared wire contract of the Auth API: error and login schemas, `ERROR_CODES`, header names, `AUTH_ROUTES`. Used by the Auth API; the consumer must resolve a single `zod` copy. See [docs/api.md](../../docs/api.md#eva_solutionsauth-sdkcontracts) | — |

---

## JWT Configuration

The SDK verifies tokens issued by the EVA Auth Service. The JWT `iss` claim is fixed to the value emitted by the official service (`iss: 'auth-service'`), and the user access token `aud` must equal the product you set with `configureEvaAuth({ product })`. Service tokens must carry `typ: 'svc-at+jwt'`, a `svc-` key id and the `aud` of the receiving service. These values reflect the Auth Service contract and are intentional.

---

## Error Handling

All SDK operations return `Result<T>` — never throw for business flows:

```ts
import { isNotFound, isUnauthorized, getMessage } from '@eva_solutions/auth-sdk';

const result = await client.getUser(id);

if (!result.ok) {
  if (isNotFound(result.error)) return c.notFound();
  if (isUnauthorized(result.error)) return c.json({ error: 'Unauthorized' }, 401);
  return c.json({ error: getMessage(result.error) }, 500);
}

return c.json(result.data);
```

Available error helpers (re-exported from core):

```ts
// Type guards
isApiError(err), isSdkError(err)

// Generic matchers
matchError(err, code), matchSdkReason(err, reason)

// API shortcuts (12)
isNotFound, isUnauthorized, isForbidden, isConflict,
isValidationError, isRateLimited, isGone, isUnprocessableEntity,
isBadRequest, isInternalError, isServiceUnavailable, isAccountStateLocked

// SDK shortcuts (6)
isNetworkError, isTokenInvalid, isAuthRequired,
isRefreshNoTokens, isVerifyFailed, isMalformed
```

---

## Documentation

Full API reference, architecture diagrams, and configuration guide are available at:

**[https://eva-solutions-org.github.io/auth-sdk](https://eva-solutions-org.github.io/auth-sdk)**

Generated with TypeDoc + DMT theme. Source in `docs/`.

| Document | Contents |
|----------|----------|
| [docs/api.md](../../docs/api.md) | Complete API reference per entry point |
| [docs/architecture.md](../../docs/architecture.md) | Two-layer model, full auth flow, module structure |
| [docs/configuration.md](../../docs/configuration.md) | configureEvaAuth options (authUrl, cookieDomain, errorWire), build and distribution |
| [docs/security.md](../../docs/security.md) | Cookies, JWT, JWKS cache, deduplication |
| [docs/integrations.md](../../docs/integrations.md) | How the SDK fits the EVA system: consumers, cross-repo contracts, runtime Auth URL, releasing |
| [docs/migration.md](../../docs/migration.md) | Migration guides 2.x → 3.0.0 and 0.x → 1.0.0 |

---

## Security

Found a vulnerability? Please report it via [GitHub Security Advisories](https://github.com/eva-solutions-org/auth-sdk/security/advisories/new) or email `arturo.rodas.gonzales@gmail.com`. **Do not open a public issue for security reports.** See [SECURITY.md](../../SECURITY.md) for the full disclosure process and response timeline.

---

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](../../CONTRIBUTING.md) for the development workflow, changeset process, and coding conventions. Please read [CODE_OF_CONDUCT.md](../../CODE_OF_CONDUCT.md) before participating.

---

## License

[MIT](./LICENSE) © 2026 EVA Solutions

---

*Built on [`jose`](https://github.com/panva/jose), [`hono`](https://hono.dev), [`react`](https://react.dev), and the broader TypeScript ecosystem.*
