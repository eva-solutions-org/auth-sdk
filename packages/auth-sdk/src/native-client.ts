/**
 * Modo nativo (apps empaquetadas: Tauri, Capacitor): el cliente recibe los tokens en el cuerpo y
 * los envía como Bearer, sin cookies. Apagado por defecto: solo existe si el consumidor pasa
 * `nativeClients`; sin la opción el header `X-Eva-Client` se ignora por completo.
 *
 * Módulo puro (sin Hono). No debe ser alcanzable desde `src/react`.
 */
import { decodeJwt } from 'jose'
import { normalizeOrigins, originInList } from './origin-allowlist'

/** Header con el que un cliente nativo pide el modo nativo. */
export const NATIVE_CLIENT_HEADER = 'x-eva-client'
/** Único valor que lo activa (sin distinguir mayúsculas ni espacios en los bordes). */
export const NATIVE_CLIENT_VALUE = 'native'

export type NativeClientsOptions = {
  /**
   * Orígenes de las apps nativas (`tauri://localhost`, `http://tauri.localhost`,
   * `capacitor://localhost`, `https://localhost` / `http://localhost` en Capacitor Android)
   * desde los que se acepta el modo nativo; coincidencia exacta. Solo admite esquemas propios y
   * http(s) con host `localhost` o `tauri.localhost` (cualquier puerto): una web `https` lanza al
   * construir. Ojo: `localhost` también lo tiene un servidor web local; sin token no obtiene
   * nada. Una petición nativa sin `Origin` también se acepta. Con otro `Origin` (una web)
   * responde 403. Un origen no es una credencial: no autentica a la app (es un cliente público).
   * Se lee UNA vez (el resultado se guarda por objeto): no lo mutes después de pasarlo.
   */
  origins: readonly string[]
}

/** `native`: el cliente pidió el modo nativo y se acepta. `forbidden`: lo pidió con un Origin no listado. */
export type RequestMode = 'cookie' | 'native' | 'forbidden'

const compiled = new WeakMap<object, ReadonlySet<string>>()

/**
 * Normaliza `nativeClients` (lanza si un origen no es serializado o es una web). `undefined` =
 * modo apagado. Guarda el resultado por objeto de opciones (`verifyRequest` lo recibe en cada
 * llamada): cambiar `origins` después de la primera lectura no tiene efecto.
 */
export function resolveNativeClients(
  opts: NativeClientsOptions | undefined,
): ReadonlySet<string> | undefined {
  if (opts === undefined) return undefined
  const known = compiled.get(opts)
  if (known) return known
  const origins = normalizeOrigins(opts.origins, 'nativeClients.origins', {
    packagedAppsOnly: true,
  })
  compiled.set(opts, origins)
  return origins
}

export function requestMode(
  origins: ReadonlySet<string> | undefined,
  header: (name: string) => string | null | undefined,
): RequestMode {
  if (origins === undefined) return 'cookie'
  if (
    header(NATIVE_CLIENT_HEADER)?.trim().toLowerCase() !== NATIVE_CLIENT_VALUE
  ) {
    return 'cookie'
  }
  const origin = header('origin')
  if (origin === null || origin === undefined) return 'native'
  return originInList(origin, origins) ? 'native' : 'forbidden'
}

const BEARER = /^bearer[ \t]+(\S+)[ \t]*$/i

/** Token de un `Authorization: Bearer <token>`; `undefined` si falta o no es Bearer. */
export function readBearerToken(
  header: string | null | undefined,
): string | undefined {
  return header ? BEARER.exec(header)?.[1] : undefined
}

/**
 * Segundos de vida que le quedan al JWT recién emitido por Auth (`exp − ahora`, mínimo 0).
 * Solo lee el claim, no verifica la firma: el token viene directo de Auth. `undefined` si no es un
 * JWT con `exp`.
 */
export function secondsUntilExpiry(jwt: string): number | undefined {
  try {
    const { exp } = decodeJwt(jwt)
    if (typeof exp !== 'number') return undefined
    return Math.max(0, Math.floor(exp - Date.now() / 1000))
  } catch {
    return undefined
  }
}
