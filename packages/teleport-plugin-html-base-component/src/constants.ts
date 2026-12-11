export const DEFAULT_COMPONENT_CHUNK_NAME = 'html-chunk'

/**
 * This generator escapes `&` and `"` in every attribute value it writes (its
 * printer escapes nothing). A caller that escaped values itself for an older
 * generator reads this to stop doing so: escaped twice, a value reads back
 * with its entities spelled out (`&amp;quot;`).
 */
export const ESCAPES_ATTRIBUTE_VALUES = true
