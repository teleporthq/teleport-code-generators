import { ComponentUIDL, UIDLElementNode, UIDLStyleSetDefinition } from '@teleporthq/teleport-types'
import { resolveAbilities } from '../../src/resolvers/abilities'

/**
 * A linked heading keeps its tag, so the link is an `<a>` around it. Inside a
 * parent that is a flex row or a grid at ANY screen size the `<a>` must draw
 * no box: the editor draws no `<a>` at all, and a boxed one became the grid
 * item on the screen size where the parent turns into a grid, so the column
 * the heading was placed on stopped applying.
 */
const linkedHeading = (): UIDLElementNode => ({
  type: 'element',
  content: {
    elementType: 'text',
    semanticType: 'h3',
    key: 'heading',
    abilities: {
      link: {
        type: 'url',
        content: { url: { type: 'static', content: 'https://x.io' }, newTab: false },
      },
    },
    children: [{ type: 'static', content: 'Read more' }],
  },
})

const componentOf = (
  parentContent: Partial<UIDLElementNode['content']>,
  styleSetDefinitions?: Record<string, UIDLStyleSetDefinition>
): ComponentUIDL => ({
  name: 'Card',
  styleSetDefinitions,
  node: {
    type: 'element',
    content: {
      elementType: 'container',
      key: 'root',
      children: [
        {
          type: 'element',
          content: {
            elementType: 'container',
            key: 'parent',
            ...parentContent,
            children: [linkedHeading()],
          },
        },
      ],
    },
  },
})

const wrapperOf = (uidl: ComponentUIDL): UIDLElementNode => {
  const parent = uidl.node.content.children[0] as UIDLElementNode
  return parent.content.children[0] as UIDLElementNode
}

const drawsNoBox = (wrapper: UIDLElementNode): boolean =>
  wrapper.content.style?.display?.content === 'contents' &&
  wrapper.content.attrs?.['data-thq-link-wrapper']?.content === 'true'

const gridAt767 = {
  type: 'screen-size' as const,
  meta: { maxWidth: 767 },
  content: { display: { type: 'static' as const, content: 'grid' } },
}

describe('the link put around a heading', () => {
  it('keeps its box in a parent that is a block at every screen size', () => {
    const uidl = componentOf({ style: { display: { type: 'static', content: 'block' } } })
    resolveAbilities(uidl, {})

    const wrapper = wrapperOf(uidl)
    expect(wrapper.content.elementType).toBe('link')
    expect((wrapper.content.children[0] as UIDLElementNode).content.semanticType).toBe('h3')
    expect(drawsNoBox(wrapper)).toBe(false)
  })

  it('draws no box when the parent is a grid through its own override at one screen size', () => {
    const uidl = componentOf({
      referencedStyles: {
        phone: {
          type: 'style-map',
          content: {
            mapType: 'inlined',
            conditions: [{ conditionType: 'screen-size', maxWidth: 767 }],
            styles: { display: { type: 'static', content: 'grid' } },
          },
        },
      },
    })
    resolveAbilities(uidl, {})

    expect(drawsNoBox(wrapperOf(uidl))).toBe(true)
  })

  it('draws no box when a project class makes the parent a grid at one screen size', () => {
    const uidl = componentOf({
      referencedStyles: {
        cls: {
          type: 'style-map',
          content: { mapType: 'project-referenced', referenceId: 'links' },
        },
      },
    })
    resolveAbilities(uidl, {
      projectStyleSet: {
        fileName: 'style',
        path: '',
        styleSetDefinitions: {
          links: {
            type: 'reusable-project-style-map',
            content: { display: { type: 'static', content: 'block' } },
            conditions: [gridAt767],
          },
        },
      },
    })

    expect(drawsNoBox(wrapperOf(uidl))).toBe(true)
  })

  it('draws no box when a style set of the component makes the parent a row', () => {
    const uidl = componentOf(
      {
        referencedStyles: {
          variant: {
            type: 'style-map',
            content: {
              mapType: 'component-referenced',
              content: { type: 'dynamic', content: { referenceType: 'comp', id: 'row' } },
            },
          },
        },
      },
      {
        row: {
          type: 'reusable-component-style-map',
          content: { display: { type: 'static', content: 'flex' } },
        },
      }
    )
    resolveAbilities(uidl, {})

    expect(drawsNoBox(wrapperOf(uidl))).toBe(true)
  })
})
