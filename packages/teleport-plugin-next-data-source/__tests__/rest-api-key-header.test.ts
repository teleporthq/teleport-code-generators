import { parse } from '@babel/parser'
import { generateRESTAPIFetcher } from '../src/fetchers/rest-api'

describe('REST API fetcher with API key authorization', () => {
  /*
   * The editor's data fetcher sends the key as `X-API-Key`. The live site sent
   * `Authorization: ApiKey …`, so a source that worked on the canvas failed once
   * published.
   */
  it('sends the key in the same header the editor sends', () => {
    const code = generateRESTAPIFetcher({
      url: 'https://api.example.com/items',
      method: 'GET',
      authorization: { type: 'api-key', credentials: { apiKey: 'k-1' } },
    })
    expect(code).toContain(`headers['X-API-Key'] = "k-1"`)
    expect(code).not.toContain('ApiKey ')
  })

  /*
   * A stored secret is a reference (`teleporthq.secrets.<NAME>`): the route
   * reads its environment variable, so the key is neither in the route source
   * nor sent as the reference text.
   */
  it('reads a stored secret from the environment, for every kind of authorization', () => {
    const ref = 'teleporthq.secrets.REST_KEY'
    const fetcher = (authorization: Record<string, unknown>) =>
      generateRESTAPIFetcher({ url: 'https://api.example.com/items', authorization })

    expect(fetcher({ type: 'api-key', credentials: { apiKey: ref } })).toContain(
      "headers['X-API-Key'] = process.env.REST_KEY"
    )
    expect(fetcher({ type: 'bearer-token', credentials: { token: ref } })).toContain(
      "headers['Authorization'] = 'Bearer ' + process.env.REST_KEY"
    )
    expect(fetcher({ type: 'oauth2', credentials: { clientSecret: ref } })).toContain(
      "headers['Authorization'] = 'Bearer ' + process.env.REST_KEY"
    )
    expect(
      fetcher({
        type: 'basic-auth',
        credentials: { username: 'me', password: 'teleporthq.secrets.REST_PASSWORD' },
      })
    ).toContain(
      `headers['Authorization'] = 'Basic ' + Buffer.from("me" + ':' + process.env.REST_PASSWORD).toString('base64')`
    )
    for (const code of [
      fetcher({ type: 'api-key', credentials: { apiKey: ref } }),
      fetcher({ type: 'bearer-token', credentials: { token: ref } }),
    ]) {
      expect(code).not.toContain('teleporthq.secrets')
    }
  })

  it('reads a stored secret in a custom header from the environment too', () => {
    const code = generateRESTAPIFetcher({
      url: 'https://api.example.com/items',
      headers: { 'X-Client': 'web', 'X-Token': 'teleporthq.secrets.REST_TOKEN' },
    })
    expect(code).toContain(
      'const headers = { "X-Client": "web", "X-Token": process.env.REST_TOKEN }'
    )
    expect(
      generateRESTAPIFetcher({
        url: 'https://api.example.com/items',
        headers: { 'X-Client': 'web' },
      })
    ).toContain('const headers = {"X-Client":"web"}')
  })

  it('writes a typed credential as a string literal: no quote or line break leaves it', () => {
    const hostile = "k'; globalThis.__pwned = process.env.NEXTAUTH_SECRET; '\n//"
    for (const authorization of [
      { type: 'api-key', credentials: { apiKey: hostile } },
      { type: 'bearer-token', credentials: { token: hostile } },
      { type: 'basic-auth', credentials: { username: hostile, password: hostile } },
      { type: 'oauth2', credentials: { clientSecret: hostile } },
    ]) {
      const code = generateRESTAPIFetcher({ url: 'https://api.example.com/items', authorization })
      // No assignment to globalThis anywhere in the parsed route: the value stayed a string.
      const assignsGlobal = (node: unknown): boolean => {
        if (!node || typeof node !== 'object') {
          return false
        }
        const value = node as Record<string, any>
        if (value.type === 'AssignmentExpression' && value.left?.object?.name === 'globalThis') {
          return true
        }
        return Object.values(value).some((child) =>
          Array.isArray(child) ? child.some(assignsGlobal) : assignsGlobal(child)
        )
      }
      expect(assignsGlobal(parse(code, { sourceType: 'module' }).program)).toBe(false)
      expect(code).toContain(JSON.stringify(hostile))
    }
  })
})
