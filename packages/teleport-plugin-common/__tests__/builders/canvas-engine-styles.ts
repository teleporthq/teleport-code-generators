import {
  createCSSClass,
  generateMediaStyle,
  generateStylesFromStyleSetDefinitions,
} from '../../src/builders/style-builders'
import { getContentOfStyleObject } from '../../src/utils/style-utils'
import { UIDLStyleSetDefinition } from '@teleporthq/teleport-types'

/**
 * The styles the editor's canvas engine writes on an element when it is
 * dragged, resized, spaced or pinned, through the one place every export builds
 * its CSS text. Each value is a string with its unit; a count (`order`,
 * `z-index`, a grid line) may be a number.
 */
const sized = {
  width: 'min(320px, 100%)',
  flex: '0 1 auto',
  alignSelf: 'center',
  marginLeft: 'auto',
  marginRight: 'auto',
  minHeight: '180px',
}

const placed = {
  gridColumnStart: 2,
  gridColumnEnd: 'span 2',
  gridRowStart: '1',
  order: 3,
}

const pictured = { aspectRatio: '16 / 9', objectFit: 'cover', width: 'min(400px, 100%)' }

const pinned = {
  position: 'absolute',
  top: '12px',
  right: '12px',
  zIndex: 2,
  width: 'min(300px, calc(100% - 24px - 24px))',
}

const spaced = {
  paddingTop: 'var(--spacing-md)',
  paddingBottom: 'var(--spacing-md)',
  paddingLeft: '1.5rem',
  paddingRight: '0.75em',
  rowGap: 'var(--spacing-sm)',
  fontSize: 'clamp(1rem, 0.75rem + 1em, 1.5rem)',
}

describe('the styles the canvas engine writes, as CSS text', () => {
  it('keeps min(), an automatic margin and a flex shorthand as written', () => {
    expect(createCSSClass('card', sized)).toEqual(`.card {
  flex: 0 1 auto;
  width: min(320px, 100%);
  align-self: center;
  min-height: 180px;
  margin-left: auto;
  margin-right: auto;
}`)
  })

  it('gives a grid line, a span and an order no unit, as a number or as a string', () => {
    expect(createCSSClass('cell', placed)).toEqual(`.cell {
  order: 3;
  grid-row-start: 1;
  grid-column-end: span 2;
  grid-column-start: 2;
}`)
    expect(createCSSClass('area', { gridArea: 'summary' })).toEqual(`.area {
  grid-area: summary;
}`)
  })

  it('keeps a ratio with its slash, and the crop', () => {
    expect(createCSSClass('picture', pictured)).toEqual(`.picture {
  width: min(400px, 100%);
  object-fit: cover;
  aspect-ratio: 16 / 9;
}`)
  })

  it('writes a pin: its offsets from a corner, its layer, the room left beside it', () => {
    expect(createCSSClass('badge', pinned)).toEqual(`.badge {
  top: 12px;
  right: 12px;
  width: min(300px, calc(100% - 24px - 24px));
  z-index: 2;
  position: absolute;
}`)
  })

  it('keeps a spacing token, a rem, an em and a clamp() as written', () => {
    expect(createCSSClass('box', spaced)).toEqual(`.box {
  row-gap: var(--spacing-sm);
  font-size: clamp(1rem, 0.75rem + 1em, 1.5rem);
  padding-top: var(--spacing-md);
  padding-left: 1.5rem;
  padding-right: 0.75em;
  padding-bottom: var(--spacing-md);
}`)
  })

  it('lets every one of those values through the check that drops a broken value', () => {
    const all = { ...sized, ...placed, ...pictured, ...pinned, ...spaced, gridArea: 'summary' }
    const asUIDL = Object.fromEntries(
      Object.entries(all).map(([key, content]) => [key, { type: 'static' as const, content }])
    )
    expect(getContentOfStyleObject(asUIDL)).toEqual(all)
  })

  it('writes the screen sizes widest first, whatever order they were collected in', () => {
    const css = generateMediaStyle({
      479: [{ card: { order: 1, width: '100%' } }],
      991: [{ card: { gridColumnStart: 'auto', gridColumnEnd: 'auto' } }],
      767: [{ card: { width: '100%', flexGrow: '0', flexBasis: 'auto', alignSelf: 'auto' } }],
    }).join('\n')

    expect(css).toEqual(`@media(max-width: 991px) {
  .card {
    grid-column-end: auto;
    grid-column-start: auto;
  }
}
@media(max-width: 767px) {
  .card {
    width: 100%;
    flex-grow: 0;
    align-self: auto;
    flex-basis: auto;
  }
}
@media(max-width: 479px) {
  .card {
    order: 1;
    width: 100%;
  }
}`)
  })

  it('sorts declarations by the length of their name: a longhand after its shorthand, always', () => {
    // Why the engine never leaves the two in one rule: here the document says
    // "all four sides 8px, then the left one 24px" and, the other way round,
    // "left 24px, then all four 8px". Both print the same text.
    const leftLast = createCSSClass('box', { padding: '8px', paddingLeft: '24px' })
    const leftFirst = createCSSClass('box', { paddingLeft: '24px', padding: '8px' })
    expect(leftLast).toEqual(leftFirst)
    expect(leftLast.indexOf('padding:')).toBeLessThan(leftLast.indexOf('padding-left:'))
  })
})

describe('the style sets of a component, written under their class twice', () => {
  const styleSets: Record<string, UIDLStyleSetDefinition> = {
    wide: {
      type: 'reusable-component-style-map',
      content: { width: { type: 'static', content: 'min(640px, 100%)' } },
      conditions: [
        {
          type: 'screen-size',
          meta: { maxWidth: 767 },
          content: { width: { type: 'static', content: '100%' } },
        },
        {
          type: 'element-state',
          meta: { state: 'hover' },
          content: { opacity: { type: 'static', content: '0.8' } },
        },
      ],
    },
    label: {
      type: 'reusable-component-style-map',
      className: 'wide',
      subselectors: ' > span',
      content: { order: { type: 'static', content: '2' } },
    },
  }

  const cssOf = (doubleClass: boolean) => {
    const rules: string[] = []
    const media: Parameters<typeof generateMediaStyle>[0] = {}
    generateStylesFromStyleSetDefinitions(styleSets, rules, media, (name) => `card-${name}`, {
      doubleClass,
    })
    return [...rules, ...generateMediaStyle(media)].join('\n')
  }

  it('doubles the class in the base rule, in a state, in a screen size and before a subselector', () => {
    const css = cssOf(true)
    expect(css).toMatch(/\.card-wide\.card-wide \{\s*width: min\(640px, 100%\);/)
    expect(css).toMatch(/\.card-wide\.card-wide:hover \{\s*opacity: 0\.8;/)
    expect(css).toMatch(/\.card-wide\.card-wide > span \{\s*order: 2;/)
    expect(css).toMatch(/@media\(max-width: 767px\) \{\s*\.card-wide\.card-wide \{\s*width: 100%;/)
    expect(css).not.toContain('\\.')
  })

  it('leaves them under one class when not asked', () => {
    const css = cssOf(false)
    expect(css).toMatch(/\.card-wide \{\s*width: min\(640px, 100%\);/)
    expect(css).toMatch(/\.card-wide:hover \{/)
    expect(css).toMatch(/\.card-wide > span \{/)
    expect(css).not.toContain('.card-wide.card-wide')
  })
})
