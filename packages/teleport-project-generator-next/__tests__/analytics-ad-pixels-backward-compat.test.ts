import { createHash } from 'crypto'
import { FileType, ProjectPluginStructure } from '@teleporthq/teleport-types'
import { NextAnalyticsProjectPlugin } from '../src/analytics/project-plugin'

/**
 * ⛔ A project without ad pixels (no `uidl.adTracking`) must generate exactly
 * what it generated before ad pixels existed: the same files, byte for byte.
 * The snapshot was recorded from the generator BEFORE the ad pixels change, so
 * any difference here is a change to every published site.
 */

const APP_CONTENT = `import { GlobalProvider } from '../global-context'

const MyApp = ({ Component, pageProps }) => {
  return (
    <GlobalProvider>
      <Component {...pageProps} />
    </GlobalProvider>
  )
}

export default MyApp
`

const GTM_ASSET = {
  type: 'script',
  content:
    "(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime()});})(window,document,'script','dataLayer','GTM-XYZ')",
  options: { target: 'body' },
}

const BANNER_WORKFLOWS = {
  workflows: {
    accept: {
      id: 'accept',
      trigger: { type: 'event-element-clicked', config: {} },
      nodes: [
        {
          id: 'n1',
          type: 'storage-local-set',
          config: { key: 'cookieConsent', value: 'accepted' },
        },
      ],
      edges: [] as unknown[],
    },
  },
}

function makeStructure(
  extra: Record<string, unknown>,
  assets: unknown[] = []
): ProjectPluginStructure {
  const files = new Map()
  files.set('_app', {
    path: ['pages'],
    files: [{ name: '_app', fileType: FileType.JS, content: APP_CONTENT }],
  })
  return {
    uidl: {
      name: 'test-project',
      globals: { settings: { title: 'Test', language: 'en' }, assets },
      root: {} as never,
      ...extra,
    },
    files,
    dependencies: {},
    devDependencies: {},
    template: { files: [], subFolders: [] },
  } as unknown as ProjectPluginStructure
}

const digest = (content: string) => createHash('sha256').update(content).digest('hex')

async function emitted(structure: ProjectPluginStructure) {
  await new NextAnalyticsProjectPlugin().runAfter(structure)
  const out: Record<string, unknown> = {}
  Array.from(structure.files.keys())
    .sort()
    .forEach((key) => {
      const group = structure.files.get(key)
      out[key] = {
        path: group.path,
        files: group.files.map((file: { name: string; fileType: string; content: string }) => ({
          name: file.name,
          fileType: file.fileType,
          sha256: digest(file.content),
        })),
      }
    })
  out.env = (structure.uidl.globals as { env?: unknown }).env ?? null
  return out
}

describe('NextAnalyticsProjectPlugin — a project without ad pixels is unchanged', () => {
  it('analytics on, with pages kept out', async () => {
    expect(
      await emitted(
        makeStructure({
          analytics: { enabled: true, disabledPaths: ['/admin-panel', '/admin-panel/*'] },
        })
      )
    ).toMatchSnapshot()
  })

  it('analytics on, with a cookie banner', async () => {
    expect(
      await emitted(makeStructure({ analytics: { enabled: true }, workflows: BANNER_WORKFLOWS }))
    ).toMatchSnapshot()
  })

  it('Tag Manager only', async () => {
    expect(await emitted(makeStructure({}, [GTM_ASSET]))).toMatchSnapshot()
  })

  it('nothing on', async () => {
    expect(await emitted(makeStructure({}))).toMatchSnapshot()
  })
})
