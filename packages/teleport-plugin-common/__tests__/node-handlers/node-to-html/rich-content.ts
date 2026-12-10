import { HastNode, UIDLElementNode } from '@teleporthq/teleport-types'
import generateHTMLTemplateSyntax from '../../../src/node-handlers/node-to-html'
import { HTMLTemplateGenerationParams } from '../../../src/node-handlers/node-to-html/types'
import { DEFAULT_TEMPLATE_SYNTAX } from '../../../src/node-handlers/node-to-html/constants'

/*
  A rich text or markdown block maps to a plain `div` in the template
  generators. Its markup used to stay an `html` attribute nothing reads, so the
  Vue (and Angular) export showed an empty box where React and Next show text.
*/

const MARKUP = `<p class='ql-align-center'>Tom &amp; Jerry say "hi" & 'bye'</p>`

const params = (): HTMLTemplateGenerationParams => ({
  dependencies: {},
  dataObject: {},
  methodsObject: {},
  templateLookup: {},
  propDefinitions: { body: { type: 'string', defaultValue: '' } },
  stateDefinitions: {},
})

// As the resolver leaves it: mapped to a `div`, the original type kept as `semanticType`.
const richContent = (semanticType: string, html: Record<string, unknown>): UIDLElementNode =>
  ({
    type: 'element',
    content: { elementType: 'div', semanticType, key: 'rich', attrs: { html }, children: [] },
  } as unknown as UIDLElementNode)

describe('rich text and markdown in the template generators', () => {
  it.each(['rich-text-editor-node', 'markdown-node'])(
    'a %s shows its markup with v-html, read from a data field',
    (semanticType) => {
      const generation = params()
      const node = generateHTMLTemplateSyntax(
        richContent(semanticType, { type: 'raw', content: MARKUP }),
        generation,
        { ...DEFAULT_TEMPLATE_SYNTAX, domHTMLInjection: 'v-html' }
      ) as HastNode

      expect(node.tagName).toBe('div')
      expect(node.properties).not.toHaveProperty('html')
      const field = node.properties['v-html'] as string
      expect(generation.dataObject[field]).toBe(MARKUP)
    }
  )

  it('uses the framework own directive ([innerHTML] for Angular)', () => {
    const generation = params()
    const node = generateHTMLTemplateSyntax(
      richContent('rich-text-editor-node', { type: 'raw', content: MARKUP }),
      generation,
      { ...DEFAULT_TEMPLATE_SYNTAX, domHTMLInjection: '[innerHTML]' }
    ) as HastNode

    expect(generation.dataObject[node.properties['[innerHTML]'] as string]).toBe(MARKUP)
  })

  it('a bound one shows its value, or its fallback while it has none', () => {
    const generation = params()
    const node = generateHTMLTemplateSyntax(
      richContent('rich-text-editor-node', {
        type: 'raw',
        content: MARKUP,
        fallback: MARKUP,
        dynamic: { type: 'dynamic', content: { referenceType: 'prop', id: 'body' } },
      }),
      generation,
      { ...DEFAULT_TEMPLATE_SYNTAX, domHTMLInjection: 'v-html' }
    ) as HastNode

    const [reference, fallback] = (node.properties['v-html'] as string).split(' || ')
    expect(reference).toBe('body')
    expect(generation.dataObject[fallback]).toBe(MARKUP)
  })

  it('leaves the html attribute of any other element alone', () => {
    const generation = params()
    const node = generateHTMLTemplateSyntax(
      {
        type: 'element',
        content: {
          elementType: 'DangerousHTML',
          key: 'embed',
          attrs: { html: { type: 'raw', content: '<b>x</b>' } },
          children: [],
        },
      } as unknown as UIDLElementNode,
      generation,
      { ...DEFAULT_TEMPLATE_SYNTAX, domHTMLInjection: 'v-html' }
    ) as HastNode

    expect(node.properties.html).toBe('<b>x</b>')
    expect(node.properties).not.toHaveProperty('v-html')
  })
})
