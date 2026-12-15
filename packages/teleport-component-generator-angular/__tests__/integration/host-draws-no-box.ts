import { GeneratedFile } from '@teleporthq/teleport-types'
import { component, elementNode, staticNode } from '@teleporthq/teleport-uidl-builders'
import { createAngularComponentGenerator } from '../../src/index'

/**
 * Angular draws every component inside a host element (`<app-card>`). In a
 * row or a grid that host would be the item, and the component's root, which
 * the editor and every other export lay out as the item, would sit inside it.
 * So the host draws no box: through the component's CSS file when it has rules
 * of its own, through the decorator when it has none.
 */
const filesOf = async (style?: Record<string, ReturnType<typeof staticNode>>) => {
  const generator = createAngularComponentGenerator()
  const { files } = await generator.generateComponent(
    component('Card', elementNode('container', {}, [staticNode('Hello')], null, style))
  )
  const byType = (type: string) =>
    files.find((file: GeneratedFile) => file.fileType === type)?.content ?? ''
  return { css: byType('css'), ts: byType('ts') }
}

describe('the host element of an Angular component', () => {
  it('draws no box when the component has rules of its own', async () => {
    const { css, ts } = await filesOf({ flex: staticNode('0 1 auto') })

    expect(css).toMatch(/^:host \{\s*display: contents;\s*\}/)
    expect(css).toContain('flex: 0 1 auto;')
    expect(ts).toContain(`styleUrls: ['card.css']`)
  })

  it('draws no box when the component has no rule at all, and gets no CSS file for it', async () => {
    const { css, ts } = await filesOf()

    expect(css).toBe('')
    expect(ts).toContain(`styles: [':host { display: contents; }']`)
    expect(ts).not.toContain('styleUrls')
  })
})
