import { createProjectGenerator } from '@teleporthq/teleport-project-generator'
import { createReactComponentGenerator } from '@teleporthq/teleport-component-generator-react'
import { createComponentGenerator } from '@teleporthq/teleport-component-generator'
import reactAppRoutingPlugin from '@teleporthq/teleport-plugin-react-app-routing'
import importStatementsPlugin from '@teleporthq/teleport-plugin-import-statements'
import headConfigPlugin from '@teleporthq/teleport-plugin-jsx-head-config'
import prettierJS from '@teleporthq/teleport-postprocessor-prettier-js'
import prettierHTML from '@teleporthq/teleport-postprocessor-prettier-html'
import { ReactStyleVariation, GeneratorFactoryParams } from '@teleporthq/teleport-types'
import { createStyleSheetPlugin, createCSSPlugin } from '@teleporthq/teleport-plugin-css'

import { ReactProjectMapping } from './react-project-mapping'
import ReactTemplate from './project-template'

/* The downloaded React project weighs an element's own styles as the Next
   export and the editor do: two classes, so they beat a project class. */
const createComponentGeneratorOfProject = (params: GeneratorFactoryParams = {}) =>
  createReactComponentGenerator({ ...params, doubleElementClass: true })

const createReactProjectGenerator = () => {
  const generator = createProjectGenerator({
    id: 'teleport-project-react',
    style: ReactStyleVariation.CSS,
    components: {
      generator: createComponentGeneratorOfProject,
      plugins: [],
      mappings: [ReactProjectMapping],
      path: ['src', 'components'],
    },
    pages: {
      generator: createComponentGeneratorOfProject,
      mappings: [ReactProjectMapping],
      plugins: [headConfigPlugin],
      path: ['src', 'views'],
    },
    projectStyleSheet: {
      generator: createComponentGenerator,
      plugins: [createStyleSheetPlugin()],
      fileName: 'style',
      path: ['src'],
      importFile: true,
    },
    router: {
      generator: createComponentGenerator,
      plugins: [
        createCSSPlugin({
          templateChunkName: 'jsx-component',
          templateStyle: 'jsx',
          declareDependency: 'import',
          classAttributeName: 'className',
        }),
        reactAppRoutingPlugin,
        importStatementsPlugin,
      ],
      postprocessors: [prettierJS],
      fileName: 'index',
      path: ['src'],
    },
    entry: {
      postprocessors: [prettierHTML],
      fileName: 'index',
      path: ['public'],
    },
    static: {
      prefix: '',
      path: ['public'],
    },
    resources: {
      path: ['resources'],
    },
  })

  return generator
}

export { createReactProjectGenerator, ReactProjectMapping, ReactTemplate }
