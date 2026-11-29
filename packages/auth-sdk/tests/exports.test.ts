/**
 * T-036 + GAP-01 + Batch-14: Valida que todos los símbolos públicos nuevos están correctamente
 * exportados desde src/index.ts (entry point raíz @eva/auth-sdk).
 *
 * REQ-EXPORTS-01 LOCKED: error types + error-codes + getMessage disponibles
 * desde el entry point raíz.
 * REQ-EXPORTS-02 (GAP-01): webhooks + admin + s2s accesibles desde raíz.
 * Batch-14 (G1..G7): nuevos exports de constantes catalogadas.
 *
 * Cubre:
 * - ERROR_CODES: runtime object con 12 entries
 * - SDK_ERROR_REASONS: runtime object con 6 entries
 * - getMessage: función helper
 * - EvaApiError / EvaSdkError / EvaError: tipos (importables como type)
 * - CoreErrorCode / ErrorCode / SdkErrorReason: tipos (importables como type)
 * - Webhooks: EVENT_CODES, verifyWebhookSignature, WEBHOOK_TIMESTAMP_WINDOW_SECONDS, WEBHOOK_HEADERS
 * - Admin: createAdminClient, ADMIN_ERROR_CODES
 * - S2S: createS2SClient, signS2SRequest, buildS2SCanonicalString, EMPTY_BODY_SHA256_HEX,
 *        S2S_TIMESTAMP_WINDOW_SECONDS, S2S_SCOPES, S2S_RESPONSE_HEADERS, USERS_BATCH_MAX_IDS
 * - Root: ACCOUNT_STATES
 */
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { SERVICE_AUDIENCE_SCOPES } from '@eva_solutions/auth-contracts'
import {
  // Runtime values — nuevos
  ERROR_CODES,
  SDK_ERROR_REASONS,
  getMessage,
  // Webhooks
  EVENT_CODES,
  verifyWebhookSignature,
  WEBHOOK_TIMESTAMP_WINDOW_SECONDS,
  WEBHOOK_HEADERS,
  // Admin
  createAdminClient,
  ADMIN_ERROR_CODES,
  // S2S
  createS2SClient,
  signS2SRequest,
  signS2SHeaders,
  generateS2SNonce,
  buildS2SCanonicalString,
  EMPTY_BODY_SHA256_HEX,
  S2S_TIMESTAMP_WINDOW_SECONDS,
  S2S_SCOPES,
  S2S_RESPONSE_HEADERS,
  S2S_ERROR_CODES,
  USERS_BATCH_MAX_IDS,
  // S2S server-side — v1.1.0 (REQ-API-06)
  verifyS2SRequest,
  // Account states (G1)
  ACCOUNT_STATES,
  // Runtime values — preexistentes (regresión: no deben haberse roto)
  HEADERS,
  getCookieNames,
  COOKIE_MAX_AGE,
  JWT_CONFIG,
  DEFAULT_ERROR_MESSAGES,
  readTokensFromCookies,
  configureEvaAuth,
  verifyAccessToken,
  createHttpClient,
  createEvaAuth,
  getAuthUrl,
  getCookieDomain,
} from '../src/index'

// Hono S2S exports — from hono barrel (REQ-API-02,03,05)
import { s2sAuth, requireScope } from '../src/hono'

// ──────────────────────────────────────────────────────────────────────────────
// ERROR_CODES
// ──────────────────────────────────────────────────────────────────────────────

