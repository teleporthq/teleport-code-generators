import {
  ComponentUIDL,
  ProjectUIDL,
  UIDLDependency,
  Mapping,
  UIDLElement,
  UIDLStyleSetDefinition,
  UIDLDesignTokens,
  UIDLRootComponent,
  UIDLRouteDefinitions,
  UIDLPageOptions,
  UIDLResources,
  UIDLLocalFontAsset,
  UIDLGlobalReference,
  UIDLGlobalStateDefinition,
  UIDLForms,
  UIDLDataSource,
  UIDLGlobalAsset,
  UIDLElementNode,
  UIDLStaticValue,
  UIDLWorkflows,
  UIDLAuthentication,
  UIDLBlogSettings,
  UIDLBookingSettings,
  UIDLEcommerceSettings,
  UIDLInvoiceSettings,
  UIDLAIAssistantChat,
  UIDLLanguageDetails,
} from './uidl'
import type { JSXAttribute, JSXElement } from '@babel/types'

export enum FileType {
  CSS = 'css',
  HTML = 'html',
  JS = 'js',
  JSON = 'json',
  VUE = 'vue',
  TS = 'ts',
  TSX = 'tsx',
}

export enum ChunkType {
  AST = 'ast',
  HAST = 'hast',
  STRING = 'string',
}

export type ChunkContent = string | unknown

/**
 * A JSX attribute whose value must be replaced with the target framework's
 * translation lookup for `key` (e.g. `placeholder={translate.raw('key')}` for
 * next-intl).
 *
 * `node-to-jsx` emits the attribute with the main-language text so that every
 * framework without a locale plugin still produces valid, readable markup; the
 * framework's i18n plugin then rewrites the recorded attributes in place. This
 * mirrors how `localeReferences` works for translated CHILDREN.
 */
export interface UIDLLocaleAttributeReference {
  attribute: JSXAttribute
  key: string
}

/**
 * React could have one or more JS chunks, nothing else.
 * Vue has a template chunk, of type XML/HTML, a javascript
 * chunk and a style chunk
 */
export interface ChunkDefinition {
  type: ChunkType
  name: string
  fileType: FileType
  meta?: {
    nodesLookup?: {
      container?: Record<string, unknown>
    } & Record<string, unknown>
    dynamicRefPrefix?: Record<string, unknown>
    localeReferences?: JSXElement[]
    localeAttributeReferences?: UIDLLocaleAttributeReference[]
    globalReferences?: Array<UIDLGlobalReference['content']['id']>
    globalStateReferences?: Array<{ id: string; name: string }>
  } & Record<string, unknown>
  content: ChunkContent
  linkAfter: string[]
}

/**
 * The structure of a component contains multiple chunks, and information
 * about how these chunks work together
 */
export interface ComponentStructure {
  chunks: ChunkDefinition[]
  uidl: ComponentUIDL | UIDLRootComponent
  options: GeneratorOptions
  dependencies: Record<string, UIDLDependency>
}

export type ComponentPlugin = (structure: ComponentStructure) => Promise<ComponentStructure>

export type InMemoryFileRecord = {
  path: string[]
  files: GeneratedFile[]
}

export interface ProjectPluginStructure {
  uidl: ProjectUIDL
  template: GeneratedFolder
  files: Map<string, InMemoryFileRecord>
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
  strategy: ProjectStrategy
  rootFolder: GeneratedFolder
}

export interface ProjectPlugin {
  runBefore: (structure: ProjectPluginStructure) => Promise<ProjectPluginStructure>
  runAfter: (structure: ProjectPluginStructure) => Promise<ProjectPluginStructure>
}

export interface ComponentDefaultPluginParams {
  fileType: FileType
}

export type ComponentPluginFactory<T> = (
  configuration?: Partial<T & ComponentDefaultPluginParams>
) => ComponentPlugin

export interface CompiledComponent {
  files: GeneratedFile[]
  dependencies: Record<string, string>
}

export type PostProcessor = (codeChunks: Record<string, string>) => Record<string, string>

export interface ComponentGenerator {
  generateComponent: (
    input: ComponentUIDL | Record<string, unknown>,
    options?: GeneratorOptions
  ) => Promise<CompiledComponent>
  linkCodeChunks: (chunks: Record<string, ChunkDefinition[]>, fileName: string) => GeneratedFile[]
  resolveElement: (node: UIDLElement, options?: GeneratorOptions) => UIDLElement
  addPlugin: (plugin: ComponentPlugin) => void
  addMapping: (mapping: Mapping) => void
  addPostProcessor: (fn: PostProcessor) => void
}

