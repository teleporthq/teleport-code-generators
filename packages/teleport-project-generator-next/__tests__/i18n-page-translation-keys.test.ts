import { FileType, GeneratedFolder, ProjectPluginStructure } from '@teleporthq/teleport-types'
import {
  NextPageTranslationKeysProjectPlugin,
  PAGE_TRANSLATION_KEYS_DIR,
} from '../src/internationalization/page-translation-keys'

/**
 * A language is one file for the whole site. Handed to the browser whole, it
 * went into every page's HTML and into the data each link prefetches: a site
 * with 23,000 translations shipped all of them on a page that reads 500. Each
 * page now gets the list of the keys it reads; these tests pin what "reads"
 * covers, because a key left off a list shows on the page in place of its text.
 */

const KEYS_REQUEST = (page: string) =>
  `const keys = (await import('/${PAGE_TRANSLATION_KEYS_DIR}/${page}.json')).default`

const TRANSLATION_IDS = [
  'hero_title_a1',
  'hero_cta_a2',
  'nav_home_b1',
  'nav_about_b2',
  'about_story_c1',
  'cookie_notice_d1',
  'footer_legal_e1',
  'never_used_z9',
]

const structureOf = (
  sources: Record<string, string>,
  translationIds: string[] | null = TRANSLATION_IDS
): ProjectPluginStructure => {
  const files = new Map()
  Object.keys(sources).forEach((path) => {
    const folder = path.split('/')
    const file = folder.pop() as string
    const dot = file.lastIndexOf('.')
    files.set(path, {
      path: folder,
      files: [{ name: file.slice(0, dot), fileType: file.slice(dot + 1), content: sources[path] }],
    })
  })
  const translations = (translationIds || []).reduce(
    (all, id) => ({ ...all, [id]: { type: 'static', content: id } }),
    {}
  )
  const emptyFolder: GeneratedFolder = { name: 'root', files: [], subFolders: [] }
  return {
    uidl: {
      name: 'site',
      ...(translationIds && {
        internationalization: {
          main: { name: 'English', locale: 'en' },
          languages: { en: 'English', es: 'Spanish' },
          translations: { en: translations, es: translations },
        },
      }),
    },
    template: emptyFolder,
    rootFolder: emptyFolder,
    files,
    dependencies: {},
    devDependencies: {},
    strategy: {
      framework: { config: { fileName: '_app', fileType: FileType.JS, path: ['pages'] } },
      entry: { fileName: '_document', path: ['pages'] },
    },
  } as unknown as ProjectPluginStructure
}

const keysOf = async (
  sources: Record<string, string>,
  page: string,
  translationIds?: string[] | null
): Promise<string[] | undefined> => {
  const structure = await new NextPageTranslationKeysProjectPlugin().runAfter(
    structureOf(sources, translationIds)
  )
  const record = structure.files.get(`${PAGE_TRANSLATION_KEYS_DIR}/${page}`)
  return record && JSON.parse(record.files[0].content as string)
}

const SITE = {
  'pages/_app.js': `import CookieNotice from '../components/cookie-notice'
export default function MyApp({ Component, pageProps }) {
  return <><Component {...pageProps} /><CookieNotice /></>
}`,
  'pages/index.js': `import Navbar from '../components/navbar'
const Home = () => {
  const translate = useTranslations()
  return <main><Navbar /><h1>{translate.raw('hero_title_a1')}</h1><a title={translate.raw("hero_cta_a2")} /></main>
}
export async function getStaticProps(context) {
  ${KEYS_REQUEST('index')}
}`,
  'pages/about.js': `import Navbar from '../components/navbar'
const About = () => <main><Navbar /><p>{translate.raw('about_story_c1')}</p></main>
export async function getStaticProps(context) {
  ${KEYS_REQUEST('about')}
}`,
  'components/navbar.js': `import Footer from './footer'
const Navbar = () => <nav>{translate.raw('nav_home_b1')}{translate.raw('nav_about_b2')}<Footer /></nav>`,
  'components/footer.js': `const Footer = () => <footer>{translate.raw('footer_legal_e1')}</footer>`,
  'components/cookie-notice.js': `const CookieNotice = () => <p>{translate.raw('cookie_notice_d1')}</p>`,
}

