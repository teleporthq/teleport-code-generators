import {
  ComponentUIDL,
  FileType,
  InMemoryFileRecord,
  ProjectPlugin,
  ProjectPluginStructure,
  ProjectStrategy,
} from '@teleporthq/teleport-types'
import { StringUtils, UIDLUtils } from '@teleporthq/teleport-shared'

/**
 * A page of a site with internationalization hands the browser the
 * translations it reads, not the whole site's. A language is one file for
 * every page (`locales/<locale>.json`); handed over whole it went into each
 * page's HTML and again into the data every link to that page prefetches.
 *
 * The page's data function (`locale-fetcher-component.ts`) reads the list of
 * its keys from a file in this folder. The lists are written here, once the
 * whole project is generated: the first moment everything a page renders is
 * known — its own file, every component and helper it imports, and what
 * `_app` puts around it.
 */
export const PAGE_TRANSLATION_KEYS_DIR = 'page-translation-keys'

/** Where a page's data function finds the list of its keys, from the project's root. */
export const pageTranslationKeysSpecifier = (page: ComponentUIDL): string =>
  `/${[
    PAGE_TRANSLATION_KEYS_DIR,
    ...UIDLUtils.getComponentFolderPath(page),
    UIDLUtils.getComponentFileName(page),
  ].join('/')}.json`

const KEYS_FILE_REQUEST = new RegExp(
  `['"\`]/${PAGE_TRANSLATION_KEYS_DIR}/([^'"\`]+)\\.json['"\`]`,
  'g'
)

const CODE_FILE_TYPES: ReadonlySet<string> = new Set([
  FileType.JS,
  FileType.TS,
  FileType.TSX,
  'jsx',
  'mjs',
  'cjs',
])
const CODE_EXTENSION = /\.(?:js|jsx|ts|tsx|mjs|cjs)$/

/** `./navbar`, `../utils/x`, `@/global-context`, `/utils/x`: a path inside the project. */
const LOCAL_PATH = /['"`]((?:\.{1,2}|@)?\/[^'"`\s]+)['"`]/g

/**
 * A lookup whose key is not written out (`translate.raw(name)`): which key it
 * reads is only known when the page runs, so the page keeps every key.
 * Every lookup the generators emit names its key (`buildTranslationLookup`).
 *
 * The formatter moves a long key onto a line of its own, so the gap before the
 * quote is looked across whole: left to shrink, it would end on a space and
 * read every such lookup as unnamed.
 */
const UNNAMED_LOOKUP = /\btranslate\.raw\((?!\s*['"])/

/**
 * A script a file carries as a string has its own strings escaped (`\"key\"`),
 * once more for each string around it. A file is read as written and with that
 * many layers of escaping taken off.
 */
const ESCAPING_LAYERS = 3
const ESCAPE = /\\(?:u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\s\S]))/g
const CONTROL_ESCAPES: Record<string, string> = {
  n: '\n',
  r: '\r',
  t: '\t',
  b: '\b',
  f: '\f',
  v: '\v',
  0: '\0',
}

const withoutOneEscapingLayer = (text: string): string =>
  text.replace(
    ESCAPE,
    (escape: string, braced: string, unicode: string, hex: string, char: string) => {
      const codePoint = parseInt(braced || unicode || hex, 16)
      if (!char) {
        return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : escape
      }
      return char in CONTROL_ESCAPES ? CONTROL_ESCAPES[char] : char
    }
  )

const readings = (code: string): string[] => {
  const texts = [code]
  while (texts.length <= ESCAPING_LAYERS && texts[texts.length - 1].indexOf('\\') !== -1) {
    texts.push(withoutOneEscapingLayer(texts[texts.length - 1]))
  }
  return texts
}

const isQuoteMark = (charCode: number): boolean =>
  charCode === 39 || charCode === 34 || charCode === 96

const quoteMarksIn = (text: string): number[] => {
  const positions: number[] = []
  for (let at = 0; at < text.length; at++) {
    if (isQuoteMark(text.charCodeAt(at))) {
      positions.push(at)
    }
  }
  return positions
}

interface TranslationKeys {
  all: Set<string>
  lengths: Set<number>
  longest: number
  /** A key may hold quote marks of its own (`Don't miss_k3`): the most any one holds. */
  mostQuoteMarks: number
}

/** The keys of every language, as the language files and the lookups spell them. */
const translationKeysOf = (
  translations: Record<string, Record<string, unknown>>
): TranslationKeys => {
  const all = new Set<string>()
  Object.keys(translations).forEach((locale) =>
    Object.keys(translations[locale] || {}).forEach((id) =>
      all.add(StringUtils.sanitizeTranslationKey(id))
    )
  )
  const lengths = new Set<number>()
  let longest = 0
  let mostQuoteMarks = 0
  all.forEach((key) => {
    lengths.add(key.length)
    longest = Math.max(longest, key.length)
    mostQuoteMarks = Math.max(mostQuoteMarks, quoteMarksIn(key).length)
  })
  return { all, lengths, longest, mostQuoteMarks }
}

/** Every key that stands between two quote marks in `text`. */
const keysQuotedIn = (text: string, keys: TranslationKeys, found: Set<string>): void => {
  const marks = quoteMarksIn(text)
  marks.forEach((opening, index) => {
    const from = opening + 1
    const lastClosing = Math.min(marks.length - 1, index + 1 + keys.mostQuoteMarks)
    for (let closing = index + 1; closing <= lastClosing; closing++) {
      const length = marks[closing] - from
      if (length > keys.longest) {
        return
      }
      if (keys.lengths.has(length)) {
        const quoted = text.slice(from, marks[closing])
        if (keys.all.has(quoted)) {
          found.add(quoted)
        }
      }
    }
  })
}