export interface GeneratorOptions {
  localDependenciesPrefix?: string
  assets?: {
    prefix?: string
    identifier?: string | null
    mappings?: Record<string, string>
    fontsFolder?: string
    localFonts?: UIDLLocalFontAsset[]
  }
  mapping?: Mapping
  skipValidation?: boolean
  isRootComponent?: boolean
  /**
   * When set, the CSS plugin prepends this string to every inline
   * (node-key-derived) class name so consumers can distinguish generated
   * inline classes from real project classes that may share the same name.
   * Used only by the in-product AI editor codegen path.
   */
  prefixInlineClasses?: string
  skipNavlinkResolver?: boolean
  /**
   * Set by generation passes that consume a UIDL WITHOUT emitting markup from
   * it — the project style sheet, for instance, is extracted from the root
   * component but only its style set definitions are written out. Checking that
   * throwaway tree against the HTML content model would report nesting that
   * never reaches a file, and (because such passes run with the base HTML
   * mapping rather than the target's) tags the target never emits.
   */
  skipHtmlNestingResolver?: boolean
  skipI18n?: boolean
  internationalization?: {
    main: { name: string; locale: string }
    languages: Record<string, string>
    translations?: Record<string, Record<string, UIDLElementNode | UIDLStaticValue>>
    targetLocale?: string
    languageDetails?: Record<string, UIDLLanguageDetails>
  }
  projectRouteDefinition?: UIDLRouteDefinitions
  strategy?: ProjectStrategy
  moduleComponents?: Record<string, ComponentUIDL>
  projectComponents?: Record<string, ComponentUIDL>
  projectStyleSet?: {
    styleSetDefinitions: Record<string, UIDLStyleSetDefinition>
    fileName: string
    path: string
    importFile?: boolean
  }
  extractedResources?: Record<
    string,
    {
      fileName: string
      fileType: FileType
      path: string[]
      content: string
    }
  >
  designLanguage?: {
    tokens?: UIDLDesignTokens
  }
  resources?: { items: UIDLResources['items']; cache: UIDLResources['cache']; path: string[] }
  /**
   * PROJECT-ROOT-relative folder the framework serves pages from
   * (`['pages']` for Next) — i.e. the project strategy's `pages.path`.
   *
   * A page UIDL's `outputOptions.folderPath` is relative to THAT folder, while
   * every other path in these options (`resources.path`, the data-source and
   * workflow util folders, ...) is relative to the PROJECT ROOT. A page plugin
   * that needs an import path between the two has to rebase the page folder on
   * this one first — see `GenericUtils.generatePageDependenciesPrefix`, which
   * exists because mixing the two coordinate systems silently produced
   * `../fetch_items` (resolving inside `pages/`) for a page in
   * `pages/resources/` importing the root `resources/` folder.
   */
  pagesPath?: string[]
  dataSources?: Record<string, UIDLDataSource>
  forms?: UIDLForms
  globalAssets?: UIDLGlobalAsset[]
  workflows?: UIDLWorkflows
  globalStateDefinitions?: Record<string, UIDLGlobalStateDefinition>
  // Project-level authentication metadata, plumbed down to component
  // plugins so a page-level workflow generator can read
  // `auth.pageProtection[pageId]` and react to row-ownership signals.
  // Without this the workflow plugin cannot tell whether the page it
  // is emitting is self-guarded by SQL or relies on a framework-level
  // auth gate.
  auth?: UIDLAuthentication
  // Project-level e-commerce settings, plumbed down so the `teleport` data
  // source fetcher can resolve a product's `category_ids` to display names
  // (the category taxonomy lives only in `ecommerceSettings.categories`,
  // baked at export time — there is no DB table for it).
  ecommerceSettings?: UIDLEcommerceSettings
  // Blog post-category taxonomy — like `ecommerceSettings.categories`, it lives
  // only in the UIDL (there is no DB table for it), so the blog-post transform
  // needs it here to resolve a post's `category_ids` to display names.
  blogSettings?: UIDLBlogSettings
  // The booking items' taxonomy, for the same reason.
  bookingSettings?: UIDLBookingSettings
  /** The Help Center's settings, same shape; present when it is activated. */
  helpCenterSettings?: UIDLBlogSettings
  // Project-level invoice settings, plumbed down for the SAME reason: the
  // `teleport` data source fetcher bakes the storefront tax rate
  // (`defaultTaxRate` + `taxIncludedInPrice`) into the product transform so a
  // catalogue price is displayed gross when the merchant picked "Added on
  // top". Resolved through `StorefrontTax.resolveStorefrontTaxRate`.
  invoiceSettings?: UIDLInvoiceSettings
  // Project-level layout mode ('dashboard' | 'standard' | ...), plumbed down
  // so page-level plugins can render the correct nav chrome (top bar vs.
  // left sidebar). Purely a visual/structural choice — it has no bearing on
  // whether a given page's data can go stale under ISR; that's decided per
  // page by whether it has a same-page mutation workflow (see
  // `pageHasSameTableMutationWorkflow` in teleport-plugin-next-static-props /
  // teleport-plugin-next-static-paths), independent of layout mode.
  pageLayoutMode?: string
  // Project-level AI assistant chat settings, plumbed down so a component
  // plugin can localize the chat component's initial `chatMessages` state.
  // That welcome text is a state VALUE, not a text node, so the locale
  // machinery that rewrites translated NODES (`useTranslations`) cannot reach
  // it — the plugin has to read the per-locale copy from here.
  aiAssistantChat?: UIDLAIAssistantChat
  // Which tables a browser may read through the generated read routes, decided
  // once from the WHOLE project (every page that binds a table, and the
  // protection of each) — a page plugin sees only its own page. See
  // `DataExposure.resolveDataExposure` in teleport-shared.
  dataExposure?: ProjectDataExposure
  // Where each bound HTML value can come from, decided once from the WHOLE
  // project: which table columns a site visitor writes, and what every
  // instance of a component hands its props. A component plugin sees only its
  // own component. See `BoundHtmlTrust.resolveBoundHtmlTrust` in teleport-shared.
  boundHtmlTrust?: ProjectBoundHtmlTrust
}

