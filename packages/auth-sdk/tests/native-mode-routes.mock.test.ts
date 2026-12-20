/**
 * Native token mode of the BFF session routes (plain and OpenAPI variants). Real http-client,
 * cookies (wrapped in spies) and handlers; only `fetch` is mocked, with a stateful double of Auth
 * that rotates the refresh token on every refresh and rejects a token it already rotated.
 *
 * The mode is off unless the consumer passes `nativeClients`. When on, a request with
 * `X-Eva-Client: native` gets tokens in the body and never touches a cookie.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { evaAuthRoutes } from '../src/hono/auth-routes'
import { evaAuthOpenAPIRoutes } from '../src/hono-openapi'
import {
  clearTokenCookies,
  readTokensFromCookies,
  setAccessTokenCookie,
  setTokenCookies,
} from '../src/cookies'

vi.mock('../src/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/config')>()),
  getAuthUrl: () => 'http://auth.test',
  getCookieDomain: () => undefined,
  getProduct: () => 'whatsapp-panel',
}))

vi.mock('../src/cookies', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/cookies')>()
  return {
    ...real,
    readTokensFromCookies: vi.fn(real.readTokensFromCookies),
    setTokenCookies: vi.fn(real.setTokenCookies),
    setAccessTokenCookie: vi.fn(real.setAccessTokenCookie),
    clearTokenCookies: vi.fn(real.clearTokenCookies),
  }
})

const mockFetch = vi.fn()
globalThis.fetch = mockFetch

const NATIVE = { 'x-eva-client': 'native' }
const JSON_HEADERS = {
  'content-type': 'application/json',
  // The login needs a User-Agent: Bowser throws on an empty one (existing behavior).
  'user-agent':
    'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
}
const NATIVE_ORIGINS = ['tauri://localhost', 'http://tauri.localhost']
const ENABLED = { nativeClients: { origins: NATIVE_ORIGINS } }
const COOKIE =
  'eva_whatsapp-panel_access_token=cookie-access; eva_whatsapp-panel_refresh_token=cookie-sess:cookie-refresh'

const b64 = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')
/** A JWT-shaped string (unsigned): the BFF only reads `exp` from the token Auth just issued. */
const fakeJwt = (n: number, ttlSeconds = 900) =>
  `${b64({ alg: 'ES256' })}.${b64({ n, exp: Math.floor(Date.now() / 1000) + ttlSeconds })}.sig`

type AuthCall = { path: string; headers: Record<string, string>; body: unknown }

/** Auth double: tokens in headers, strict rotation (a rotated refresh token is rejected). */
function createAuthDouble(opts: { jwt?: (n: number) => string } = {}) {
  const calls: AuthCall[] = []
  let generation = 0
  const live = new Set<string>()
  const issued: { access: string; refresh: string }[] = []
  const issue = () => {
    generation += 1
    const pair = {
      access: (opts.jwt ?? fakeJwt)(generation),
      refresh: `sess-1:refresh-${generation}`,
    }
    live.add(pair.refresh)
    issued.push(pair)
    return pair
  }
  const ok = (data: unknown, tokens?: { access: string; refresh: string }) =>
    new Response(JSON.stringify({ data }), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        ...(tokens && {
          'x-eva-new-access-token': tokens.access,
          'x-eva-new-refresh-token': tokens.refresh,
        }),
      },
    })
  const unauthorized = () =>
    new Response(
      JSON.stringify({ error: { code: 'unauthorized', message: 'denied' } }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    )

  mockFetch.mockImplementation((url: string, init: RequestInit) => {
    const path = new URL(url).pathname.replace('/api/v1', '')
    const headers = init.headers as Record<string, string>
    calls.push({
      path,
      headers,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    })
    if (path === '/login') {
      return Promise.resolve(ok({ user: { id: 'u1' } }, issue()))
    }
    if (path === '/login/refresh') {
      const presented = headers['x-eva-refresh-token']
      if (presented === undefined || !live.has(presented)) {
        return Promise.resolve(unauthorized())
      }
      live.delete(presented)
      return Promise.resolve(ok({ user: { id: 'u1' } }, issue()))
    }
    if (path === '/login/logout') {
      const presented = headers['x-eva-refresh-token']
      if (presented === undefined || !live.delete(presented)) {
        return Promise.resolve(unauthorized())
      }
      return Promise.resolve(ok({ message: 'bye' }))
    }
    if (path === '/login/get-code') {
      return Promise.resolve(ok({ message: 'sent', challengeId: 'ch-1' }))
    }
    return Promise.resolve(ok({ id: 'u1', name: 'Test' }))
  })
  return { calls, live, issued }
}

