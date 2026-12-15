import * as vm from 'vm'
import { transformObject } from '../src/nodes/transform/transform-object'
import { transformString } from '../src/nodes/transform/transform-string'
import { transformValidate } from '../src/nodes/transform/transform-validate'

/**
 * The object, text and validation nodes run on every published site, with a
 * config a site visitor can shape. A path through `__proto__`, `constructor`
 * or another value every object inherits wrote onto the objects of the whole
 * site process, an empty pad never ended, a pad or a repeat built text without
 * bound, and a pattern of any length was compiled. Now `set` refuses such a
 * path, `get` and `delete` treat the field as missing (as they did whenever the
 * walk found nothing), the text and pattern nodes refuse those sizes, and
 * every other config is answered as before.
 *
 * Every call runs the emitted handler in strict mode, as the generated app
 * does, in a context of its own: a handler that still walks into the
 * prototypes harms only that context, and one that never ends is stopped.
 */

const CALL_TIME_LIMIT_MS = 2000

// Rebuilds a value inside the context, so the handler sees the objects of its
// own context. Own fields named `__proto__` stay own fields.
const COPY_IN = `(function copy(value) {
  if (value === null || typeof value !== 'object') return value
  var out = Array.isArray(value) ? [] : {}
  var keys = Object.keys(value)
  for (var i = 0; i < keys.length; i++) {
    Object.defineProperty(out, keys[i], {
      value: copy(value[keys[i]]), enumerable: true, writable: true, configurable: true
    })
  }
  return out
})`

// The own fields of the shared built-in objects, and of the values they hold.
const BUILTINS_PRINT = `(function () {
  var roots = [Object, Function, Array, String, Number, Boolean, JSON, Math, Object.prototype,
    Function.prototype, Array.prototype, String.prototype, Number.prototype, Boolean.prototype]
  return roots.map(function (root) {
    return Object.getOwnPropertyNames(root).map(function (name) {
      var value = Object.getOwnPropertyDescriptor(root, name).value
      var inner = typeof value === 'function' || (value !== null && typeof value === 'object')
        ? Object.getOwnPropertyNames(value).join(',')
        : ''
      return name + ':' + typeof value + ':' + inner
    }).join(';')
  }).join('|')
})()`

interface Run {
  answer: any
  changedBuiltins: boolean
}

async function run(source: string, config: Record<string, unknown>): Promise<Run> {
  const context = vm.createContext({})
  context.__handler = vm.runInContext(`'use strict';\n(${source})`, context)
  context.__config = vm.runInContext(COPY_IN, context)(config)
  const before = vm.runInContext(BUILTINS_PRINT, context)
  const answer = await vm.runInContext('__handler(__config, {})', context, {
    timeout: CALL_TIME_LIMIT_MS,
  })
  return {
    answer: JSON.parse(JSON.stringify(answer)),
    changedBuiltins: vm.runInContext(BUILTINS_PRINT, context) !== before,
  }
}

const objectNode = (config: Record<string, unknown>) =>
  run(transformObject.generateHandler(), config)
const stringNode = (config: Record<string, unknown>) =>
  run(transformString.generateHandler(), config)
const validateNode = (config: Record<string, unknown>) =>
  run(transformValidate.generateHandler(), config)

