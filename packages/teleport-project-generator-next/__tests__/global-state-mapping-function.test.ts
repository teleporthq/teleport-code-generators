import { buildMappingFunctionCode } from '../src/global-state/data-source-utils'

// A global state's mapping function is compiled from a string with
// `Function('items', …)`, as a page state's is (state-data-source-plugin.ts).
// Pasted into global-state-context.js as code, as it was before 2026-12-06,
// balanced braces in it closed `mapData` and ran the rest in the module,
// which Next also evaluates on the server.

const scope = globalThis as Record<string, unknown>

// Runs the emitted lines as the provider does: `__extracted` in, `__mapped` out.
const runMapping = (mappingFunction: string, input: unknown): unknown =>
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function(
    '__extracted',
    `${buildMappingFunctionCode(mappingFunction, '__extracted', '__mapped')}
      return __mapped`
  )(input)

// The emission before the change: the author's text pasted in as code.
const runPasted = (mappingFunction: string, input: unknown): unknown =>
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function('__extracted', `${mappingFunction}\nreturn mapData(__extracted)`)(input)

describe('global state mapping function', () => {
  let logged: jest.SpyInstance
  beforeEach(() => {
    logged = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    delete scope.__tqGlobalStatePwned
  })
  afterEach(() => {
    logged.mockRestore()
    delete scope.__tqGlobalStatePwned
  })

  it.each([
    'function mapData(items) { return items.slice(0, 2) }',
    'function mapData(items) {\n  return items.map(function(el) { return el.entity_id })\n}',
    'function mapData(items) { const byId = {}; items.forEach((i) => { byId[i.entity_id] = i }); return Object.keys(byId) }',
    'const mapData = (items) => items.filter((i) => i.entity_id > 1)',
  ])('maps exactly as the pasted code did: %s', (mappingFunction) => {
    const items = [{ entity_id: 1 }, { entity_id: 2 }, { entity_id: 3 }]
    expect(runMapping(mappingFunction, items)).toEqual(runPasted(mappingFunction, items))
    expect(logged).not.toHaveBeenCalled()
  })

  it('keeps a brace escape inside the function', () => {
    const escape =
      'function mapData(items) { return items } } catch (e) {} globalThis.__tqGlobalStatePwned = true; try { function x() {'
    const items = [1, 2]
    expect(runMapping(escape, items)).toBe(items)
    expect(scope.__tqGlobalStatePwned).toBeUndefined()
    expect(logged).toHaveBeenCalledWith('Mapping function error:', expect.any(SyntaxError))
  })

  it('keeps quotes, backticks and template braces as the author wrote them', () => {
    const mappingFunction = `function mapData(items) { return items.map((i) => \`\${i.name}: "\${i.note}" 'x'\`) }`
    const items = [{ name: 'Mug', note: `\${process}` }]
    expect(runMapping(mappingFunction, items)).toEqual([`Mug: "\${process}" 'x'`])
  })

  it('falls back to the data read when the mapping function throws', () => {
    const items = [1]
    expect(runMapping('function mapData(items) { throw new Error("no") }', items)).toBe(items)
    expect(logged).toHaveBeenCalledTimes(1)
  })
})