const variants = [
  ['plain', (opts = {}) => evaAuthRoutes(opts)],
  ['openapi', (opts = {}) => evaAuthOpenAPIRoutes(opts)],
] as const

let logSpies: ReturnType<typeof vi.spyOn>[]

beforeEach(() => {
  mockFetch.mockReset()
  vi.mocked(readTokensFromCookies).mockClear()
  vi.mocked(setTokenCookies).mockClear()
  vi.mocked(setAccessTokenCookie).mockClear()
  vi.mocked(clearTokenCookies).mockClear()
  logSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  )
})

afterEach(() => {
  for (const spy of logSpies) spy.mockRestore()
  vi.restoreAllMocks()
})

const loginBody = JSON.stringify({
  phone: '+51999999999',
  code: '123456',
  challengeId: 'ch-1',
})

const noCookieTouched = () => {
  expect(setTokenCookies).not.toHaveBeenCalled()
  expect(setAccessTokenCookie).not.toHaveBeenCalled()
  expect(clearTokenCookies).not.toHaveBeenCalled()
}

describe.each(variants)('native token mode (%s)', (_name, build) => {
  const login = (
    headers: Record<string, string> = NATIVE,
    app = build(ENABLED),
  ) =>
    app.request('/login', {
      method: 'POST',
      headers: { ...JSON_HEADERS, ...headers },
      body: loginBody,
    })

  const refresh = (
    body: unknown,
    headers: Record<string, string> = NATIVE,
    app = build(ENABLED),
  ) =>
    app.request('/refresh', {
      method: 'POST',
      headers: { ...JSON_HEADERS, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })

  const logout = (
    body: unknown,
    headers: Record<string, string> = NATIVE,
    app = build(ENABLED),
  ) =>
    app.request('/logout', {
      method: 'POST',
      headers: { ...JSON_HEADERS, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })

  const me = (headers: Record<string, string>, app = build(ENABLED)) =>
    app.request('/me', { headers })

  describe('off by default: the header is ignored and the answer is the cookie one', () => {
    const snapshot = async (res: Response) => ({
      status: res.status,
      body: await res.text(),
      cookies: res.headers.getSetCookie(),
      cacheControl: res.headers.get('cache-control'),
    })

    it('login: identical with and without the header', async () => {
      createAuthDouble()
      const plain = await snapshot(await login({}, build()))
      createAuthDouble()
      const withHeader = await snapshot(await login(NATIVE, build()))

      expect(withHeader).toEqual(plain)
      expect(plain.cookies).toHaveLength(2)
      expect(JSON.parse(plain.body)).toEqual({ data: { user: { id: 'u1' } } })
    })

    it('refresh: reads the cookie, not the body, and rewrites the cookies', async () => {
      const auth = createAuthDouble()
      await login({}, build())
      const cookie = 'eva_whatsapp-panel_refresh_token=sess-1:refresh-1'

      const res = await refresh(
        { refreshToken: 'sess-1:from-body' },
        { ...NATIVE, cookie },
        build(),
      )

      expect(res.status).toBe(200)
      expect(res.headers.getSetCookie()).toHaveLength(2)
      expect(await res.json()).toEqual({ data: { user: { id: 'u1' } } })
      expect(auth.calls.at(-1)?.headers['x-eva-refresh-token']).toBe(
        'sess-1:refresh-1',
      )
    })

    it('logout without a cookie: 401 as today, whatever the body says', async () => {
      const auth = createAuthDouble()

      const res = await logout(
        { refreshToken: 'sess-1:refresh-1' },
        NATIVE,
        build(),
      )

      expect(res.status).toBe(401)
      expect(auth.calls).toEqual([])
    })

    it('me: a cookie works and a Bearer token is ignored', async () => {
      const auth = createAuthDouble()

      const viaBearer = await me(
        { ...NATIVE, authorization: 'Bearer some-token' },
        build(),
      )
      const viaCookie = await me({ ...NATIVE, cookie: COOKIE }, build())

      expect(viaBearer.status).toBe(401)
      expect(viaCookie.status).toBe(200)
      expect(auth.calls).toHaveLength(1)
      expect(auth.calls[0]?.headers.authorization).toBe('Bearer cookie-access')
    })

    it('a foreign Origin is judged by the cookie rules only (403), not by a native check', async () => {
      createAuthDouble()
      const res = await build().request('http://bff.test/refresh', {
        method: 'POST',
        headers: { ...NATIVE, origin: 'https://evil.example' },
      })
      expect(res.status).toBe(403)
    })

    it('an unsupported route keeps working in cookie mode', async () => {
      createAuthDouble()
      const res = await build().request('/sessions', {
        headers: { ...NATIVE, cookie: COOKIE },
      })
      expect(res.status).toBe(200)
    })
  })

  describe('POST /login', () => {
    it('returns the tokens and expiresIn in the body; no cookie, no-store', async () => {
      const auth = createAuthDouble()

      const res = await login()

      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        data: Record<string, unknown>
      }
      expect(body.data).toEqual({
        user: { id: 'u1' },
        accessToken: auth.issued[0]?.access,
        refreshToken: 'sess-1:refresh-1',
        expiresIn: expect.any(Number),
      })
      expect(body.data.expiresIn).toBeGreaterThan(895)
      expect(body.data.expiresIn).toBeLessThanOrEqual(900)
      expect(res.headers.getSetCookie()).toEqual([])
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(readTokensFromCookies).not.toHaveBeenCalled()
      noCookieTouched()
    })

    it('computes expiresIn from the exp of the issued token', async () => {
      createAuthDouble({ jwt: (n) => fakeJwt(n, 1800) })

      const body = (await (await login()).json()) as {
        data: { expiresIn: number }
      }

      expect(body.data.expiresIn).toBeGreaterThan(1795)
      expect(body.data.expiresIn).toBeLessThanOrEqual(1800)
    })

    it('never sends the old refreshTokenExpiresIn field', async () => {
      createAuthDouble()
      const text = await (await login()).text()
      expect(text).not.toContain('refreshTokenExpiresIn')
    })

    it.each(['web', '', 'native-ish'])(
      'treats the unknown mode %j as cookie mode',
      async (value) => {
        createAuthDouble()

        const res = await login({ 'x-eva-client': value })

        expect(res.headers.getSetCookie()).toHaveLength(2)
        expect(res.headers.get('cache-control')).toBe('no-store')
        expect(await res.json()).toEqual({ data: { user: { id: 'u1' } } })
      },
    )

    it('accepts the header value in any case', async () => {
      createAuthDouble()

      const res = await login({ 'X-Eva-Client': ' Native ' })

      expect(res.headers.getSetCookie()).toEqual([])
      expect(await res.json()).toMatchObject({
        data: { accessToken: expect.any(String) },
      })
    })

    it('answers 502 when Auth returns no tokens', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { user: { id: 'u1' } } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )

      const res = await login()

      expect(res.status).toBe(502)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(res.headers.getSetCookie()).toEqual([])
    })

    it('answers 502 when the access token has no readable exp', async () => {
      createAuthDouble({ jwt: (n) => `opaque-${n}` })

      const res = await login()

      expect(res.status).toBe(502)
      expect(await res.text()).not.toContain('opaque-1')
    })

    it('propagates an Auth rejection with no-store', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { code: 'unauthorized', message: 'bad' } }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
      )

      const res = await login()

      expect(res.status).toBe(401)
      expect(res.headers.get('cache-control')).toBe('no-store')
    })
  })

  describe('POST /refresh', () => {
    it('rotates: new pair in the body, no cookie, the old token dies', async () => {
      const auth = createAuthDouble()
      const first = (await (await login()).json()) as {
        data: { refreshToken: string }
      }

      const res = await refresh({ refreshToken: first.data.refreshToken })

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        data: {
          user: { id: 'u1' },
          accessToken: auth.issued[1]?.access,
          refreshToken: 'sess-1:refresh-2',
          expiresIn: expect.any(Number),
        },
      })
      expect(res.headers.getSetCookie()).toEqual([])
      expect(res.headers.get('cache-control')).toBe('no-store')

      const replay = await refresh({ refreshToken: first.data.refreshToken })
      expect(replay.status).toBe(401)
      const next = await refresh({ refreshToken: 'sess-1:refresh-2' })
      expect(next.status).toBe(200)
      noCookieTouched()
    })

    it('sends Auth the token of the body, never the cookie one, and never reads cookies', async () => {
      const auth = createAuthDouble()
      await login()

      await refresh(
        { refreshToken: 'sess-1:refresh-1' },
        { ...NATIVE, cookie: COOKIE },
      )

      const call = auth.calls.find((c) => c.path === '/login/refresh')
      expect(call?.headers['x-eva-refresh-token']).toBe('sess-1:refresh-1')
      expect(readTokensFromCookies).not.toHaveBeenCalled()
    })

    it('cookie with a valid refresh token + native header, but no body: 401, no tokens, Auth not called', async () => {
      const auth = createAuthDouble()

      for (const body of [
        '',
        '{}',
        '{"refreshToken":""}',
        '{"refreshToken":5}',
      ]) {
        const res = await refresh(body, { ...NATIVE, cookie: COOKIE })
        expect(res.status).toBe(401)
        expect(res.headers.get('cache-control')).toBe('no-store')
        expect(res.headers.getSetCookie()).toEqual([])
        expect(await res.text()).not.toContain('cookie-refresh')
      }
      expect(auth.calls).toEqual([])
    })

    it('answers 400 for a malformed JSON body', async () => {
      const auth = createAuthDouble()

      const res = await refresh('{nope')

      expect(res.status).toBe(400)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(auth.calls).toEqual([])
    })

    it('propagates the rejection from Auth and clears no cookie', async () => {
      createAuthDouble()

      const res = await refresh({ refreshToken: 'sess-1:never-issued' })

      expect(res.status).toBe(401)
      expect(res.headers.getSetCookie()).toEqual([])
      expect(res.headers.get('cache-control')).toBe('no-store')
      noCookieTouched()
    })

    it('gives Auth 3 s, so a client retry at 4 s per attempt fits in the 10 s window; the cookie refresh keeps 10 s', async () => {
      createAuthDouble()
      await login()
      const timeout = vi.spyOn(AbortSignal, 'timeout')

      await refresh({ refreshToken: 'sess-1:refresh-1' })
      const native = timeout.mock.calls.at(-1)?.[0] as number
      expect(native).toBeGreaterThan(2_900)
      expect(native).toBeLessThanOrEqual(3_000)

      await refresh(
        {},
        { cookie: 'eva_whatsapp-panel_refresh_token=sess-1:refresh-2' },
        build(),
      )
      expect(timeout).toHaveBeenLastCalledWith(10_000)
    })
  })

  describe('POST /logout', () => {
    it('revokes the token of the body: no Set-Cookie, no-store, cookies not read', async () => {
      const auth = createAuthDouble()
      await login()

      const res = await logout(
        { refreshToken: 'sess-1:refresh-1' },
        { ...NATIVE, cookie: COOKIE },
      )

      expect(res.status).toBe(200)
      expect(res.headers.getSetCookie()).toEqual([])
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(auth.live.has('sess-1:refresh-1')).toBe(false)
      expect(readTokensFromCookies).not.toHaveBeenCalled()
      noCookieTouched()
    })

    it('cookie with a valid refresh + native header, but no body token: 401 and Auth not called', async () => {
      const auth = createAuthDouble()

      const res = await logout('{}', { ...NATIVE, cookie: COOKIE })

      expect(res.status).toBe(401)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(auth.calls).toEqual([])
    })

    it('keeps the cookie mode without the header even when the option is on', async () => {
      createAuthDouble()
      await login()

      const res = await build(ENABLED).request('/logout', {
        method: 'POST',
        headers: {
          cookie: 'eva_whatsapp-panel_refresh_token=sess-1:refresh-1',
        },
      })

      expect(res.status).toBe(200)
      expect(res.headers.getSetCookie().join('\n')).toContain('Max-Age=0')
    })
  })

  describe('GET /me', () => {
    it('sends Auth the Bearer token; ignores the cookie; no-store; cookies not read', async () => {
      const auth = createAuthDouble()

      const res = await me({
        ...NATIVE,
        authorization: 'Bearer native-access',
        cookie: COOKIE,
      })

      expect(res.status).toBe(200)
      expect(res.headers.getSetCookie()).toEqual([])
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(auth.calls[0]?.headers.authorization).toBe('Bearer native-access')
      expect(readTokensFromCookies).not.toHaveBeenCalled()
    })

    it('valid cookie + native header, but no Bearer: 401 and Auth not called', async () => {
      const auth = createAuthDouble()

      const res = await me({ ...NATIVE, cookie: COOKIE })

      expect(res.status).toBe(401)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(auth.calls).toEqual([])
    })

    it('a Bearer token without the native header stays ignored (cookie mode)', async () => {
      const auth = createAuthDouble()

      const res = await me({ authorization: 'Bearer native-access' })

      expect(res.status).toBe(401)
      expect(auth.calls).toEqual([])
    })
  })

  describe('the other session routes answer 400 in native mode', () => {
    const cases: [string, string, string, string?][] = [
      ['PATCH /me', 'PATCH', '/me', '{"name":"x"}'],
      ['DELETE /me', 'DELETE', '/me'],
      ['GET /empresas', 'GET', '/empresas'],
      ['POST /empresa-activa', 'POST', '/empresa-activa', '{"empresaId":null}'],
      ['GET /sessions', 'GET', '/sessions'],
      ['DELETE /sessions/:id', 'DELETE', '/sessions/abc'],
      ['DELETE /sessions', 'DELETE', '/sessions', '{"refreshToken":"a:b"}'],
      // An invalid body must not reach the Zod validator before the native check.
      ['PATCH /me (empty body object)', 'PATCH', '/me', '{}'],
      ['PATCH /me (malformed JSON)', 'PATCH', '/me', '{nope'],
      [
        'POST /empresa-activa (invalid body)',
        'POST',
        '/empresa-activa',
        '{"empresaId":123}',
      ],
    ]

    it.each(cases)(
      '%s: 400, no-store, never falls to cookies or Auth',
      async (_label, method, path, body) => {
        const auth = createAuthDouble()

        const res = await build(ENABLED).request(path, {
          method,
          headers: {
            ...JSON_HEADERS,
            ...NATIVE,
            cookie: COOKIE,
            authorization: 'Bearer native-access',
          },
          ...(body && { body }),
        })

        expect(res.status).toBe(400)
        expect(await res.json()).toMatchObject({
          error: { message: expect.stringMatching(/modo nativo/i) },
        })
        expect(res.headers.get('cache-control')).toBe('no-store')
        expect(res.headers.getSetCookie()).toEqual([])
        expect(auth.calls).toEqual([])
        expect(readTokensFromCookies).not.toHaveBeenCalled()
        noCookieTouched()
      },
    )

    it('POST /get-code is unchanged', async () => {
      const auth = createAuthDouble()

      const res = await build(ENABLED).request('/get-code', {
        method: 'POST',
        headers: { ...JSON_HEADERS, ...NATIVE },
        body: JSON.stringify({ phone: '+51999999999' }),
      })

      expect(res.status).toBe(200)
      expect(auth.calls[0]?.path).toBe('/login/get-code')
    })
  })

  describe('Origin', () => {
    const send = (
      origin: string | undefined,
      path: '/login' | '/refresh' | '/logout' | '/me',
      app = build({ ...ENABLED, allowedOrigins: ['https://app.example.com'] }),
    ) =>
      app.request(`http://bff.test${path}`, {
        method: path === '/me' ? 'GET' : 'POST',
        headers: {
          ...JSON_HEADERS,
          ...NATIVE,
          ...(path === '/me' && { authorization: 'Bearer native-access' }),
          ...(origin !== undefined && { origin }),
        },
        ...(path !== '/me' && {
          body:
            path === '/login'
              ? loginBody
              : JSON.stringify({ refreshToken: 'sess-1:refresh-1' }),
        }),
      })

    it.each([
      'https://evil.example',
      'https://app.example.com', // a web origin allowed for cookies is NOT a native origin
      'http://bff.test', // same host
      'null',
    ])(
      'web Origin %s + native header: 403 on the four routes, Auth not called',
      async (origin) => {
        const auth = createAuthDouble()

        for (const path of ['/login', '/refresh', '/logout', '/me'] as const) {
          const res = await send(origin, path)
          expect(res.status).toBe(403)
          expect(await res.json()).toMatchObject({
            error: { code: 'origin_not_allowed' },
          })
        }
        expect(auth.calls).toEqual([])
      },
    )

    it.each(NATIVE_ORIGINS)(
      'accepts the native origin %s (no allowedOrigins needed)',
      async (origin) => {
        createAuthDouble()

        const res = await send(origin, '/login', build(ENABLED))

        expect(res.status).toBe(200)
        expect(res.headers.getSetCookie()).toEqual([])
      },
    )

    it('accepts an absent Origin', async () => {
      createAuthDouble()
      const res = await send(undefined, '/login')
      expect(res.status).toBe(200)
    })

    it('a native origin WITHOUT the native header is judged by the cookie rules (403)', async () => {
      createAuthDouble()

      const res = await build(ENABLED).request('http://bff.test/refresh', {
        method: 'POST',
        headers: { origin: 'tauri://localhost' },
      })

      expect(res.status).toBe(403)
    })

    it('web Origin + native header: 403 also on get-code and on the routes native mode does not serve', async () => {
      const auth = createAuthDouble()
      const app = build({
        ...ENABLED,
        allowedOrigins: ['https://app.example.com'],
      })
      const headers = {
        ...JSON_HEADERS,
        ...NATIVE,
        origin: 'https://app.example.com',
      }

      const getCode = await app.request('http://bff.test/get-code', {
        method: 'POST',
        headers,
        body: JSON.stringify({ phone: '+51999999999' }),
      })
      const sessions = await app.request('http://bff.test/sessions', {
        headers,
      })

      expect(getCode.status).toBe(403)
      expect(sessions.status).toBe(403)
      expect(auth.calls).toEqual([])
    })

    it.each([
      'tauri://localhost/',
      'tauri://localhost:443',
      'tauri://localhost, tauri://localhost', // a duplicated Origin header, as fetch joins it
      'tauri://evil.localhost',
    ])('Origin %j + native header: 403', async (origin) => {
      const auth = createAuthDouble()

      const res = await send(origin, '/login', build(ENABLED))

      expect(res.status).toBe(403)
      expect(auth.calls).toEqual([])
    })

    it('matches the native origin without distinguishing case (TAURI://LOCALHOST)', async () => {
      createAuthDouble()

      const res = await send('TAURI://LOCALHOST', '/login', build(ENABLED))

      expect(res.status).toBe(200)
    })

    it('the 403 of a native request is no-store; the cookie-mode 403 is untouched', async () => {
      createAuthDouble()
      const app = build(ENABLED)

      const native = await app.request('http://bff.test/me', {
        headers: { ...NATIVE, origin: 'https://evil.example' },
      })
      const cookie = await app.request('http://bff.test/refresh', {
        method: 'POST',
        headers: { origin: 'https://evil.example' },
      })

      expect(native.status).toBe(403)
      expect(native.headers.get('cache-control')).toBe('no-store')
      expect(await native.json()).toMatchObject({
        error: { code: 'origin_not_allowed' },
      })
      expect(cookie.status).toBe(403)
      expect(cookie.headers.get('cache-control')).toBeNull()
      expect(await cookie.json()).toMatchObject({
        error: { code: 'forbidden' },
      })
    })

    it('rejects a malformed nativeClients origin at construction', () => {
      expect(() => build({ nativeClients: { origins: ['*'] } })).toThrow(
        /nativeClients/,
      )
    })

    it.each([
      'https://app.example.com',
      'http://evil.example',
      'https://localhost.evil.example',
      'https://notlocalhost',
      'wss://evil.example',
      'ws://evil.example',
      'ftp://evil.example',
      'file://evil.example',
    ])(
      'rejects the web origin %s in nativeClients at construction',
      (origin) => {
        expect(() => build({ nativeClients: { origins: [origin] } })).toThrow(
          /nativeClients\.origins.*localhost/s,
        )
      },
    )

    it.each([
      'tauri://localhost',
      'capacitor://localhost',
      'http://tauri.localhost',
      'https://tauri.localhost',
      'http://localhost',
      'https://localhost',
      'http://localhost:1420',
      'https://LOCALHOST',
    ])('accepts the packaged-app origin %s in nativeClients', (origin) => {
      expect(() =>
        build({ nativeClients: { origins: [origin] } }),
      ).not.toThrow()
    })

    it('allowedOrigins (cookie CSRF) still accepts a web https origin', () => {
      expect(() =>
        build({ allowedOrigins: ['https://app.example.com'] }),
      ).not.toThrow()
    })
  })

  describe('network failures and timeouts', () => {
    const abort = () =>
      new DOMException('This operation was aborted', 'AbortError')
    const attempts: [string, () => Response | Promise<Response>][] = [
      ['POST /login', () => login()],
      ['POST /refresh', () => refresh({ refreshToken: 'sess-1:refresh-1' })],
      ['POST /logout', () => logout({ refreshToken: 'sess-1:refresh-1' })],
      [
        'GET /me',
        () => me({ ...NATIVE, authorization: 'Bearer native-access' }),
      ],
    ]

    it.each(attempts)(
      '%s: a fetch that rejects (timeout/abort) is 503, no-store, with no raw message',
      async (_label, attempt) => {
        mockFetch.mockRejectedValue(abort())

        const res = await attempt()

        expect(res.status).toBe(503)
        expect(res.headers.get('cache-control')).toBe('no-store')
        expect(res.headers.getSetCookie()).toEqual([])
        const text = await res.text()
        expect(JSON.parse(text)).toEqual({
          error: {
            code: 'service_unavailable',
            message: 'Servicio de autenticación no disponible',
          },
        })
        expect(text).not.toMatch(/abort/i)
      },
    )

    it('the real 3 s refresh timeout ends in 503: a fetch that honors init.signal and never answers', async () => {
      mockFetch.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(init.signal?.reason),
            )
          }),
      )
      const started = Date.now()

      const res = await refresh({ refreshToken: 'sess-1:refresh-1' })

      const elapsed = Date.now() - started
      expect(elapsed).toBeGreaterThanOrEqual(2_900)
      expect(elapsed).toBeLessThan(5_000)
      expect(res.status).toBe(503)
      expect(res.headers.get('cache-control')).toBe('no-store')
      const text = await res.text()
      expect(JSON.parse(text)).toMatchObject({
        error: { code: 'service_unavailable' },
      })
      expect(text).not.toMatch(/abort|timeout|timed out/i)
    }, 10_000)

    it('a plain network error (TypeError: fetch failed) is also 503', async () => {
      mockFetch.mockRejectedValue(new TypeError('fetch failed'))

      const res = await refresh({ refreshToken: 'sess-1:refresh-1' })

      expect(res.status).toBe(503)
      expect(await res.text()).not.toContain('fetch failed')
    })

    it('forwards the Retry-After of an Auth 429 on a native route (the cookie mode does not)', async () => {
      const tooMany = () =>
        new Response(
          JSON.stringify({ error: { code: 'rate_limited', message: 'slow' } }),
          {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after': '3' },
          },
        )
      mockFetch.mockImplementation(() => Promise.resolve(tooMany()))

      const native = await refresh({ refreshToken: 'sess-1:refresh-1' })
      const nativeLogin = await login()
      const cookie = await build(ENABLED).request('/refresh', {
        method: 'POST',
        headers: {
          cookie: 'eva_whatsapp-panel_refresh_token=sess-1:refresh-1',
        },
      })

      expect(native.status).toBe(429)
      expect(native.headers.get('retry-after')).toBe('3')
      expect(native.headers.get('cache-control')).toBe('no-store')
      expect(nativeLogin.status).toBe(429)
      expect(nativeLogin.headers.get('retry-after')).toBe('3')
      expect(cookie.headers.get('retry-after')).toBeNull()
    })

    it('an Auth 5xx keeps its own status (only network failures become 503)', async () => {
      mockFetch.mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: 'internal_error', message: 'boom' },
          }),
          { status: 500, headers: { 'content-type': 'application/json' } },
        ),
      )

      const res = await refresh({ refreshToken: 'sess-1:refresh-1' })

      expect(res.status).toBe(500)
    })

    it('the cookie mode is untouched: the same failure keeps its status and message', async () => {
      mockFetch.mockRejectedValue(abort())

      const res = await build(ENABLED).request('/refresh', {
        method: 'POST',
        headers: {
          cookie: 'eva_whatsapp-panel_refresh_token=sess-1:refresh-1',
        },
      })

      expect(res.status).toBe(500)
      expect(await res.text()).toMatch(/abort/i)
    })
  })

  describe('refresh time budget (service token wait + Auth wait <= 3 s)', () => {
    const forwardingApp = (getServiceToken: () => Promise<string>) =>
      build({
        ...ENABLED,
        clientIpForwarding: {
          getClientIp: () => '203.0.113.7',
          getServiceToken,
        },
      })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('the wait for Auth is 3 s minus what the slow service token already took', async () => {
      const auth = createAuthDouble()
      await login()
      const timeout = vi.spyOn(AbortSignal, 'timeout')
      // Date is frozen and advanced by hand: the budget math is exact, with no real timers.
      vi.useFakeTimers({ toFake: ['Date'] })
      const slowToken = () => {
        vi.setSystemTime(Date.now() + 1_200)
        return Promise.resolve('svc-token')
      }

      const res = await refresh(
        { refreshToken: 'sess-1:refresh-1' },
        NATIVE,
        forwardingApp(slowToken),
      )

      expect(res.status).toBe(200)
      const ms = timeout.mock.calls.at(-1)?.[0] as number
      expect(ms).toBe(1_800)
      expect(
        auth.calls.find((c) => c.path === '/login/refresh')?.headers[
          'x-eva-service-token'
        ],
      ).toBe('svc-token')
    })

    it('answers 503 without calling Auth when too little of the 3 s is left', async () => {
      const auth = createAuthDouble()
      await login()
      const callsBefore = auth.calls.length
      vi.useFakeTimers({ toFake: ['Date'] })
      const spentTokenWait = () => {
        vi.setSystemTime(Date.now() + 2_800)
        return Promise.resolve('svc-token')
      }

      const res = await refresh(
        { refreshToken: 'sess-1:refresh-1' },
        NATIVE,
        forwardingApp(spentTokenWait),
      )

      expect(res.status).toBe(503)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(await res.json()).toMatchObject({
        error: { code: 'service_unavailable' },
      })
      expect(auth.calls).toHaveLength(callsBefore)
    })

    it('without IP forwarding the full 3 s goes to Auth', async () => {
      createAuthDouble()
      await login()
      const timeout = vi.spyOn(AbortSignal, 'timeout')

      await refresh({ refreshToken: 'sess-1:refresh-1' })

      const ms = timeout.mock.calls.at(-1)?.[0] as number
      expect(ms).toBeGreaterThan(2_900)
      expect(ms).toBeLessThanOrEqual(3_000)
    })
  })

  describe('native refresh never waits for another request (<= 3 s)', () => {
    const ok = (n: number) =>
      new Response(JSON.stringify({ data: { user: { id: 'u1' } } }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-eva-new-access-token': fakeJwt(n),
          'x-eva-new-refresh-token': 'sess-1:next',
        },
      })

    it('a hung native refresh with the same token does not hold the next one: it answers well under 8 s', async () => {
      const token = 'sess-1:hung-token'
      // First call: the runtime cancelled the request and its fetch never settles.
      mockFetch.mockImplementationOnce(() => new Promise<Response>(() => {}))
      mockFetch.mockImplementation(() => Promise.resolve(ok(1)))

      void refresh({ refreshToken: token })
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1))
      const second = refresh({ refreshToken: token })

      const outcome = await Promise.race([
        second,
        new Promise<'too slow'>((resolve) =>
          setTimeout(() => resolve('too slow'), 3_000),
        ),
      ])
      expect(outcome).not.toBe('too slow')
      expect((outcome as Response).status).toBe(200)
      expect(mockFetch).toHaveBeenCalledTimes(2)
    })
  })

  describe('refresh token format in the native body', () => {
    it.each([
      ['CRLF (header injection)', 'sess-1:abc\r\nx-evil: 1'],
      ['non-Latin1 character', 'sess-1:tökén✓'],
      ['inner space', 'sess-1: abc'],
      ['control character', 'sess-1:abc\u0000'],
    ])(
      '%s: 400 on /refresh and /logout, Auth not called, no-store',
      async (_label, token) => {
        const auth = createAuthDouble()

        for (const send of [refresh, logout]) {
          const res = await send({ refreshToken: token })
          expect(res.status).toBe(400)
          expect(res.headers.get('cache-control')).toBe('no-store')
          expect(await res.json()).toMatchObject({
            error: {
              code: 'bad_request',
              message: 'Formato de refresh token inválido',
            },
          })
        }
        expect(auth.calls).toEqual([])
      },
    )
  })

  describe('refresh deduplication is per mode', () => {
    it('a native refresh never joins an in-flight cookie refresh with the same token', async () => {
      const release: (() => void)[] = []
      mockFetch.mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            release.push(() =>
              resolve(
                new Response(JSON.stringify({ data: { user: { id: 'u1' } } }), {
                  status: 200,
                  headers: {
                    'content-type': 'application/json',
                    'x-eva-new-access-token': fakeJwt(7),
                    'x-eva-new-refresh-token': 'sess-1:next',
                  },
                }),
              ),
            )
          }),
      )
      const token = 'sess-1:shared-token'
      const timeout = vi.spyOn(AbortSignal, 'timeout')

      const viaCookie = build(ENABLED).request('/refresh', {
        method: 'POST',
        headers: { cookie: `eva_whatsapp-panel_refresh_token=${token}` },
      })
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1))
      const viaNative = refresh({ refreshToken: token })
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2))

      const [cookieMs, nativeMs] = timeout.mock.calls.map(
        ([ms]) => ms as number,
      )
      expect(cookieMs).toBe(10_000)
      expect(nativeMs).toBeGreaterThan(2_900)
      expect(nativeMs).toBeLessThanOrEqual(3_000)
      for (const resolve of release) resolve()
      expect((await viaCookie).status).toBe(200)
      expect((await viaNative).status).toBe(200)
    })
  })

  describe('security', () => {
    it('never writes a token to the console', async () => {
      const auth = createAuthDouble()
      const session = (await (await login()).json()) as {
        data: { refreshToken: string }
      }
      await refresh({ refreshToken: session.data.refreshToken })
      await refresh({ refreshToken: 'sess-1:stale' })
      await me({ ...NATIVE, authorization: 'Bearer native-access' })

      const logged = logSpies
        .flatMap((spy) => spy.mock.calls)
        .map((args) => JSON.stringify(args))
        .join('\n')
      expect(logged).not.toContain('sess-1:')
      expect(logged).not.toContain(auth.issued[0]!.access)
      expect(logged).not.toContain('native-access')
    })
  })
})
