import { transformSync } from '@babel/core'
import { load } from 'cheerio'
import postcss from 'postcss'
import {
  GeneratedFile,
  GeneratedFolder,
  ProjectType,
  ProjectUIDL,
} from '@teleporthq/teleport-types'
import { packProject } from '../../src/index'
import parityUIDL from './canvas-parity.uidl.json'
import ownStylesById from './canvas-parity.expected.json'

/**
 * What the editor's canvas shows must be what every export draws.
 *
 * `canvas-parity.uidl.json` is one small page holding every form of style the
 * canvas engine (drag, resize, spacing, pins) writes: `width: min(Npx, 100%)`,
 * `flex: 0 1 auto`, own values per screen size carried down from a class,
 * `align-self`, automatic margins, grid lines and spans, `grid-area`, `order`
 * per screen size, `aspect-ratio` with `object-fit`, `min-height`, pins,
 * spacing as a token and in `rem` / `em`, a container the engine made. It is
 * written by the editor's own export mapper from a page the engine's own code
 * edited (teleport-gui: `mappers/domain-to-uidl/__tests__/canvas-parity-fixture.spec.ts`,
 * run with `CANVAS_PARITY_OUT=<folder>` to make it again).
 *
 * `canvas-parity.expected.json` holds, per element `id`, the declarations the
 * canvas prints for the element itself: at the default screen size (`base`)
 * and per `max-width` (`screens`), in the order the document keeps them.
 *
 * The rule the canvas follows, and each export must: an element's own value
 * beats a class, unless the class's selector names more than two classes.
 */

type Declarations = Record<string, string>

interface OwnStyles {
  base: Declarations
  screens: Record<string, Declarations>
}

const EXPECTED = ownStylesById as unknown as Record<string, OwnStyles>
const SCREENS = [991, 767, 479]
/** The container the engine made: it has no `id`, so it is found as the parent of this element. */
const MADE_CONTAINER = 'fx-made'
const FIRST_IN_MADE_CONTAINER = 'fx-w1'
/** A heading with a link: its `id` moves to the `<a>` put around it, its own styles stay on it. */
const LINKED_HEADING = 'fx-link-h'

/** How an export gives an element's own rule the weight of two classes. */
type Weight = 'styled-jsx scope class' | 'class written twice' | 'scoped attribute'

interface Target {
  projectType: ProjectType
  /** The file with the page's markup. */
  markup: string
  /** The file with the page's own rules. */
  ownSheet: string
  /** The file with the project's classes. */
  classSheet: string
  /** The file with the rules of the component placed on the page. */
  componentSheet: string
  weight: Weight
  /** The file that decides which of the two sheets loads first, and what must come first in it. */
  loadOrder?: { file: string; classSheetFirst: [RegExp, RegExp] }
}

const TARGETS: Target[] = [
  {
    projectType: ProjectType.NEXT,
    markup: 'pages/home.js',
    ownSheet: 'pages/home.js',
    classSheet: 'pages/style.css',
    componentSheet: 'components/chip.js',
    weight: 'styled-jsx scope class',
  },
  {
    projectType: ProjectType.HTML,
    markup: 'home.html',
    ownSheet: 'home.css',
    classSheet: 'style.css',
    componentSheet: 'home.css',
    weight: 'class written twice',
    loadOrder: {
      file: 'home.html',
      classSheetFirst: [/href="\.\/style\.css"/, /href="\.\/home\.css"/],
    },
  },
  {
    projectType: ProjectType.REACT,
    markup: 'src/views/home.js',
    ownSheet: 'src/views/home.css',
    classSheet: 'src/style.css',
    componentSheet: 'src/components/chip.css',
    weight: 'class written twice',
    loadOrder: {
      file: 'src/index.js',
      classSheetFirst: [/import '\.\/style\.css'/, /from '\.\/views\/home'/],
    },
  },
  {
    projectType: ProjectType.VUE,
    markup: 'src/views/home.vue',
    ownSheet: 'src/views/home.vue',
    classSheet: 'src/style.css',
    componentSheet: 'src/components/chip.vue',
    weight: 'scoped attribute',
    loadOrder: {
      file: 'src/router.js',
      classSheetFirst: [/import '\.\/style\.css'/, /from '\.\/views\/home'/],
    },
  },
  {
    projectType: ProjectType.NUXT,
    markup: 'pages/home.vue',
    ownSheet: 'pages/home.vue',
    classSheet: 'style.css',
    componentSheet: 'components/chip.vue',
    weight: 'scoped attribute',
  },
  {
    projectType: ProjectType.ANGULAR,
    markup: 'src/app/pages/home/home.component.html',
    ownSheet: 'src/app/pages/home/home.component.css',
    classSheet: 'src/styles.css',
    componentSheet: 'src/app/components/chip/chip.component.css',
    weight: 'scoped attribute',
  },
]