/**
 * Where a bound value comes from: content the site's team wrote (`trusted`),
 * anything a visitor may have written or that cannot be traced
 * (`untrusted`), or a path into a table's row (`path[0]` is the column).
 */
export type BoundHtmlSource = 'trusted' | 'untrusted' | { table: string; path: string[] }

export interface ProjectBoundHtmlTrust {
  /** By bare table name: the columns a site visitor writes, `'*'` for all of them. */
  visitorColumns: Record<string, string[] | '*'>
  /** By component key, then prop name: every source an instance hands the prop. */
  componentProps: Record<string, Record<string, BoundHtmlSource[]>>
  /** By resource id: the table the resource reads (absent for a CMS's own content). */
  resourceTables: Record<string, string>
}

/**
 * Who may read one table (or one non-table data source) from a browser:
 * everyone when a page every visitor may open binds it; otherwise a session the
 * binding pages admit (`anySession`, or one of `roles`). Server-side callers
 * (the app secret, an in-process call) always may. `defaultLimit` / `maxLimit`
 * bound the rows one browser read gets.
 */
export interface DataReadExposure {
  public: boolean
  anySession: boolean
  roles: string[]
  /**
   * The subscriber-only pages that bind the table: a session they admit (any
   * session when `roles` is empty) that also holds an entitled subscription —
   * to one of `productIds`, or to any product when the list is empty.
   */
  subscriberRules?: Array<{ roles: string[]; productIds: string[] }>
  /**
   * The row-owned (self-guarded) details pages that bind the table: any
   * session reads it, but only the rows whose `column` is the session's own
   * user id — the server adds the condition, whatever the request asks.
   */
  ownerRules?: Array<{ column: string }>
  /** The fields the project's own bindings of the table filter, sort or search by. */
  fields?: string[]
  defaultLimit: number
  maxLimit: number
}

/**
 * Who may read what a COMPONENT fetches for itself (a state filled by a
 * statement of its own): whoever may open a page that renders the component.
 * A component is not a page — its route has no protection of its own, so it
 * takes the protection of the pages it is placed on.
 */
export interface ComponentReadExposure {
  /** A page every visitor may open renders it, or the layout every page shares. */
  public: boolean
  /**
   * Otherwise, what each page that renders it demands of a session: one of
   * them has to admit the caller. Empty when no page renders the component —
   * no browser reads it then.
   */
  pages: Array<{
    allowedRoles: string[]
    requiresSubscription?: boolean
    subscriptionProductIds?: string[]
  }>
  /**
   * Every page that renders it reads its own data as the store rather than as a
   * visitor (`TableAccess.pageReadsAsStore`): the component does too.
   */
  readsAsStore: boolean
}

