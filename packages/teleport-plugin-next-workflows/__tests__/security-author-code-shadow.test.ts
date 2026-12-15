import { generateSharedRuntimeUtilsCode } from '../src/executor-generator'
import { generateInvoiceHtmlCode } from '../src/invoice/invoice-html-code'
import { loadHandler } from './_helpers/load-handler'

// The author's own text that a generated project compiles with `Function(...)`
// besides the custom-JS step — an if / switch expression (the executor), a
// transform-array step, an invoice template expression — reads `process`,
// `globalThis` and `global` from the runtime shadow (teleport-shared
// author-code-shadow.ts). Before 2026-12-06 each of them read the real ones,
// with the database login in `process.env`. Text that touches none of that
// computes what it did before.

const FAKE_DB_LOGIN = 'postgres://fake-probe-login'

const before = { ...process.env }
beforeAll(() => {
  process.env.TELEPORT_DB_CONNECTION_STRING = FAKE_DB_LOGIN
  process.env.STRIPE_SECRET_KEY = 'sk_fake_probe'
  process.env.NEXT_PUBLIC_SHOP = 'shop-one'
})
afterAll(() => {
  process.env = { ...before }
})

// Every probe returns the login, a payment key or LEAKED when the shadow is
// missing. None dumps the whole environment: a failing run would print it.
const LEAK_PROBES = [
  'process.env.TELEPORT_DB_CONNECTION_STRING',
  "process.env['STRIPE_SECRET_KEY']",
  'globalThis.process.env.TELEPORT_DB_CONNECTION_STRING',
  'global.process.env.TELEPORT_DB_CONNECTION_STRING',
  'globalThis.global.process.env.TELEPORT_DB_CONNECTION_STRING',
  'globalThis.globalThis.process.env.TELEPORT_DB_CONNECTION_STRING',
  "Object.getOwnPropertyDescriptor(process, 'env').value.TELEPORT_DB_CONNECTION_STRING",
  "Object.getOwnPropertyDescriptor(globalThis, 'process').get().env.TELEPORT_DB_CONNECTION_STRING",
  "Object.keys(process.env).indexOf('TELEPORT_DB_CONNECTION_STRING') === -1 ? undefined : 'LEAKED'",
  "typeof process.getBuiltinModule === 'function' ? 'LEAKED' : undefined",
  "typeof process.report === 'object' ? 'LEAKED' : undefined",
]

describe('transform-array — the step expressions read the shadow', () => {
  const handler = loadHandler('transform-array')

  it.each(LEAK_PROBES)('a map expression gets no secret through %s', async (probe) => {
    const out = (await handler(
      { operation: 'map', input: [1], mapExpression: `return ${probe}` },
      {}
    )) as Record<string, unknown>
    expect(JSON.stringify(out)).not.toContain(FAKE_DB_LOGIN)
    expect(JSON.stringify(out)).not.toContain('sk_fake_probe')
    expect(JSON.stringify(out)).not.toContain('LEAKED')
  })

  it('shadows every operation that compiles an expression', async () => {
    const leaks = `process.env.TELEPORT_DB_CONNECTION_STRING === ${JSON.stringify(FAKE_DB_LOGIN)}`
    const run = (config: Record<string, unknown>) =>
      handler({ input: [1, 2, 3], ...config }, {}) as Promise<Record<string, unknown>>
    expect(
      (await run({ operation: 'filter', filterExpression: `return ${leaks}` })).result
    ).toEqual([])
    expect(
      (await run({ operation: 'find', findExpression: `return ${leaks}` })).result
    ).toBeUndefined()
    expect((await run({ operation: 'findIndex', findExpression: `return ${leaks}` })).result).toBe(
      -1
    )
    expect(
      (
        await run({
          operation: 'reduce',
          initialValue: 0,
          reduceExpression: `return accumulator + (${leaks} ? 100 : item)`,
        })
      ).result
    ).toBe(6)
    expect(
      (await run({ operation: 'includes', includesExpression: `return ${leaks}` })).result
    ).toBe(false)
  })

  it('computes ordinary expressions exactly as before', async () => {
    const out = (await handler(
      {
        operation: 'map',
        input: [{ n: 1 }, { n: 2 }],
        mapExpression:
          'return { n: item.n * 10, i: index, len: array.length, shop: process.env.NEXT_PUBLIC_SHOP, ' +
          'timer: typeof globalThis.setTimeout, same: global === globalThis, math: Math.max(item.n, 1) }',
      },
      {}
    )) as Record<string, unknown>
    expect(out.result).toEqual([
      { n: 10, i: 0, len: 2, shop: 'shop-one', timer: 'function', same: true, math: 1 },
      { n: 20, i: 1, len: 2, shop: 'shop-one', timer: 'function', same: true, math: 2 },
    ])
    const sorted = (await handler(
      { operation: 'sort', input: [3, 1, 2], sortExpression: 'return item' },
      {}
    )) as Record<string, unknown>
    expect(sorted.result).toEqual([1, 2, 3])
  })
})

