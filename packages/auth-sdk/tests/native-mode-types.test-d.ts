/**
 * Native mode public types: the `nativeClients` option on the three entry points that take it, and
 * the additive `accessToken` / `transport` fields of `verifyRequest`.
 */
import { describe, expectTypeOf, it } from 'vitest'
import { verifyRequest, type VerifyRequestResult } from '../src/generic'
import { evaAuth, evaAuthRoutes } from '../src/hono'
import type { NativeClientsOptions } from '../src/index'

describe('native mode types', () => {
  it('nativeClients takes the list of native origins', () => {
    const nativeClients: NativeClientsOptions = {
      origins: ['tauri://localhost', 'http://tauri.localhost'],
    }
    evaAuthRoutes({ nativeClients })
    evaAuth({ nativeClients })
    void verifyRequest(new Request('https://bff.test'), { nativeClients })
    // @ts-expect-error origins is required
    evaAuthRoutes({ nativeClients: {} })
    // @ts-expect-error origins is a list of strings
    evaAuth({ nativeClients: { origins: 'tauri://localhost' } })
  })

  it('verifyRequest data carries the verified token and its transport', () => {
    type Data = Extract<VerifyRequestResult<{}>, { ok: true }>['data']
    expectTypeOf<Data['accessToken']>().toEqualTypeOf<string>()
    expectTypeOf<Data['transport']>().toEqualTypeOf<'cookie' | 'bearer'>()
  })
})
