/**
 * Lista de orígenes serializados (`esquema://host[:puerto]`) compartida por `allowedOrigins` (CSRF
 * de las rutas con cookies) y `nativeClients.origins` (modo nativo). Módulo puro, sin Hono.
 */

/**
 * Origen serializado de un esquema que no es http(s) (`tauri://localhost`, `capacitor://localhost`):
 * `esquema://host[:puerto]` sin userinfo, path, query ni fragmento (una `/` final se tolera).
 */
const CUSTOM_SCHEME_ORIGIN = /^([a-z][a-z0-9+.-]*):\/\/([^\s/?#@\\]+)\/?$/i

/** Hosts http(s) de una app empaquetada (WebView): el resto de los hosts http(s) son webs. */
const PACKAGED_APP_HOSTS = new Set(['localhost', 'tauri.localhost'])

/** Esquemas especiales de WHATWG que no son de una app empaquetada: `packagedAppsOnly` los rechaza. */
const NON_APP_SCHEMES = new Set(['ws:', 'wss:', 'ftp:', 'file:'])

/**
 * `new URL(...).origin` de un esquema no especial es `"null"`, así que http(s) se normaliza con el
 * parser y el resto se compara por su forma serializada en minúsculas (la que manda el navegador).
 * `optionName` solo nombra la opción en el mensaje de error. Con `packagedAppsOnly`, un origen
 * http(s) solo es válido si su host es `localhost` o `tauri.localhost` (cualquier puerto): lo usa
 * `nativeClients.origins`, cuyos orígenes reciben los tokens en el cuerpo de la respuesta; los
 * esquemas propios (`tauri://`, `capacitor://`) no se restringen, salvo los especiales de WHATWG
 * (`ws`, `wss`, `ftp`, `file`), que se rechazan.
 */
export function normalizeOrigins(
  origins: readonly string[],
  optionName: string,
  { packagedAppsOnly = false }: { packagedAppsOnly?: boolean } = {},
): Set<string> {
  const normalized = new Set<string>()
  for (const entry of origins) {
    let url: URL | undefined
    try {
      url = new URL(entry)
    } catch {
      // cae al throw de abajo
    }
    const custom =
      url !== undefined && !/^https?:$/.test(url.protocol)
        ? CUSTOM_SCHEME_ORIGIN.exec(entry)
        : null
    if (
      url === undefined ||
      (custom === null && !/^https?:$/.test(url.protocol))
    ) {
      throw new Error(
        `[eva-auth-sdk] ${optionName} inválido: ${JSON.stringify(entry)} (se espera un origen serializado esquema://host[:puerto], p. ej. https://app.example.com o tauri://localhost)`,
      )
    }
    if (
      packagedAppsOnly &&
      (custom === null
        ? !PACKAGED_APP_HOSTS.has(url.hostname)
        : NON_APP_SCHEMES.has(url.protocol))
    ) {
      throw new Error(
        `[eva-auth-sdk] ${optionName} inválido: ${JSON.stringify(entry)} (solo admite orígenes de apps empaquetadas: esquemas propios como tauri://localhost o capacitor://localhost, y http(s) con host localhost o tauri.localhost; un origen web recibiría los tokens en su JavaScript)`,
      )
    }
    normalized.add(
      custom === null
        ? url.origin
        : `${(custom[1] as string).toLowerCase()}://${(custom[2] as string).toLowerCase()}`,
    )
  }
  return normalized
}

/** Coincidencia exacta del `Origin` recibido contra la lista normalizada. */
export function originInList(
  origin: string,
  allowed: ReadonlySet<string>,
): boolean {
  let parsedOrigin: string | undefined
  try {
    parsedOrigin = new URL(origin).origin
  } catch {
    return false // `Origin: null` (iframes sandbox, redirects entre orígenes) y basura
  }
  return allowed.has(parsedOrigin) || allowed.has(origin.toLowerCase())
}
