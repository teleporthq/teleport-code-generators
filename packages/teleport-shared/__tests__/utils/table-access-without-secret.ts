/* tslint:disable:function-constructor */
import { generateTableAccessHelperCode } from '../../src/utils/table-access'

/**
 * A site that runs without its app secret (deployed before every app carried
 * one and not published since, or a download run without its `.env`) cannot
 * tell its own server code from a browser. It then treats every caller as a
 * browser: reads through the structured routes only, never a write or a raw
 * statement. Only an in-process call, marked on the request object, is still
 * the server's own.
 */
const boot = (env: Record<string, string>) =>
  new Function(
    'process',
    'require',
    '__tqSessionToken',
    `${generateTableAccessHelperCode({ trustedReaderRoles: ['admin'] })}
return { browserIsReadOnly: __taBrowserIsReadOnly, guardRead: __taGuardRead }`
  )(
    { env },
    () => ({ safeEqual: (a: unknown, b: unknown) => typeof b === 'string' && a === b }),
    async () => null
  ) as {
    browserIsReadOnly: (req: unknown) => boolean
    guardRead: (req: unknown, table: string, raw: string | null) => Promise<unknown>
  }

const browser = { headers: {} }
const presentingEmpty = { headers: { 'x-internal-data-secret': '' } }
const inProcess = { headers: {}, __tqServerCall: true }

describe('the table guard without the app secret', () => {
  it('counts every caller from the network as a browser, which only reads', () => {
    const guard = boot({})
    expect(guard.browserIsReadOnly(browser)).toBe(true)
    expect(guard.browserIsReadOnly(presentingEmpty)).toBe(true)
    expect(guard.browserIsReadOnly(inProcess)).toBe(false)
  })

  it('refuses a raw statement from the network on the per-table routes', async () => {
    const guard = boot({})
    expect(await guard.guardRead(browser, 'notes', 'SELECT * FROM notes')).toMatchObject({
      status: 403,
    })
    expect(await guard.guardRead(inProcess, 'notes', 'SELECT * FROM notes')).toBeNull()
  })

  it('answers as before where the secret is set', async () => {
    const guard = boot({ NEXTAUTH_SECRET: 'server-secret' })
    expect(guard.browserIsReadOnly(browser)).toBe(true)
    expect(
      guard.browserIsReadOnly({ headers: { 'x-internal-data-secret': 'server-secret' } })
    ).toBe(false)
    expect(await guard.guardRead(browser, 'notes', 'SELECT * FROM notes')).toMatchObject({
      status: 403,
    })
  })
})