describe('ERROR_CODES export (REQ-ERR-01, REQ-ERR-02)', () => {
  it('existe y es un objeto', () => {
    expect(ERROR_CODES).toBeDefined()
    expect(typeof ERROR_CODES).toBe('object')
  })

  it('tiene exactamente 12 entries', () => {
    expect(Object.keys(ERROR_CODES)).toHaveLength(12)
  })

  it('contiene los 12 error codes del Auth Service', () => {
    expect(ERROR_CODES.account_state_locked).toBe('account_state_locked')
    expect(ERROR_CODES.unauthorized).toBe('unauthorized')
    expect(ERROR_CODES.validation_error).toBe('validation_error')
    expect(ERROR_CODES.not_found).toBe('not_found')
    expect(ERROR_CODES.conflict).toBe('conflict')
    expect(ERROR_CODES.forbidden).toBe('forbidden')
    expect(ERROR_CODES.rate_limited).toBe('rate_limited')
    expect(ERROR_CODES.gone).toBe('gone')
    expect(ERROR_CODES.unprocessable_entity).toBe('unprocessable_entity')
    expect(ERROR_CODES.bad_request).toBe('bad_request')
    expect(ERROR_CODES.internal_error).toBe('internal_error')
    expect(ERROR_CODES.service_unavailable).toBe('service_unavailable')
  })

  it('los valores son iguales a sus keys (as const)', () => {
    for (const [k, v] of Object.entries(ERROR_CODES)) {
      expect(v).toBe(k)
    }
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// SDK_ERROR_REASONS
// ──────────────────────────────────────────────────────────────────────────────

describe('SDK_ERROR_REASONS export (REQ-ERR-06, REQ-ERR-07)', () => {
  it('existe y es un objeto', () => {
    expect(SDK_ERROR_REASONS).toBeDefined()
    expect(typeof SDK_ERROR_REASONS).toBe('object')
  })

  it('tiene exactamente 6 entries', () => {
    expect(Object.keys(SDK_ERROR_REASONS)).toHaveLength(6)
  })

  it('contiene los 6 SDK error reasons', () => {
    expect(SDK_ERROR_REASONS.auth_required).toBe('auth_required')
    expect(SDK_ERROR_REASONS.token_invalid).toBe('token_invalid')
    expect(SDK_ERROR_REASONS.refresh_no_tokens).toBe('refresh_no_tokens')
    expect(SDK_ERROR_REASONS.verify_failed).toBe('verify_failed')
    expect(SDK_ERROR_REASONS.network).toBe('network')
    expect(SDK_ERROR_REASONS.malformed).toBe('malformed')
  })

  it('los valores son iguales a sus keys (as const)', () => {
    for (const [k, v] of Object.entries(SDK_ERROR_REASONS)) {
      expect(v).toBe(k)
    }
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// getMessage helper
// ──────────────────────────────────────────────────────────────────────────────

describe('getMessage export (REQ-ERR-11)', () => {
  it('existe y es una función', () => {
    expect(getMessage).toBeDefined()
    expect(typeof getMessage).toBe('function')
  })

  it('retorna el message de un EvaApiError', () => {
    const err = {
      kind: 'api' as const,
      code: 'unauthorized',
      message: 'No autorizado',
      status: 401,
    }
    expect(getMessage(err)).toBe('No autorizado')
  })

  it('retorna el message de un EvaSdkError', () => {
    const err = {
      kind: 'sdk' as const,
      reason: 'auth_required' as const,
      message: 'Sin tokens',
      status: 401,
    }
    expect(getMessage(err)).toBe('Sin tokens')
  })

  it('funciona como alternativa a result.error.message', () => {
    const result = {
      ok: false as const,
      error: {
        kind: 'api' as const,
        code: 'bad_request',
        message: 'Teléfono inválido',
        status: 400,
      },
    }
    expect(getMessage(result.error)).toBe(result.error.message)
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// Regresión: exports preexistentes no rotos por T-035
// ──────────────────────────────────────────────────────────────────────────────

describe('exports preexistentes — regresión (T-035 no rompió nada)', () => {
  it('HEADERS existe y tiene AUTHORIZATION', () => {
    expect(HEADERS).toBeDefined()
    expect(typeof HEADERS.AUTHORIZATION).toBe('string')
  })

  it('getCookieNames devuelve ACCESS_TOKEN y REFRESH_TOKEN con el producto configurado', () => {
    configureEvaAuth({ product: 'whatsapp-panel', serviceCredentials: null })
    expect(getCookieNames().ACCESS_TOKEN).toBe(
      'eva_whatsapp-panel_access_token',
    )
    expect(getCookieNames().REFRESH_TOKEN).toBe(
      'eva_whatsapp-panel_refresh_token',
    )
  })

  it('COOKIE_MAX_AGE existe y tiene ACCESS_TOKEN y REFRESH_TOKEN', () => {
    expect(COOKIE_MAX_AGE).toBeDefined()
    expect(typeof COOKIE_MAX_AGE.ACCESS_TOKEN).toBe('number')
    expect(typeof COOKIE_MAX_AGE.REFRESH_TOKEN).toBe('number')
  })

  it('JWT_CONFIG existe', () => {
    expect(JWT_CONFIG).toBeDefined()
  })

  it('DEFAULT_ERROR_MESSAGES existe y tiene 17 keys', () => {
    expect(DEFAULT_ERROR_MESSAGES).toBeDefined()
    expect(Object.keys(DEFAULT_ERROR_MESSAGES)).toHaveLength(17)
  })

  it('readTokensFromCookies es función', () => {
    expect(typeof readTokensFromCookies).toBe('function')
  })

  it('configureEvaAuth es función', () => {
    expect(typeof configureEvaAuth).toBe('function')
  })

  it('getPublicKey, fetchJwks, clearJwksCache NO están en el barrel (S-CL-01 — REQ-CL-03/04/05)', async () => {
    // Estos 3 símbolos fueron eliminados del barrel en v2.0.0 (REQ-CL-03/04/05).
    // Verificamos que no están presentes en el namespace exportado.
    const sdk = await import('../src/index')
    expect((sdk as Record<string, unknown>)['getPublicKey']).toBeUndefined()
    expect((sdk as Record<string, unknown>)['fetchJwks']).toBeUndefined()
    expect((sdk as Record<string, unknown>)['clearJwksCache']).toBeUndefined()
  })

  it('verifyAccessToken es función', () => {
    expect(typeof verifyAccessToken).toBe('function')
  })

  it('createHttpClient es función', () => {
    expect(typeof createHttpClient).toBe('function')
  })

  it('createEvaAuth es función', () => {
    expect(typeof createEvaAuth).toBe('function')
  })

  it('getAuthUrl / getCookieDomain son funciones', () => {
    expect(typeof getAuthUrl).toBe('function')
    expect(typeof getCookieDomain).toBe('function')
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// GAP-01: Módulo webhooks accesible desde raíz (REQ-EXPORTS-02)
// ──────────────────────────────────────────────────────────────────────────────

describe('webhooks exports desde raíz (GAP-01, REQ-EXPORTS-02)', () => {
  it('EVENT_CODES existe y es un objeto', () => {
    expect(EVENT_CODES).toBeDefined()
    expect(typeof EVENT_CODES).toBe('object')
  })

  it('verifyWebhookSignature es función', () => {
    expect(typeof verifyWebhookSignature).toBe('function')
  })

  it('WEBHOOK_TIMESTAMP_WINDOW_SECONDS es número', () => {
    expect(typeof WEBHOOK_TIMESTAMP_WINDOW_SECONDS).toBe('number')
    expect(WEBHOOK_TIMESTAMP_WINDOW_SECONDS).toBeGreaterThan(0)
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// GAP-01: Módulo admin accesible desde raíz (REQ-EXPORTS-02)
// ──────────────────────────────────────────────────────────────────────────────

describe('admin exports desde raíz (GAP-01, REQ-EXPORTS-02)', () => {
  it('createAdminClient es función', () => {
    expect(typeof createAdminClient).toBe('function')
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// GAP-01: Módulo S2S accesible desde raíz (REQ-EXPORTS-02)
// ──────────────────────────────────────────────────────────────────────────────

describe('s2s exports desde raíz (GAP-01, REQ-EXPORTS-02)', () => {
  it('createS2SClient es función', () => {
    expect(typeof createS2SClient).toBe('function')
  })

  it('signS2SRequest es función', () => {
    expect(typeof signS2SRequest).toBe('function')
  })

  it('signS2SHeaders y generateS2SNonce son funciones', () => {
    expect(typeof signS2SHeaders).toBe('function')
    expect(typeof generateS2SNonce).toBe('function')
  })

  it('buildS2SCanonicalString es función', () => {
    expect(typeof buildS2SCanonicalString).toBe('function')
  })

  it('EMPTY_BODY_SHA256_HEX es string no vacío', () => {
    expect(typeof EMPTY_BODY_SHA256_HEX).toBe('string')
    expect(EMPTY_BODY_SHA256_HEX.length).toBeGreaterThan(0)
  })

  it('S2S_TIMESTAMP_WINDOW_SECONDS es número', () => {
    expect(typeof S2S_TIMESTAMP_WINDOW_SECONDS).toBe('number')
    expect(S2S_TIMESTAMP_WINDOW_SECONDS).toBeGreaterThan(0)
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// Batch-14 G1: ACCOUNT_STATES accesible desde raíz
// ──────────────────────────────────────────────────────────────────────────────

describe('ACCOUNT_STATES export (Batch-14 G1)', () => {
  it('existe y es un objeto', () => {
    expect(ACCOUNT_STATES).toBeDefined()
    expect(typeof ACCOUNT_STATES).toBe('object')
  })

  it('tiene exactamente 6 entries', () => {
    expect(Object.keys(ACCOUNT_STATES)).toHaveLength(6)
  })

  it('contiene los 6 estados de cuenta', () => {
    expect(ACCOUNT_STATES.no_verificado).toBe('no_verificado')
    expect(ACCOUNT_STATES.verificado).toBe('verificado')
    expect(ACCOUNT_STATES.pendiente_de_verificacion).toBe(
      'pendiente_de_verificacion',
    )
    expect(ACCOUNT_STATES.suspendido).toBe('suspendido')
    expect(ACCOUNT_STATES.baneado).toBe('baneado')
    expect(ACCOUNT_STATES.eliminado).toBe('eliminado')
  })

  it('los valores son iguales a sus keys (as const)', () => {
    for (const [k, v] of Object.entries(ACCOUNT_STATES)) {
      expect(v).toBe(k)
    }
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// Batch-14 G2: WEBHOOK_HEADERS accesible desde raíz
// ──────────────────────────────────────────────────────────────────────────────

describe('WEBHOOK_HEADERS export (Batch-14 G2)', () => {
  it('existe y es un objeto', () => {
    expect(WEBHOOK_HEADERS).toBeDefined()
    expect(typeof WEBHOOK_HEADERS).toBe('object')
  })

  it('tiene SIGNATURE, ID y TIMESTAMP con valores correctos', () => {
    expect(WEBHOOK_HEADERS.SIGNATURE).toBe('x-eva-webhook-signature')
    expect(WEBHOOK_HEADERS.ID).toBe('x-eva-webhook-id')
    expect(WEBHOOK_HEADERS.TIMESTAMP).toBe('x-eva-webhook-timestamp')
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// Batch-14 G3: S2S_SCOPES accesible desde raíz
// ──────────────────────────────────────────────────────────────────────────────

describe('S2S_SCOPES export (Batch-14 G3)', () => {
  it('existe y es un objeto', () => {
    expect(S2S_SCOPES).toBeDefined()
    expect(typeof S2S_SCOPES).toBe('object')
  })

  it('tiene los 13 permisos de auth-api y ya no tiene admin', () => {
    expect(S2S_SCOPES.USERS_READ).toBe('users:read')
    expect(S2S_SCOPES.WEBHOOKS_READ).toBe('webhooks:read')
    expect(S2S_SCOPES.WEBHOOKS_WRITE).toBe('webhooks:write')
    expect(S2S_SCOPES.EMPRESAS_LEER).toBe('empresas:leer')
    expect(S2S_SCOPES.TOKENS_EXCHANGE).toBe('tokens:exchange')
    expect(S2S_SCOPES.CONTRATACIONES_PEDIR).toBe('contrataciones:pedir')
    expect(S2S_SCOPES.CONTRATACIONES_ESCRIBIR).toBe('contrataciones:escribir')
    expect(S2S_SCOPES.CONTRATACIONES_LEER).toBe('contrataciones:leer')
    expect(S2S_SCOPES.EMPRESAS_BAJA).toBe('empresas:baja')
    expect(S2S_SCOPES.AUTORIZACIONES_ESCRIBIR).toBe('autorizaciones:escribir')
    expect(S2S_SCOPES.AUTORIZACIONES_LEER).toBe('autorizaciones:leer')
    expect(S2S_SCOPES.DIRECTORIO_LEER).toBe('directorio:leer')
    expect(S2S_SCOPES.LOGIN_CLIENT_IP).toBe('login:client-ip')
    expect(S2S_SCOPES.EMPRESAS_ESCRIBIR).toBe('empresas:escribir')
    expect('ADMIN' in S2S_SCOPES).toBe(false)
  })

  it("sus valores son EXACTAMENTE los permisos de 'auth-api' del contrato", () => {
    // `satisfies` solo prueba que cada valor existe en el contrato, no que estén todos.
    const values = Object.values(S2S_SCOPES)
    expect(new Set(values).size).toBe(values.length)
    expect([...values].sort()).toEqual(
      [...SERVICE_AUDIENCE_SCOPES['auth-api']].sort(),
    )
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// Batch-14 G4: ADMIN_ERROR_CODES accesible desde raíz
// ──────────────────────────────────────────────────────────────────────────────

describe('ADMIN_ERROR_CODES export (Batch-14 G4)', () => {
  it('existe y es un objeto', () => {
    expect(ADMIN_ERROR_CODES).toBeDefined()
    expect(typeof ADMIN_ERROR_CODES).toBe('object')
  })

  it('tiene service_client_already_exists y service_client_not_found', () => {
    expect(ADMIN_ERROR_CODES.service_client_already_exists).toBe(
      'service_client_already_exists',
    )
    expect(ADMIN_ERROR_CODES.service_client_not_found).toBe(
      'service_client_not_found',
    )
  })

  it('tiene service_client_secret_rotation_conflict (409 reintentable de rotate-secret)', () => {
    expect(ADMIN_ERROR_CODES.service_client_secret_rotation_conflict).toBe(
      'service_client_secret_rotation_conflict',
    )
  })

  it('tiene last_admin_client (409 de la guarda del último admin)', () => {
    expect(ADMIN_ERROR_CODES.last_admin_client).toBe('last_admin_client')
  })

  it('contiene exactamente los codes que emite el API en /admin/service-clients', () => {
    expect(Object.keys(ADMIN_ERROR_CODES).sort()).toEqual([
      'last_admin_client',
      'service_client_already_exists',
      'service_client_not_found',
      'service_client_secret_rotation_conflict',
    ])
  })

  it('los valores son iguales a sus keys (as const)', () => {
    for (const [k, v] of Object.entries(ADMIN_ERROR_CODES)) {
      expect(v).toBe(k)
    }
  })
})

describe('S2S_ERROR_CODES export', () => {
  it('existe y es un objeto', () => {
    expect(S2S_ERROR_CODES).toBeDefined()
    expect(typeof S2S_ERROR_CODES).toBe('object')
  })

  it('tiene webhook_secret_rotation_conflict (409 reintentable de rotate-secret)', () => {
    expect(S2S_ERROR_CODES.webhook_secret_rotation_conflict).toBe(
      'webhook_secret_rotation_conflict',
    )
  })

  it('contiene exactamente los codes que emite el API en /internal/users y /internal/webhooks', () => {
    expect(Object.keys(S2S_ERROR_CODES).sort()).toEqual([
      'user_not_found',
      'webhook_event_codes_empty',
      'webhook_secret_rotation_conflict',
      'webhook_subscription_duplicate',
      'webhook_subscription_not_found',
      'webhook_url_invalid',
    ])
  })

  it('los valores son iguales a sus keys (as const)', () => {
    for (const [k, v] of Object.entries(S2S_ERROR_CODES)) {
      expect(v).toBe(k)
    }
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// Batch-14 G5: USERS_BATCH_MAX_IDS accesible desde raíz
// ──────────────────────────────────────────────────────────────────────────────

describe('USERS_BATCH_MAX_IDS export (Batch-14 G5)', () => {
  it('existe y es 100', () => {
    expect(USERS_BATCH_MAX_IDS).toBe(100)
    expect(typeof USERS_BATCH_MAX_IDS).toBe('number')
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// Batch-14 G7: S2S_RESPONSE_HEADERS accesible desde raíz
// ──────────────────────────────────────────────────────────────────────────────

describe('S2S_RESPONSE_HEADERS export (Batch-14 G7)', () => {
  it('existe y es un objeto', () => {
    expect(S2S_RESPONSE_HEADERS).toBeDefined()
    expect(typeof S2S_RESPONSE_HEADERS).toBe('object')
  })

  it('tiene SERVER_TIME con valor correcto', () => {
    expect(S2S_RESPONSE_HEADERS.SERVER_TIME).toBe('x-eva-server-time')
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// v1.1.0: verifyS2SRequest exportado desde barrel raíz (REQ-API-06, T-015)
// ──────────────────────────────────────────────────────────────────────────────

describe('verifyS2SRequest export desde raíz (v1.1.0, REQ-API-06)', () => {
  it('verifyS2SRequest es función', () => {
    expect(verifyS2SRequest).toBeDefined()
    expect(typeof verifyS2SRequest).toBe('function')
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// v1.1.0: s2sAuth y requireScope exportados desde barrel hono (REQ-API-02,03, T-015)
// ──────────────────────────────────────────────────────────────────────────────

describe('s2sAuth y requireScope desde barrel hono (v1.1.0, REQ-API-02,03)', () => {
  it('s2sAuth es función', () => {
    expect(s2sAuth).toBeDefined()
    expect(typeof s2sAuth).toBe('function')
  })

  it('requireScope es función', () => {
    expect(requireScope).toBeDefined()
    expect(typeof requireScope).toBe('function')
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// v1.1.0: s2sAuth y requireScope NO exportados desde barrel raíz (REQ-API-07, T-015)
// ──────────────────────────────────────────────────────────────────────────────

describe('s2sAuth y requireScope NO exportados desde barrel raíz (REQ-API-07)', () => {
  it('s2sAuth no está en el barrel raíz (src/index)', async () => {
    // Si src/index exportara s2sAuth, el import dinámico lo incluiría.
    // Verificamos que no está presente como export nombrado en src/index.
    const rootModule = await import('../src/index')
    expect((rootModule as Record<string, unknown>)['s2sAuth']).toBeUndefined()
  })

  it('requireScope no está en el barrel raíz (src/index)', async () => {
    const rootModule = await import('../src/index')
    expect(
      (rootModule as Record<string, unknown>)['requireScope'],
    ).toBeUndefined()
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// REQ-HTTPS-10: validateHttpsUrl NO exportada desde barrel público (T-016)
// ──────────────────────────────────────────────────────────────────────────────

describe('validateHttpsUrl NO exportada desde barrel raíz (REQ-HTTPS-10)', () => {
  it('validateHttpsUrl no está en src/index (barrel público raíz)', async () => {
    const rootModule = await import('../src/index')
    expect(
      (rootModule as Record<string, unknown>)['validateHttpsUrl'],
    ).toBeUndefined()
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// v1.1.0: requireScope overloads — runtime type checks (T-014, REQ-HONO-SCOPE-01..03)
// ──────────────────────────────────────────────────────────────────────────────

describe('requireScope overloads — runtime type checks', () => {
  it('requireScope(string) returns function', () => {
    const mw = requireScope('admin')
    expect(typeof mw).toBe('function')
  })

  it('requireScope({ all }) returns function', () => {
    const mw = requireScope({ all: ['admin', 'audit'] })
    expect(typeof mw).toBe('function')
  })

  it('requireScope({ any }) returns function', () => {
    const mw = requireScope({ any: ['data:read', 'data:write'] })
    expect(typeof mw).toBe('function')
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// v3: getEvaEnv/EvaEnv eliminados y internos de config no públicos (REQ-SDK-34, REQ-SDK-35)
// ──────────────────────────────────────────────────────────────────────────────

describe('exports eliminados / internos', () => {
  const barrels = [
    ['index', () => import('../src/index')],
    ['hono', () => import('../src/hono/index')],
    ['generic', () => import('../src/generic/index')],
  ] as const

  // EvaEnv es un tipo (sin valor en runtime): su ausencia se cubre en configure-eva-auth-types.test-d.ts.
  it.each(barrels)('getEvaEnv_not_exported: %s', async (_name, load) => {
    const barrel = await load()
    expect(Object.keys(barrel)).not.toContain('getEvaEnv')
  })

  it.each(barrels)(
    'config_error_internals_not_exported: %s',
    async (_name, load) => {
      const barrel = await load()
      const names = Object.keys(barrel)
      expect(names).not.toContain('isEvaAuthConfigError')
      expect(names).not.toContain('createEvaAuthConfigError')
    },
  )
})

describe('package manifest (workspace S0: REQ-WS-09, REQ-SDK-11)', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as {
    repository: { directory?: string }
    dependencies: Record<string, string>
  }

  it('repository_directory', () => {
    expect(manifest.repository.directory).toBe('packages/auth-sdk')
  })

  it('zod_is_dependency', () => {
    expect(manifest.dependencies.zod).toBe('^4.6.7')
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// S1 contract adoption: the public runtime surface of every entry is unchanged (REQ-SDK-09)
// and the `./contracts` subpath is declared for ESM and CJS (REQ-SDK-01).
// ──────────────────────────────────────────────────────────────────────────────

const PUBLIC_EXPORT_NAMES: Record<string, string[]> = {
  root: [
    'NATIVE_CLIENT_HEADER',
    'NATIVE_CLIENT_VALUE',
    'getConfiguredClientIpForwarder',
    'readRequestHeader',
    'ACCOUNT_STATES',
    'ADMIN_ERROR_CODES',
    'getCookieNames',
    'CLIENT_IP_HEADER',
    'COOKIE_MAX_AGE',
    'SERVICE_TOKEN_HEADER',
    'createClientIpForwarder',
    'DEFAULT_ERROR_MESSAGES',
    'EMPTY_BODY_SHA256_HEX',
    'ERROR_CODES',
    'EVENT_CODES',
    'HEADERS',
    'JWT_CONFIG',
    'S2S_ERROR_CODES',
    'S2S_RESPONSE_HEADERS',
    'S2S_SCOPES',
    'S2S_TIMESTAMP_WINDOW_SECONDS',
    'SDK_ERROR_REASONS',
    'ServiceTokenRequestError',
    'USERS_BATCH_MAX_IDS',
    'WEBHOOK_HEADERS',
    'WEBHOOK_TIMESTAMP_WINDOW_SECONDS',
    'buildS2SCanonicalString',
    'configureEvaAuth',
    'createAdminClient',
    'createEvaAuth',
    'createHttpClient',
    'createS2SClient',
    'AUTORIZACION_CACHE_TTL_MS',
    'createServiceTokenProvider',
    'generateS2SNonce',
    'getAuthUrl',
    'getCookieDomain',
    'getMessage',
    'isAccountStateLocked',
    'isApiError',
    'isAuthRequired',
    'isBadRequest',
    'isConflict',
    'isForbidden',
    'isGone',
    'isInternalError',
    'isMalformed',
    'isNetworkError',
    'isNotFound',
    'isRateLimited',
    'isRefreshNoTokens',
    'isSdkError',
    'isServiceUnavailable',
    'isTokenInvalid',
    'isUnauthorized',
    'isUnprocessableEntity',
    'isValidationError',
    'isVerifyFailed',
    'matchError',
    'matchSdkReason',
    'readTokensFromCookies',
    'signS2SHeaders',
    'signS2SRequest',
    'verifyAccessToken',
    'verifyS2SRequest',
    'verifyDelegatedToken',
    'verifyServiceToken',
    'verifyWebhookSignature',
  ],
  hono: [
    'getConfiguredClientIpForwarder',
    'readRequestHeader',
    'getCookieNames',
    'COOKIE_MAX_AGE',
    'DEFAULT_ERROR_MESSAGES',
    'HEADERS',
    'clearTokenCookies',
    'configureEvaAuth',
    'delegatedTokenAuth',
    'evaAuth',
    'evaAuthRoutes',
    'getAuthUrl',
    'getCookieDomain',
    'getEvaPayload',
    'getSessionId',
    'parseDeviceInfo',
    'readTokensFromCookies',
    'requireScope',
    's2sAuth',
    'serviceTokenAuth',
    'setTokenCookies',
  ],
  generic: [
    'NATIVE_CLIENT_HEADER',
    'NATIVE_CLIENT_VALUE',
    'getConfiguredClientIpForwarder',
    'readRequestHeader',
    'getCookieNames',
    'COOKIE_MAX_AGE',
    'DEFAULT_ERROR_MESSAGES',
    'HEADERS',
    'clearTokenCookies',
    'configureEvaAuth',
    'getAuthUrl',
    'getCookieDomain',
    'readTokensFromCookies',
    'setTokenCookies',
    'verifyRequest',
  ],
  react: [
    'getCookieNames',
    'COOKIE_MAX_AGE',
    'DEFAULT_ERROR_MESSAGES',
    'ERROR_CODES',
    'EvaAuthProvider',
    'HEADERS',
    'SDK_ERROR_REASONS',
    'authFetch',
    'configureEvaAuth',
    'isAccountStateLocked',
    'isApiError',
    'isAuthRequired',
    'isBadRequest',
    'isConflict',
    'isForbidden',
    'isGone',
    'isInternalError',
    'isMalformed',
    'isNetworkError',
    'isNotFound',
    'isRateLimited',
    'isRefreshNoTokens',
    'isSdkError',
    'isServiceUnavailable',
    'isTokenInvalid',
    'isUnauthorized',
    'isUnprocessableEntity',
    'isValidationError',
    'isVerifyFailed',
    'matchError',
    'matchSdkReason',
    'readTokensFromCookies',
    'useAuth',
    'useEmpresas',
    'useSessions',
    'useUser',
  ],
  'hono-openapi': [
    'OpenAPIHono',
    'createRoute',
    'defineOpenAPIRoute',
    'evaAuthOpenAPIRoutes',
  ],
  webhooks: [
    'EVENT_CODES',
    'WEBHOOK_HEADERS',
    'WEBHOOK_TIMESTAMP_WINDOW_SECONDS',
    'verifyWebhookSignature',
  ],
  admin: ['ADMIN_ERROR_CODES', 'createAdminClient'],
  s2s: [
    'AUTORIZACION_CACHE_TTL_MS',
    'CLIENT_IP_HEADER',
    'SERVICE_TOKEN_HEADER',
    'createClientIpForwarder',
    'EMPTY_BODY_SHA256_HEX',
    'S2S_ERROR_CODES',
    'S2S_RESPONSE_HEADERS',
    'S2S_SCOPES',
    'S2S_TIMESTAMP_WINDOW_SECONDS',
    'SERVICE_TOKEN_CLOCK_TOLERANCE_SECONDS',
    'SERVICE_TOKEN_RENEW_MARGIN_MS',
    'ServiceTokenRequestError',
    'USERS_BATCH_MAX_IDS',
    'buildS2SCanonicalString',
    'createS2SClient',
    'createServiceTokenProvider',
    'generateS2SNonce',
    'signS2SHeaders',
    'signS2SRequest',
    'verifyS2SRequest',
    'verifyDelegatedToken',
    'verifyServiceToken',
  ],
}

const ENTRY_LOADERS: Record<string, () => Promise<object>> = {
  root: () => import('../src/index'),
  hono: () => import('../src/hono/index'),
  generic: () => import('../src/generic/index'),
  react: () => import('../src/react/index'),
  'hono-openapi': () => import('../src/hono-openapi/index'),
  webhooks: () => import('../src/webhooks/index'),
  admin: () => import('../src/admin/index'),
  s2s: () => import('../src/s2s/index'),
}

describe('public_export_names_preserved (REQ-SDK-09)', () => {
  it.each(Object.keys(PUBLIC_EXPORT_NAMES))(
    '%s entry exports exactly the names it exported before the contract',
    async (entry) => {
      const loaded = await ENTRY_LOADERS[entry]!()

      expect(Object.keys(loaded).sort()).toEqual(
        [...PUBLIC_EXPORT_NAMES[entry]!].sort(),
      )
    },
  )
})

describe('contracts_subpath_esm_cjs (REQ-SDK-01)', () => {
  const read = (relative: string) =>
    readFileSync(new URL(relative, import.meta.url), 'utf8')
  const manifest = JSON.parse(read('../package.json')) as {
    exports: Record<string, unknown>
    dependencies: Record<string, string>
    peerDependencies: Record<string, string>
    devDependencies: Record<string, string>
  }

  it('declares ./contracts with ESM and CJS conditions, each with types', () => {
    expect(manifest.exports['./contracts']).toEqual({
      import: {
        types: './dist/contracts/index.d.ts',
        default: './dist/contracts/index.js',
      },
      require: {
        types: './dist/contracts/index.d.cts',
        default: './dist/contracts/index.cjs',
      },
    })
  })

  it('keeps the contract a devDependency only, never a dependency or peer', () => {
    const name = '@eva_solutions/auth-contracts'

    expect(manifest.devDependencies[name]).toBe('workspace:*')
    expect(manifest.dependencies[name]).toBeUndefined()
    expect(manifest.peerDependencies[name]).toBeUndefined()
  })

  it('builds the subpath as an entry and bundles the contract', () => {
    const config = read('../tsdown.config.ts')

    expect(config).toContain("'src/contracts/index.ts'")
    expect(config).toMatch(
      /alwaysBundle:\s*\['@eva_solutions\/auth-contracts'\]/,
    )
  })

  it('re-exports the whole contract barrel from the subpath entry', () => {
    expect(read('../src/contracts/index.ts')).toContain(
      "export * from '@eva_solutions/auth-contracts'",
    )
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// S2: ACCOUNT_STATES and USERS_BATCH_MAX_IDS come from the contract and keep their public shape
// ──────────────────────────────────────────────────────────────────────────────

describe('S2 constants come from the contract (REQ-SDK-04, REQ-SDK-09)', () => {
  it('ACCOUNT_STATES is the contract object and keeps its object shape (D-03)', async () => {
    const contract = await import('@eva_solutions/auth-contracts')

    expect(ACCOUNT_STATES).toBe(contract.ACCOUNT_STATES)
    expect(Array.isArray(ACCOUNT_STATES)).toBe(false)
    expect(Object.keys(ACCOUNT_STATES)).toEqual([
      'no_verificado',
      'verificado',
      'pendiente_de_verificacion',
      'suspendido',
      'baneado',
      'eliminado',
    ])
  })

  it('USERS_BATCH_MAX_IDS is the contract constant', async () => {
    const contract = await import('@eva_solutions/auth-contracts')

    expect(USERS_BATCH_MAX_IDS).toBe(contract.USERS_BATCH_MAX_IDS)
  })

  it('account-states.ts and s2s/constants.ts hold no local copy of the values', () => {
    const read = (relative: string) =>
      readFileSync(new URL(relative, import.meta.url), 'utf8')

    expect(read('../src/account-states.ts')).not.toMatch(
      /no_verificado:\s*'no_verificado'/,
    )
    expect(read('../src/s2s/constants.ts')).not.toMatch(
      /USERS_BATCH_MAX_IDS\s*=\s*\d/,
    )
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// S3: webhook constants and the S2S catalog come from the contract and keep their public shape
// ──────────────────────────────────────────────────────────────────────────────

describe('S3 constants come from the contract (REQ-SDK-04, REQ-SDK-09)', () => {
  const read = (relative: string) =>
    readFileSync(new URL(relative, import.meta.url), 'utf8')

  it('EVENT_CODES, WEBHOOK_HEADERS and the timestamp window are the contract values', async () => {
    const contract = await import('@eva_solutions/auth-contracts')

    expect(EVENT_CODES).toBe(contract.EVENT_CODES)
    expect(WEBHOOK_HEADERS).toBe(contract.WEBHOOK_HEADERS)
    expect(WEBHOOK_TIMESTAMP_WINDOW_SECONDS).toBe(
      contract.WEBHOOK_TIMESTAMP_WINDOW_SECONDS,
    )
    expect(Object.keys(EVENT_CODES)).toHaveLength(27)
  })

  it('S2S_SCOPES stays an SDK object whose values are the contract scope catalog (D-27)', async () => {
    const contract = await import('@eva_solutions/auth-contracts')

    expect(Object.values(S2S_SCOPES).sort()).toEqual(
      [...contract.SERVICE_AUDIENCE_SCOPES['auth-api']].sort(),
    )
    expect(S2S_SCOPES.USERS_READ).toBe('users:read')
    expect(S2S_SCOPES.WEBHOOKS_READ).toBe('webhooks:read')
    expect(S2S_SCOPES.WEBHOOKS_WRITE).toBe('webhooks:write')
    expect(read('../src/s2s/constants.ts')).toMatch(
      /satisfies Record<string, ServiceScope<'auth-api'>>/,
    )
  })

  it('S2S_RESPONSE_HEADERS.SERVER_TIME is the contract internal header name', async () => {
    const contract = await import('@eva_solutions/auth-contracts')

    expect(S2S_RESPONSE_HEADERS.SERVER_TIME).toBe(
      contract.INTERNAL_HEADERS.X_EVA_SERVER_TIME,
    )
  })

  it('webhooks/constants.ts holds no local copy of the values and no stale reference', () => {
    const source = read('../src/webhooks/constants.ts')

    expect(source).not.toMatch(/USER_CREATED:\s*'user\.created'/)
    expect(source).not.toMatch(/x-eva-webhook-signature/)
    expect(source).not.toMatch(/WEBHOOK_TIMESTAMP_WINDOW_SECONDS\s*=\s*\d/)
    expect(source).not.toContain('webhook-constants.ts')
  })
})