const filesOf = (folder: GeneratedFolder, path = ''): Record<string, string> => {
  const own = Object.fromEntries(
    folder.files.map((file: GeneratedFile) => [
      `${path}${file.name}${file.fileType ? `.${file.fileType}` : ''}`,
      String(file.content ?? ''),
    ])
  )
  return folder.subFolders.reduce(
    (all, subFolder) => ({ ...all, ...filesOf(subFolder, `${path}${subFolder.name}/`) }),
    own
  )
}

const exported: Partial<Record<ProjectType, Record<string, string>>> = {}

const exportOf = async (projectType: ProjectType): Promise<Record<string, string>> => {
  if (!exported[projectType]) {
    const uidl = JSON.parse(JSON.stringify(parityUIDL)) as ProjectUIDL
    const { success, payload } = await packProject(uidl, { projectType })
    expect(success).toBe(true)
    exported[projectType] = filesOf(payload as GeneratedFolder)
  }
  return exported[projectType]
}

/** The CSS text of a file: the file itself, the `<style jsx>` of a page, or the `<style>` of a `.vue` file. */
const cssIn = (path: string, content: string): string => {
  if (path.endsWith('.css')) {
    return content
  }
  const block = path.endsWith('.vue')
    ? /<style[^>]*>([\s\S]*?)<\/style>/.exec(content)
    : /<style jsx>\s*\{`([\s\S]*?)`\}\s*<\/style>/.exec(content)
  if (!block) {
    throw new Error(`no style block in ${path}`)
  }
  return block[1]
}

interface Rule {
  selector: string
  /** `null` outside a media query. */
  maxWidth: number | null
  declarations: Array<[string, string]>
}

const maxWidthOf = (params: string): number => Number(/max-width:\s*(\d+)px/.exec(params)?.[1])

const rulesIn = (css: string): Rule[] => {
  const rules: Rule[] = []
  postcss.parse(css).walkRules((rule) => {
    const parent = rule.parent as postcss.AtRule | postcss.Root
    const declarations: Array<[string, string]> = []
    rule.walkDecls((declaration) => {
      declarations.push([declaration.prop, declaration.value])
    })
    rules.push({
      selector: rule.selector.replace(/\s+/g, ' ').trim(),
      maxWidth: parent.type === 'atrule' ? maxWidthOf((parent as postcss.AtRule).params) : null,
      declarations,
    })
  })
  return rules
}

const dashed = (key: string) =>
  key.startsWith('--') ? key : key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)

const classesOf = (attribute: string | undefined): string[] =>
  (attribute ?? '').split(/\s+/).filter(Boolean)

/**
 * The class each element's own rule is written under, by element `id`: the
 * one class on the element that is not a class of the project.
 */
