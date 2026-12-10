import { CodegenSecurityError } from '../src/security-scanner'
import { assertProjectCodeIsSecure, findProjectCodeViolations } from '../src/project-code-scanner'

// The code generator's page check (project-code-scanner.ts) also reads the
// author code a published app runs outside a page's own states and
// expressions: a JavaScript data source's code, a value mapper and a global
// state's mapping function. Each runs on the server (2026-12-06 audit).

const page = { name: 'Root', stateDefinitions: {}, node: { type: 'element', content: {} } }
const READS_SECRET = 'process.env.NEXTAUTH_SECRET'

describe('project code scanner — the other places author code runs', () => {
  it('refuses a JavaScript data source whose code reads a platform secret or Node itself', () => {
    const violations = findProjectCodeViolations({
      root: page,
      dataSources: {
        'ds-1': { id: 'ds-1', type: 'javascript', name: 'Catalog', config: { code: READS_SECRET } },
        'ds-2': {
          id: 'ds-2',
          type: 'javascript',
          config: { code: "process.getBuiltinModule('fs').readFileSync('/etc/hosts')" },
        },
      },
    })
    expect(violations.map((v) => [v.workflowName, v.nodeId, v.rule])).toEqual(
      expect.arrayContaining([
        ['Catalog', 'dataSources.ds-1.config.code', 'protected-env-access'],
        ['ds-2', 'dataSources.ds-2.config.code', 'indirect-process-access'],
      ])
    )
    expect(violations[0].message).toMatch(/^the JavaScript data source /)
  })

  it('reads only the code of a JavaScript data source', () => {
    expect(
      findProjectCodeViolations({
        root: page,
        dataSources: {
          rest: { type: 'rest-api', config: { url: 'https://example.test', code: READS_SECRET } },
          js: { type: 'javascript', config: { code: '[{ id: 1, name: "Mug" }]' } },
        },
      })
    ).toEqual([])
  })

  it('refuses a value mapper that escapes the sandbox, in a page or a component', () => {
    const mapped = (valueMapper: string) => ({
      type: 'dynamic',
      content: { referenceType: 'prop', path: ['price'] },
      valueMapper,
    })
    const violations = findProjectCodeViolations({
      root: { ...page, node: { type: 'element', content: { children: [mapped(READS_SECRET)] } } },
      components: {
        Card: {
          name: 'Card',
          node: { type: 'element', content: { children: [mapped('globalThis.global.process')] } },
        },
      },
    })
    expect(violations.map((v) => [v.workflowName, v.rule])).toEqual(
      expect.arrayContaining([
        ['Root', 'protected-env-access'],
        ['Card', 'indirect-process-access'],
      ])
    )
    expect(violations.every((v) => v.message.startsWith('the value mapper '))).toBe(true)
  })

  it('refuses a global state mapping function that reads a secret', () => {
    const violations = findProjectCodeViolations({
      root: page,
      globalStateDefinitions: {
        cart: {
          type: 'array',
          defaultValue: [],
          mappingFunction: `function mapData(items) { return items.concat([${READS_SECRET}]) }`,
        },
      },
    })
    expect(violations.map((v) => [v.workflowName, v.nodeId, v.rule])).toEqual([
      ['the global state', 'globalStateDefinitions.cart.mappingFunction', 'protected-env-access'],
    ])
    expect(() =>
      assertProjectCodeIsSecure({
        root: page,
        globalStateDefinitions: {
          cart: {
            mappingFunction: `function mapData(items) { return ${READS_SECRET} }`,
          },
        },
      })
    ).toThrow(CodegenSecurityError)
  })

  it('passes the code these places hold in an ordinary project', () => {
    expect(() =>
      assertProjectCodeIsSecure({
        root: page,
        components: {
          Card: {
            name: 'Card',
            node: {
              type: 'dynamic',
              content: { referenceType: 'prop', path: ['price'] },
              valueMapper: 'function mapValue(value) { return Number(value).toFixed(2) }',
            },
          },
        },
        globalStateDefinitions: {
          cart: {
            type: 'array',
            mappingFunction: 'function mapData(items) { return items.filter((i) => i.qty > 0) }',
          },
        },
        dataSources: {
          js: {
            type: 'javascript',
            config: { code: "[{ id: 1, shop: process.env['NEXT_PUBLIC_SHOP'] }]" },
          },
        },
      })
    ).not.toThrow()
  })
})