interface CodeFile {
  folder: string[]
  code: string
}

/** The project's code files by their path from its root, without the extension (`components/navbar`). */
const codeFilesOf = (files: Map<string, InMemoryFileRecord>): Map<string, CodeFile> => {
  const codeFiles = new Map<string, CodeFile>()
  Array.from(files.values()).forEach((record) => {
    const folder = (record.path || []).filter(Boolean)
    ;(record.files || []).forEach((file) => {
      if (typeof file.content !== 'string' || !CODE_FILE_TYPES.has(file.fileType || '')) {
        return
      }
      const id = [...folder, file.name].join('/')
      const sameId = codeFiles.get(id)
      codeFiles.set(id, {
        folder,
        code: sameId ? `${sameId.code}\n${file.content}` : file.content,
      })
    })
  })
  return codeFiles
}

const resolveLocalPath = (path: string, folder: string[]): string => {
  const segments = path.charAt(0) === '.' ? [...folder] : []
  path
    .replace(/^@?\//, '')
    .split('/')
    .forEach((segment) => {
      if (segment === '..') {
        segments.pop()
      } else if (segment && segment !== '.') {
        segments.push(segment)
      }
    })
  return segments.join('/').replace(CODE_EXTENSION, '')
}

/** The code files `file` names by a path: what it imports, requires or loads on demand. */
const filesNamedBy = (file: CodeFile, codeFiles: Map<string, CodeFile>): string[] => {
  const named = new Set<string>()
  LOCAL_PATH.lastIndex = 0
  for (let match = LOCAL_PATH.exec(file.code); match; match = LOCAL_PATH.exec(file.code)) {
    const target = resolveLocalPath(match[1], file.folder)
    ;[target, `${target}/index`].forEach((id) => {
      if (codeFiles.has(id)) {
        named.add(id)
      }
    })
  }
  return Array.from(named)
}

interface FileReads {
  keys: Set<string>
  unnamedLookup: boolean
  files: string[]
}

const readsOf = (
  file: CodeFile,
  codeFiles: Map<string, CodeFile>,
  keys: TranslationKeys
): FileReads => {
  const found = new Set<string>()
  readings(file.code).forEach((text) => keysQuotedIn(text, keys, found))
  return {
    keys: found,
    unnamedLookup: UNNAMED_LOOKUP.test(file.code),
    files: filesNamedBy(file, codeFiles),
  }
}

/** `_app` and `_document`: what Next renders around every page. */
const filesAroundEveryPage = (strategy: ProjectStrategy): string[] =>
  [strategy.framework?.config, strategy.entry]
    .filter((file) => !!file && !!file.fileName)
    .map((file) => [...file.path, file.fileName].join('/'))

/**
 * Writes, for every page that asks for one, the list of the translation keys
 * it reads (see `PAGE_TRANSLATION_KEYS_DIR`).
 *
 * A key is read by a file where it stands between quote marks: every lookup
 * names its key that way (`translate.raw('key')`, a workflow script's
 * `messages['key']`), whichever plugin emitted it. A page reads what its own
 * file does, what every file it names by a path does, and what `_app` and
 * `_document` do. Too many keys cost bytes; one too few shows a key where a
 * sentence belongs, so every doubt is settled by keeping the key.
 *
 * Must run after every plugin that writes or rewrites code a page runs.
 */
export class NextPageTranslationKeysProjectPlugin implements ProjectPlugin {
  async runBefore(structure: ProjectPluginStructure) {
    return structure
  }

  async runAfter(structure: ProjectPluginStructure) {
    const { uidl, files, strategy } = structure
    if (!uidl.internationalization) {
      return structure
    }

    const keys = translationKeysOf(uidl.internationalization.translations || {})
    const everyKey = Array.from(keys.all).sort()
    const codeFiles = codeFilesOf(files)
    const aroundEveryPage = filesAroundEveryPage(strategy).filter((id) => codeFiles.has(id))

    const reads = new Map<string, FileReads>()
    const readsOfFile = (id: string): FileReads => {
      if (!reads.has(id)) {
        reads.set(id, readsOf(codeFiles.get(id), codeFiles, keys))
      }
      return reads.get(id)
    }

    const keysReadFrom = (pageId: string): string[] => {
      const pageKeys = new Set<string>()
      const visited = new Set<string>()
      const pending = [pageId, ...aroundEveryPage]
      while (pending.length > 0) {
        const id = pending.pop()
        if (visited.has(id)) {
          continue
        }
        visited.add(id)
        const fileReads = readsOfFile(id)
        if (fileReads.unnamedLookup) {
          return everyKey
        }
        fileReads.keys.forEach((key) => pageKeys.add(key))
        pending.push(...fileReads.files)
      }
      return Array.from(pageKeys).sort()
    }

    codeFiles.forEach((file, id) => {
      KEYS_FILE_REQUEST.lastIndex = 0
      for (
        let request = KEYS_FILE_REQUEST.exec(file.code);
        request;
        request = KEYS_FILE_REQUEST.exec(file.code)
      ) {
        const path = request[1].split('/')
        const name = path.pop()
        files.set(`${PAGE_TRANSLATION_KEYS_DIR}/${request[1]}`, {
          path: [PAGE_TRANSLATION_KEYS_DIR, ...path],
          files: [
            {
              name,
              fileType: FileType.JSON,
              content: JSON.stringify(keysReadFrom(id), null, 2),
            },
          ],
        })
      }
    })

    return structure
  }
}
