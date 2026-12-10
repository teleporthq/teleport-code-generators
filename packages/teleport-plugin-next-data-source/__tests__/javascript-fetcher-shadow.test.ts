import { generateJavaScriptFetcher } from '../src/fetchers/javascript'

// A JavaScript data source's code runs in its API route with `Function` on the
// server. It reads `process`, `globalThis` and `global` from the runtime shadow
// (teleport-shared author-code-shadow.ts): before 2026-12-06 it read the real
// ones, with the database login in `process.env`. Code that touches none of
// that returns what it did before.

const FAKE_DB_LOGIN = 'postgres://fake-probe-login'

interface FakeResponse {
  statusCode?: number
  body?: { success: boolean; data?: unknown; error?: string }
  status(code: number): FakeResponse
  json(body: FakeResponse['body']): FakeResponse
}

const runSource = async (code: string, query: Record<string, string> = {}) => {
  const source = generateJavaScriptFetcher({ code }).replace(
    'export default async function handler',
    'async function handler'
  )
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const handler = new Function(`${source}\nreturn handler;`)()
  const res: FakeResponse = {
    status(statusCode) {
      res.statusCode = statusCode
      return res
    },
    json(body) {
      res.body = body
      return res
    },
  }
  await handler({ query }, res)
  return res
}

describe('JavaScript data source — the code reads the shadow', () => {
  const before = { ...process.env }
  beforeAll(() => {
    process.env.TELEPORT_DB_CONNECTION_STRING = FAKE_DB_LOGIN
    process.env.NEXT_PUBLIC_SHOP = 'shop-one'
  })
  afterAll(() => {
    process.env = { ...before }
  })

  it.each([
    '[{ leak: process.env.TELEPORT_DB_CONNECTION_STRING }]',
    '[{ leak: globalThis.process.env.TELEPORT_DB_CONNECTION_STRING }]',
    '[{ leak: global.process.env.TELEPORT_DB_CONNECTION_STRING }]',
    '[{ leak: globalThis.global.process.env.TELEPORT_DB_CONNECTION_STRING }]',
    "[{ leak: Object.getOwnPropertyDescriptor(process, 'env').value.TELEPORT_DB_CONNECTION_STRING }]",
    "[{ leak: typeof process.getBuiltinModule === 'function' ? 'LEAKED' : 'none' }]",
  ])('returns no secret from %s', async (code) => {
    const res = await runSource(code)
    expect(res.statusCode).toBe(200)
    expect(JSON.stringify(res.body)).not.toContain(FAKE_DB_LOGIN)
    expect(JSON.stringify(res.body)).not.toContain('LEAKED')
  })

  it('returns ordinary data exactly as before, sorted and paged', async () => {
    const res = await runSource(
      "[{ id: 2, shop: process.env.NEXT_PUBLIC_SHOP }, { id: 1, shop: process.env['NEXT_PUBLIC_SHOP'] }, { id: 3, same: global === globalThis }]",
      { sortBy: 'id', sortOrder: 'asc', limit: '2' }
    )
    expect(res.statusCode).toBe(200)
    expect(res.body?.data).toEqual([
      { id: 1, shop: 'shop-one' },
      { id: 2, shop: 'shop-one' },
    ])
  })

  it('keeps the code the last argument of Function, spelled out where the worker gate reads it', () => {
    const source = generateJavaScriptFetcher({ code: '[1, 2]' })
    expect(source).toContain(`const code = "[1, 2]"`)
    expect(source).toContain(`new Function(...shadow.names, 'return ' + code)`)
  })
})
