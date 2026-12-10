import { EventEmitter } from 'events'
import * as net from 'net'
import { Readable } from 'stream'
import * as zlib from 'zlib'
import { resolveHandlerEntryName } from '../src/nodes/types'
import { utilityScrapeWebsite } from '../src/nodes/utility/utility-scrape-website'
import { utilityExtractLinks } from '../src/nodes/utility/utility-extract-links'
import { utilityPdfExtractText } from '../src/nodes/utility/utility-pdf-extract-text'
import { utilityOcrExtractText } from '../src/nodes/utility/utility-ocr-extract-text'
import { transformImage } from '../src/nodes/transform/transform-image'
import { transformColor } from '../src/nodes/transform/transform-color'

/**
 * The server nodes that read a URL the visitor may have given connect only to
 * public addresses, with every redirect checked: the rules of
 * general-http-request (see outbound-nodes-security.test.ts).
 */

const noop = (): undefined => undefined
const PUBLIC_IP = '93.184.216.34'

interface Route {
  status: number
  headers?: Record<string, string>
  body?: string
}

/** A network reachable only through `dns` and `http(s)`; `fetch` must never be called. */
const fakeNetwork = (dnsTable: Record<string, string[]>, routes: Record<string, Route>) => {
  const connections: string[] = []
  const rawFetches: string[] = []
  const dns = {
    lookup(hostname: string, options: any, callback: any) {
      const addresses = dnsTable[hostname]
      if (!addresses) {
        callback(
          Object.assign(new Error('getaddrinfo ENOTFOUND ' + hostname), { code: 'ENOTFOUND' })
        )
        return
      }
      const list = addresses.map((address) => ({ address, family: net.isIP(address) }))
      if (options && options.all) {
        callback(null, list)
      } else {
        callback(null, list[0].address, list[0].family)
      }
    },
  }
  const transport = (protocol: string) => ({
    request(options: any, onResponse: any) {
      const req: any = new EventEmitter()
      req.destroy = noop
      req.end = () => {
        const url = protocol + '//' + options.hostname + options.path
        const connect = () => {
          connections.push(url)
          const route = routes[url]
          if (!route) {
            req.emit('error', new Error('connect ECONNREFUSED'))
            return
          }
          const res: any = Readable.from(route.body ? [Buffer.from(route.body)] : [])
          res.statusCode = route.status
          res.statusMessage = route.status === 200 ? 'OK' : 'Found'
          res.headers = route.headers || {}
          onResponse(res)
        }
        if (net.isIP(options.hostname)) {
          setImmediate(connect)
          return
        }
        options.lookup(options.hostname, { all: true }, (err: any) => {
          if (err) {
            req.emit('error', err)
            return
          }
          connect()
        })
      }
      return req
    },
  })
  const modules: Record<string, unknown> = {
    net,
    dns,
    http: transport('http:'),
    https: transport('https:'),
    zlib,
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    cheerio: require('cheerio'),
    'pdf-parse': async () => ({ text: 'pdf words', numpages: 1 }),
    sharp: () => ({}),
    'tesseract.js': { recognize: async () => ({ data: { text: 'ocr words', confidence: 90 } }) },
  }
  const load = (source: string, nodeType: string): any => {
    const entry = resolveHandlerEntryName(source.trim(), nodeType)
    const requireShim = (id: string): unknown => {
      if (id in modules) {
        return modules[id]
      }
      throw new Error("Cannot find module '" + id + "'")
    }
    const fetchSpy = (url: string) => {
      rawFetches.push(url)
      return Promise.reject(new Error('raw fetch'))
    }
    // eslint-disable-next-line no-new-func
    return new Function('require', 'console', 'fetch', `${source}\nreturn ${entry};`)(
      requireShim,
      { warn: noop, error: noop, log: noop, info: noop },
      fetchSpy
    )
  }
  return { load, connections, rawFetches }
}

const METADATA = 'http://169.254.169.254/latest/meta-data/iam/'

