import generator from '@babel/generator'
import * as types from '@babel/types'
import { parseFragment } from 'parse5'
import { UIDLElementNode } from '@teleporthq/teleport-types'
import generateJSXSyntax from '../../../src/node-handlers/node-to-jsx'
import {
  BOUND_HTML_SANITIZER_NAME,
  BOUND_MARKDOWN_OPTIONS_NAME,
  boundHtmlSanitizerSource,
  boundMarkdownOptionsSource,
} from '../../../src/node-handlers/node-to-jsx/bound-html-sanitizer'
import {
  JSXGenerationParams,
  JSXGenerationOptions,
} from '../../../src/node-handlers/node-to-jsx/types'

/**
 * A bound HTML value can be a site visitor's words, and the generated site
 * injects it with `dangerouslySetInnerHTML`, so it goes through the sanitizer
 * the component carries. The editor canvas sanitizes the same values.
 */

type Sanitize = ((value: unknown) => string) & {
  tagRule: (tag: string) => string
  attrValue: (tag: string, name: string, value: string) => string | null
}

// tslint:disable-next-line:function-constructor
const sanitize = new Function(`return ${boundHtmlSanitizerSource()}`)() as Sanitize

interface ParsedNode {
  nodeName: string
  attrs?: Array<{ name: string; value: string }>
  childNodes?: ParsedNode[]
  content?: ParsedNode
}

const elementsOf = (html: string): ParsedNode[] => {
  const found: ParsedNode[] = []
  const visit = (node: ParsedNode) => {
    if (node.attrs) {
      found.push(node)
    }
    ;(node.childNodes || []).forEach(visit)
    if (node.content) {
      visit(node.content)
    }
  }
  visit(parseFragment(html) as unknown as ParsedNode)
  return found
}

const ATTACKS = [
  '<img src=x onerror=alert(1)>',
  '<script>alert(1)</script>',
  '<svg onload=alert(1)><circle /></svg>',
  '<a href="javascript:alert(1)">x</a>',
  '<a href="java&#x09;script:alert(1)">x</a>',
  '<a href="&#106;avascript:alert(1)">x</a>',
  '<a href="javascript&colon;alert(1)">x</a>',
  '<a href=" javascript:alert(1)">x</a>',
  '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<iframe src="http://insecure.example/"></iframe>',
  '<div style="background:url(javascript:alert(1))">x</div>',
  '<div style="x:expr\\65 ssion(alert(1))">x</div>',
  '<p title="a" onclick="alert(1)">x</p>',
  "<p title='\"><img src=x onerror=alert(1)>'>x</p>",
  '<p/onclick=alert(1)>x</p>',
  '<img src="x" alt="a"onerror="alert(1)">',
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>',
  '<style><img src=x onerror=alert(1)></style>',
  '<!--><img src=x onerror=alert(1)>-->',
  '<scr<script>ipt>alert(1)</script>',
  '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
  '<form action="https://evil.example"><input name="password"><button>Sign in</button></form>',
  '<div id="__NEXT_DATA__">{}</div>',
  '<object data="https://evil.example/x.swf"></object>',
  '<embed src="https://evil.example/x.swf">',
  '<base href="https://evil.example/">',
  '<meta http-equiv="refresh" content="0;url=https://evil.example">',
  '<x-widget onfocus="alert(1)" autofocus tabindex="0">x</x-widget>',
  '<figure data-tq-embed="1" data-tq-embed-mode="sandbox" data-tq-embed-sandbox="trusted" data-tq-embed-code="PHNjcmlwdD4="></figure>',
  '<img src="x" onerror="alert(1)"',
  '<a href="https://ok.example" onmouseover="alert(1)" title="unterminated>x</a>',
]

const ALLOWED_SCHEME = /^(https?:|mailto:|tel:|data:image\/(png|gif|jpe?g|webp|avif|bmp);)/i
const hasScheme = (url: string) => /^[a-z][a-z0-9+.-]*:/i.test(url)

