import { loadHandler } from './_helpers/load-handler'

// The runtime shadow of the custom-JS step (general-custom-js.ts) against the
// ways around it found on 2026-12-06: the members of `process` that reach Node
// itself, and the global object reached through itself or a descriptor. Each
// probe ran the user's code with the database login in its hands before.

const FAKE_DB_LOGIN = 'postgres://fake-probe-login'

describe('general-custom-js handler — Node internals and the global object', () => {
  const handler = loadHandler('general-custom-js')
  const before = { ...process.env }

  beforeAll(() => {
    process.env.TELEPORT_DB_CONNECTION_STRING = FAKE_DB_LOGIN
    process.env.MY_KEY = 'mine'
  })
  afterAll(() => {
    process.env = { ...before }
  })

  const run = async (body: string) => {
    const out = await handler(
      { code: `function customHandler(params){ ${body} }`, __nodeId: 'n' },
      {}
    )
    expect(JSON.stringify(out === undefined ? null : out)).not.toContain(FAKE_DB_LOGIN)
    return out
  }

  it('hides the members of process that reach Node itself', async () => {
    expect(
      await run(`return [typeof process.getBuiltinModule, typeof process.mainModule,
        typeof process.binding, typeof process._linkedBinding, typeof process.dlopen,
        typeof process.report, typeof process['report']]`)
    ).toEqual([
      'undefined',
      'undefined',
      'undefined',
      'undefined',
      'undefined',
      'undefined',
      'undefined',
    ])
  })

  it('gives no environment through getBuiltinModule, mainModule or the report', async () => {
    await run(`return process.getBuiltinModule('child_process').execSync('env').toString()`)
    await run(
      `return process.mainModule && process.mainModule.require('child_process').execSync('env').toString()`
    )
    expect(
      await run(
        `return process.report && process.report.getReport().environmentVariables.TELEPORT_DB_CONNECTION_STRING`
      )
    ).toBeUndefined()
    expect(
      await run(`var p = process; return typeof p.getBuiltinModule + typeof p['rep' + 'ort']`)
    ).toBe('undefinedundefined')
  })

  it('describes the members of process as the shadow reads them', async () => {
    expect(
      await run(`var env = Object.getOwnPropertyDescriptor(process, 'env').value;
        return { db: env.TELEPORT_DB_CONNECTION_STRING, mine: env.MY_KEY,
          builtin: Object.getOwnPropertyDescriptor(process, 'getBuiltinModule'),
          report: Object.getOwnPropertyDescriptor(process, 'report') }`)
    ).toEqual({ db: undefined, mine: 'mine', builtin: undefined, report: undefined })
  })

  it('shadows global, and the global object reached through itself', async () => {
    expect(
      await run(`var g = global; return g.process.env.TELEPORT_DB_CONNECTION_STRING`)
    ).toBeUndefined()
    expect(
      await run(`return globalThis.global.process.env.TELEPORT_DB_CONNECTION_STRING`)
    ).toBeUndefined()
    expect(
      await run(`return globalThis.globalThis.process.env.TELEPORT_DB_CONNECTION_STRING`)
    ).toBeUndefined()
    expect(
      await run(`return global['globalThis']['process'].env.TELEPORT_DB_CONNECTION_STRING`)
    ).toBeUndefined()
  })

  it('gives the shadow through a descriptor or __lookupGetter__ of the global object', async () => {
    expect(
      await run(`var d = Object.getOwnPropertyDescriptor(globalThis, 'process');
        return (d.get ? d.get() : d.value).env.TELEPORT_DB_CONNECTION_STRING`)
    ).toBeUndefined()
    expect(
      await run(`var d = Reflect.getOwnPropertyDescriptor(global, 'process');
        return (d.get ? d.get() : d.value).env.TELEPORT_DB_CONNECTION_STRING`)
    ).toBeUndefined()
    expect(
      await run(`var get = globalThis.__lookupGetter__('process');
        return get ? get().env.TELEPORT_DB_CONNECTION_STRING : 'none'`)
    ).toBe('none')
    expect(
      await run(`var d = Object.getOwnPropertyDescriptor(globalThis, 'global');
        return d.value.process.env.TELEPORT_DB_CONNECTION_STRING`)
    ).toBeUndefined()
  })

  it('keeps ordinary code exactly as it was', async () => {
    const code = `function customHandler(params){
      return {
        mine: process.env.MY_KEY,
        timer: typeof globalThis.setTimeout,
        sameTimer: globalThis.setTimeout === setTimeout,
        globalType: typeof global,
        sameGlobal: global === globalThis,
        platform: process.platform === ${JSON.stringify(process.platform)},
        first: params[0],
      }
    }`
    expect(await handler({ code, __nodeId: 'n' }, { a: 7 })).toEqual({
      mine: 'mine',
      timer: 'function',
      sameTimer: true,
      globalType: 'object',
      sameGlobal: true,
      platform: true,
      first: 7,
    })
    // The script-body form (no function declaration) gets the same shadow.
    expect(
      await handler(
        {
          code: 'return [process.env.MY_KEY, typeof global, global.process.env.TELEPORT_DB_CONNECTION_STRING]',
          __nodeId: 'n',
        },
        {}
      )
    ).toEqual(['mine', 'object', undefined])
  })

  it('leaves global undefined where there is none (the browser)', async () => {
    const realGlobal = Object.getOwnPropertyDescriptor(globalThis, 'global')
    // tslint:disable-next-line:no-string-literal
    delete (globalThis as Record<string, unknown>)['global']
    try {
      const out = await handler(
        {
          code: `function customHandler(){ return [typeof global, typeof globalThis.global, 'global' in globalThis] }`,
          __nodeId: 'n',
        },
        {}
      )
      expect(out).toEqual(['undefined', 'undefined', false])
    } finally {
      if (realGlobal) {
        Object.defineProperty(globalThis, 'global', realGlobal)
      }
    }
  })
})