describe('transform-object path walks', () => {
  it.each([
    ['set through __proto__', { operation: 'set', path: '__proto__.polluted', value: 1 }],
    ['set of __proto__ itself', { operation: 'set', key: '__proto__', value: { viaKey: 1 } }],
    [
      'set through constructor.prototype',
      { operation: 'set', path: 'constructor.prototype.viaConstructor', value: 1 },
    ],
    [
      'set through a missing field named constructor',
      { operation: 'set', path: 'a.constructor.prototype.viaConstructor', value: 1 },
    ],
    [
      'set through an inherited method',
      { operation: 'set', path: 'hasOwnProperty.call', value: 1 },
    ],
  ])('refuses %s', async (_name, config) => {
    const { answer, changedBuiltins } = await objectNode({ input: { a: {} }, ...config })

    expect(changedBuiltins).toBe(false)
    expect(answer.error).toMatch(/not allowed/)
    expect(answer.result).toBeNull()
  })

  it.each([
    ['delete through __proto__', '__proto__.hasOwnProperty'],
    ['delete through constructor', 'constructor.assign'],
    ['delete through an inherited method', 'a.toString.name'],
  ])('%s deletes nothing, as the data has no such field', async (_name, path) => {
    const { answer, changedBuiltins } = await objectNode({
      operation: 'delete',
      input: { a: {}, assign: 1, name: 'kept' },
      path,
    })

    expect(changedBuiltins).toBe(false)
    expect(answer).toEqual({ result: { a: {}, assign: 1, name: 'kept' } })
  })

  it.each([
    ['get through constructor', 'constructor.constructor'],
    ['get of constructor', 'constructor'],
    ['get of __proto__', '__proto__'],
    ['get through __proto__', '__proto__.hasOwnProperty'],
  ])('%s reads a missing field', async (_name, path) => {
    const { answer, changedBuiltins } = await objectNode({
      operation: 'get',
      input: { a: {} },
      path,
      defaultValue: 'none',
    })

    expect(changedBuiltins).toBe(false)
    expect(answer).toEqual({ result: 'none' })
  })

  it('answers ordinary paths as before', async () => {
    const input = { a: { b: 1 }, list: [1, 2] }

    expect((await objectNode({ operation: 'set', input, path: 'a.c', value: 2 })).answer).toEqual({
      result: { a: { b: 1, c: 2 }, list: [1, 2] },
    })
    expect(
      (await objectNode({ operation: 'set', input, path: 'x.y', value: 3 })).answer.result
    ).toEqual({ a: { b: 1 }, list: [1, 2], x: { y: 3 } })
    expect((await objectNode({ operation: 'get', input, path: 'a.b' })).answer).toEqual({
      result: 1,
    })
    expect((await objectNode({ operation: 'get', input, path: 'list.length' })).answer.result).toBe(
      2
    )
    expect(
      (await objectNode({ operation: 'get', input, path: 'a.missing.b', defaultValue: 'none' }))
        .answer.result
    ).toBe('none')
    expect((await objectNode({ operation: 'has', input, key: 'a' })).answer.result).toBe(true)
    expect((await objectNode({ operation: 'delete', input, path: 'a.b' })).answer.result).toEqual({
      a: {},
      list: [1, 2],
    })
    expect((await objectNode({ operation: 'has', input, path: 'a.prototype' })).answer.result).toBe(
      false
    )
  })

  it('walks a real field named constructor, prototype or __proto__ as before', async () => {
    const input = { team: { constructor: 'McLaren', prototype: { stage: 'beta' } } }

    expect(
      (await objectNode({ operation: 'get', input, path: 'team.constructor' })).answer.result
    ).toBe('McLaren')
    expect(
      (await objectNode({ operation: 'set', input, path: 'team.prototype.stage', value: 'live' }))
        .answer.result
    ).toEqual({ team: { constructor: 'McLaren', prototype: { stage: 'live' } } })
    expect(
      (await objectNode({ operation: 'delete', input, path: 'team.constructor' })).answer.result
    ).toEqual({ team: { prototype: { stage: 'beta' } } })

    const parsed = JSON.parse('{"data":{"__proto__":{"x":1}}}')
    expect(
      (await objectNode({ operation: 'get', input: parsed, path: 'data.__proto__.x' })).answer
    ).toEqual({ result: 1 })
    const set = await objectNode({
      operation: 'set',
      input: parsed,
      path: 'data.__proto__.x',
      value: 2,
    })
    expect(JSON.stringify(set.answer.result)).toBe('{"data":{"__proto__":{"x":2}}}')
    expect(set.changedBuiltins).toBe(false)
  })

  it('adds a new field named constructor or prototype, and deletes a missing one, as before', async () => {
    const added = await objectNode({
      operation: 'set',
      input: {},
      key: 'constructor',
      value: 'Ferrari',
    })
    expect(JSON.stringify(added.answer.result)).toBe('{"constructor":"Ferrari"}')

    const nested = await objectNode({
      operation: 'set',
      input: { team: {} },
      path: 'team.prototype.stage',
      value: 'beta',
    })
    expect(JSON.stringify(nested.answer.result)).toBe('{"team":{"prototype":{"stage":"beta"}}}')

    const deleted = await objectNode({ operation: 'delete', input: { a: 1 }, key: 'constructor' })
    expect(deleted.answer).toEqual({ result: { a: 1 } })
    expect(added.changedBuiltins || nested.changedBuiltins || deleted.changedBuiltins).toBe(false)
  })

  it.each(['team.prototype.stage', 'team.constructor.points'])(
    'reads the missing field %s as missing, as before',
    async (path) => {
      const { answer } = await objectNode({
        operation: 'get',
        input: { team: {} },
        path,
        defaultValue: 'none',
      })

      expect(answer).toEqual({ result: 'none' })
    }
  )
})

