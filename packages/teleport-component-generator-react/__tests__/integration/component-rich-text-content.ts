import { parse } from '@babel/parser'
import * as types from '@babel/types'
import { ComponentUIDL, FileType, Mapping } from '@teleporthq/teleport-types'
import { NextProjectMapping } from '@teleporthq/teleport-project-generator-next'
import { createReactComponentGenerator } from '../../src'

/*
  Plain React has no rich-text editor component: the element maps to a `div`.
  Its markup used to go out as `value`, which a `div` ignores, so a React
  download showed an empty box where Next shows the text in its editor. It now
  goes out as the div's content, the same value the Next editor gets.
*/

const MARKUP = '<p class="ql-align-center">Tom &amp; Jerry say &quot;hi&quot; & "bye"</p>'

const raw = (content: string, extra: Record<string, unknown> = {}) => ({
  type: 'raw',
  content,
  ...extra,
})
const boundToBody = {
  dynamic: { type: 'dynamic', content: { referenceType: 'prop', id: 'body' } },
  fallback: MARKUP,
}
const richText = (attrs: Record<string, unknown>) => ({
  type: 'element',
  content: {
    elementType: 'rich-text-editor-node',
    name: 'richText',
    attrs,
    children: [] as unknown[],
  },
})

const page = (attrs: Record<string, unknown>): ComponentUIDL =>
  ({
    name: 'Article',
    propDefinitions: { body: { type: 'string', defaultValue: '' } },
    node: { type: 'element', content: { elementType: 'container', children: [richText(attrs)] } },
  } as unknown as ComponentUIDL)

/** Every JSX element of the component, by tag name, with its attributes as AST. */
const jsxOf = async (uidl: ComponentUIDL, mappings: Mapping[] = []) => {
  const { files } = await createReactComponentGenerator({ mappings }).generateComponent(uidl)
  const code = files.find((file) => file.fileType === FileType.JS)?.content ?? ''
  const elements: Array<{ name: string; attributes: Record<string, types.Node | null> }> = []
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') {
      return
    }
    if (types.isJSXOpeningElement(node as types.Node)) {
      const opening = node as types.JSXOpeningElement
      const attributes: Record<string, types.Node | null> = {}
      opening.attributes.forEach((attribute) => {
        if (types.isJSXAttribute(attribute) && types.isJSXIdentifier(attribute.name)) {
          attributes[attribute.name.name] = attribute.value
        }
      })
      elements.push({ name: (opening.name as types.JSXIdentifier).name, attributes })
    }
    Object.values(node).forEach((child) =>
      Array.isArray(child) ? child.forEach(visit) : visit(child)
    )
  }
  visit(parse(code, { sourceType: 'module', plugins: ['jsx'] }).program)
  return elements
}

/** The `__html` of a `dangerouslySetInnerHTML={{ __html: … }}`. */
const innerHtmlOf = (value: types.Node | null) => {
  const object = (value as types.JSXExpressionContainer).expression as types.ObjectExpression
  return (object.properties[0] as types.ObjectProperty).value
}

describe('React component generator - rich text', () => {
  it('shows a stored rich text as the content of its div', async () => {
    const elements = await jsxOf(
      page({
        html: raw(MARKUP),
        quillTheme: { type: 'static', content: 'snow' },
        quillFormats: raw('["bold"]'),
      })
    )
    const field = elements.find((element) => element.attributes.dangerouslySetInnerHTML)

    expect(field?.name).toBe('div')
    expect(
      (innerHtmlOf(field!.attributes.dangerouslySetInnerHTML) as types.StringLiteral).value
    ).toBe(MARKUP)
    // Nothing a div ignores or React rejects on a DOM tag.
    expect(Object.keys(field!.attributes)).toEqual(['dangerouslySetInnerHTML'])
  })

  it('shows a bound rich text with its fallback until the value arrives', async () => {
    const elements = await jsxOf(page({ html: raw(MARKUP, boundToBody) }))
    const field = elements.find((element) => element.attributes.dangerouslySetInnerHTML)
    const html = innerHtmlOf(field!.attributes.dangerouslySetInnerHTML) as types.LogicalExpression

    expect(html.operator).toBe('||')
    // The bound value goes through the sanitizer the component carries.
    const bound = types.isCallExpression(html.left)
      ? (html.left.arguments[0] as types.MemberExpression)
      : (html.left as types.MemberExpression)
    if (types.isCallExpression(html.left)) {
      expect((html.left.callee as types.Identifier).name).toBe('__sanitizeBoundHtml')
    }
    expect((bound.property as types.Identifier).name).toBe('body')
    expect((html.right as types.StringLiteral).value).toBe(MARKUP)
  })

  it('keeps the editor and its value where the target has one (Next)', async () => {
    const elements = await jsxOf(page({ html: raw(MARKUP, boundToBody) }), [NextProjectMapping])
    const editor = elements.find((element) => element.name === 'RichTextEditor')

    expect(editor).toBeDefined()
    expect(editor!.attributes).not.toHaveProperty('dangerouslySetInnerHTML')
    const value = (editor!.attributes.value as types.JSXExpressionContainer)
      .expression as types.LogicalExpression
    expect((value.right as types.StringLiteral).value).toBe(MARKUP)
  })
})