describe('the translation keys a page reads', () => {
  it('are its own, those of every file it imports, and those of _app around it', async () => {
    expect(await keysOf(SITE, 'index')).toEqual([
      'cookie_notice_d1',
      'footer_legal_e1',
      'hero_cta_a2',
      'hero_title_a1',
      'nav_about_b2',
      'nav_home_b1',
    ])
    expect(await keysOf(SITE, 'about')).toEqual([
      'about_story_c1',
      'cookie_notice_d1',
      'footer_legal_e1',
      'nav_about_b2',
      'nav_home_b1',
    ])
  })

  it('follow a file however the page names it', async () => {
    const page = (line: string) => ({
      'pages/shop/cart.js': `${line}\n${KEYS_REQUEST('shop/cart')}`,
      'global-context.js': `const label = translate.raw('nav_home_b1')`,
      'utils/workflows/custom-nodes.js': `module.exports = { word: () => window.__TQ_I18N__.messages['hero_cta_a2'] }`,
      'components/widgets/index.js': `export const Widget = () => translate.raw('about_story_c1')`,
    })

    expect(
      await keysOf(page(`import { useGlobalContext } from '@/global-context'`), 'shop/cart')
    ).toEqual(['nav_home_b1'])
    expect(
      await keysOf(
        page(`try { nodes = require('../../utils/workflows/custom-nodes') } catch (error) {}`),
        'shop/cart'
      )
    ).toEqual(['hero_cta_a2'])
    expect(
      await keysOf(
        page(`const Widget = dynamic(() => import("../../components/widgets"))`),
        'shop/cart'
      )
    ).toEqual(['about_story_c1'])
    expect(
      await keysOf(page(`import nodes from '../../utils/workflows/custom-nodes.js'`), 'shop/cart')
    ).toEqual(['hero_cta_a2'])
  })

  it('include a key whatever quotes and escapes its file prints it with', async () => {
    const ids = [`Don't miss_k1`, `Say "hi"_k2`, `It's "new"_k3`, 'Café_k4', 'Line\nbreak_k5']
    const page = `const Home = () => [
  translate.raw("Don't miss_k1"),
  translate.raw('Say "hi"_k2'),
  translate.raw('It\\'s "new"_k3'),
  translate.raw('Caf\\u00e9_k4'),
  translate.raw('Line\\nbreak_k5'),
]
${KEYS_REQUEST('index')}`

    expect(await keysOf({ 'pages/index.js': page }, 'index', ids)).toEqual([...ids].sort())
  })

  it('include a key a script reads inside the string that carries the script', async () => {
    const script = `return __tqWord("hero_cta_a2", "Buy") + __tqWord('nav_home_b1', 'Home')`
    const carried = JSON.stringify(script)
    const carriedTwice = JSON.stringify(
      JSON.stringify({ code: `__tqWord("footer_legal_e1", "Legal")` })
    )
    const page = `const run = new Function(${carried})
const config = JSON.parse(${carriedTwice})
${KEYS_REQUEST('index')}`

    expect(await keysOf({ 'pages/index.js': page }, 'index')).toEqual([
      'footer_legal_e1',
      'hero_cta_a2',
      'nav_home_b1',
    ])
  })

  it('are spelled as the language files spell them', async () => {
    const page = `const Terms = () => translate.raw('2_ Definitions_UUSf6E')
${KEYS_REQUEST('terms')}`

    expect(await keysOf({ 'pages/terms.js': page }, 'terms', ['2. Definitions_UUSf6E'])).toEqual([
      '2_ Definitions_UUSf6E',
    ])
  })

  it('are every key of the site when a lookup does not name its key', async () => {
    const sources = {
      ...SITE,
      'components/footer.js': `const Footer = (props) => <footer>{translate.raw(props.labelKey)}</footer>`,
    }

    expect(await keysOf(sources, 'index')).toEqual([...TRANSLATION_IDS].sort())
  })

  it('are still only its own when the formatter moved a long key onto a line of its own', async () => {
    const sources = {
      ...SITE,
      'components/footer.js': `const Footer = () => (
  <footer>
    {translate.raw(
      'footer_legal_e1'
    )}
  </footer>
)`,
    }

    expect(await keysOf(sources, 'index')).toEqual([
      'cookie_notice_d1',
      'footer_legal_e1',
      'hero_cta_a2',
      'hero_title_a1',
      'nav_about_b2',
      'nav_home_b1',
    ])
  })

  it('are every key of the site when a lookup on a line of its own does not name its key', async () => {
    const sources = {
      ...SITE,
      'components/footer.js': `const Footer = (props) => (
  <footer>
    {translate.raw(
      props.labelKey
    )}
  </footer>
)`,
    }

    expect(await keysOf(sources, 'index')).toEqual([...TRANSLATION_IDS].sort())
  })

  it('never count the language files themselves as something a page reads', async () => {
    const sources = {
      'pages/index.js': `const all = require('../locales/en.json')
const Home = () => translate.raw('hero_title_a1')
${KEYS_REQUEST('index')}`,
      'locales/en.json': JSON.stringify(
        TRANSLATION_IDS.reduce((all, id) => ({ ...all, [id]: id }), {})
      ),
    }

    expect(await keysOf(sources, 'index')).toEqual(['hero_title_a1'])
  })
})

describe('the list of a page', () => {
  it('is written where the page asks for it, whatever the page is called', async () => {
    const sources = {
      'pages/blog/[slug].js': `const Post = () => translate.raw('hero_title_a1')\n${KEYS_REQUEST(
        'blog/[slug]'
      )}`,
      'pages/docs/[...path].js': `const Doc = () => null\n${KEYS_REQUEST('docs/[...path]')}`,
    }
    const structure = await new NextPageTranslationKeysProjectPlugin().runAfter(
      structureOf(sources)
    )

    const post = structure.files.get(`${PAGE_TRANSLATION_KEYS_DIR}/blog/[slug]`)
    expect(post?.path).toEqual([PAGE_TRANSLATION_KEYS_DIR, 'blog'])
    expect(post?.files[0]).toMatchObject({ name: '[slug]', fileType: FileType.JSON })
    expect(JSON.parse(post?.files[0].content as string)).toEqual(['hero_title_a1'])

    const doc = structure.files.get(`${PAGE_TRANSLATION_KEYS_DIR}/docs/[...path]`)
    expect(doc?.files[0]).toMatchObject({ name: '[...path]', fileType: FileType.JSON })
    expect(JSON.parse(doc?.files[0].content as string)).toEqual([])
  })

  it('is written only for a file that asks for one', async () => {
    const structure = await new NextPageTranslationKeysProjectPlugin().runAfter(structureOf(SITE))
    const lists = Array.from(structure.files.keys()).filter((key) =>
      key.startsWith(PAGE_TRANSLATION_KEYS_DIR)
    )

    expect(lists.sort()).toEqual([
      `${PAGE_TRANSLATION_KEYS_DIR}/about`,
      `${PAGE_TRANSLATION_KEYS_DIR}/index`,
    ])
  })

  it('is not written for a project without internationalization', async () => {
    expect(await keysOf(SITE, 'index', null)).toBeUndefined()
  })
})