describe('executor — if and switch expressions read the shadow', () => {
  const loadUtils = (): Record<string, any> => {
    const runtime: { exports: Record<string, any> } = { exports: {} }
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function('module', 'exports', generateSharedRuntimeUtilsCode())(runtime, runtime.exports)
    return runtime.exports
  }
  const utils = loadUtils()
  const holds = (condition: string, context: Record<string, unknown> = {}) => {
    const authored = { conditionType: 'expression', condition }
    return utils.evaluateCondition(authored, context, authored)
  }

  it.each(LEAK_PROBES)('an if expression cannot test a secret through %s', (probe) => {
    // The probe holds only where it reads the real login or reaches Node.
    expect(
      holds(
        `String(${probe}).indexOf('fake-probe-login') !== -1 || String(${probe}).indexOf('sk_fake_probe') !== -1 || (${probe}) === 'LEAKED'`
      )
    ).toBe(false)
  })

  it('computes ordinary expressions exactly as before', () => {
    expect(holds('context.n > 1', { n: 2 })).toBe(true)
    expect(holds('context.n > 1', { n: 0 })).toBe(false)
    expect(holds("process.env.NEXT_PUBLIC_SHOP === 'shop-one'")).toBe(true)
    expect(holds("typeof globalThis.setTimeout === 'function' && global === globalThis")).toBe(true)
    expect(holds('process.platform === ' + JSON.stringify(process.platform))).toBe(true)
  })
})

describe('invoice template — expressions read the shadow', () => {
  const loadInvoice = (): Record<string, any> =>
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function(
      'require',
      `${generateInvoiceHtmlCode({} as never, null, null)}
return { evaluateExpression: evaluateExpression, evalCollection: evalCollection };`
    )(require)
  const invoice = loadInvoice()

  it.each(LEAK_PROBES)('an invoice field prints no secret through %s', (probe) => {
    const printed = invoice.evaluateExpression(probe, { invoiceData: { number: 7 } })
    expect(printed).not.toContain(FAKE_DB_LOGIN)
    expect(printed).not.toContain('sk_fake_probe')
    expect(printed).not.toContain('LEAKED')
    const listed = invoice.evalCollection(`[${probe}]`, {})
    expect(JSON.stringify(listed)).not.toContain(FAKE_DB_LOGIN)
  })

  it('prints ordinary fields exactly as before', () => {
    const scope = { invoiceData: { number: 7, items: [{ name: 'Mug' }] } }
    expect(invoice.evaluateExpression('invoiceData?.number', scope)).toBe('7')
    expect(invoice.evaluateExpression('process.env.NEXT_PUBLIC_SHOP', scope)).toBe('shop-one')
    expect(invoice.evaluateExpression('invoiceData.missing', scope)).toBe('')
    expect(invoice.evalCollection('invoiceData.items', scope)).toEqual([{ name: 'Mug' }])
  })

  it('leaves a scope key named like a shadowed global as the scope value', () => {
    expect(invoice.evaluateExpression('global', { global: 'from the scope' })).toBe(
      'from the scope'
    )
  })
})
