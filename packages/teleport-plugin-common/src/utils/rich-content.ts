import { UIDLElement } from '@teleporthq/teleport-types'

/**
 * The elements whose `html` attribute IS what they show: a rich text
 * (`rich-text-editor-node`) and a markdown block (`markdown-node`, whose
 * markdown the editor has already turned into markup).
 *
 * The JSX generators hand that markup to a component (`RichTextEditor`,
 * `<Markdown>`). The HTML and template generators have no such component and
 * map both to a plain `div`, so they must write the markup as the element's
 * content themselves: left an attribute, it rendered an empty box.
 *
 * The resolver maps the element type and keeps the original one as
 * `semanticType`, so both fields are read.
 */
const RICH_CONTENT_ELEMENT_TYPES = ['markdown-node', 'rich-text-editor-node']

export const isRichContentElement = (
  element: Pick<UIDLElement, 'elementType' | 'semanticType'>
): boolean =>
  RICH_CONTENT_ELEMENT_TYPES.includes(element.semanticType) ||
  RICH_CONTENT_ELEMENT_TYPES.includes(element.elementType)
