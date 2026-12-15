import { ComponentUIDL, GeneratorOptions, UIDLElementNode } from '@teleporthq/teleport-types'
import { insertLinks, LinkResolverOptions } from './utils'

export const resolveAbilities = (uidl: ComponentUIDL, generatorOptions: GeneratorOptions) => {
  const propDefinitions = uidl.propDefinitions || {}
  // A parent can be a grid through a style set of this component alone.
  const options: LinkResolverOptions = {
    ...generatorOptions,
    componentStyleSetDefinitions: uidl.styleSetDefinitions,
  }

  if (uidl.propDefinitions) {
    for (const propKey of Object.keys(uidl.propDefinitions)) {
      const prop = uidl.propDefinitions[propKey]
      if (prop.type === 'element' && typeof prop.defaultValue === 'object') {
        uidl.propDefinitions[propKey].defaultValue = insertLinks(
          prop.defaultValue as UIDLElementNode,
          options,
          false,
          undefined,
          propDefinitions
        )
      }
    }
  }

  uidl.node = insertLinks(uidl.node, options, false, undefined, propDefinitions)
}
