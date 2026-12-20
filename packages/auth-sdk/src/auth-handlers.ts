/**
 * Factory de handlers de auth — fuente única de verdad para los 12 endpoints.
 * Compartido entre evaAuthRoutes() (Hono plano) y evaAuthOpenAPIRoutes() (OpenAPIHono).
 * Decisión M2: resolución de messages() por-request (closure evalúa global cada vez).
 */
import type { Context, MiddlewareHandler } from 'hono'
import type { ClientIpForwardingOptions } from './client-ip-forwarding'
import { resolveClientIpForwarder } from './client-ip-config'
import { createHttpClient } from './http-client'
import {
  readTokensFromCookies,
  setTokenCookies,
  setAccessTokenCookie,
  clearTokenCookies,
} from './cookies'
import { deduplicateRefresh } from './refresh-dedup'
import { normalizeOrigins, originInList } from './origin-allowlist'
import {
  readBearerToken,
  requestMode,
  resolveNativeClients,
  secondsUntilExpiry,
  type NativeClientsOptions,
} from './native-client'
import { parseDeviceInfo } from './hono/device-info'
import { resolveErrorMessages, type EvaErrorMessages } from './error-messages'
import {
  getErrorMessages,
  getErrorWire,
  validateErrorMessagesInput,
} from './config'
import {
  ActiveEmpresaSchema,
  GetCodeSchema,
  LoginSchema,
  UpdateUserSchema,
} from './schemas'
import type { EvaError, EvaSdkError, TokenPair } from './types'
import type { SdkErrorReason } from './error-codes'

export interface AuthHandlerOptions {
  errorMessages?: Partial<EvaErrorMessages>
  /**
   * Orígenes extra (`https://app.example.com`, sin path) desde los que se aceptan las mutaciones
   * con cookies, además del propio host de la request. Un `Origin` fuera de esa lista responde 403.
   * Acepta cualquier origen serializado `esquema://host[:puerto]` (también `tauri://localhost`,
   * `capacitor://localhost`) por coincidencia exacta. Lanza al construir si una entrada no lo es
   * (p. ej. `'*'` o `null`).
   */
  allowedOrigins?: readonly string[]
  /**
   * Modo nativo para apps empaquetadas (Tauri, Capacitor), APAGADO por defecto: sin esta opción el
   * header `X-Eva-Client` se ignora y todo funciona con cookies como siempre. Con ella, una
   * petición con `X-Eva-Client: native` se acepta solo sin `Origin` o con uno de `origins` (otro
   * `Origin` responde 403) y se atiende en 4 rutas: `POST /login`, `POST /refresh`, `POST /logout`
   * y `GET /me`. Los tokens viajan en el cuerpo y en `Authorization: Bearer`, nunca en cookies,
   * y las respuestas llevan `Cache-Control: no-store`. Las demás rutas de sesión responden 400
   * en modo nativo. Lanza al construir si un origen no es serializado.
   */
  nativeClients?: NativeClientsOptions
  /**
   * Solo backends. Reenvía la IP real del usuario a Auth en TODAS las llamadas que estas rutas
   * hacen en nombre de un usuario (get-code, login, refresh, logout, me, empresas, sesiones), para
   * que el rate limit y la sesión vean la IP real y no la de este backend. Si `getClientIp`
   * devuelve una IP, pide el token de servicio (`aud: auth-api`, scope `login:client-ip`, máximo
   * 2 s) y envía `x-eva-service-token` y `x-eva-client-ip` juntos; sin IP, ninguno. Si algo falla
   * la llamada sigue sin esos headers, `onError` avisa (sin token ni IP) y no se reintenta el
   * token durante 30 s. `getClientIp` debe leer una fuente confiable (ver docs/security.md).
   */
  clientIpForwarding?: ClientIpForwardingOptions<Context>
}

/**
 * Guardas para la variante OpenAPI de get-code/login: el validador de
 * @hono/zod-openapi responde el 400 antes que el handler, así que
 * no-store y el wire de error se replican aquí. middleware corre antes del validador
 * (JSON malformado); onInvalid es el hook del validador (body que no cumple el schema).
 */
