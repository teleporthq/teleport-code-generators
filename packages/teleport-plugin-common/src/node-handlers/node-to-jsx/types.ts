import * as types from '@babel/types'
import type { BoundHtmlTrust } from '@teleporthq/teleport-shared'

import {
  UIDLPropDefinition,
  UIDLDependency,
  UIDLStateDefinition,
  UIDLGlobalReference,
  UIDLGlobalStateDefinition,
  UIDLLocaleAttributeReference,
} from '@teleporthq/teleport-types'

export interface GlobalStateReferenceEntry {
  id: string
  name: string
}

export interface HoistedConstant {
  name: string
  expression: types.Expression
}

export interface JSXGenerationParams {
  propDefinitions: Record<string, UIDLPropDefinition>
  stateDefinitions: Record<string, UIDLStateDefinition>
  globalStateDefinitions: Record<string, UIDLGlobalStateDefinition>
  nodesLookup: Record<string, types.JSXElement | types.JSXExpressionContainer>
  dependencies: Record<string, UIDLDependency>
  windowImports: Record<string, types.ExpressionStatement>
  localeReferences: types.JSXElement[]
  /**
   * Attributes bound to a translation key (`placeholder`, `alt`, `title`, …).
   * Unlike a translated CHILD — which becomes a `<span>` the framework plugin
   * fills with `dangerouslySetInnerHTML` — an attribute needs a plain string,
   * so the attribute is emitted with the main-language text and recorded here
   * for the framework's i18n plugin to rewrite into a translation lookup.
   */
  localeAttributeReferences: UIDLLocaleAttributeReference[]
  globalReferences: Array<UIDLGlobalReference['content']['id']>
  globalStateReferences: GlobalStateReferenceEntry[]
  hoistedConstants: HoistedConstant[]
  /** When set, native form fields with `name` bind `value`/`checked` from this object state */
  formStoreStateName?: string
  /** Context propagated from a parent thq-autocomplete to its child option/clear elements */
  autocompleteContext?: {
    fieldName: string
    inputHtmlId: string
    formStateName?: string
    isOpenStateName: string
  }
  /**
   * On a dynamic details page, the name under which the fetched row is exposed
   * to the page component as a prop (i.e. `initialPropsData.exposeAs.name`).
   * A `referenceType: 'local'` reference at the page root (no enclosing
   * repeater) resolves to `props.<detailsPageExposeAsName>.<refPath>` —
   * conceptually "a column on the fetched row".
   */
  detailsPageExposeAsName?: string
}

export interface JSXGenerationOptions {
  /*
    Depending on the framework implementation, dynamic values can be prefixed in different ways.
    A few examples:
    - this.props.<propKey> - 'this.props' would be the prefix
    - this.<stateKey> - 'this' would be the prefix
    There are also cases where the prefix is empty, like when using hooks with React, the state key exists in the local scope
    Finally, frameworks might have a mix of both, depending on the use of stateful/stateless components (eg: Preact)
  */
  dynamicReferencePrefixMap?: {
    prop: string
    state: string
    local: string
    ctx?: string
  }

  /*
    Dependencies handling can differ based on the target framework. Web components do not need implicit imports
    because all the components are registered at the DOM level, so they will be used as regular HTML tags.
    - 'import' will create an import statement in the current component for any other local dependency
    - 'ignore' will not perform any action for the dependency, assuming it's been solved by another means
  */
  dependencyHandling?: 'import' | 'ignore'

  /*
    State changes handled inside event listeners differ from framework to framework
    - 'hooks' will assume state hooks (useState) are defined outside the JSX node and will call the set<stateKey> hook
    - 'function' will assume a classic react-like syntax, calling this.setState() for the state change
    - 'mutation' will create a standard assignment this.<stateKey> = newValue
  */
  stateHandling?: 'hooks' | 'function' | 'mutation'

  /*
    Slot nodes are handled differently in React/Preact than in web components driven frameworks (eg: Stencil)
    - 'native' will render a <slot> tag and has full support for named slots
    - 'props' will render a `props.children` node and needs some workarounds for multiple slots per component
  */
  slotHandling?: 'native' | 'props'
  customElementTag?: (name: string) => string
  domHTMLInjection?: (content: string) => types.JSXElement
  /*
    The local context identifier for references inside repeaters/loops
    For example, in a cms-list-repeater with renderPropIdentifier="conditions",
    local references should resolve to properties of "conditions"
  */
  localIdentifier?: string
  /**
   * On a dynamic details page, the name under which the fetched row is exposed
   * to the page component as a prop (matches JSXGenerationParams field of the
   * same name). Mirrored here so helpers that only receive `options` — notably
   * `createDynamicValueExpression` — can resolve page-root `local` references
   * without plumbing `params` through every call site.
   */
  detailsPageExposeAsName?: string
  /**
   * Where the bound values in scope come from, traced over the whole project
   * (`BoundHtmlTrust` in teleport-shared): bound HTML the site's team wrote is
   * injected as written, any other through the sanitizer. Each data provider
   * or repeater narrows it for its children. Without it (a component generated
   * outside a project) every bound HTML value is sanitized.
   */
  boundHtml?: BoundHtmlTrust.BoundHtmlScope
}

export type NodeToJSX<NodeType, ReturnType> = (
  node: NodeType,
  params: JSXGenerationParams,
  options?: JSXGenerationOptions
) => ReturnType

export type JSXASTReturnType =
  | string
  | types.JSXExpressionContainer
  | types.JSXElement
  // Any Babel expression is legal as a JSX child — the printer wraps it in
  // `{ ... }` when needed. The union intentionally broadens to `Expression`
  // so helpers like `createDynamicValueExpression` can return specific
  // subtypes (Identifier / MemberExpression / OptionalMemberExpression /
  // LogicalExpression / CallExpression / ConditionalExpression …) without
  // each call site needing to cast.
  | types.Expression

export interface ConditionalIdentifier {
  key: string
  type: string
  prefix?: string
  referenceType?: string
  /**
   * True when `key` is raw JavaScript SOURCE (a UIDL `expr` reference) rather
   * than the name of a binding. The two are emitted differently: a binding name
   * has to survive the reserved-word sanitiser (`class` -> `class_`), while
   * source must not be rewritten by it — the literal `false` is a value, and
   * `false_` is an undefined variable that throws while the page renders.
   */
  isExpression?: boolean
}
