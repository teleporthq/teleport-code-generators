import { parseFragment } from 'parse5'
import { buildForumMarkdownSource } from '../src/forum/markdown-source'

interface ForumMarkdown {
  renderForumMarkdown: (markdown: string) => string
  forumPlainText: (markdown: string) => string
}

/** The emitted module, loaded as the generated site would require it. */
const loadModule = (storageBase?: string): ForumMarkdown => {
  const source = buildForumMarkdownSource({ storageBase })
  const module = { exports: {} as ForumMarkdown }
  // tslint:disable-next-line:function-constructor
  new Function('module', 'exports', source)(module, module.exports)
  return module.exports
}

const { renderForumMarkdown, forumPlainText } = loadModule('https://files.example.com/p1/')

describe('forum markdown renderer', () => {
  it('renders the allowed subset', () => {
    expect(renderForumMarkdown('Hello **world** and _you_ and ~~gone~~ `x<y`')).toBe(
      '<p>Hello <strong>world</strong> and <em>you</em> and <s>gone</s> <code>x&lt;y</code></p>'
    )
    expect(renderForumMarkdown('## Title\n### Sub\n\ntext\nmore')).toBe(
      '<h2>Title</h2><h3>Sub</h3><p>text<br />more</p>'
    )
    expect(renderForumMarkdown('- a\n- b\n  - c\n1. one\n2. two')).toBe(
      '<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul><ol><li>one</li><li>two</li></ol>'
    )
    expect(renderForumMarkdown('> quoted\n> line\n\n---\n\n```js\nvar a = "<b>"\n```')).toBe(
      '<blockquote><p>quoted<br />line</p></blockquote><hr /><pre><code class="language-js">var a = &quot;&lt;b&gt;&quot;</code></pre>'
    )
  })

  it('links only http(s), in a new tab, nofollow', () => {
    expect(renderForumMarkdown('see [docs](https://example.com/a?b=1&c=2)')).toBe(
      '<p>see <a href="https://example.com/a?b=1&amp;c=2" rel="nofollow ugc noopener" target="_blank">docs</a></p>'
    )
    expect(renderForumMarkdown('go https://example.com now')).toContain(
      '<a href="https://example.com" rel="nofollow ugc noopener" target="_blank">https://example.com</a>'
    )
    for (const bad of [
      '[x](javascript:alert(1))',
      '[x](javascript:alert%281%29)',
      '[x](data:text/html;base64,PHNjcmlwdD4=)',
      '[x](ftp://host/file)',
      '[x](/profile/1)',
    ]) {
      expect(renderForumMarkdown(bad)).not.toContain('<a ')
    }
  })

  it('shows images only from https or the project uploads', () => {
    expect(renderForumMarkdown('![cat](https://files.example.com/p1/cat.png)')).toBe(
      '<p><img src="https://files.example.com/p1/cat.png" alt="cat" loading="lazy" /></p>'
    )
    expect(renderForumMarkdown('![cat](http://evil.example/cat.png)')).toBe('<p>cat</p>')
    expect(renderForumMarkdown('![cat](javascript:alert%281%29)')).toBe('<p>cat</p>')
    expect(renderForumMarkdown('![cat](javascript:alert(1))')).not.toContain('<img')
    const noBase = loadModule()
    expect(noBase.renderForumMarkdown('![c](https://any.example/c.png)')).toContain('<img ')
  })

  it('never lets raw HTML, handlers or entity tricks through', () => {
    const corpus = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '<a href="javascript:alert(1)">x</a>',
      '[x](https://a.b" onclick="alert(1))',
      '[x](https://a.b"onmouseover="alert(1))',
      '![x](https://a.b/x.png" onerror="alert(1))',
      '&lt;script&gt;alert(1)&lt;/script&gt;',
      '[x](&#106;avascript:alert(1))',
      '[x](java\tscript:alert(1))',
      '[[x]](https://a.b)](javascript:alert(1))',
      '`<script>`',
      '```\n</code></pre><script>alert(1)</script>\n```',
      '<svg/onload=alert(1)>',
      '"><iframe src=https://evil></iframe>',
      '</p><style>body{display:none}</style>',
    ]
    for (const sample of corpus) {
      const html = renderForumMarkdown(sample)
      // No tag the renderer does not write, no handler attribute, no script URL.
      expect(html).not.toMatch(
        /<script|<iframe|<style|<svg|<[^>]*\son\w+=|(href|src)="(javascript|data):/i
      )
      // Every tag in the output is one the renderer writes itself.
      const tags = (html.match(/<\/?([a-z0-9]+)/g) || []).map((tag) => tag.replace(/<\/?/, ''))
      for (const tag of tags) {
        expect([
          'p',
          'br',
          'strong',
          'em',
          's',
          'code',
          'pre',
          'a',
          'img',
          'h2',
          'h3',
          'hr',
          'ul',
          'ol',
          'li',
          'blockquote',
        ]).toContain(tag)
      }
      // No attribute value can close its quote: the only quotes are the renderer's.
      expect(html.match(/"/g)?.length ?? 0).toBeLessThanOrEqual(
        (html.match(/ (href|src|alt|rel|target|class|loading)="/g) || []).length * 2
      )
    }
  })

  it('no pass can open an attribute in the HTML an earlier pass wrote', () => {
    const allowed: Record<string, string[]> = {
      p: [],
      br: [],
      strong: [],
      em: ['class'],
      s: [],
      code: ['class'],
      pre: [],
      a: ['href', 'rel', 'target'],
      img: ['src', 'alt', 'loading'],
      h2: [],
      h3: [],
      hr: [],
      ul: [],
      ol: [],
      li: [],
      blockquote: [],
    }
    const corpus = [
      // An address inside the alt text used to be linked there, closing the alt quote.
      "![ https://a/onerror=location='javascript:alert%28document.domain%29'+](https://x.invalid/a.png)",
      // A link written inside the alt text.
      "![a [b](https://x.invalid/y.png) c](https://e/onerror=location='javascript:alert%28document.domain%29'//)",
      // A handle or an emphasis mark inside an address.
      '[x](https://a.example/-@onerror/x)',
      '![-@abc onerror=alert(1)](https://a.example/p.png)',
      '[x](https://a.example/_a_/*b*/~~c~~/**d**)',
      'https://a.example/-@onerror_x',
      // An image right after a bare address.
      'https://x.example/![a" onerror="alert(1)](https://y.example/p.png)',
      // Quotes in alt and href.
      '![a"b\'c](https://a.example/p.png)',
      "[x](https://a.example/\"onmouseover='alert(1)')",
      "[x](https://a.example/'onmouseover=alert(1))",
      // A NUL typed by the member cannot reach a placeholder.
      '`x` ![\u00000\u0000](https://a.example/p.png) [\u00001\u0000](https://b.example)',
    ]
    const walk = (node: {
      nodeName: string
      attrs?: Array<{ name: string; value: string }>
      childNodes?: unknown[]
    }) => {
      if (node.attrs) {
        expect(Object.keys(allowed)).toContain(node.nodeName)
        for (const attr of node.attrs) {
          expect(allowed[node.nodeName]).toContain(attr.name)
          if (attr.name === 'href' || attr.name === 'src') {
            // Quotes may be in an address, as entities inside its own quoted attribute.
            expect(attr.value).toMatch(/^https?:\/\/\S+$/)
          }
          expect(attr.value).not.toMatch(/[<>]/)
        }
      }
      for (const child of (node.childNodes || []) as Array<typeof node>) {
        walk(child)
      }
    }
    for (const sample of corpus) {
      const html = renderForumMarkdown(sample)
      expect(html).not.toContain('\u0000')
      walk(parseFragment(html) as unknown as Parameters<typeof walk>[0])
    }
    expect(renderForumMarkdown('![a"b\'c](https://a.example/p.png)')).toBe(
      '<p><img src="https://a.example/p.png" alt="a&quot;b&#39;c" loading="lazy" /></p>'
    )
    expect(renderForumMarkdown('![see `x`](https://a.example/p.png)')).toBe(
      '<p><img src="https://a.example/p.png" alt="see x" loading="lazy" /></p>'
    )
  })

  it('keeps linked images, marks inside links and addresses whole', () => {
    expect(renderForumMarkdown('[![logo](https://a.example/l.png)](https://b.example)')).toBe(
      '<p><a href="https://b.example" rel="nofollow ugc noopener" target="_blank"><img src="https://a.example/l.png" alt="logo" loading="lazy" /></a></p>'
    )
    expect(renderForumMarkdown('[**big** news](https://b.example)')).toBe(
      '<p><a href="https://b.example" rel="nofollow ugc noopener" target="_blank"><strong>big</strong> news</a></p>'
    )
    expect(renderForumMarkdown('see https://a.example/_x_/@abc')).toBe(
      '<p>see <a href="https://a.example/_x_/@abc" rel="nofollow ugc noopener" target="_blank">https://a.example/_x_/@abc</a></p>'
    )
  })

  it('emphasises a handle without linking it and keeps e-mail addresses whole', () => {
    expect(renderForumMarkdown('thanks @jane_doe!')).toBe(
      '<p>thanks <em class="forum-mention">@jane_doe</em>!</p>'
    )
    expect(renderForumMarkdown('mail me at jane@example.com')).toBe(
      '<p>mail me at jane@example.com</p>'
    )
  })

  it('reads the words out for search and excerpts', () => {
    expect(
      forumPlainText('## Hi\n\n- **bold** [link](https://x.y) ![alt](https://x.y/i.png)\n\n> q `c`')
    ).toBe('Hi bold link alt q c')
    expect(forumPlainText('<b>raw</b> text')).toBe('raw text')
  })

  it('stays a short module', () => {
    expect(buildForumMarkdownSource().split('\n').length).toBeLessThanOrEqual(220)
  })
})