export interface OpenAPIBodyGuard {
  middleware: MiddlewareHandler
  onInvalid: (result: { success: boolean }, c: Context) => Response | undefined
}

export interface AuthHandlers {
  /** Middleware CSRF: rechaza con 403 las mutaciones cuyo `Origin` no está permitido. */
  originGuard: MiddlewareHandler
  openApiGuards: {
    getCode: OpenAPIBodyGuard
    login: OpenAPIBodyGuard
    /**
     * Rechazo nativo de las rutas solo-cookies con cuerpo (`PATCH /me`, `POST /empresa-activa`):
     * en la variante OpenAPI debe correr ANTES del validador, o un cuerpo inválido sale como
     * ZodError en vez del 400 «No soportado en modo nativo». Sin modo nativo, pasa de largo.
     */
    cookieOnly: MiddlewareHandler
  }
  getCode: (c: Context) => Promise<Response>
  login: (c: Context) => Promise<Response>
  refresh: (c: Context) => Promise<Response>
  logout: (c: Context) => Promise<Response>
  getMe: (c: Context) => Promise<Response>
  updateMe: (c: Context) => Promise<Response>
  deleteMe: (c: Context) => Promise<Response>
  getEmpresas: (c: Context) => Promise<Response>
  setActiveEmpresa: (c: Context) => Promise<Response>
  getSessions: (c: Context) => Promise<Response>
  deleteSession: (c: Context) => Promise<Response>
  deleteAllSessions: (c: Context) => Promise<Response>
}

type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502 | 503

const KNOWN_ERROR_STATUSES = new Set<number>([
  400, 401, 403, 404, 409, 429, 500, 502, 503,
])

const REASON_TO_CODE: Record<SdkErrorReason, string> = {
  auth_required: 'unauthorized',
  token_invalid: 'unauthorized',
  refresh_no_tokens: 'unauthorized',
  verify_failed: 'unauthorized',
  network: 'service_unavailable',
  malformed: 'bad_request',
}

function resolveCode(evaError: EvaError): string {
  if (evaError.kind === 'api') return evaError.code
  return REASON_TO_CODE[evaError.reason]
}

function errorResponse(
  c: Context,
  evaError: EvaError,
  status: number,
): Response {
  const safeStatus = KNOWN_ERROR_STATUSES.has(status)
    ? (status as ErrorStatus)
    : 500
  const wire = getErrorWire()
  if (wire === 'api') {
    return c.json(
      { error: { code: resolveCode(evaError), message: evaError.message } },
      safeStatus,
    )
  }
  return c.json({ error: evaError.message }, safeStatus)
}

/**
 * Presupuesto TOTAL del refresh nativo en el BFF: lo que tarda el token de servicio del reenvío de
 * IP (hasta 2 s) más la espera a Auth. Auth acepta el token anterior solo 10 s tras rotar y el
 * cliente reintenta con el mismo token: con 3 s aquí y 4 s de timeout HTTP por intento en el
 * cliente, el BFF siempre contesta antes de que el cliente corte y el reintento cabe en la
 * ventana contada desde el primer envío.
 */
const NATIVE_REFRESH_BUDGET_MS = 3_000
/** Si tras el reenvío de IP queda menos que esto, no vale la pena llamar a Auth: 503. */
const NATIVE_REFRESH_MIN_MS = 500

/** ASCII imprimible visible, sin espacios ni controles: lo único que cabe en un header. */
const REFRESH_TOKEN_FORMAT = /^[!-~]+$/

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Mismo origen = mismo host:puerto que la request; el esquema no cuenta porque tras un proxy que
 * termina TLS el servidor ve `http://` mientras el navegador manda `https://`.
 */
function isOriginAllowed(
  origin: string,
  requestUrl: string,
  allowed: ReadonlySet<string>,
): boolean {
  if (originInList(origin, allowed)) return true
  try {
    return new URL(origin).host === new URL(requestUrl).host
  } catch {
    return false // `Origin: null` (iframes sandbox, redirects entre orígenes) y basura
  }
}

