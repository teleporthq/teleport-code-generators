import { GeneratedFolder, ProjectUIDL } from '@teleporthq/teleport-types'
import uidlSample from '../../../examples/test-samples/project-sample.json'
import { createNextProjectGenerator } from '../src'
import NextTemplate from '../src/project-template'

/**
 * The whole generator on a site in two languages: every page asks for the list
 * of its translation keys, the project writes exactly that list, and nothing a
 * page renders is missing from it — a key missing from the list shows on the
 * live page in place of its text.
 */

const template = JSON.parse(JSON.stringify(NextTemplate)) as GeneratedFolder

const translated = (id: string) => ({ type: 'dynamic', content: { referenceType: 'locale', id } })

const TRANSLATION_IDS = [
  'home_title_a1',
  'about_title_b2',
  'about_seo_title_c3',
  'modal_window_label_d4',
  'modal_hint_e5',
  'never_used_z9',
]

/** Long enough for the formatter to move it onto a line of its own inside its lookup. */
const LONG_ID = 'a_sentence_whose_key_is_long_enough_for_the_formatter_to_wrap_its_lookup_f6'

const buildUidl = (): ProjectUIDL => {
  const uidl = JSON.parse(JSON.stringify(uidlSample))
  const [home, about, hereWeAre] = uidl.root.node.content.children

  hereWeAre.content.node.content.children.push(translated(LONG_ID))

  home.content.node.content.children.push(translated('home_title_a1'), {
    type: 'element',
    content: { elementType: 'component', semanticType: 'Modal', dependency: { type: 'local' } },
  })
  about.content.node.content.children.push(translated('about_title_b2'))
  uidl.root.stateDefinitions.route.values[1].seo = { title: translated('about_seo_title_c3') }

  // Home → Modal → ModalWindow: the page reads what a component of its component does.
  uidl.components.Modal.node.content.attrs = {
    ...uidl.components.Modal.node.content.attrs,
    title: translated('modal_hint_e5'),
  }
  uidl.components.ModalWindow.node.content.children.push(translated('modal_window_label_d4'))

  const copies = (language: string) =>
    [...TRANSLATION_IDS, LONG_ID].reduce(
      (all, id) => ({ ...all, [id]: { type: 'static', content: `${id} in ${language}` } }),
      {}
    )
  uidl.internationalization = {
    main: { name: 'English', locale: 'en' },
    languages: { en: 'English', es: 'Spanish' },
    translations: { en: copies('English'), es: copies('Spanish') },
  }
  return uidl as ProjectUIDL
}

const folderAt = (root: GeneratedFolder, path: string[]): GeneratedFolder | undefined =>
  path.reduce<GeneratedFolder | undefined>(
    (folder, name) => folder?.subFolders.find((sub) => sub.name === name),
    root
  )

const pageSource = (root: GeneratedFolder, name: string): string =>
  folderAt(root, ['pages'])?.files.find((file) => file.name === name && file.fileType === 'js')
    ?.content as string

const keysListed = (root: GeneratedFolder, name: string): string[] =>
  JSON.parse(
    folderAt(root, ['page-translation-keys'])?.files.find((file) => file.name === name)
      ?.content as string
  )

describe('Next generator on a site with internationalization', () => {
  let output: GeneratedFolder

  beforeAll(async () => {
    output = await createNextProjectGenerator().generateProject(buildUidl(), template)
  })

  it('has every page load the list of its own keys', () => {
    ;['index', 'about', 'here-we-are'].forEach((page) => {
      expect(pageSource(output, page)).toContain(`import('/page-translation-keys/${page}.json')`)
      expect(keysListed(output, page)).toBeInstanceOf(Array)
    })
  })

  it('lists what the page renders: its text, its head, its components and theirs', () => {
    expect(keysListed(output, 'index')).toEqual([
      'home_title_a1',
      'modal_hint_e5',
      'modal_window_label_d4',
    ])
    expect(keysListed(output, 'about')).toEqual(['about_seo_title_c3', 'about_title_b2'])
  })

  it('lists only what the page renders when the formatter wrapped a lookup', () => {
    expect(pageSource(output, 'here-we-are')).toMatch(
      new RegExp(`translate\\.raw\\(\\s*\\n\\s*'${LONG_ID}'`)
    )
    expect(keysListed(output, 'here-we-are')).toEqual([LONG_ID])
  })

  it('leaves no lookup of a page or its components off the list', () => {
    const lookups = (source: string): string[] =>
      (source.match(/translate\.raw\(\s*'[^']+'/g) || []).map((lookup) =>
        lookup.slice(lookup.indexOf("'") + 1, -1)
      )
    const components = folderAt(output, ['components'])?.files || []
    const read = (name: string) =>
      lookups(components.find((file) => file.name === name)?.content as string)

    expect(lookups(pageSource(output, 'index'))).toEqual(['home_title_a1'])
    expect(read('modal')).toEqual(['modal_hint_e5'])
    expect(read('modal-window')).toEqual(['modal_window_label_d4'])
    expect(lookups(pageSource(output, 'about')).sort()).toEqual([
      'about_seo_title_c3',
      'about_title_b2',
    ])
  })
})
