/**
 * `evaAuth()` and `verifyRequest()` in native mode: real ES256 tokens and a real local JWKS.
 * The mode is off unless the consumer passes `nativeClients`; when on, a request with
 * `X-Eva-Client: native` is authenticated by its Bearer token ONLY: no cookie is read, no refresh
 * happens and no cookie is written.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { Hono } from 'hono'
import { evaAuth } from '../src/hono/middleware'
import { verifyRequest } from '../src/generic'
import { readTokensFromCookies } from '../src/cookies'
import { isApiError, isTokenInvalid } from '../src/error-helpers'
import {
  PRODUCT,
  createTestKeys,
  userToken,
  type TestKeys,
} from './helpers/tokens'

vi.mock('../src/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/config')>()),
  getAuthUrl: () => 'http://auth.test',
  getCookieDomain: () => undefined,
  getProduct: () => 'whatsapp-panel',
}))

vi.mock('../src/cookies', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/cookies')>()
  return { ...real, readTokensFromCookies: vi.fn(real.readTokensFromCookies) }
})

const { jwksHolder } = vi.hoisted(() => ({
  jwksHolder: { current: undefined as unknown },
}))
vi.mock('../src/jwks', () => ({
  getJwksKeyFn: () => jwksHolder.current,
}))

const mockFetch = vi.fn()
const realFetch = globalThis.fetch

let keys: TestKeys

beforeAll(async () => {
  keys = await createTestKeys()
  jwksHolder.current = keys.jwks
})

beforeEach(() => {
  mockFetch.mockReset()
  vi.mocked(readTokensFromCookies).mockClear()
  globalThis.fetch = mockFetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  jwksHolder.current = keys.jwks
})

const NATIVE = { 'x-eva-client': 'native' }
const NATIVE_ORIGINS = ['tauri://localhost', 'http://tauri.localhost']
const ENABLED = { nativeClients: { origins: NATIVE_ORIGINS } }

const expired = () =>
  userToken(keys, {
    claims: {
      iat: Math.floor(Date.now() / 1000) - 3600,
      exp: Math.floor(Date.now() / 1000) - 60,
    },
  })

const COOKIES = `eva_${PRODUCT}_access_token=cookie-access; eva_${PRODUCT}_refresh_token=sess-1:cookie-refresh`
const cookieWith = async (sub: string) =>
  `eva_${PRODUCT}_access_token=${await userToken(keys, { claims: { sub } })}`

const app = (opts: Parameters<typeof evaAuth>[0] = {}) => {
  const a = new Hono<{ Variables: { evaPayload: { id: string } } }>()
  a.use('/*', evaAuth(opts))
  a.get('/test', (c) => c.json({ id: c.get('evaPayload').id }))
  return a
}

const noExchange = (res: Response) => {
  expect(res.headers.getSetCookie()).toEqual([])
  expect(mockFetch).not.toHaveBeenCalled()
}

describe('evaAuth: off by default', () => {
  it('ignores the native header: cookie flow, and a Bearer token is ignored too', async () => {
    const res = await app().request('/test', {
      headers: {
        ...NATIVE,
        authorization: 'Bearer garbage',
        cookie: await cookieWith('cookie-user'),
      },
    })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: 'cookie-user' })
  })

  it('a Bearer token without the native header changes nothing even when the option is on', async () => {
    const res = await app(ENABLED).request('/test', {
      headers: {
        authorization: 'Bearer garbage',
        cookie: await cookieWith('cookie-user'),
      },
    })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: 'cookie-user' })
  })

  it('keeps the cookie auto-refresh', async () => {
    const fresh = await userToken(keys, { claims: { sub: 'refreshed' } })
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { user: { id: 'refreshed' } } }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-eva-new-access-token': fresh,
          'x-eva-new-refresh-token': 'sess-1:rotated',
        },
      }),
    )

    const res = await app(ENABLED).request('/test', {
      headers: {
        cookie: `eva_${PRODUCT}_access_token=${await expired()}; eva_${PRODUCT}_refresh_token=sess-1:old`,
      },
    })

    expect(res.status).toBe(200)
    expect(res.headers.getSetCookie()).toHaveLength(2)
  })
})

describe('evaAuth: native mode', () => {
  const request = (headers: Record<string, string>, opts = ENABLED) =>
    app(opts).request('/test', { headers })

  it('authenticates a valid Bearer token: next(), no cookie, no Auth call, cookies never read', async () => {
    const token = await userToken(keys)

    const res = await request({ ...NATIVE, authorization: `Bearer ${token}` })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: 'user-1' })
    noExchange(res)
    expect(readTokensFromCookies).not.toHaveBeenCalled()
  })

  it('accepts the scheme and the header value in any case', async () => {
    const token = await userToken(keys)

    const res = await request({
      'X-Eva-Client': ' NATIVE ',
      authorization: `bearer ${token}`,
    })

    expect(res.status).toBe(200)
  })

  it('valid cookie + native header, no Bearer: 401, cookies not read, no refresh', async () => {
    const res = await request({ ...NATIVE, cookie: COOKIES })

    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({
      error: { code: 'unauthorized', message: 'Autenticación requerida' },
    })
    noExchange(res)
    expect(readTokensFromCookies).not.toHaveBeenCalled()
  })

  it('valid cookie access token + native header, no Bearer: 401', async () => {
    const res = await request({
      ...NATIVE,
      cookie: await cookieWith('cookie-user'),
    })
    expect(res.status).toBe(401)
  })

  it('expired Bearer + refresh cookie: 401 without refresh, cookie or Auth call', async () => {
    const res = await request({
      ...NATIVE,
      authorization: `Bearer ${await expired()}`,
      cookie: COOKIES,
    })

    expect(res.status).toBe(401)
    noExchange(res)
    expect(readTokensFromCookies).not.toHaveBeenCalled()
  })

  it.each([
    'Basic dXNlcjpwYXNz',
    'Bearer',
    'Bearer ',
    'Token abc',
    'Bearer a b',
  ])(
    'a non-Bearer Authorization (%j) is 401, never the cookie flow',
    async (authorization) => {
      const res = await request({
        ...NATIVE,
        authorization,
        cookie: await cookieWith('cookie-user'),
      })

      expect(res.status).toBe(401)
      noExchange(res)
    },
  )

  it('Bearer signed by a stranger key: 401', async () => {
    const forged = await userToken(keys, { key: keys.strangerKey })
    const res = await request({ ...NATIVE, authorization: `Bearer ${forged}` })
    expect(res.status).toBe(401)
    noExchange(res)
  })

  it('Bearer of another product: 401 (same JWT checks as the cookie)', async () => {
    const other = await userToken(keys, { claims: { aud: 'other-product' } })
    const res = await request({ ...NATIVE, authorization: `Bearer ${other}` })
    expect(res.status).toBe(401)
  })

  it('a valid Bearer wins over a different cookie identity', async () => {
    const bearer = await userToken(keys, { claims: { sub: 'bearer-user' } })

    const res = await request({
      ...NATIVE,
      authorization: `Bearer ${bearer}`,
      cookie: await cookieWith('cookie-user'),
    })

    expect(await res.json()).toEqual({ id: 'bearer-user' })
  })

  it('JWKS unreachable: 503, no refresh, no cookie', async () => {
    jwksHolder.current = () => {
      throw new TypeError('fetch failed')
    }

    const res = await request({
      ...NATIVE,
      authorization: `Bearer ${await userToken(keys)}`,
    })

    expect(res.status).toBe(503)
    noExchange(res)
  })

  it.each(['https://evil.example', 'https://app.example.com', 'null'])(
    'web Origin %s + native header: 403, nothing verified',
    async (origin) => {
      const res = await request({
        ...NATIVE,
        origin,
        authorization: `Bearer ${await userToken(keys)}`,
      })

      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({
        error: { code: 'origin_not_allowed' },
      })
      noExchange(res)
    },
  )

  it.each(NATIVE_ORIGINS)('accepts the native origin %s', async (origin) => {
    const res = await request({
      ...NATIVE,
      origin,
      authorization: `Bearer ${await userToken(keys)}`,
    })
    expect(res.status).toBe(200)
  })

  it('rejects a malformed origin at construction', () => {
    expect(() => evaAuth({ nativeClients: { origins: ['*'] } })).toThrow(
      /nativeClients/,
    )
  })

  it('rejects a web origin at construction', () => {
    expect(() =>
      evaAuth({ nativeClients: { origins: ['https://app.example.com'] } }),
    ).toThrow(/nativeClients\.origins/)
  })
})

describe('evaAuth: native rejections are no-store', () => {
  const request = (headers: Record<string, string>, opts = ENABLED) =>
    app(opts).request('/test', { headers })

  it('401 without Bearer, 401 expired, 403 web Origin and 503 JWKS down all carry no-store', async () => {
    const responses = [
      await request({ ...NATIVE, cookie: COOKIES }),
      await request({ ...NATIVE, authorization: `Bearer ${await expired()}` }),
      await request({
        ...NATIVE,
        origin: 'https://evil.example',
        authorization: `Bearer ${await userToken(keys)}`,
      }),
    ]
    jwksHolder.current = () => {
      throw new TypeError('fetch failed')
    }
    responses.push(
      await request({
        ...NATIVE,
        authorization: `Bearer ${await userToken(keys)}`,
      }),
    )

    expect(responses.map((r) => r.status)).toEqual([401, 401, 403, 503])
    for (const res of responses) {
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
  })

  it('does not stamp the consumer success response, nor the cookie-mode rejection', async () => {
    const ok = await request({
      ...NATIVE,
      authorization: `Bearer ${await userToken(keys)}`,
    })
    const cookieRejection = await request({}, ENABLED)

    expect(ok.status).toBe(200)
    expect(ok.headers.get('cache-control')).toBeNull()
    expect(cookieRejection.status).toBe(401)
    expect(cookieRejection.headers.get('cache-control')).toBeNull()
  })

  it.each(['tauri://localhost/', 'tauri://localhost:443', 'null'])(
    'Origin %j is 403',
    async (origin) => {
      const res = await request({
        ...NATIVE,
        origin,
        authorization: `Bearer ${await userToken(keys)}`,
      })
      expect(res.status).toBe(403)
    },
  )

  it('TAURI://LOCALHOST is accepted', async () => {
    const res = await request({
      ...NATIVE,
      origin: 'TAURI://LOCALHOST',
      authorization: `Bearer ${await userToken(keys)}`,
    })
    expect(res.status).toBe(200)
  })
})

describe('verifyRequest', () => {
  const req = (headers: Record<string, string>) =>
    new Request('http://bff.test/x', { headers })

  describe('additive fields (cookie mode)', () => {
    it('returns the cookie access token and transport "cookie"', async () => {
      const token = await userToken(keys)

      const result = await verifyRequest(
        req({ cookie: `eva_${PRODUCT}_access_token=${token}` }),
      )

      expect(result.ok && result.data.accessToken).toBe(token)
      expect(result.ok && result.data.transport).toBe('cookie')
    })

    it('returns the renewed access token after an auto-refresh', async () => {
      const fresh = await userToken(keys, { claims: { sub: 'refreshed' } })
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { user: { id: 'refreshed' } } }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-eva-new-access-token': fresh,
            'x-eva-new-refresh-token': 'sess-1:rotated',
          },
        }),
      )

      const result = await verifyRequest(
        req({
          cookie: `eva_${PRODUCT}_access_token=${await expired()}; eva_${PRODUCT}_refresh_token=sess-1:old`,
        }),
      )

      expect(result.ok && result.data.accessToken).toBe(fresh)
      expect(result.ok && result.data.transport).toBe('cookie')
    })
  })

  it('off by default: the native header is ignored and a Bearer token is ignored', async () => {
    const result = await verifyRequest(
      req({
        ...NATIVE,
        authorization: 'Bearer garbage',
        cookie: await cookieWith('cookie-user'),
      }),
    )

    expect(result).toMatchObject({
      ok: true,
      data: { payload: { id: 'cookie-user' }, transport: 'cookie' },
    })
  })

  it('native: verifies the Bearer token, returns it with transport "bearer" and no cookies', async () => {
    const token = await userToken(keys)

    const result = await verifyRequest(
      req({ ...NATIVE, authorization: `Bearer ${token}` }),
      ENABLED,
    )

    expect(result).toMatchObject({
      ok: true,
      data: {
        payload: { id: 'user-1' },
        accessToken: token,
        transport: 'bearer',
      },
    })
    expect(result.ok && result.data.newCookies).toBeUndefined()
    expect(readTokensFromCookies).not.toHaveBeenCalled()
  })

  it('native + valid cookie, no Bearer: 401 auth_required, cookies not read, no refresh', async () => {
    const result = await verifyRequest(
      req({ ...NATIVE, cookie: COOKIES }),
      ENABLED,
    )

    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'sdk', reason: 'auth_required', status: 401 },
    })
    expect(mockFetch).not.toHaveBeenCalled()
    expect(readTokensFromCookies).not.toHaveBeenCalled()
  })

  it('native + expired Bearer + refresh cookie: 401, no refresh, no cookies', async () => {
    const result = await verifyRequest(
      req({
        ...NATIVE,
        authorization: `Bearer ${await expired()}`,
        cookie: COOKIES,
      }),
      ENABLED,
    )

    expect(result).toMatchObject({ ok: false, error: { status: 401 } })
    expect(result.ok === false && result.newCookies).toBeUndefined()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('native + JWKS unreachable: 503', async () => {
    jwksHolder.current = () => {
      throw new TypeError('fetch failed')
    }

    const result = await verifyRequest(
      req({ ...NATIVE, authorization: `Bearer ${await userToken(keys)}` }),
      ENABLED,
    )

    expect(result).toMatchObject({ ok: false, error: { status: 503 } })
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('native + web Origin: 403 forbidden', async () => {
    const result = await verifyRequest(
      req({
        ...NATIVE,
        origin: 'https://evil.example',
        authorization: `Bearer ${await userToken(keys)}`,
      }),
      ENABLED,
    )

    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'sdk', status: 403 },
    })
  })

  it('the 403 is an SDK error (not Auth): isTokenInvalid() is true for it today, pinned here', async () => {
    const result = await verifyRequest(
      req({ ...NATIVE, origin: 'https://evil.example' }),
      ENABLED,
    )

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.kind).toBe('sdk')
    expect(result.error.status).toBe(403)
    expect(isTokenInvalid(result.error)).toBe(true)
    expect(isApiError(result.error)).toBe(false)
  })

  it('rejects a malformed origin at call time', async () => {
    await expect(
      verifyRequest(req({}), { nativeClients: { origins: ['*'] } }),
    ).rejects.toThrow(/nativeClients/)
  })

  it('rejects a web origin at call time', async () => {
    await expect(
      verifyRequest(req({}), {
        nativeClients: { origins: ['https://app.example.com'] },
      }),
    ).rejects.toThrow(/nativeClients\.origins/)
  })
})
