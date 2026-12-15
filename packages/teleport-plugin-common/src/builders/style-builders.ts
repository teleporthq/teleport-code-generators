import jss from 'jss'
import preset from 'jss-preset-default'
import * as types from '@babel/types'
import {
  HastNode,
  UIDLAttributeValue,
  UIDLDynamicReference,
  UIDLStyleSetDefinition,
} from '@teleporthq/teleport-types'
import ParsedASTNode from '../utils/parsed-ast'
import { StringUtils, UIDLUtils } from '@teleporthq/teleport-shared'
import {
  getContentOfStyleObject,
  getCSSVariablesContentFromTokenStyles,
} from '../utils/style-utils'
import { isJSXElement } from '../utils/ast-utils'
import { isHastElement } from '../utils/hast-utils'
import { buildWithBracketedCommasKept } from '../utils/nested-selector-commas'

jss.setup(preset())

export const createCSSClass = (key: string, styleObject: Record<string, string | number>) => {
  return jss
    .createStyleSheet(
      {
        [key]: styleObject,
      },
      {
        generateId: () => key,
      }
    )
    .toString()
}

export const createCSSClassWithSelector = (
  key: string,
  selector: string,
  styleObject: Record<string, string | number>
) => {
  return buildWithBracketedCommasKept({ [key]: { [selector]: styleObject } }, (rules) =>
    jss
      .createStyleSheet(rules, {
        generateId: () => key,
      })
      .toString()
  )
}

export const createFontDecleration = (styleObject: Record<string, string | number>) => {
  return jss
    .createStyleSheet({
      '@font-face': styleObject,
    })
    .toString()
}

export const createCSSClassWithMediaQuery = (
  mediaOffset: string,
  styleObject: Record<string, string | number | Record<string, string | number>>
) => {
  return buildWithBracketedCommasKept(styleObject, (rules) =>
    jss
      .createRule(`@media(${mediaOffset})`, rules, {
        generateId: (data) => data.key,
      })
      .toString()
  )
}

export const createDynamicStyleExpression = (
  styleValue: UIDLDynamicReference,
  propsPrefix: string = '',
  t = types
) => {
  switch (styleValue.content.referenceType) {
    case 'state':
    case 'local':
      return new ParsedASTNode(t.identifier(styleValue.content.id))
    case 'prop':
      return new ParsedASTNode(
        t.memberExpression(t.identifier(propsPrefix), t.identifier(styleValue.content.id))
      )
    case 'token':
      return `var(${StringUtils.generateCSSVariableName(styleValue.content.id)})`
    case 'global': {
      const idWithPath = UIDLUtils.generateIdWithRefPath(
        styleValue.content.id,
        styleValue.content.refPath
      )
      return new ParsedASTNode(t.identifier(idWithPath))
    }
    default:
      if ((styleValue.content.referenceType as string) === 'globalState') {
        return new ParsedASTNode(t.identifier(styleValue.content.id))
      }
      throw new Error(
        `createDynamicStyleExpression received unsupported ${JSON.stringify(
          styleValue,
          null,
          2
        )} UIDLDynamicReference value`
      )
  }
}

export const createDynamicBindingExpression = (
  binding: {
    referenceType: string
    stateKey: string
    defaultValue: string
    contextName?: string
    stateDefinitionId?: string
  },
  t = types,
  cssProperty?: string,
  staticTemplate?: string | null
): ParsedASTNode => {
  const makeValueExpr = (): types.Expression => {
    if (binding.referenceType === 'ctx' && binding.contextName) {
      return t.memberExpression(t.identifier(binding.contextName), t.identifier(binding.stateKey))
    }
    return t.identifier(binding.stateKey)
  }

  // For CSS properties like transform, wrap the dynamic value using the static template as a guide
  // e.g. static "translateX(0px)" + dynamic pipe.x => `translateX(${pipe.x}px)`
  if (cssProperty === 'transform' && staticTemplate) {
    const templateMatch = staticTemplate.match(/^(\w+)\(.*?\)$/)
    if (templateMatch) {
      const fn = templateMatch[1] // e.g. "translateX"
      // Detect the unit from the static template (e.g. "px" from "translateX(0px)")
      const unitMatch = staticTemplate.match(/\d+(px|em|rem|%|deg|vh|vw)/)
      const cssUnit = unitMatch ? unitMatch[1] : 'px'
      const defaultVal = `${fn}(${binding.defaultValue || '0'}${cssUnit})`
      return new ParsedASTNode(
        t.conditionalExpression(
          t.binaryExpression('!=', makeValueExpr(), t.nullLiteral()),
          t.templateLiteral(
            [
              t.templateElement({ raw: `${fn}(`, cooked: `${fn}(` }, false),
              t.templateElement({ raw: `${cssUnit})`, cooked: `${cssUnit})` }, true),
            ],
            [makeValueExpr()]
          ),
          t.stringLiteral(defaultVal)
        )
      )
    }
  }

  return new ParsedASTNode(
    t.conditionalExpression(
      t.binaryExpression('!=', makeValueExpr(), t.nullLiteral()),
      makeValueExpr(),
      t.stringLiteral(String(binding.defaultValue || ''))
    )
  )
}