const ownClassesOf = (markup: string, projectClasses: Set<string>): Record<string, string> => {
  const $ = load(markup, { xmlMode: true })
  const ownClass = (element: ReturnType<typeof $>): string | undefined =>
    classesOf(element.attr('class') ?? element.attr('className')).find(
      (name) => !projectClasses.has(name)
    )
  const found: Record<string, string> = {}
  for (const id of Object.keys(EXPECTED)) {
    const carrier =
      id === MADE_CONTAINER ? $(`[id="${FIRST_IN_MADE_CONTAINER}"]`).parent() : $(`[id="${id}"]`)
    const element = id === LINKED_HEADING ? carrier.children().first() : carrier
    const name = ownClass(element)
    if (name) {
      found[id] = name
    }
  }
  return found
}

const SELECTOR_OF_OWN: Record<Weight, (name: string) => string> = {
  'styled-jsx scope class': (name) => `.${name}`,
  'class written twice': (name) => `.${name}.${name}`,
  'scoped attribute': (name) => `.${name}`,
}

/** The longhands a declaration sets. Two declarations of one rule that share one depend on their order. */
const LONGHANDS: Record<string, string[]> = {
  flex: ['flex-grow', 'flex-shrink', 'flex-basis'],
  'flex-flow': ['flex-direction', 'flex-wrap'],
  gap: ['row-gap', 'column-gap'],
  'grid-area': ['grid-row-start', 'grid-column-start', 'grid-row-end', 'grid-column-end'],
  'grid-row': ['grid-row-start', 'grid-row-end'],
  'grid-column': ['grid-column-start', 'grid-column-end'],
  'grid-template': ['grid-template-rows', 'grid-template-columns', 'grid-template-areas'],
  padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
  'padding-inline': ['padding-left', 'padding-right'],
  'padding-block': ['padding-top', 'padding-bottom'],
  margin: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
  'margin-inline': ['margin-left', 'margin-right'],
  'margin-block': ['margin-top', 'margin-bottom'],
  inset: ['top', 'right', 'bottom', 'left'],
  'place-self': ['align-self', 'justify-self'],
  'place-items': ['align-items', 'justify-items'],
  'place-content': ['align-content', 'justify-content'],
  overflow: ['overflow-x', 'overflow-y'],
}

const longhandsOf = (property: string): string[] => LONGHANDS[property] ?? [property]

/** What each longhand ends up as when the declarations apply in this order (the last one wins). */
const winners = (declarations: Array<[string, string]>): Record<string, string> => {
  const result: Record<string, string> = {}
  for (const [property, value] of declarations) {
    for (const longhand of longhandsOf(property)) {
      result[longhand] = `${property}: ${value}`
    }
  }
  return result
}

interface Page {
  files: Record<string, string>
  ownRules: Rule[]
  classRules: Rule[]
  ownClasses: Record<string, string>
}

const pageOf = async (target: Target): Promise<Page> => {
  const files = await exportOf(target.projectType)
  const classRules = rulesIn(files[target.classSheet])
  const projectClasses = new Set(
    classRules
      .flatMap((rule) => rule.selector.match(/\.[\w-]+/g) ?? [])
      .map((name) => name.slice(1))
  )
  return {
    files,
    ownRules: rulesIn(cssIn(target.ownSheet, files[target.ownSheet])),
    classRules,
    ownClasses: ownClassesOf(files[target.markup], projectClasses),
  }
}

const ruleOf = (
  page: Page,
  target: Target,
  id: string,
  maxWidth: number | null
): Rule | undefined =>
  page.ownRules.find(
    (rule) =>
      rule.maxWidth === maxWidth &&
      rule.selector === SELECTOR_OF_OWN[target.weight](page.ownClasses[id])
  )

const expectedAt = (id: string, maxWidth: number | null): Array<[string, string]> =>
  Object.entries(
    (maxWidth === null ? EXPECTED[id].base : EXPECTED[id].screens[String(maxWidth)]) ?? {}
  ).map(([key, value]) => [dashed(key), value])

const everyPlace = Object.keys(EXPECTED).flatMap((id) =>
  [null, ...SCREENS].map((maxWidth) => ({ id, maxWidth }))
)

