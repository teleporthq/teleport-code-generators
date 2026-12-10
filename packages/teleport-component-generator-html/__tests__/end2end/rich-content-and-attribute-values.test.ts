import { parseFragment } from 'parse5'
import { ComponentUIDL, FileType } from '@teleporthq/teleport-types'
import { ESCAPES_ATTRIBUTE_VALUES } from '@teleporthq/teleport-plugin-html-base-component'
import { createHTMLComponentGenerator } from '../../src'

/*
  The printer (prettyhtml's `attributeValue`) wraps a value in double quotes
  and escapes nothing, so a `"` inside a value ended the attribute and prettier
  rejected the page. And a rich text or markdown block, mapped to a plain
  `div`, carried its markup as an `html` attribute nothing reads: an empty box.
*/

// Both characters, and a `&quot;` the markup already holds: it must stay `&quot;`.
const MARKUP = '<p class="ql-align-center">Tom &amp; Jerry say &quot;hi&quot; & "bye"</p>'

interface ParsedNode {
  nodeName: string
  tagName?: string
  value?: string
  attrs?: Array<{ name: string; value: string }>
  childNodes?: ParsedNode[]
}

const raw = (content: string, extra: Record<string, unknown> = {}) => ({
  type: 'raw',
  content,
  ...extra,
})
const prop = (id: string) => ({ type: 'dynamic', content: { referenceType: 'prop', id } })
const element = (elementType: string, attrs: Record<string, unknown>, name: string) => ({
  type: 'element',
  content: { elementType, name, attrs, children: [] as unknown[] },
})

const page = (children: unknown[], propDefinitions: Record<string, unknown> = {}): ComponentUIDL =>
  ({
    name: 'Page',
    propDefinitions,
    node: { type: 'element', content: { elementType: 'container', children } },
  } as unknown as ComponentUIDL)

const htmlOf = async (uidl: ComponentUIDL): Promise<string> => {
  const { files } = await createHTMLComponentGenerator().generateComponent(uidl)
  return files.find((file) => file.fileType === FileType.HTML)?.content ?? ''
}

const walk = (node: ParsedNode, visit: (node: ParsedNode) => void) => {
  visit(node)
  ;(node.childNodes ?? []).forEach((child) => walk(child, visit))
}

const elementsOf = (html: string, tagName: string): ParsedNode[] => {
  const found: ParsedNode[] = []
  walk(parseFragment(html) as unknown as ParsedNode, (node) => {
    if (node.tagName === tagName) {
      found.push(node)
    }
  })
  return found
}

const attributeOf = (node: ParsedNode, name: string) =>
  node.attrs?.find((attr) => attr.name === name)?.value

const textOf = (node: ParsedNode): string => {
  let text = ''
  walk(node, (child) => {
    if (child.nodeName === '#text') {
      text += child.value
    }
  })
  return text.replace(/\s+/g, ' ').trim()
}

describe('HTML generator - attribute values', () => {
  it('says it escapes them', () => {
    expect(ESCAPES_ATTRIBUTE_VALUES).toBe(true)
  })

  it('a bound embed keeps its markup, quotes and `&quot;` included, as the attribute value', async () => {
    const html = await htmlOf(
      page(
        [
          element(
            'html-node',
            { html: raw(MARKUP, { dynamic: prop('body'), fallback: MARKUP }) },
            'embed'
          ),
        ],
        {
          body: { type: 'string', defaultValue: '' },
        }
      )
    )

    const [embed] = elementsOf(html, 'dangerous-html')
    expect(attributeOf(embed, 'html')).toBe(MARKUP)
  })

  it('a value read from a prop keeps its quotes and ampersands', async () => {
    const title = 'He said "hi" & left &quot;early&quot;'
    const html = await htmlOf(
      page([element('container', { title: prop('label') }, 'box')], {
        label: { type: 'string', defaultValue: title },
      })
    )

    const [box] = elementsOf(html, 'div').filter((node) => attributeOf(node, 'title'))
    expect(attributeOf(box, 'title')).toBe(title)
  })

  it('a static value is escaped once, not twice', async () => {
    const title = 'A "quoted" & an &quot;escaped&quot; title'
    const html = await htmlOf(
      page([element('container', { title: { type: 'static', content: title } }, 'box')])
    )

    const [box] = elementsOf(html, 'div').filter((node) => attributeOf(node, 'title'))
    expect(attributeOf(box, 'title')).toBe(title)
  })

  it('a meta tag keeps its quotes', async () => {
    const description = 'Our "best" coffee & cake'
    // A styled element: the head is written with the page's stylesheet import.
    const box = element('container', {}, 'box')
    Object.assign(box.content, { style: { display: { type: 'static', content: 'flex' } } })
    const uidl = page([box])
    uidl.seo = { metaTags: [{ name: 'description', content: description }] }
    const html = await htmlOf(uidl)

    const [meta] = elementsOf(html, 'meta')
    expect(attributeOf(meta, 'content')).toBe(description)
  })
})

describe('HTML generator - rich text and markdown', () => {
  const expectShowsMarkup = (html: string) => {
    const [paragraph] = elementsOf(html, 'p')
    expect(paragraph).toBeDefined()
    expect(attributeOf(paragraph, 'class')).toBe('ql-align-center')
    expect(textOf(paragraph)).toBe('Tom & Jerry say "hi" & "bye"')
    expect(html).not.toMatch(/\shtml=/)
  }

  it('a rich text shows its markup as its content', async () => {
    expectShowsMarkup(
      await htmlOf(page([element('rich-text-editor-node', { html: raw(MARKUP) }, 'rte')]))
    )
  })

  it('a markdown block shows its markup as its content', async () => {
    expectShowsMarkup(await htmlOf(page([element('markdown-node', { html: raw(MARKUP) }, 'md')])))
  })

  it('a bound rich text shows its fallback, as the JSX export does before its value arrives', async () => {
    expectShowsMarkup(
      await htmlOf(
        page(
          [
            element(
              'rich-text-editor-node',
              { html: raw(MARKUP, { dynamic: prop('body'), fallback: MARKUP }) },
              'rte'
            ),
          ],
          { body: { type: 'string', defaultValue: '' } }
        )
      )
    )
  })

  it('an empty rich text renders an empty element', async () => {
    const html = await htmlOf(page([element('rich-text-editor-node', { html: raw('') }, 'rte')]))
    expect(html).not.toMatch(/\shtml=/)
    expect(elementsOf(html, 'p')).toHaveLength(0)
  })
})