describe('transform-string sizes', () => {
  it('refuses a pad that is empty once read as text, instead of never ending', async () => {
    const { answer } = await stringNode({
      operation: 'padStart',
      input: 'a',
      length: 5,
      padString: [],
    })

    expect(answer.error).toMatch(/padString/)
    expect(answer.result).toBeNull()
  })

  it.each([
    ['a pad past the limit', { operation: 'padEnd', input: 'a', length: 1_000_001 }],
    ['an endless pad', { operation: 'padStart', input: 'a', length: Infinity }],
    ['a repeat past the limit', { operation: 'repeat', input: 'ab', times: 500_001 }],
    ['an endless repeat', { operation: 'repeat', input: 'a', times: Infinity }],
  ])('refuses %s', async (_name, config) => {
    const { answer } = await stringNode(config)

    // The error first: a failure then prints it, not a text of a million characters.
    expect(answer.error).toMatch(/longer than/)
    expect(answer.result).toBeNull()
  })

  it.each([1_000_001, 1e12, Infinity])(
    'repeats an empty text %s times into an empty text, without looping',
    async (times) => {
      const { answer } = await stringNode({ operation: 'repeat', input: '', times })

      expect(answer).toEqual({ result: '' })
    }
  )

  it('answers ordinary configs as before', async () => {
    const result = async (config: Record<string, unknown>) =>
      (await stringNode(config)).answer.result

    expect(await result({ operation: 'padStart', input: '7', length: 3, padString: '0' })).toBe(
      '007'
    )
    expect(await result({ operation: 'padEnd', input: 'a', length: 3 })).toBe('a  ')
    expect(await result({ operation: 'padStart', input: 'a', length: 3, padString: 0 })).toBe('  a')
    expect(await result({ operation: 'padStart', input: 'a', length: 3, padString: 5 })).toBe('55a')
    expect(
      await result({ operation: 'padEnd', input: 'a', length: 4, padString: ['x', 'y'] })
    ).toBe('ax,y')
    expect(await result({ operation: 'padEnd', input: 'abc', length: 2 })).toBe('ab')
    expect(await result({ operation: 'padEnd', input: 'abc', length: 2, padString: [] })).toBe('ab')
    expect(await result({ operation: 'padStart', input: 'a', length: 1_000_000 })).toHaveLength(
      1_000_000
    )
    expect(
      await result({ operation: 'padEnd', input: 'a'.repeat(1_200_000), length: 1_100_000 })
    ).toHaveLength(1_100_000)
    expect(await result({ operation: 'repeat', input: 'ab', times: 3 })).toBe('ababab')
    expect(await result({ operation: 'repeat', input: 'ab', times: 500_000 })).toHaveLength(
      1_000_000
    )
    expect(await result({ operation: 'repeat', input: 'ab', times: -2 })).toBe('')
  })
})

describe('transform-validate patterns', () => {
  it('fails a pattern rule whose pattern is longer than the limit, without running it', async () => {
    // Slow to run on this value: the rule must fail before the pattern runs.
    const slowPattern = `^(?:${'x'.repeat(990)})?(a+)+$`
    const { answer } = await validateNode({
      input: { name: 'a'.repeat(32) + '!' },
      rules: [{ field: 'name', rule: 'pattern', pattern: slowPattern }],
    })

    expect(slowPattern.length).toBeGreaterThan(1000)
    expect(answer.isValid).toBe(false)
    expect(answer.errors).toHaveLength(1)
  })

  it('runs a pattern up to the limit as before', async () => {
    const { answer } = await validateNode({
      input: { code: 'a'.repeat(998) },
      rules: [{ field: 'code', rule: 'pattern', pattern: `^${'a'.repeat(998)}$` }],
    })

    expect(answer).toEqual({ isValid: true, errors: [] })
  })

  it('checks a long visitor text against a pattern as before', async () => {
    const { answer } = await validateNode({
      input: { message: 'Hello, '.repeat(10_000) },
      rules: [{ field: 'message', rule: 'pattern', pattern: '^[^<>]+$' }],
    })

    expect(answer).toEqual({ isValid: true, errors: [] })
  })

  it('answers ordinary patterns as before', async () => {
    const { answer } = await validateNode({
      input: { code: 'AB-12', mail: 'a@b.co', bad: 'ab-12' },
      rules: [
        { field: 'code', rule: 'pattern', pattern: '^[A-Z]{2}-\\d+$' },
        { field: 'mail', rule: 'pattern', pattern: '^[^@]+@[^@]+$' },
        { field: 'bad', rule: 'pattern', pattern: '^[A-Z]{2}-\\d+$', message: 'Bad code' },
      ],
    })

    expect(answer).toEqual({
      isValid: false,
      errors: [{ id: 2, field: 'bad', rule: 'pattern', message: 'Bad code' }],
    })
  })
})
