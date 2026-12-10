import { ComponentUIDL, GeneratedFile, ReactStyleVariation } from '@teleporthq/teleport-types'
import { component, elementNode, staticNode } from '@teleporthq/teleport-uidl-builders'
import { createReactComponentGenerator } from '../../src'

/**
 * In the editor and in the Next export an element's own styles weigh two
 * classes, so they beat a class of the project. With plain CSS files they
 * weighed one and lost to it. A React project export asks for the class to be
 * written twice; the bare generator keeps one class, because the editor's AI
 * code view reads these selectors one class at a time.
 */
const card = (): ComponentUIDL => {
  const title = elementNode('text', {}, [staticNode('Title')], null, {
    width: staticNode('min(320px, 100%)'),
  })
  title.content.key = 'title'
  title.content.referencedStyles = {
    phone: {
      type: 'style-map',
      content: {
        mapType: 'inlined',
        conditions: [{ conditionType: 'screen-size', maxWidth: 767 }],
        styles: { width: staticNode('100%') },
      },
    },
  }
  const root = elementNode('container', {}, [title], null, { display: staticNode('flex') })
  root.content.key = 'root'
  return {
    ...component('Card', root),
    styleSetDefinitions: {
      wide: {
        type: 'reusable-component-style-map',
        content: { display: staticNode('grid') },
      },
    },
  }
}

const cssOf = async (doubleElementClass?: boolean): Promise<string> => {
  const generator = createReactComponentGenerator({
    variation: ReactStyleVariation.CSS,
    doubleElementClass,
  })
  const { files } = await generator.generateComponent(card())
  return files.find((file: GeneratedFile) => file.fileType === 'css')?.content ?? ''
}

const codeOf = async (doubleElementClass?: boolean): Promise<string> => {
  const generator = createReactComponentGenerator({
    variation: ReactStyleVariation.CSS,
    doubleElementClass,
  })
  const { files } = await generator.generateComponent(card())
  return files.find((file: GeneratedFile) => file.fileType === 'js')?.content ?? ''
}

describe('the weight of an element’s own styles in plain CSS', () => {
  it('writes the class twice when a project export asks for it, in a screen size too', async () => {
    const css = await cssOf(true)

    expect(css).toMatch(/\.card-text\.card-text \{\s*width: min\(320px, 100%\);/)
    expect(css).toMatch(/@media\(max-width: 767px\) \{\s*\.card-text\.card-text \{\s*width: 100%;/)
    expect(css).toMatch(/\.card-container\.card-container \{\s*display: flex;/)
  })

  it('writes the component’s style sets twice as well, so the root’s own rule does not outweigh them', async () => {
    const css = await cssOf(true)

    expect(css).toMatch(/\.cardwide\.cardwide \{\s*display: grid;/)
  })

  it('still puts each class on its element once', async () => {
    const code = await codeOf(true)

    expect(code).toContain('className="card-text"')
    expect(code).not.toContain('card-text card-text')
  })

  it('keeps one class for the bare generator', async () => {
    const css = await cssOf()

    expect(css).toMatch(/\.card-text \{\s*width: min\(320px, 100%\);/)
    expect(css).toMatch(/\.cardwide \{\s*display: grid;/)
    expect(css).not.toMatch(
      /\.card-text\.card-text|\.cardwide\.cardwide|\.card-container\.card-container/
    )
  })

  it('changes nothing for the other style flavours', async () => {
    const generator = createReactComponentGenerator({
      variation: ReactStyleVariation.StyledJSX,
      doubleElementClass: true,
    })
    const { files } = await generator.generateComponent(card())
    const code = files.find((file: GeneratedFile) => file.fileType === 'js')?.content ?? ''

    expect(code).toMatch(/\.card-text \{\s*width: min\(320px, 100%\);/)
    expect(code).not.toContain('.card-text.card-text')
  })
})