describe('the fixture itself', () => {
  it('holds every form the canvas engine writes', () => {
    const written = Object.values(EXPECTED)
      .flatMap((own) => [own.base, ...Object.values(own.screens)])
      .flatMap((map) => Object.entries(map).map(([key, value]) => `${dashed(key)}: ${value}`))

    for (const form of [
      /^width: min\(\d+px, 100%\)$/,
      /^width: min\(\d+px, calc\(100% - 24px - 24px\)\)$/,
      /^min-width: min\(\d+px, 100%\)$/,
      /^flex: 0 1 auto$/,
      /^flex: 2 1 0$/,
      /^flex: 0 0 auto$/,
      /^align-self: (center|flex-end|flex-start|auto)$/,
      /^justify-self: start$/,
      /^margin-left: auto$/,
      /^margin-right: auto$/,
      /^grid-column-start: \d$/,
      /^grid-column-end: span 2$/,
      /^grid-row-end: span 2$/,
      /^grid-area: summary$/,
      /^order: \d$/,
      /^aspect-ratio: 16 \/ 9$/,
      /^object-fit: cover$/,
      /^min-height: 180px$/,
      /^position: absolute$/,
      /^position: relative$/,
      /^(top|right|bottom|left): \d+px$/,
      /^z-index: 2$/,
      /^padding-top: var\(--[\w-]+\)$/,
      /^row-gap: var\(--[\w-]+\)$/,
      /^padding-left: 1\.5rem$/,
      /^padding-top: 0\.75em$/,
      /^font-size: clamp\(1rem, 0\.75rem \+ 1em, 1\.5rem\)$/,
      /^width: 62\.5%$/,
    ]) {
      expect(written.filter((declaration) => form.test(declaration))).not.toHaveLength(0)
    }
  })

  it('has own values at the default screen size and at 991, 767 and 479', () => {
    const screens = new Set(Object.values(EXPECTED).flatMap((own) => Object.keys(own.screens)))
    expect([...screens].sort()).toEqual(['479', '767', '991'])
  })

  it('has a class with a rule at 767 and an own value carried down to 767', () => {
    const { styleSetDefinitions } = (parityUIDL as unknown as ProjectUIDL).root
    const card = styleSetDefinitions['fx-card']
    expect(card.content.width).toEqual({ type: 'static', content: '300px' })
    expect(card.conditions).toEqual([
      {
        type: 'screen-size',
        meta: { maxWidth: 767 },
        content: { width: { type: 'static', content: '100%' } },
      },
    ])
    // the element's own width at the default size would hide the class's width at 767
    expect(EXPECTED['fx-card-a'].base.width).toBe('min(281px, 100%)')
    expect(EXPECTED['fx-card-a'].screens['767'].width).toBe('100%')
  })

  it('never names the engine’s marker for a container it made', () => {
    expect(JSON.stringify(parityUIDL)).not.toMatch(/madeByEditor|madeWithClasses|madeAroundId/)
  })
})

const BY_NAME = TARGETS.map((target): [ProjectType, Target] => [target.projectType, target])