export interface ProjectDataExposure {
  /**
   * By `<data source id>:<bare, lower-case table name>` (`*:<table>` for a
   * binding that names no data source) — see `DataExposure.tableExposureKey`.
   */
  tables: Record<string, DataReadExposure>
  /** By data source id — for the sources without tables (REST, CSV, JavaScript, sheets). */
  dataSources: Record<string, DataReadExposure>
  /** By component name — see `DataExposure.componentExposureFor`. */
  components?: Record<string, ComponentReadExposure>
}

export type CodeGeneratorFunction<T> = (content: T) => string

export interface HastNode {
  type: string
  tagName: string
  properties: Record<string, string | boolean>
  children: Array<HastNode | HastText>
}

export interface HastText {
  type: string
  value: string
}

export interface ImportIdentifier {
  identifierName: string
  namedImport?: boolean
  originalName?: string
  importJustPath?: boolean
}

/* Project Types */

export interface ProjectGenerator {
  setAssets: (params: {
    mappings: Record<string, string>
    identifier?: string
    prefix?: string
  }) => void
  generateProject: (
    input: ProjectUIDL | Record<string, unknown>,
    template?: GeneratedFolder,
    mapping?: Mapping,
    strictHtmlWhitespaceSensitivity?: boolean,
    targetLocale?: string
  ) => Promise<GeneratedFolder>
  addMapping: (mapping: Mapping) => void
  getAssetsPath: () => string[]
  cleanPlugins: () => void
  addPlugin: (plugin: ProjectPlugin) => void
  getStrategy: () => ProjectStrategy
  updateStrategy: (strategy: ProjectStrategy) => void
}

export interface GeneratorFactoryParams {
  mappings?: Mapping[]
  plugins?: ComponentPlugin[]
  postprocessors?: PostProcessor[]
  variation?: StyleVariation
  strictHtmlWhitespaceSensitivity?: boolean
  standaloneHtmlComponents?: boolean
  /**
   * Plain CSS output only: an element's own styles are written under its class
   * twice (`.title.title`), the weight the Next export and the editor give
   * them. A project export asks for it; the bare component generator does not,
   * because the editor's AI code view reads its selectors one class at a time.
   */
  doubleElementClass?: boolean
}

export type ComponentGeneratorInstance = (params?: GeneratorFactoryParams) => ComponentGenerator

export interface HTMLComponentGenerator extends ComponentGenerator {
  addExternalComponents: (params: {
    externals: Record<string, ComponentUIDL>
    options: GeneratorOptions
  }) => void
}
export type HTMLComponentGeneratorInstance = (
  params?: GeneratorFactoryParams
) => HTMLComponentGenerator

export interface ProjectStrategy {
  id: string
  style?: StyleVariation
  components: {
    generator: ComponentGeneratorInstance
    plugins?: ComponentPlugin[]
    postprocessors?: PostProcessor[]
    mappings?: Mapping[]
    module?: {
      generator: ComponentGeneratorInstance
      plugins?: ComponentPlugin[]
      postprocessors?: PostProcessor[]
      mappings?: Mapping[]
    }
    path: string[]
    options?: ProjectStrategyComponentOptions
  }
  pages: {
    generator: ComponentGeneratorInstance
    plugins?: ComponentPlugin[]
    postprocessors?: PostProcessor[]
    mappings?: Mapping[]
    module?: {
      generator: ComponentGeneratorInstance
      plugins?: ComponentPlugin[]
      postprocessors?: PostProcessor[]
      mappings?: Mapping[]
    }
    path: string[]
    options?: ProjectStrategyPageOptions
  }
  projectStyleSheet?: {
    generator: ComponentGeneratorInstance
    plugins?: ComponentPlugin[]
    postprocessors?: PostProcessor[]
    mappings?: Mapping[]
    path: string[]
    fileName: string
    importFile?: boolean
  }
  router?: {
    generator: ComponentGeneratorInstance
    plugins?: ComponentPlugin[]
    postprocessors?: PostProcessor[]
    mappings?: Mapping[]
    path: string[]
    fileName?: string
  }
  entry?: {
    postprocessors?: PostProcessor[]
    mappings?: Mapping[]
    path: string[]
    fileName?: string
    chunkGenerationFunction?: (
      uidl: ProjectUIDL,
      options: EntryFileOptions
    ) => Record<string, ChunkDefinition[]>
    options?: {
      appRootOverride?: string
      customTags?: CustomTag[]
      customHeadContent?: string
    }
  }
  static: {
    prefix?: string
    path: string[]
  }
  framework?: {
    config?: {
      fileName: string
      fileType: string
      path: string[]
      generator?: ComponentGeneratorInstance
      plugins?: ComponentPlugin[]
      postprocessors?: PostProcessor[]
      configContentGenerator?: (options: FrameWorkConfigOptions) => ConfigGeneratorResult
      isGlobalStylesDependent?: boolean
    }
    externalStyles?: {
      // All the css imports from importDefinitions are moved to the file in this destination
      fileName: string
      fileType: string
    }
    replace?: {
      fileName: string
      fileType: string
      path: string[]
      isGlobalStylesDependent?: boolean
      replaceFile: (
        files: GeneratedFolder,
        dependencies: Record<string, string>,
        fileName: string,
        fileType: string
      ) => { file: GeneratedFile; dependencies: Record<string, string> }
    }
  }
  resources?: {
    path: string[]
  }
}