export const generateMediaStyle = (
  styleMap: Record<
    string,
    Array<{ [x: string]: Record<string, string | number | Record<string, string | number>> }>
  >
) => {
  const styles: string[] = []
  Object.keys(styleMap)
    .map((id) => Number(id))
    .sort((a, b) => b - a)
    .forEach((mediaOffset) => {
      styles.push(
        createCSSClassWithMediaQuery(
          `max-width: ${mediaOffset}px`,
          (styleMap[String(mediaOffset)] || []).reduce(
            (acc: Record<string, string | number | Record<string, string | number>>, style) => {
              // Deep merge to handle both direct styles and nested subselectors
              Object.keys(style).forEach((className) => {
                const existingValue = acc[className]
                const newValue = style[className]

                if (!existingValue) {
                  acc[className] = newValue as Record<string, string | number>
                } else if (typeof existingValue === 'object' && typeof newValue === 'object') {
                  // Both are objects, merge them
                  acc[className] = {
                    ...existingValue,
                    ...(newValue as Record<string, string | number>),
                  }
                } else {
                  // One or both are primitives, new value overwrites
                  acc[className] = newValue as Record<string, string | number>
                }
              })
              return acc
            },
            {}
          )
        )
      )
    })
  return styles
}

export const generateStylesFromStyleSetDefinitions = (
  styleSetDefinitions: Record<string, UIDLStyleSetDefinition>,
  cssMap: string[],
  mediaStylesMap: Record<
    string,
    Array<{ [x: string]: Record<string, string | number | Record<string, string | number>> }>
  >,
  className: (val: string) => string,
  /**
   * `doubleClass` writes each class twice (`.card-wide.card-wide`). A component's
   * style sets need it wherever its elements' own rules are doubled, or the
   * root's own rule would outweigh every variant of the component.
   */
  options: { doubleClass?: boolean } = {}
) => {
  Object.keys(styleSetDefinitions).forEach((styleId) => {
    const style = styleSetDefinitions[styleId]

    const { content, conditions = [], type } = style
    const name = className(style.className || styleId)
    // Nested, because JSS escapes a dot written into the class name itself.
    const subselectors =
      options.doubleClass === true ? `.${name}${style.subselectors || ''}` : style.subselectors

    const { staticStyles, tokenStyles } = UIDLUtils.splitDynamicAndStaticStyles(content)
    const collectedStyles = {
      ...getContentOfStyleObject(staticStyles),
      ...getCSSVariablesContentFromTokenStyles(tokenStyles),
    } as Record<string, string | number>

    // & is required by jss, otherwise the final result will be empty
    const cls = subselectors
      ? createCSSClassWithSelector(name, `&${subselectors}`, collectedStyles)
      : createCSSClass(name, collectedStyles)

    if (type === 'reusable-component-style-map') {
      cssMap.unshift(cls)
    } else {
      cssMap.push(cls)
    }

    if (conditions.length === 0) {
      return
    }
    conditions.forEach((styleRef) => {
      const { staticStyles: staticValues, tokenStyles: tokenValues } =
        UIDLUtils.splitDynamicAndStaticStyles(styleRef.content)

      const collecedMediaStyles = {
        ...getContentOfStyleObject(staticValues),
        ...getCSSVariablesContentFromTokenStyles(tokenValues),
      } as Record<string, string | number>

      if (styleRef.type === 'element-state') {
        if (type === 'reusable-component-style-map') {
          cssMap.unshift(
            createCSSClassWithSelector(
              name,
              `&${subselectors || ''}:${styleRef.meta.state}`,
              collecedMediaStyles
            )
          )
        } else {
          cssMap.push(
            createCSSClassWithSelector(
              name,
              `&${subselectors || ''}:${styleRef.meta.state}`,
              collecedMediaStyles
            )
          )
        }
      }

      if (styleRef.type === 'screen-size') {
        const { maxWidth } = styleRef.meta
        if (!mediaStylesMap[String(maxWidth)]) {
          mediaStylesMap[String(maxWidth)] = []
        }

        const mediaStyleMap = subselectors
          ? { [`&${subselectors}`]: collecedMediaStyles }
          : collecedMediaStyles

        if (type === 'reusable-component-style-map') {
          mediaStylesMap[String(maxWidth)].unshift({ [name]: mediaStyleMap })
        } else {
          mediaStylesMap[String(maxWidth)].push({ [name]: mediaStyleMap })
        }
      }
    })
  })
}

export const setPropValueForCompStyle = (params: {
  attrs: Record<string, UIDLAttributeValue>
  root: types.JSXElement | HastNode
  templateStyle?: 'jsx' | 'html'
  getClassName: (str: string) => string
}) => {
  const { attrs, root, templateStyle = 'jsx', getClassName } = params
  Object.keys(attrs)
    .filter((attr) => attrs[attr].type === 'comp-style')
    .forEach((attr) => {
      if (templateStyle === 'jsx' && isJSXElement(root)) {
        root.openingElement?.attributes.forEach((attribute: types.JSXAttribute) => {
          if (
            attribute.value?.type === 'StringLiteral' &&
            attribute.value?.value &&
            attribute.name?.name === attr
          ) {
            attribute.value.value = getClassName(attribute.value.value)
          }
        })
      }

      if (templateStyle === 'html' && isHastElement(root)) {
        root.properties[attr] = getClassName(String(root.properties[attr]))
      }
    })
}