const NODES: Array<{
  label: string
  source: () => string
  nodeType: string
  config: (url: string) => Record<string, unknown>
  error: (result: any) => unknown
}> = [
  {
    label: 'utility-scrape-website',
    source: () => utilityScrapeWebsite.generateHandler(),
    nodeType: 'utility-scrape-website',
    config: (url) => ({ url, respectRobotsTxt: false }),
    error: (result) => result.error,
  },
  {
    label: 'utility-extract-links',
    source: () => utilityExtractLinks.generateHandler(),
    nodeType: 'utility-extract-links',
    config: (url) => ({ url }),
    error: (result) => result.error,
  },
  {
    label: 'utility-pdf-extract-text',
    source: () => utilityPdfExtractText.generateHandler(),
    nodeType: 'utility-pdf-extract-text',
    config: (url) => ({ fileUrl: url }),
    error: (result) => result.error,
  },
  {
    label: 'utility-ocr-extract-text',
    source: () => utilityOcrExtractText.generateHandler(),
    nodeType: 'utility-ocr-extract-text',
    config: (url) => ({ imageUrl: url }),
    error: (result) => result.error,
  },
  {
    label: 'transform-image',
    source: () => transformImage.generateHandler(),
    nodeType: 'transform-image',
    config: (url) => ({ operation: 'resize', imageUrl: url, width: 10 }),
    error: (result) => result.error,
  },
  {
    label: 'transform-image (watermark)',
    source: () => transformImage.generateHandler(),
    nodeType: 'transform-image',
    config: (url) => ({
      operation: 'watermark',
      imageBase64: Buffer.from('x').toString('base64'),
      watermarkUrl: url,
    }),
    error: (result) => result.error,
  },
  {
    label: 'transform-color',
    source: () => transformColor.generateHandler(),
    nodeType: 'transform-color',
    config: (url) => ({ operation: 'extract-from-image', color: url }),
    error: (result) => result.error,
  },
]

describe('server nodes that read a visitor-given URL', () => {
  it.each(NODES.map((node) => [node.label, node]))(
    '%s refuses the metadata service and a private name before connecting',
    async (_label, node) => {
      const network = fakeNetwork({ 'intranet.example.com': ['10.0.0.12'] }, {})
      const handler = network.load(node.source(), node.nodeType)
      expect(node.error(await handler(node.config(METADATA), {}))).toMatch(/not allowed/)
      expect(node.error(await handler(node.config('http://intranet.example.com/x'), {}))).toMatch(
        /not allowed/
      )
      expect(network.connections).toEqual([])
      expect(network.rawFetches).toEqual([])
    }
  )

  it.each(NODES.map((node) => [node.label, node]))(
    '%s refuses a public URL that redirects to a private one',
    async (_label, node) => {
      const network = fakeNetwork(
        { 'files.example.com': [PUBLIC_IP] },
        { 'https://files.example.com/start': { status: 302, headers: { location: METADATA } } }
      )
      const handler = network.load(node.source(), node.nodeType)
      expect(node.error(await handler(node.config('https://files.example.com/start'), {}))).toMatch(
        /not allowed/
      )
      expect(network.connections).toEqual(['https://files.example.com/start'])
    }
  )

  it('still reads a public page: links, scraped text and PDF text', async () => {
    const page = '<html><head><title>T</title></head><body><a href="/a">A</a> hello</body></html>'
    const network = fakeNetwork(
      { 'www.example.com': [PUBLIC_IP] },
      {
        'https://www.example.com/': {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: page,
        },
        'https://www.example.com/doc.pdf': { status: 200, body: '%PDF-1.4' },
      }
    )
    const links = await network.load(
      utilityExtractLinks.generateHandler(),
      'utility-extract-links'
    )({ url: 'https://www.example.com/' }, {})
    expect(JSON.stringify(links)).toContain('https://www.example.com/a')

    const scraped = await network.load(
      utilityScrapeWebsite.generateHandler(),
      'utility-scrape-website'
    )({ url: 'https://www.example.com/', respectRobotsTxt: false }, {})
    expect(JSON.stringify(scraped)).toContain('hello')

    const pdf = await network.load(
      utilityPdfExtractText.generateHandler(),
      'utility-pdf-extract-text'
    )({ fileUrl: 'https://www.example.com/doc.pdf' }, {})
    expect(pdf).toMatchObject({ text: 'pdf words', pages: 1 })
    expect(network.rawFetches).toEqual([])
  })

  it('hands the OCR library bytes or a data URL, never a string it would read as a path', async () => {
    const network = fakeNetwork({}, {})
    const seen: unknown[] = []
    const handlerSource = utilityOcrExtractText.generateHandler()
    const entry = resolveHandlerEntryName(handlerSource.trim(), 'utility-ocr-extract-text')
    const tesseract = {
      recognize: async (source: unknown) => {
        seen.push(source)
        return { data: { text: 'ok', confidence: 90 } }
      },
    }
    // eslint-disable-next-line no-new-func
    const handler = new Function('require', `${handlerSource}\nreturn ${entry};`)((id: string) =>
      id === 'tesseract.js' ? tesseract : network.load
    )
    await handler({ imageBase64: '/etc/passwd,x' }, {})
    expect(seen).toEqual(['data:image/png;base64,x'])
  })

  it('keeps one copy of the helper per handler and parses with the entry first', () => {
    for (const node of NODES) {
      const source = node.source()
      expect(source.match(/var __tqPublicFetch = /g)).toHaveLength(1)
      expect(resolveHandlerEntryName(source.trim(), node.nodeType)).toBe(
        node.nodeType.replace(/-/g, '_')
      )
    }
  })
})