export interface ConfigGeneratorResult {
  chunks: Record<string, ChunkDefinition[]>
  dependencies: Record<string, string>
}

export interface FrameWorkConfigOptions {
  fileName: string
  fileType: string
  dependencies: Record<string, string>
  globalStyles?: {
    path: string
    sheetName: string
    isGlobalStylesDependent?: boolean
  }
}

export interface CustomTag {
  tagName: string
  targetTag: string
  content?: string
  attributes?: Attribute[]
}

export interface Attribute {
  attributeKey: string
  attributeValue?: string
}

export interface ProjectStrategyComponentOptions {
  createFolderForEachComponent?: boolean
  customComponentFileName?: (name?: string, options?: UIDLPageOptions) => string // only used when createFolderForEachComponent is true
  customStyleFileName?: (name?: string) => string
  customTemplateFileName?: (name?: string) => string
  excludeFiles?: boolean
}

export type ProjectStrategyPageOptions = ProjectStrategyComponentOptions & {
  useFileNameForNavigation?: boolean
}

export interface EntryFileOptions {
  assets?: GeneratorOptions['assets']
  appRootOverride?: string
  customTags?: CustomTag[]
  customHeadContent: string
}

export interface GeneratedFolder {
  name: string
  files: GeneratedFile[]
  subFolders: GeneratedFolder[]
}

export type FileLocation = 'remote' | 'project'
export type FileEncoding = 'base64' | 'utf8' | 'binary'

export interface GeneratedFile {
  name: string
  content: string
  contentEncoding?: FileEncoding
  fileType?: string
  location?: FileLocation
  status?: string
  path?: string[]
}

/**
 * Interfaces used in the publishers
 */
export type PublisherFactory<T, U> = (configuration?: Partial<T>) => U

export interface Publisher<T, U> {
  publish: (options?: T) => Promise<PublisherResponse<U>>
  getProject: () => GeneratedFolder | void
  setProject: (project: GeneratedFolder) => void
}

export interface PublisherFactoryParams {
  project?: GeneratedFolder
}
export interface PublisherResponse<T> {
  success: boolean
  payload?: T
}

export interface VercelDeployResponse {
  id: string
  url: string
  alias: string[]
  readyState?: string
  passwordProtection?: string
}

export interface VercelDeleteProject {
  projectSlug: string
  accessToken: string
  teamId?: string
}

/**
 * Interfaces used in the packers
 */

export interface AssetsDefinition {
  assets: GeneratedFile[]
  path?: string[]
}

export interface RemoteTemplateDefinition {
  provider: 'github'
  owner: string
  repo: string
  auth?: ServiceAuth
}

export interface ServiceAuth {
  basic?: {
    username: string
    password: string
  }
  token?: string
}

export interface PrettierFormatOptions {
  printWidth?: number
  tabWidth?: number
  useTabs?: boolean
  semi?: boolean
  singleQuote?: boolean
  jsxSingleQuote?: boolean
  trailingComma?: 'none' | 'es5' | 'all'
  bracketSpacing?: boolean
  jsxBracketSameLine?: boolean
  arrowParens?: 'avoid' | 'always'
  rangeStart?: number
  rangeEnd?: number
}

// Generation and packing interfaces (previously in teleport-code-generator)