function sdkError(
  reason: SdkErrorReason,
  message: string,
  status: number,
): EvaSdkError {
  return { kind: 'sdk', reason, message, status }
}

/**
 * Construye los 12 handlers de auth con las opciones provistas.
 * Validación temprana de errorMessages si se proveen (lanza si key inválida o valor no-string).
 *
 * Decisión M2 (ADR-012): messages() se resuelve por-request (closure evalúa
 * getErrorMessages() en cada llamada). Permite que configureEvaAuth() post-factory
 * tome efecto en el siguiente request. Tradeoff: ~3 spreads + 2 fn calls per request.
 */
export function buildAuthHandlers(opts: AuthHandlerOptions = {}): AuthHandlers {
  if (opts.errorMessages !== undefined) {
    validateErrorMessagesInput(opts.errorMessages)
  }

  const allowedOrigins = normalizeOrigins(
    opts.allowedOrigins ?? [],
    'allowedOrigins',
  )
  const nativeOrigins = resolveNativeClients(opts.nativeClients)

  const client = createHttpClient()

  // Nunca rompe la llamada: ante un fallo devuelve undefined (sin headers).
  const forwardingHeaders = resolveClientIpForwarder(opts.clientIpForwarding)

  // Resolución diferida por-request (M2)
  const messages = () =>
    resolveErrorMessages(opts.errorMessages, getErrorMessages())

  const bodyGuard = (invalidMessage: () => string): OpenAPIBodyGuard => ({
    middleware: async (c, next) => {
      c.header('Cache-Control', 'no-store')
      try {
        await c.req.json()
      } catch {
        return errorResponse(
          c,
          sdkError('malformed', messages().invalidJsonBody, 400),
          400,
        )
      }
      await next()
    },
    onInvalid: (result, c) => {
      if (result.success) return undefined
      c.header('Cache-Control', 'no-store')
      return errorResponse(c, sdkError('malformed', invalidMessage(), 400), 400)
    },
  })

  const modeOf = (c: Context) =>
    requestMode(nativeOrigins, (name) => c.req.header(name))

  // `native`: el 403 viene de una petición con el header nativo: nunca cacheable y con su propio
  // código (`origin_not_allowed`: error de configuración, distinguible de un 403 de Auth). El 403
  // de cookies queda como siempre.
  const originForbidden = (c: Context, native: boolean): Response => {
    if (native) c.header('Cache-Control', 'no-store')
    return errorResponse(
      c,
      {
        kind: 'api',
        code: native ? 'origin_not_allowed' : 'forbidden',
        message: messages().originNotAllowed,
        status: 403,
      },
      403,
    )
  }

  // Sin `Origin` (curl, servidores) se deja pasar: todo navegador lo manda en las mutaciones.
  // Una petición nativa ya pasó su propia comprobación de origen (`nativeClients.origins`) y no
  // usa cookies, así que no hay nada que proteger de CSRF; con un Origin no listado es 403 aunque
  // el método sea seguro.
  const originGuard: MiddlewareHandler = async (c, next) => {
    const mode = modeOf(c)
    if (mode === 'forbidden') return originForbidden(c, true)
    if (mode === 'native') return next()
    const origin = c.req.header('origin')
    if (
      SAFE_METHODS.has(c.req.method) ||
      origin === undefined ||
      isOriginAllowed(origin, c.req.url, allowedOrigins)
    ) {
      return next()
    }
    return originForbidden(c, false)
  }

  /** Las rutas que el modo nativo no atiende: 400 explícito, nunca el flujo de cookies. */
  const nativeUnsupported = (c: Context): Response | undefined => {
    const mode = modeOf(c)
    if (mode === 'forbidden') return originForbidden(c, true)
    if (mode === 'native') {
      c.header('Cache-Control', 'no-store')
      return errorResponse(
        c,
        sdkError('malformed', 'No soportado en modo nativo', 400),
        400,
      )
    }
    return undefined
  }

  const cookieOnly =
    (handler: (c: Context) => Promise<Response>) =>
    async (c: Context): Promise<Response> =>
      nativeUnsupported(c) ?? handler(c)

  /** Handler de una ruta con modo nativo: recibe si la petición es nativa. */
  const withMode =
    (handler: (c: Context, native: boolean) => Promise<Response>) =>
    async (c: Context): Promise<Response> => {
      const mode = modeOf(c)
      if (mode === 'forbidden') return originForbidden(c, true)
      return handler(c, mode === 'native')
    }

  /** `refreshToken` del cuerpo JSON de una petición nativa; sin cuerpo o sin token es 401. */
  const readBodyRefreshToken = async (
    c: Context,
  ): Promise<{ token: string } | { response: Response }> => {
    const text = await c.req.text()
    let raw: unknown
    if (text.trim() !== '') {
      try {
        raw = JSON.parse(text)
      } catch {
        return {
          response: errorResponse(
            c,
            sdkError('malformed', messages().invalidJsonBody, 400),
            400,
          ),
        }
      }
    }
    const token = (raw as { refreshToken?: unknown } | null | undefined)
      ?.refreshToken
    if (typeof token !== 'string' || token === '') {
      return {
        response: errorResponse(
          c,
          sdkError('auth_required', messages().tokenNotFound, 401),
          401,
        ),
      }
    }
    // Un token con CR/LF o fuera de Latin-1 hace que `fetch` lance al ponerlo en un header (sería
    // un 503 «reintenta»): no es un token que Auth haya emitido, se rechaza aquí sin llamarlo. Mismo
    // texto que el 400 de Auth para un token mal formado: el cliente lo trata igual (sesión muerta).
    if (!REFRESH_TOKEN_FORMAT.test(token)) {
      return {
        response: errorResponse(
          c,
          sdkError('malformed', 'Formato de refresh token inválido', 400),
          400,
        ),
      }
    }
    return { token }
  }

  /**
   * Error de Auth en una respuesta nativa. Un fallo de red o un timeout es 503 con un mensaje fijo
   * (nunca el texto crudo del abort): el cliente lo lee como «reintenta con el mismo token».
   */
  const nativeFailure = (c: Context, error: EvaError): Response => {
    if (error.kind === 'sdk' && error.reason === 'network') {
      return errorResponse(
        c,
        sdkError('network', 'Servicio de autenticación no disponible', 503),
        503,
      )
    }
    // El cliente nativo no puede esperar lo que Auth pidió si el BFF se lo calla.
    if (error.retryAfterSeconds !== undefined) {
      c.header('Retry-After', String(error.retryAfterSeconds))
    }
    return errorResponse(c, error, error.status)
  }

  /** Respuesta de login/refresh nativos: los tokens en el cuerpo y `expiresIn` del access token. */
  const nativeSession = (
    c: Context,
    data: { user: { id: string }; tokens?: TokenPair },
  ): Response => {
    const expiresIn = data.tokens && secondsUntilExpiry(data.tokens.accessToken)
    if (!data.tokens || expiresIn === undefined) {
      return errorResponse(
        c,
        sdkError('malformed', 'Respuesta de Auth sin tokens válidos', 502),
        502,
      )
    }
    return c.json({
      data: {
        user: { id: data.user.id },
        accessToken: data.tokens.accessToken,
        refreshToken: data.tokens.refreshToken,
        expiresIn,
      },
    })
  }

  const handlers: AuthHandlers = {
    originGuard,
    openApiGuards: {
      getCode: bodyGuard(() => messages().invalidPhone),
      login: bodyGuard(() => messages().loginFailed),
      cookieOnly: async (c, next) => nativeUnsupported(c) ?? next(),
    },
    // POST /get-code
    getCode: async (c: Context): Promise<Response> => {
      // Respuestas con challengeId/cookies: nunca cacheables (paridad con el API).
      c.header('Cache-Control', 'no-store')
      let raw: unknown
      try {
        raw = await c.req.json()
      } catch {
        return errorResponse(
          c,
          sdkError('malformed', messages().invalidJsonBody, 400),
          400,
        )
      }
      const parsed = GetCodeSchema.safeParse(raw)
      if (!parsed.success) {
        return errorResponse(
          c,
          sdkError('malformed', messages().invalidPhone, 400),
          400,
        )
      }
      const result = await client.getCode(
        parsed.data,
        await forwardingHeaders(c),
      )
      if (!result.ok) return errorResponse(c, result.error, result.error.status)
      return c.json({ data: result.data })
    },

    // POST /login
    login: withMode(async (c, native) => {
      // Respuestas con challengeId/cookies: nunca cacheables (paridad con el API).
      c.header('Cache-Control', 'no-store')
      let raw: unknown
      try {
        raw = await c.req.json()
      } catch {
        return errorResponse(
          c,
          sdkError('malformed', messages().invalidJsonBody, 400),
          400,
        )
      }
      const parsed = LoginSchema.safeParse(raw)
      if (!parsed.success) {
        return errorResponse(
          c,
          sdkError('malformed', messages().loginFailed, 400),
          400,
        )
      }
      const deviceInfo = parseDeviceInfo(c.req.raw)
      const result = await client.login(
        { ...parsed.data, ...deviceInfo },
        await forwardingHeaders(c),
      )
      if (!result.ok) {
        return native
          ? nativeFailure(c, result.error)
          : errorResponse(c, result.error, result.error.status)
      }
      if (native) return nativeSession(c, result.data)
      if (result.data.tokens) {
        const cookieHeaders = setTokenCookies(result.data.tokens)
        for (const cookie of cookieHeaders) {
          c.header('Set-Cookie', cookie, { append: true })
        }
      }
      return c.json({ data: { user: { id: result.data.user.id } } })
    }),

    // POST /refresh
    refresh: withMode(async (c, native) => {
      if (native) {
        c.header('Cache-Control', 'no-store')
        const body = await readBodyRefreshToken(c)
        if ('response' in body) return body.response
        const refreshToken = body.token
        const startedAt = Date.now()
        const headers = await forwardingHeaders(c)
        const timeoutMs = NATIVE_REFRESH_BUDGET_MS - (Date.now() - startedAt)
        if (timeoutMs < NATIVE_REFRESH_MIN_MS) {
          return nativeFailure(c, sdkError('network', '', 503))
        }
        // Sin deduplicación: unirse a un refresh en curso (o colgado, si el runtime canceló la
        // petición que lo creó) rompería el tope de 3 s. No hace falta: Auth devuelve el MISMO
        // sucesor al mismo token durante su ventana de gracia de 10 s, así que dos refresh
        // simultáneos con el mismo token obtienen el mismo par, cada uno acotado por su timeout.
        const result = await client.refresh({ refreshToken }, headers, {
          timeoutMs,
        })
        if (!result.ok) return nativeFailure(c, result.error)
        return nativeSession(c, result.data)
      }
      const cookieHeader = c.req.header('cookie') || null
      const { refreshToken } = readTokensFromCookies(cookieHeader)
      if (!refreshToken)
        return errorResponse(
          c,
          sdkError('auth_required', messages().tokenNotFound, 401),
          401,
        )
      const headers = await forwardingHeaders(c)
      const result = await deduplicateRefresh(refreshToken, () =>
        client.refresh({ refreshToken }, headers),
      )
      if (!result.ok) return errorResponse(c, result.error, result.error.status)
      if (result.data.tokens) {
        const cookieHeaders = setTokenCookies(result.data.tokens)
        for (const cookie of cookieHeaders) {
          c.header('Set-Cookie', cookie, { append: true })
        }
      }
      return c.json({ data: { user: { id: result.data.user.id } } })
    }),

    // POST /logout
    logout: withMode(async (c, native) => {
      if (native) {
        c.header('Cache-Control', 'no-store')
        const body = await readBodyRefreshToken(c)
        if ('response' in body) return body.response
        const result = await client.logout(
          { refreshToken: body.token },
          await forwardingHeaders(c),
        )
        if (!result.ok) return nativeFailure(c, result.error)
        return c.json({ data: result.data })
      }
      const cookieHeader = c.req.header('cookie') || null
      const { refreshToken } = readTokensFromCookies(cookieHeader)
      if (!refreshToken)
        return errorResponse(
          c,
          sdkError('auth_required', messages().tokenNotFound, 401),
          401,
        )
      const result = await client.logout(
        { refreshToken },
        await forwardingHeaders(c),
      )
      if (!result.ok) return errorResponse(c, result.error, result.error.status)
      const clearHeaders = clearTokenCookies()
      for (const cookie of clearHeaders) {
        c.header('Set-Cookie', cookie, { append: true })
      }
      return c.json({ data: result.data })
    }),

    // GET /me
    getMe: withMode(async (c, native) => {
      if (native) c.header('Cache-Control', 'no-store')
      const accessToken = native
        ? readBearerToken(c.req.header('authorization'))
        : readTokensFromCookies(c.req.header('cookie') || null).accessToken
      if (!accessToken)
        return errorResponse(
          c,
          sdkError('auth_required', messages().tokenNotFound, 401),
          401,
        )
      const result = await client.getUser(
        { accessToken },
        await forwardingHeaders(c),
      )
      if (!result.ok) {
        return native
          ? nativeFailure(c, result.error)
          : errorResponse(c, result.error, result.error.status)
      }
      return c.json({ data: result.data })
    }),

    // PATCH /me
    updateMe: async (c: Context): Promise<Response> => {
      const cookieHeader = c.req.header('cookie') || null
      const { accessToken } = readTokensFromCookies(cookieHeader)
      if (!accessToken)
        return errorResponse(
          c,
          sdkError('auth_required', messages().tokenNotFound, 401),
          401,
        )
      let raw: unknown
      try {
        raw = await c.req.json()
      } catch {
        return errorResponse(
          c,
          sdkError('malformed', messages().invalidJsonBody, 400),
          400,
        )
      }
      const parsed = UpdateUserSchema.safeParse(raw)
      if (!parsed.success) {
        return errorResponse(
          c,
          sdkError('malformed', messages().invalidUpdateBody, 400),
          400,
        )
      }
      const result = await client.updateUser(
        { accessToken, data: parsed.data },
        await forwardingHeaders(c),
      )
      if (!result.ok) return errorResponse(c, result.error, result.error.status)
      return c.json({ data: result.data })
    },

    // DELETE /me
    deleteMe: async (c: Context): Promise<Response> => {
      const cookieHeader = c.req.header('cookie') || null
      const { accessToken } = readTokensFromCookies(cookieHeader)
      if (!accessToken)
        return errorResponse(
          c,
          sdkError('auth_required', messages().tokenNotFound, 401),
          401,
        )
      const result = await client.deleteUser(
        { accessToken },
        await forwardingHeaders(c),
      )
      if (!result.ok) return errorResponse(c, result.error, result.error.status)
      const clearHeaders = clearTokenCookies()
      for (const cookie of clearHeaders) {
        c.header('Set-Cookie', cookie, { append: true })
      }
      return c.json({ data: result.data })
    },

    // GET /empresas
    getEmpresas: async (c: Context): Promise<Response> => {
      const cookieHeader = c.req.header('cookie') || null
      const { accessToken } = readTokensFromCookies(cookieHeader)
      if (!accessToken)
        return errorResponse(
          c,
          sdkError('auth_required', messages().tokenNotFound, 401),
          401,
        )
      const result = await client.getUserEmpresas(
        { accessToken },
        await forwardingHeaders(c),
      )
      if (!result.ok) return errorResponse(c, result.error, result.error.status)
      return c.json({ data: result.data })
    },

    // POST /empresa-activa
    setActiveEmpresa: async (c: Context): Promise<Response> => {
      // Lleva un access token nuevo en una cookie: nunca cacheable.
      c.header('Cache-Control', 'no-store')
      const cookieHeader = c.req.header('cookie') || null
      const { accessToken } = readTokensFromCookies(cookieHeader)
      if (!accessToken)
        return errorResponse(
          c,
          sdkError('auth_required', messages().tokenNotFound, 401),
          401,
        )
      let raw: unknown
      try {
        raw = await c.req.json()
      } catch {
        return errorResponse(
          c,
          sdkError('malformed', messages().invalidJsonBody, 400),
          400,
        )
      }
      const parsed = ActiveEmpresaSchema.safeParse(raw)
      if (!parsed.success) {
        return errorResponse(
          c,
          sdkError(
            'malformed',
            'empresaId inválido: debe ser el id de una empresa o null',
            400,
          ),
          400,
        )
      }
      const result = await client.setActiveEmpresa(
        { accessToken, empresaId: parsed.data.empresaId },
        await forwardingHeaders(c),
      )
      if (!result.ok) return errorResponse(c, result.error, result.error.status)
      // Auth reemite SOLO el access token; sin él la sesión seguiría con la empresa vieja y no hay
      // nada que reescribir: es una respuesta inválida de Auth, no un éxito.
      if (!result.data.accessToken) {
        return errorResponse(
          c,
          sdkError(
            'malformed',
            'Respuesta de Auth sin access token reemitido',
            502,
          ),
          502,
        )
      }
      c.header('Set-Cookie', setAccessTokenCookie(result.data.accessToken), {
        append: true,
      })
      return c.json({ data: { empresaId: result.data.empresaId } })
    },

    // GET /sessions
    getSessions: async (c: Context): Promise<Response> => {
      const cookieHeader = c.req.header('cookie') || null
      const { accessToken } = readTokensFromCookies(cookieHeader)
      if (!accessToken)
        return errorResponse(
          c,
          sdkError('auth_required', messages().tokenNotFound, 401),
          401,
        )
      const result = await client.getSessions(
        { accessToken },
        await forwardingHeaders(c),
      )
      if (!result.ok) return errorResponse(c, result.error, result.error.status)
      return c.json({ data: result.data })
    },

    // DELETE /sessions/:id
    deleteSession: async (c: Context): Promise<Response> => {
      const cookieHeader = c.req.header('cookie') || null
      const { accessToken } = readTokensFromCookies(cookieHeader)
      if (!accessToken)
        return errorResponse(
          c,
          sdkError('auth_required', messages().tokenNotFound, 401),
          401,
        )
      const sessionId = c.req.param('id')
      if (!sessionId || !/^[\w-]+$/.test(sessionId)) {
        return errorResponse(
          c,
          sdkError('malformed', messages().sessionInvalid, 400),
          400,
        )
      }
      const result = await client.deleteSession(
        { accessToken, sessionId },
        await forwardingHeaders(c),
      )
      if (!result.ok) return errorResponse(c, result.error, result.error.status)
      return c.json({ data: result.data })
    },

    // DELETE /sessions
    deleteAllSessions: async (c: Context): Promise<Response> => {
      const cookieHeader = c.req.header('cookie') || null
      const { refreshToken } = readTokensFromCookies(cookieHeader)
      if (!refreshToken)
        return errorResponse(
          c,
          sdkError('auth_required', messages().tokenNotFound, 401),
          401,
        )
      const result = await client.deleteAllSessions(
        { refreshToken },
        await forwardingHeaders(c),
      )
      if (!result.ok) return errorResponse(c, result.error, result.error.status)
      const clearHeaders = clearTokenCookies()
      for (const cookie of clearHeaders) {
        c.header('Set-Cookie', cookie, { append: true })
      }
      return c.json({ data: result.data })
    },
  }

  return {
    ...handlers,
    updateMe: cookieOnly(handlers.updateMe),
    deleteMe: cookieOnly(handlers.deleteMe),
    getEmpresas: cookieOnly(handlers.getEmpresas),
    setActiveEmpresa: cookieOnly(handlers.setActiveEmpresa),
    getSessions: cookieOnly(handlers.getSessions),
    deleteSession: cookieOnly(handlers.deleteSession),
    deleteAllSessions: cookieOnly(handlers.deleteAllSessions),
  }
}
