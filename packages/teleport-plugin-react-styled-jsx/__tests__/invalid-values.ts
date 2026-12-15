import { ComponentStructure, UIDLStyleValue } from '@teleporthq/teleport-types'
import { component, elementNode, staticNode } from '@teleporthq/teleport-uidl-builders'
import { createReactStyledJSXPlugin } from '../src'
import { createComponentChunk } from './mocks'

/**
 * A value the plain CSS exports (HTML, React) leave out must be left out of
 * the published Next page too: one page, one result in every export. Before,
 * the Next page printed it, so a broken value broke the rules after it there
 * while the downloads only lost the one declaration.
 */
const cssOf = async (
  style: Record<string, UIDLStyleValue>,
  at767?: Record<string, UIDLStyleValue>
): Promise<string> => {
  const element = elementNode('container', null, [], null, style)
  element.content.key = 'container'
  if (at767) {
    element.content.referencedStyles = {
      phone: {
        type: 'style-map',
        content: {
          mapType: 'inlined',
          conditions: [{ conditionType: 'screen-size', maxWidth: 767 }],
          styles: at767,
        },
      },
    }
  }
  const structure: ComponentStructure = {
    uidl: component('MyComponent', element),
    chunks: [createComponentChunk()],
    dependencies: {},
    options: {},
  }
  const { chunks } = await createReactStyledJSXPlugin()(structure)
  const jsx = chunks.find((chunk) => chunk.name === 'jsx-component')
  // the `<style jsx>` the plugin adds beside the component's root
  const { declarations } = jsx.content as { declarations: StyledComponent[] }
  return declarations[0].init.body.body[0].argument.children[1].children[0].expression.quasis[0]
    .value.raw
}

interface StyledComponent {
  init: {
    body: {
      body: Array<{
        argument: {
          children: Array<{
            children: Array<{ expression: { quasis: Array<{ value: { raw: string } }> } }>
          }>
        }
      }>
    }
  }
}

describe('values of an element’s own styles in the styled-jsx export', () => {
  it('prints every value the canvas engine writes, as written', async () => {
    const css = await cssOf({
      width: staticNode('min(320px, calc(100% - 24px - 24px))'),
      flex: staticNode('0 1 auto'),
      aspectRatio: staticNode('16 / 9'),
      gridColumnEnd: staticNode('span 2'),
      order: staticNode(2),
      fontSize: staticNode('clamp(1rem, 0.75rem + 1em, 1.5rem)'),
      paddingTop: staticNode('var(--spacing-md)'),
    })

    expect(css).toContain('width: min(320px, calc(100% - 24px - 24px));')
    expect(css).toContain('flex: 0 1 auto;')
    expect(css).toContain('aspect-ratio: 16 / 9;')
    expect(css).toContain('grid-column-end: span 2;')
    expect(css).toContain('order: 2;')
    expect(css).toContain('font-size: clamp(1rem, 0.75rem + 1em, 1.5rem);')
    expect(css).toContain('padding-top: var(--spacing-md);')
  })

  it('leaves out a ratio written with a colon, as the HTML and React exports do', async () => {
    const css = await cssOf({ aspectRatio: staticNode('16:9'), width: staticNode('100%') })

    expect(css).not.toContain('aspect-ratio')
    expect(css).toContain('width: 100%;')
  })

  it('leaves out a value whose function is not closed, at a screen size too', async () => {
    const css = await cssOf(
      { color: staticNode('color-mix(in srgb, red 50%,'), width: staticNode('100%') },
      { width: staticNode('calc(100% - 24px'), order: staticNode('1') }
    )

    expect(css).not.toContain('color-mix')
    expect(css).not.toContain('calc(100% - 24px')
    expect(css).toContain('width: 100%;')
    expect(css).toMatch(/@media\(max-width: 767px\) \{\s*\.container \{\s*order: 1;\s*\}/)
  })

  it('keeps a `{{ … }}` template: it is code, not CSS text', async () => {
    const css = await cssOf(
      { width: staticNode('100%') },
      { opacity: staticNode('{{ state.open ? 1 : 0 }}') }
    )

    expect(css).toContain('opacity:')
  })
})