interface PublisherOptions {
  accessToken?: string
  outputPath?: string
  projectSlug?: string
  domainAlias?: string // used by the vercel publisher
  createProjectFolder?: boolean // used only by the disk publisher
}

interface GithubOptions {
  authMeta?: ServiceAuth
  repositoryOwner?: string
  repository?: string
  masterBranch?: string
  commitBranch?: string
  commitMessage?: string
}

interface VercelOptions {
  accessToken?: string
  projectSlug?: string
  domainAlias?: string // used by the Vercel publisher
  individualUpload?: boolean
  framework?: string
}

export interface PackerOptions {
  projectType: ProjectType
  publisher?: PublisherType
  publishOptions?: GithubOptions | VercelOptions | PublisherOptions
  assets?: GeneratedFile[]
  plugins?: ProjectPlugin[]
  assetsFolder?: string[]
  excludeGlobalsFromHTMLComponents?: boolean
  strictHtmlWhitespaceSensitivity?: boolean
  standaloneHtmlComponents?: boolean
  excludeHtmlComponentFiles?: boolean
  generateSitemap?: boolean
  targetLocale?: string
}

export interface GenerateOptions {
  componentType?: ComponentType
  styleVariation?: StyleVariation
  plugins?: ComponentPlugin[]
}

export enum ReactStyleVariation {
  InlineStyles = 'Inline Styles',
  CSSModules = 'CSS Modules',
  CSS = 'CSS',
  StyledComponents = 'Styled Components',
  StyledJSX = 'Styled JSX',
  ReactJSS = 'React JSS',
}

export enum ReactNativeStyleVariation {
  InlineStyles = 'Inline Styles',
  StyledComponents = 'Styled Components',
}

export enum PublisherType {
  DISK = 'Disk',
  ZIP = 'Zip',
  VERCEL = 'Vercel',
  NETLIFY = 'Netlify',
  GITHUB = 'Github',
  CODESANDBOX = 'CodeSandbox',
}

export enum ProjectType {
  REACT = 'React',
  NEXT = 'Next',
  VUE = 'Vue',
  NUXT = 'Nuxt',
  ANGULAR = 'Angular',
  HTML = 'HTML',
}

/**
 * What a downloaded project plays, per export. The editor reads this to tell
 * users honestly what a download carries, so a capability is added HERE in the
 * change that builds it: an editor installing an older generator finds no entry
 * and keeps its old warnings, and one installing a newer generator stops
 * warning about what now works, with nobody remembering to flip a banner.
 *
 * `conditions`: `runtime` re-evaluates an element's rendering condition as the
 * visitor interacts (the static HTML export through its `tq-state.js`, for the
 * conditions, clicks, tab workflows and state classes it compiles);
 * `first-load` shows each element as the page first loads.
 */
export interface ExportPlayback {
  motion: boolean
  conditions: 'runtime' | 'first-load'
}

export const EXPORT_PLAYBACK: Record<ProjectType, ExportPlayback> = {
  [ProjectType.NEXT]: { motion: true, conditions: 'runtime' },
  [ProjectType.HTML]: { motion: true, conditions: 'runtime' },
  [ProjectType.REACT]: { motion: false, conditions: 'runtime' },
  [ProjectType.VUE]: { motion: false, conditions: 'runtime' },
  [ProjectType.NUXT]: { motion: false, conditions: 'runtime' },
  [ProjectType.ANGULAR]: { motion: false, conditions: 'runtime' },
}

export enum ComponentType {
  REACT = 'React',
  VUE = 'Vue',
  ANGULAR = 'Angular',
  HTML = 'HTML',
}

export const DefaultStyleVariation: Record<ComponentType, StyleVariation | null> = {
  [ComponentType.REACT]: ReactStyleVariation.CSSModules,
  [ComponentType.VUE]: null,
  [ComponentType.ANGULAR]: null,
  [ComponentType.HTML]: null,
}

export type StyleVariation = ReactStyleVariation | ReactNativeStyleVariation

// The last two types are used by the teleport-code-generator package

export type PackProjectFunction = (
  projectUIDL: ProjectUIDL,
  options: PackerOptions
) => Promise<PublisherResponse<unknown>>

export type GenerateComponentFunction = (
  componentUIDL: ComponentUIDL,
  options: GenerateOptions
) => Promise<CompiledComponent>

export type ElementsLookup = Record<string, { count: number; nextKey: string }>
