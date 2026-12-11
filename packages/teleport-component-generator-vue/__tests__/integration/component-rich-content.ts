import { ComponentUIDL, FileType } from '@teleporthq/teleport-types'
import { createVueComponentGenerator } from '../../src'

/*
  A rich text or markdown block shows its markup through `v-html`. Left an
  `html` attribute on a plain `div`, the Vue export showed an empty box.
  The editor hands Vue its markup with `'` for `"` (see FRAMEWORKS_TO_FORMAT_QUOTES).
*/
const MARKUP = `<p class='ql-align-center'>Tom &amp; Jerry say &quot;hi&quot; & 'bye'</p>`

const element = (elementType: string, html: Record<string, unknown>) => ({
  type: 'element',
  content: { elementType, name: elementType, attrs: { html }, children: [] as unknown[] },
})

const uidl = {
  name: 'Article',
  propDefinitions: { body: { type: 'string', defaultValue: '' } },
  node: {
    type: 'element',
    content: {
      elementType: 'container',
      children: [
        element('rich-text-editor-node', { type: 'raw', content: MARKUP }),
        element('markdown-node', { type: 'raw', content: MARKUP }),
        element('rich-text-editor-node', {
          type: 'raw',
          content: MARKUP,
          fallback: MARKUP,
          dynamic: { type: 'dynamic', content: { referenceType: 'prop', id: 'body' } },
        }),
      ],
    },
  },
} as unknown as ComponentUIDL

describe('Vue component generator - rich text and markdown', () => {
  it('shows their markup with v-html instead of an html attribute', async () => {
    const { files } = await createVueComponentGenerator().generateComponent(uidl)
    const vue = files.find((file) => file.fileType === FileType.VUE)?.content ?? ''
    const template = vue.slice(0, vue.indexOf('</template>'))

    expect(template).not.toMatch(/\shtml=/)
    const staticFields = [...template.matchAll(/<div v-html="(htmlContent\w+)"/g)].map(
      ([, field]) => field
    )
    expect(staticFields).toHaveLength(2)
    expect(template).toMatch(/<span v-html="body \|\| htmlFallback\w+"/)

    // Each field is in data(), holding the markup as it was stored.
    const script = vue.slice(vue.indexOf('<script>'))
    for (const field of [...staticFields]) {
      expect(script).toContain(`${field}:`)
    }
    expect(script.split(JSON.stringify(MARKUP)).length - 1).toBe(3)
  })
})