describe('the bound HTML sanitizer', () => {
  it('lets no script, handler, unsafe URL or unknown element through', () => {
    for (const attack of ATTACKS) {
      const html = sanitize(attack)
      for (const parsed of elementsOf(html)) {
        expect(sanitize.tagRule(parsed.nodeName)).toBe('keep')
        for (const attr of parsed.attrs || []) {
          expect(attr.name).not.toMatch(/^on/i)
          expect(['srcdoc', 'action', 'formaction', 'data-tq-embed-sandbox']).not.toContain(
            attr.name
          )
          if (['href', 'src', 'poster', 'cite'].includes(attr.name)) {
            const url = attr.value.replace(/[\s\x00-\x1f]/g, '')
            expect(!hasScheme(url) || ALLOWED_SCHEME.test(url)).toBe(true)
          }
          if (attr.name === 'style') {
            expect(attr.value).not.toMatch(/javascript|expression|\\/i)
          }
          if (attr.name === 'id') {
            expect(attr.value).not.toMatch(/^_/)
          }
        }
        if (parsed.nodeName === 'iframe') {
          const src = (parsed.attrs || []).find((attr) => attr.name === 'src')
          expect(src?.value).toMatch(/^https:\/\//)
        }
      }
    }
  })

  it('writes every kept attribute back inside double quotes', () => {
    expect(sanitize("<p title='\"><img src=x onerror=alert(1)>'>x</p>")).toBe(
      '<p title="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;">x</p>'
    )
    expect(sanitize('<a href="java&#x09;script:alert(1)">x</a>')).toBe('<a>x</a>')
    expect(sanitize('<a href="javascript&colon;alert(1)">x</a>')).toBe('<a>x</a>')
    expect(sanitize('<img src=x onerror=alert(1)>')).toBe('<img src="x">')
    expect(sanitize('<script>alert(1)</script>after')).toBe('after')
    expect(sanitize('a < b > c & d')).toBe('a &lt; b &gt; c & d')
    expect(sanitize('<form><input name="q"><button>Go</button></form>')).toBe('Go')
  })

  it('keeps ordinary formatting, tables, media and https embeds', () => {
    const samples = [
      '<h2>Title</h2><p>Hello <strong>bold</strong> <em>it</em> <u>u</u> <s>s</s> <a href="https://ok.example/a?b=1&amp;c=2" target="_blank" rel="noopener">link</a></p>',
      '<ul><li>a</li><li>b</li></ul><ol start="3"><li>c</li></ol><blockquote>q</blockquote><pre><code class="language-js">x &lt; y</code></pre><hr>',
      '<table><thead><tr><th colspan="2">h</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
      '<p><img src="https://cdn.example/a.png" alt="a" width="100" loading="lazy"></p>',
      '<p><img src="data:image/png;base64,iVBORw0KGgo=" alt="pasted"></p>',
      '<p><a href="/blog/post#part">in site</a> <a href="mailto:a@b.example">mail</a> <a href="tel:+40123">call</a></p>',
      '<p class="ql-align-center" style="text-align:center;color:#333">centered</p>',
      '<figure class="tq-embed" data-tq-embed="1" data-tq-embed-provider="youtube" data-tq-embed-mode="inline" style="width:100%;max-width:100%;margin:16px 0"><div class="tq-embed-frame" style="position:relative;width:100%;padding-top:56.25%"><iframe src="https://www.youtube.com/embed/abc123def" title="YouTube video" loading="lazy" frameborder="0" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" allowfullscreen style="position:absolute;inset:0;width:100%;height:100%"></iframe></div><figcaption class="tq-embed-caption">cap</figcaption></figure>',
      '<p>caf&eacute; &amp; &lt;tea&gt;</p>',
    ]
    for (const sample of samples) {
      expect(sanitize(sample)).toBe(sample)
    }
  })

  it('keeps an embed in the strict sandbox: a bound value cannot ask for the trusted one', () => {
    expect(
      sanitize(
        '<figure data-tq-embed="1" data-tq-embed-mode="sandbox" data-tq-embed-sandbox="trusted" data-tq-embed-code="PHA+">x</figure>'
      )
    ).toBe(
      '<figure data-tq-embed="1" data-tq-embed-mode="sandbox" data-tq-embed-code="PHA+">x</figure>'
    )
    expect(
      sanitize('<iframe src="https://ok.example/" allow="camera; microphone; autoplay"></iframe>')
    ).toBe('<iframe src="https://ok.example/" allow="autoplay"></iframe>')
  })

  it('keeps the HTML the forum renderer writes', () => {
    const forum =
      '<h2>T</h2><p>see <a href="https://a.example/x" rel="nofollow ugc noopener" target="_blank">x</a> <img src="https://a.example/p.png" alt="p" loading="lazy" /> <em class="forum-mention">@ana</em> <s>gone</s> <code>c</code></p><pre><code class="language-js">a</code></pre>'
    expect(sanitize(forum)).toBe(forum.replace(' />', '>'))
  })

  it('reads null and undefined as nothing, other values as their text', () => {
    expect(sanitize(null)).toBe('')
    expect(sanitize(undefined)).toBe('')
    expect(sanitize(42)).toBe('42')
  })
})

const params = (): JSXGenerationParams => ({
  dependencies: {},
  propDefinitions: {},
  stateDefinitions: {},
  globalStateDefinitions: {},
  nodesLookup: {},
  windowImports: {},
  localeReferences: [],
  localeAttributeReferences: [],
  globalReferences: [],
  globalStateReferences: [],
  hoistedConstants: [],
})

const options: JSXGenerationOptions = {
  dynamicReferencePrefixMap: { prop: 'props', state: '', local: '' },
}

const boundBody = {
  type: 'dynamic' as const,
  content: { referenceType: 'prop' as const, id: 'post', refPath: ['body'] },
}

const element = (
  elementType: string,
  attrs: UIDLElementNode['content']['attrs']
): UIDLElementNode => ({
  type: 'element',
  content: { key: 'content', elementType, name: 'Content', attrs, children: [] },
})

const render = (node: UIDLElementNode) => {
  const jsxParams = params()
  const code = generator(generateJSXSyntax(node, jsxParams, options) as types.Node).code
  return { code: code.replace(/\s+/g, ' '), jsxParams }
}

describe('a bound HTML value in generated JSX', () => {
  it('goes through the sanitizer the component carries; static HTML does not', () => {
    const bound = render(
      element('div', {
        html: { type: 'raw', content: '<p>fallback</p>', dynamic: boundBody } as never,
      })
    )
    expect(bound.code).toContain(
      `__html: ${BOUND_HTML_SANITIZER_NAME}(props.post?.['body']) || "<p>fallback</p>"`
    )
    expect(bound.jsxParams.hoistedConstants.map((constant) => constant.name)).toEqual([
      BOUND_HTML_SANITIZER_NAME,
    ])

    const authored = render(element('div', { html: { type: 'raw', content: '<p>typed</p>' } }))
    expect(authored.code).not.toContain(BOUND_HTML_SANITIZER_NAME)
    expect(authored.jsxParams.hoistedConstants).toEqual([])
  })

  it('wraps a bound rich text shown as markup, not a typed one', () => {
    const bound = render(
      element('rich-text-editor-node', {
        html: { type: 'raw', content: '<p>fallback</p>', dynamic: boundBody } as never,
      })
    )
    expect(bound.code).toContain(
      `${BOUND_HTML_SANITIZER_NAME}(props.post?.['body']) || "<p>fallback</p>"`
    )

    const authored = render(
      element('rich-text-editor-node', { html: { type: 'raw', content: '<p>typed</p>' } })
    )
    expect(authored.code).not.toContain(BOUND_HTML_SANITIZER_NAME)
  })

  it('renders bound markdown with the sanitizing element builder, typed markdown as before', () => {
    const bound = render(
      element('markdown-node', {
        raw: { type: 'raw', content: '', dynamic: boundBody } as never,
      })
    )
    expect(bound.code).toContain(`options={${BOUND_MARKDOWN_OPTIONS_NAME}}`)
    expect(bound.jsxParams.hoistedConstants.map((constant) => constant.name)).toEqual([
      BOUND_HTML_SANITIZER_NAME,
      BOUND_MARKDOWN_OPTIONS_NAME,
    ])
    expect(bound.jsxParams.dependencies.__createBoundMarkdownElement).toMatchObject({
      path: 'react',
      meta: { namedImport: true, originalName: 'createElement' },
    })

    const authored = render(element('markdown-node', { raw: { type: 'raw', content: '# Hi' } }))
    expect(authored.code).not.toContain('options=')
    expect(authored.jsxParams.hoistedConstants).toEqual([])
  })

  it('builds markdown elements only from the sanitizer lists', () => {
    const created: Array<[unknown, Record<string, unknown>]> = []
    const createElement = (type: unknown, props: Record<string, unknown>) => {
      created.push([type, props])
      return { type, props }
    }
    // tslint:disable-next-line:function-constructor
    const markdownOptions = new Function(
      '__createBoundMarkdownElement',
      `var ${BOUND_HTML_SANITIZER_NAME} = ${boundHtmlSanitizerSource()};\nreturn ${boundMarkdownOptionsSource()};`
    )(createElement) as { createElement: (...args: unknown[]) => unknown }

    expect(markdownOptions.createElement('script', { key: 1 }, 'alert(1)')).toBeNull()
    expect(markdownOptions.createElement('iframe', { key: 2, srcdoc: '<script>' })).toBeNull()
    markdownOptions.createElement('img', { key: 3, src: 'x', onerror: 'alert(1)', alt: 'a' })
    markdownOptions.createElement('a', { key: 4, href: 'javascript:alert(1)', className: 'c' }, 'x')
    markdownOptions.createElement('x-widget', { key: 5, onfocus: 'alert(1)' }, 'x')
    markdownOptions.createElement('input', { key: 6, type: 'checkbox', checked: true })
    markdownOptions.createElement('p', { key: 7, style: { color: 'red' } }, 'ok')

    expect(created).toEqual([
      ['img', { key: 3, src: 'x', alt: 'a' }],
      ['a', { key: 4, className: 'c' }],
      ['span', { key: 5 }],
      ['input', { key: 6, type: 'checkbox', checked: true, readOnly: true, disabled: true }],
      ['p', { key: 7, style: { color: 'red' } }],
    ])
  })
})
