import {
  UIDLElementNode,
  UIDLReferencedStyles,
  UIDLStyleSetDefinition,
} from '@teleporthq/teleport-types'
import { isFlexOrGridContainer } from '../../src/utils/layout-topology'

/**
 * Whether a parent lays its children out as flex or grid items, at any screen
 * size. A wrapper put between such a parent and a styled child (the `<a>` of a
 * linked heading) must draw no box, or the wrapper is the item and the child's
 * own placement stops applying. The editor draws no wrapper at all.
 */
const parent = (
  style: Record<string, string> = {},
  referencedStyles: UIDLReferencedStyles = {}
): UIDLElementNode => ({
  type: 'element',
  content: {
    elementType: 'container',
    style: Object.fromEntries(
      Object.entries(style).map(([key, content]) => [key, { type: 'static' as const, content }])
    ),
    referencedStyles,
  },
})

const display = (value: string) => ({ display: { type: 'static' as const, content: value } })

const ownAt = (maxWidth: number, value: string): UIDLReferencedStyles => ({
  narrow: {
    type: 'style-map',
    content: {
      mapType: 'inlined',
      conditions: [{ conditionType: 'screen-size', maxWidth }],
      styles: display(value),
    },
  },
})

const classNamed = (referenceId: string): UIDLReferencedStyles => ({
  cls: { type: 'style-map', content: { mapType: 'project-referenced', referenceId } },
})

const styleSet = (base: string | null, at767: string | null = null): UIDLStyleSetDefinition => ({
  type: 'reusable-project-style-map',
  content: base ? display(base) : {},
  conditions: at767
    ? [{ type: 'screen-size', meta: { maxWidth: 767 }, content: display(at767) }]
    : [],
})

describe('isFlexOrGridContainer', () => {
  it.each(['flex', 'inline-flex', 'grid', 'inline-grid'])(
    'reads %s from the element’s own base style',
    (value) => {
      expect(isFlexOrGridContainer(parent({ display: value }))).toBe(true)
    }
  )

  it('is false for a block, for no display and for no node', () => {
    expect(isFlexOrGridContainer(parent({ display: 'block' }))).toBe(false)
    expect(isFlexOrGridContainer(parent())).toBe(false)
    expect(isFlexOrGridContainer(undefined)).toBe(false)
  })

  it('reads a grid the element has at one screen size only', () => {
    expect(isFlexOrGridContainer(parent({ display: 'block' }, ownAt(767, 'grid')))).toBe(true)
    expect(isFlexOrGridContainer(parent({}, ownAt(767, 'block')))).toBe(false)
  })

  it('reads a project class that is flex in its base rule', () => {
    const classes = { row: styleSet('flex') }
    expect(isFlexOrGridContainer(parent({}, classNamed('row')), classes)).toBe(true)
  })

  it('reads a project class that turns into a grid at a screen size', () => {
    const classes = { links: styleSet('block', 'grid'), plain: styleSet('block', 'block') }
    expect(isFlexOrGridContainer(parent({}, classNamed('links')), classes)).toBe(true)
    expect(isFlexOrGridContainer(parent({}, classNamed('plain')), classes)).toBe(false)
  })

  it('is false for a class that is not in the project', () => {
    expect(isFlexOrGridContainer(parent({}, classNamed('gone')), {})).toBe(false)
    expect(isFlexOrGridContainer(parent({}, classNamed('gone')))).toBe(false)
  })

  describe('a style set of the component the node is in', () => {
    const componentStyleSets = {
      grid: { ...styleSet(null, 'grid'), type: 'reusable-component-style-map' as const },
      quiet: { ...styleSet('block'), type: 'reusable-component-style-map' as const },
    }
    const variant = (
      content: UIDLReferencedStyles[string]['content'] & { mapType: 'component-referenced' }
    ) => parent({}, { variant: { type: 'style-map', content } })

    it('reads the one the node names', () => {
      const named = (id: string) =>
        variant({
          mapType: 'component-referenced',
          content: { type: 'dynamic', content: { referenceType: 'comp', id } },
        })
      expect(isFlexOrGridContainer(named('grid'), {}, componentStyleSets)).toBe(true)
      expect(isFlexOrGridContainer(named('quiet'), {}, componentStyleSets)).toBe(false)
    })

    it('counts every style set when a prop picks the variant', () => {
      const picked = variant({
        mapType: 'component-referenced',
        content: { type: 'dynamic', content: { referenceType: 'prop', id: 'look' } },
      })
      expect(isFlexOrGridContainer(picked, {}, componentStyleSets)).toBe(true)
      expect(isFlexOrGridContainer(picked, {}, { quiet: componentStyleSets.quiet })).toBe(false)
    })

    it('ignores a plain class name and a node whose component has no style sets', () => {
      const literal = variant({
        mapType: 'component-referenced',
        content: { type: 'static', content: 'grid' },
      })
      expect(isFlexOrGridContainer(literal, {}, componentStyleSets)).toBe(false)
      const named = variant({
        mapType: 'component-referenced',
        content: { type: 'dynamic', content: { referenceType: 'comp', id: 'grid' } },
      })
      expect(isFlexOrGridContainer(named, {})).toBe(false)
    })
  })
})