describe.each(BY_NAME)('the %s export of the canvas parity page', (_name, target) => {
  let page: Page

  beforeAll(async () => {
    page = await pageOf(target)
  })

  it('writes an own rule for every element that has own styles', () => {
    const styled = Object.keys(EXPECTED).filter(
      (id) => Object.keys(EXPECTED[id].base).length + Object.keys(EXPECTED[id].screens).length > 0
    )
    expect(styled.filter((id) => !page.ownClasses[id])).toEqual([])
    expect(styled).toHaveLength(29)
  })

  it('prints every declaration, with its value as written, at its screen size and nowhere else', () => {
    const wrong: string[] = []
    for (const { id, maxWidth } of everyPlace) {
      const expected = expectedAt(id, maxWidth)
        .map(([property, value]) => `${property}: ${value}`)
        .sort()
      const printed = (ruleOf(page, target, id, maxWidth)?.declarations ?? [])
        .map(([property, value]) => `${property}: ${value}`)
        .sort()
      if (JSON.stringify(expected) !== JSON.stringify(printed)) {
        wrong.push(`${id} at ${maxWidth ?? 'base'}: expected ${expected} but printed ${printed}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('keeps min(), clamp(), calc() and var() as written', () => {
    const css = cssIn(target.ownSheet, page.files[target.ownSheet])
    for (const value of [
      'min(320px, 100%)',
      'min(300px, calc(100% - 24px - 24px))',
      'clamp(1rem, 0.75rem + 1em, 1.5rem)',
      EXPECTED['fx-spacing'].base.paddingTop,
    ]) {
      expect(css).toContain(value)
    }
    expect(EXPECTED['fx-spacing'].base.paddingTop).toMatch(/^var\(--[\w-]+\)$/)
  })

  it('writes the media queries after every other rule, widest first', () => {
    const root = postcss.parse(cssIn(target.ownSheet, page.files[target.ownSheet]))
    const order = (root.nodes ?? []).map((node) =>
      node.type === 'atrule' ? maxWidthOf((node as postcss.AtRule).params) : 'rule'
    )
    const firstQuery = order.findIndex((entry) => entry !== 'rule')
    expect(order.slice(firstQuery)).toEqual([991, 767, 479])
    expect(order.slice(0, firstQuery).every((entry) => entry === 'rule')).toBe(true)

    const classQueries = (postcss.parse(page.files[target.classSheet]).nodes ?? [])
      .filter((node) => node.type === 'atrule' && (node as postcss.AtRule).name === 'media')
      .map((node) => maxWidthOf((node as postcss.AtRule).params))
    expect(classQueries).toEqual([...classQueries].sort((one, other) => other - one))
    expect(classQueries).toEqual(expect.arrayContaining([991, 767, 479]))
  })

  it('never puts a longhand beside its shorthand in one rule', () => {
    const clashes: string[] = []
    for (const rule of page.ownRules) {
      const setBy: Record<string, string> = {}
      for (const [property] of rule.declarations) {
        for (const longhand of longhandsOf(property)) {
          if (setBy[longhand]) {
            clashes.push(`${rule.selector}: ${setBy[longhand]} and ${property}`)
          }
          setBy[longhand] = property
        }
      }
    }
    expect(clashes).toEqual([])
  })

  it('gives the same result in the order the generator sorts into as in the document’s order', () => {
    let reordered = 0
    for (const { id, maxWidth } of everyPlace) {
      const inDocumentOrder = expectedAt(id, maxWidth)
      const printed = ruleOf(page, target, id, maxWidth)?.declarations ?? []
      expect(winners(printed)).toEqual(winners(inDocumentOrder))
      if (JSON.stringify(printed) !== JSON.stringify(inDocumentOrder)) {
        reordered += 1
      }
    }
    // the generator does sort by the length of the name: the check above is not empty
    expect(reordered).toBeGreaterThan(5)
  })

  it(`weighs an own rule as two classes (${target.weight}), so it beats a class and loses to three`, () => {
    const own = page.ownClasses['fx-three']
    const written = SELECTOR_OF_OWN[target.weight](own)
    expect(page.ownRules.some((rule) => rule.selector === written)).toBe(true)

    if (target.weight === 'class written twice') {
      expect(written.match(/\./g)).toHaveLength(2)
    }
    if (target.weight === 'styled-jsx scope class') {
      // styled-jsx adds its scope class when Next compiles the page
      const compiled = transformSync(page.files[target.ownSheet], {
        babelrc: false,
        configFile: false,
        plugins: [require.resolve('styled-jsx/babel')],
        parserOpts: { plugins: ['jsx'] },
      })?.code
      expect(compiled).toMatch(new RegExp(`\\.${own}\\.jsx-\\d+\\{width:min\\(300px,100%\\);\\}`))
    }
    if (target.projectType === ProjectType.VUE || target.projectType === ProjectType.NUXT) {
      // vue-loader adds `[data-v-…]` to the last part of every selector of a scoped block
      expect(page.files[target.ownSheet]).toContain('<style scoped>')
    }
    if (target.projectType === ProjectType.ANGULAR) {
      // Angular adds `[_ngcontent-…]` unless the component turns encapsulation off
      const component = page.files['src/app/pages/home/home.component.ts']
      expect(component).toContain(`styleUrls: ['home.component.css']`)
      expect(component).not.toContain('encapsulation')
    }

    // the classes it meets: one class, two classes, three classes, none of them scoped
    const classCount = (selector: string) => (selector.match(/\./g) ?? []).length
    const selectors = page.classRules.map((rule) => rule.selector)
    expect(selectors).toContain('.fx-card')
    expect(selectors).toContain('.fx-heavy .fx-two')
    expect(selectors).toContain('.fx-heavy .fx-heavy-mid .fx-heavy-leaf')
    expect(classCount('.fx-card')).toBeLessThan(2)
    expect(classCount('.fx-heavy .fx-two')).toBe(2)
    expect(classCount('.fx-heavy .fx-heavy-mid .fx-heavy-leaf')).toBeGreaterThan(2)
  })

  it('loads the project’s classes before the page’s own rules, so a tie goes to the element', () => {
    if (!target.loadOrder) {
      // Next: `_app.js` imports the class sheet as global CSS and styled-jsx
      // adds its tags after it. Nuxt: the class sheet is a global `css` entry.
      // Angular: the class sheet is the build's global bundle and a component's
      // styles are added when it is first drawn. None of the three orders is
      // decided by a generated file a test can read.
      return
    }
    const file = page.files[target.loadOrder.file]
    const [classSheet, ownSheet] = target.loadOrder.classSheetFirst.map((pattern) =>
      file.search(pattern)
    )
    expect(classSheet).toBeGreaterThan(-1)
    expect(ownSheet).toBeGreaterThan(classSheet)
  })

  it('draws the linked heading as the grid item: the link around it has no box', () => {
    const link = page.ownClasses[LINKED_HEADING]
    const $ = load(page.files[target.markup], { xmlMode: true })
    const wrapper = $(`[id="${LINKED_HEADING}"]`)
    const wrapperClass = classesOf(wrapper.attr('class') ?? wrapper.attr('className'))[0]
    expect(wrapper.attr('data-thq-link-wrapper')).toBe('true')
    expect(
      page.ownRules.find(
        (rule) =>
          rule.maxWidth === null && rule.selector === SELECTOR_OF_OWN[target.weight](wrapperClass)
      )?.declarations
    ).toEqual([['display', 'contents']])
    expect(link).not.toBe(wrapperClass)
  })

  it('weighs the styles of a component instance like the component’s own, and writes them after', () => {
    const rules = rulesIn(cssIn(target.componentSheet, page.files[target.componentSheet])).filter(
      (rule) => rule.maxWidth === null
    )
    const own = rules.findIndex(
      (rule) => rule.selector === SELECTOR_OF_OWN[target.weight]('chip-container')
    )
    const instance = rules.findIndex(
      (rule) => rule.selector === SELECTOR_OF_OWN[target.weight]('chiproot-class-name')
    )

    expect(rules[own]?.declarations).toEqual(expect.arrayContaining([['display', 'flex']]))
    expect([...rules[instance].declarations].sort()).toEqual([
      ['flex', '2 1 0'],
      ['min-height', '90px'],
    ])
    // equal weight, so the later one wins: the canvas prints the instance's values last too
    expect(instance).toBeGreaterThan(own)
    if (target.projectType === ProjectType.ANGULAR) {
      // the host element `<app-chip>` must not be the row's item
      expect(page.files[target.componentSheet]).toMatch(/:host \{\s*display: contents;\s*\}/)
    }
  })

  it('carries nothing of the editor’s bookkeeping', () => {
    const everything = Object.values(page.files).join('\n')
    expect(everything).not.toMatch(/madeByEditor|madeWithClasses|madeAroundId/)
    expect(everything).not.toContain('data-node-id')
  })
})
