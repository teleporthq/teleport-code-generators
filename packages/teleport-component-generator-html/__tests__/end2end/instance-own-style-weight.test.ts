import { ComponentUIDL, FileType, UIDLElementNode } from '@teleporthq/teleport-types'
import { component, elementNode, staticNode } from '@teleporthq/teleport-uidl-builders'
import { createHTMLComponentGenerator } from '../../src'

/**
 * A component placed on a page is written into the page's HTML, with the
 * component's rules in the page's stylesheet. Its elements' own styles weigh
 * two classes there, as the page's own elements do and as the editor and the
 * Next export weigh them; under one class they lost to a class of the project
 * inside every component instance, and only there.
 */
const card = (): ComponentUIDL => {
  const title = elementNode('text', {}, [staticNode('Title')], null, {
    width: staticNode('min(320px, 100%)'),
  })
  title.content.referencedStyles = {
    phone: {
      type: 'style-map',
      content: {
        mapType: 'inlined',
        conditions: [{ conditionType: 'screen-size', maxWidth: 767 }],
        styles: { width: staticNode('100%') },
      },
    },
  }
  const root = elementNode('container', {}, [title], null, { display: staticNode('flex') })
  root.content.referencedStyles = {
    variant: {
      type: 'style-map',
      content: {
        mapType: 'component-referenced',
        content: { type: 'dynamic', content: { referenceType: 'comp', id: 'wide' } },
      },
    },
  }
  return {
    ...component('Card', root),
    styleSetDefinitions: {
      wide: {
        type: 'reusable-component-style-map',
        content: { display: staticNode('grid') },
        conditions: [
          {
            type: 'screen-size',
            meta: { maxWidth: 767 },
            content: { display: staticNode('block') },
          },
        ],
      },
    },
  }
}

const page = (): ComponentUIDL => {
  const instance: UIDLElementNode = {
    type: 'element',
    content: {
      elementType: 'Card',
      semanticType: 'Card',
      dependency: { type: 'local' },
      attrs: {},
      children: [],
    },
  }
  return component(
    'Home',
    elementNode('container', {}, [instance], null, { display: staticNode('grid') })
  )
}

const generated = async () => {
  const generator = createHTMLComponentGenerator()
  generator.addExternalComponents({ externals: { card: card() }, options: {} })
  const { files } = await generator.generateComponent(page())
  return {
    html: files.find((file) => file.fileType === FileType.HTML)?.content ?? '',
    css: files
      .filter((file) => file.fileType === FileType.CSS)
      .map((file) => file.content)
      .join('\n'),
  }
}

describe('the own styles of a component instance in the HTML export', () => {
  it('are written under the element’s class twice, at the default size and in a screen size', async () => {
    const { css } = await generated()

    expect(css).toMatch(/\.card-text\.card-text \{\s*width: min\(320px, 100%\);/)
    expect(css).toMatch(/\.card-container\.card-container \{\s*display: flex;/)
    expect(css).toMatch(
      /@media\(max-width: 767px\) \{[^@]*\.card-text\.card-text \{\s*width: 100%;/
    )
  })

  it('weigh the same as the variant classes of the component, which are written twice too', async () => {
    const { css, html } = await generated()

    expect(css).toMatch(/\.cardwide\.cardwide \{\s*display: grid;/)
    expect(css).toMatch(
      /@media\(max-width: 767px\) \{[^@]*\.cardwide\.cardwide \{\s*display: block;/
    )
    // one class each on the element: only the rule is doubled
    expect(html).toMatch(/class="[^"]*\bcardwide\b[^"]*"/)
    expect(html).not.toMatch(/cardwide\s+cardwide/)
    expect(css).not.toContain('\\.')
  })

  it('keeps the instance’s wrapper without a box', async () => {
    const { css } = await generated()

    expect(css).toMatch(/\.card-wrapper\.card-wrapper \{\s*display: contents;/)
  })
})
