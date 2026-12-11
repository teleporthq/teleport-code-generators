import {
  ProjectPlugin,
  ProjectPluginStructure,
  ProjectUIDL,
  ProjectStrategy,
  FileType,
  UIDLAuthentication,
  UIDLWorkflowEdge,
  UIDLWorkflowNode,
} from '@teleporthq/teleport-types'
import { DataExposure, TableAccess, UIDLUtils } from '@teleporthq/teleport-shared'
import {
  splitIntoSegments,
  resolveNodeExecutionEnv,
  redactServerNodeConfig,
} from './segment-splitter'
import { isFireAndForgetSegment } from './await-result'
import { collectSegmentStateKeys } from './segment-context-needs'
import { ADMIN_CUSTOM_NODES_MODULE, collectAdminModuleCustomNodeIds } from './custom-node-modules'
import {
  generateServerSegmentAPIRoute,
  generateStreamingServerSegmentAPIRoute,
  generateCronAPIRoute,
  generateWebhookWorkflowAPIRoute,
  getAPIRouteFileName,
  getCronRouteFileName,
  getWebhookRouteFileName,
  getWebhookRoutePath,
  hasStreamingAINode,
} from './api-route-generator'
import { generateWorkflowAuthHelperFile } from './workflow-auth-generator'
import { generatePageAccessGuardModule } from './page-access-guard-generator'
import {
  generateSubscriberAccessHelperModule,
  generateSubscriberAccessRoute,
  hasSubscriberOnlyPages,
  resolveCustomProductPageRoutes,
  resolveProductDetailsRoute,
  resolveSubscriptionFallbackRoute,
} from './subscriber-access-route-generator'
import { collectSecrets, collectSecretReferenceEnvNames } from './secret-collector'
import {
  collectUsedNodeTypes,
  projectUsesRealtime,
  collectUsedRealtimeActionTypes,
} from './graph-utils'
import { nodeRegistry } from './nodes'
import { resolveHandlerEntryName } from './nodes/types'
import { generateClientRuntimeCode, generateSharedRuntimeUtilsCode } from './executor-generator'
import { generateServerRuntimeCode } from './server-runtime-code'
import { buildSegmentTrust } from './segment-trust'
import { assertSegmentRouteGates, assertWorkflowPublishGates } from './publish-refusals'
import { assertProjectCodeIsSecure } from './project-code-scanner'
import { escapeSlackMessageBindingsInWorkflows } from './slack-message-values'
import {
  generateRealtimeServerHelperCode,
  generateRealtimeClientCode,
  generateRealtimeTokenRoute,
  generateRealtimeJoinRoute,
  generateRealtimeLeaveRoute,
  generateRealtimeMessageRoute,
  generateRealtimeEventRoute,
  generateRealtimeChannelsListRoute,
  generateRealtimeChannelsMembersRoute,
  projectCallsRealtimeRoute,
} from './realtime-generator'
import {
  generateAuthDbHealthFile,
  generateAuthErrorMessagesFile,
  generateAuthOptionsFile,
  generateHashPasswordFile,
  generateNextAuthRouteFile,
  generateSignupRouteFile,
  generateMiddlewareFile,
  generateSessionProviderWrapper,
  generateNextAuthUrlGuardModule,
  getDatabaseDriverDependencies,
  resolveSignupFields,
} from './auth-generator'
import {
  collectWorkflowNodeConfigs,
  emitPasswordAuthFiles,
  resetEmailSenderOf,
  resetLinkOf,
} from './password-reset-route-generator'
import { ensureSessionRevocationModule } from './session-revocation-generator'
import { generateInvoiceFiles, resolveInvoiceDataSource } from './invoice'
import { ensureSentEmailLogModule, hasEmailSendingNodeType } from './sent-email-log'
import { ensureWebhookDeliveryLeaseModule } from './webhook-delivery-lease'
import { ensureSecurityRuntimeModule } from './security-runtime'
import {
  generateAccountProfilePhotoRoute,
  PROFILE_PHOTO_UPLOAD_FOLDER,
  workflowsUploadIntoFolder,
} from './account-profile-photo-route-generator'
import {
  generateProductOptionFilesRoute,
  PRODUCT_OPTION_UPLOAD_FOLDER,
} from './product-option-files-route-generator'
import { declareVercelFunctionsWhereRequired } from './vercel-functions'
import { ensureEmailLocaleModule, resolveEmailLocaleConfig } from './email-locale'
import { workflowUtilsImportLine, workflowUtilsRequireLine } from './workflow-utils-alias'
import { generateWebhookFiles } from './webhook-generator'
import {
  ensurePaymentDriversModule,
  isPaymentWebhookConfig,
  readWebhookPaymentProvider,
  resolveStorePaymentDriverIds,
} from './payments'
import type { PaymentDriverId } from './payments/payment-drivers-scope'
import {
  needsDataAPIRoute,
  generateDataAPIRoute,
  dataAPIRouteRecordsLowStock,
} from './data-api-route-generator'
import {
  generateAccountDeleteRoute,
  accountDeleteRouteDependencies,
} from './account-delete-route-generator'
import {
  readLocalizedEmailTemplates,
  transactionalEmailDependencies,
} from './transactional-email-code'
import {
  needsRuntimeStorageRoute,
  generateRuntimeStorageUploadRoute,
} from './runtime-storage-generator'
import { rewriteLowStockCustomHandlers } from './ecommerce-customhandler-rewriter'
import { generateBookingCalendarFeedFiles } from './booking-calendar-feed-route-generator'
import {
  collectAutomationWorkflows,
  hasAutomationsBus,
  isAutomationWorkflow,
} from './automations/automations-scope'
import { generateAutomationFiles } from './automations/automations-project-plugin'
import { declareCronSecretEnv } from './cron-request-verification'
import { ensureAppEventsModule } from './automations/app-events-source'
import {
  DEFAULT_ORDER_DETAILS_PREFIX,
  resolveOrderDetailsRoutePrefix,
} from './ecommerce/order-details-route'
import { newsletterSignupSubscribes } from './newsletter/newsletter-scope'

// Resolves the auth IDENTITY (users) table from the UIDL auth tables. Getting
// this wrong is a security hole (the /api/data guard only protects this table),
// so it prefers the table that stores credentials (an email/login column AND a
// password column), then a conventionally-named users table, then the first
// non-auxiliary table.
export const resolveAuthUsersTableName = (
  authentication:
    | { enabled?: boolean; tables?: Record<string, Array<{ name?: string }>> }
    | undefined
): string | undefined => {
  if (!authentication?.enabled) {
    return undefined
  }
  // No declared tables still means the auth options' own `users` table, which
  // is where the session's role is read from — leaving it unguarded would let
  // a browser write that role.
  const tables = authentication.tables || {}
  const names = Object.keys(tables)
  if (names.length === 0) {
    return 'users'
  }
  const cols = (n: string) => (tables[n] || []).map((c) => (c.name || '').toLowerCase())
  const has = (n: string, re: RegExp) => cols(n).some((c) => re.test(c))
  const identity = names.find(
    (n) =>
      has(n, /^(email|e_mail|username|user_name|login|user_email)$/) &&
      has(n, /pass(word)?|pwd|password_hash|hashed_password/)
  )
  if (identity) {
    return identity
  }
  const named = names.find((n) => /^(app_)?users?$|^members?$|^customers?$|^accounts?$/i.test(n))
  if (named) {
    return named
  }
  const AUX = /token|session|verification|reset|oauth|provider|magic|otp|account_link/i
  const nonAux = names.find((n) => !AUX.test(n))
  return nonAux || names[0]
}

// The first node of the given type's config across all workflows + custom nodes
// (there is one per project in practice — e.g. the profile page's delete
// workflow, or the sign-up workflow). Used to bake a node's email
// provider/sender/body into a generated route.
const findWorkflowNodeConfigByType = (
  workflows: { workflows?: unknown; customNodes?: unknown } | undefined,
  nodeType: string
): Record<string, unknown> | null => {
  if (!workflows) {
    return null
  }
  const scan = (nodes: unknown): Record<string, unknown> | null => {
    if (!Array.isArray(nodes)) {
      return null
    }
    for (const node of nodes as Array<{ type?: string; config?: Record<string, unknown> }>) {
      if (node && node.type === nodeType) {
        return node.config || {}
      }
    }
    return null
  }
  const groups = [workflows.workflows, workflows.customNodes]
  for (const group of groups) {
    if (group && typeof group === 'object') {
      for (const entry of Object.values(group as Record<string, { nodes?: unknown }>)) {
        const found = scan(entry?.nodes)
        if (found) {
          return found
        }
      }
    }
  }
  return null
}

// The env-var name behind a node-config credential, whether it is stored as a
// bare env-var string or a project-secret reference object.
const extractSecretEnvName = (value: unknown): string => {
  if (typeof value === 'string') {
    return value
  }
  const ref = value as { content?: { referenceType?: string; id?: string } } | null
  if (ref && ref.content && ref.content.referenceType === 'secret' && ref.content.id) {
    return ref.content.id
  }
  return ''
}

const EVENT_HANDLER_ATTR_RE = /^on[A-Z]/

// UIDL `attrs` can only hold data, never functions, so an `on*`-named attr
// (e.g. a stray `onClick: ""` authored by the element generator) can never be a
// valid listener. Emitted verbatim it becomes `onClick=""` in JSX and React
// throws `func.apply is not a function` on the first click — and its presence
// used to block the workflow trigger from being wired onto the element.
// Behavior belongs in `events` and workflow triggers; strip these attrs before
// any component is emitted.
export const stripEventHandlerAttrs = (uidl: ProjectUIDL): void => {
  const scrubComponent = (component: ProjectUIDL['root'] | undefined) => {
    if (!component?.node) {
      return
    }
    UIDLUtils.traverseElements(component.node, (element) => {
      if (!element.attrs) {
        return
      }
      for (const attrName of Object.keys(element.attrs)) {
        if (EVENT_HANDLER_ATTR_RE.test(attrName)) {
          console.warn(
            `[event-attr] ${component.name || 'component'}: attr \`${attrName}\` on element ` +
              `\`${
                element.name || element.elementType
              }\` is not a valid listener and was removed. ` +
              'Element behavior must use `events` or a workflow trigger.'
          )
          delete element.attrs[attrName]
        }
      }
    })
  }
  scrubComponent(uidl.root)
  Object.values(uidl.components || {}).forEach(scrubComponent)
}

const workflowContextRef = (nodeId: string, path: string[]) => ({
  type: 'workflowContext',
  nodeId,
  path,
})

const NEWSLETTER_ACCOUNT_SWITCH_OFF = 'Newsletter · Switch Off From The Account'
const NEWSLETTER_UNSUBSCRIBE_RECORD = 'Record The Unsubscribe'
const NEWSLETTER_ACCOUNT_FETCH = 'Fetch The Signed-In Person'
const NEWSLETTER_UNSUBSCRIBE_UPDATE = 'Unsubscribe The Signed-In Person'
const NEWSLETTER_TIMESTAMP = 'Note The Time'
const NEWSLETTER_SWITCH_OFF_STATE = 'Show The Switch Off'
const NEWSLETTER_EVENT_INPUTS = 'Build The Unsubscribe Event'

const NEWSLETTER_EVENT_INPUTS_CODE = [
  'function customHandler(params) {',
  '  var named = params && params.length ? params[params.length - 1] || {} : {};',
  '  var id = named.id == null ? "" : String(named.id);',
  '  var email = named.email == null ? "" : String(named.email);',
  '  var stamp = named.timestamp == null ? "" : String(named.timestamp);',
  '  var time = stamp ? new Date(stamp).getTime() : Date.now();',
  '  if (!isFinite(time)) { time = Date.now(); }',
  '  return {',
  '    entityId: id,',
  '    actor: email,',
  '    dedupe: id + ":" + Math.floor(time / 60000),',
  '    subscriber: { email: email, consent: false },',
  '  };',
  '}',
].join('\n')

const hasStepLabel = (node: UIDLWorkflowNode, label: string): boolean =>
  node.label === label || node.name === label || node.builderLabel === label

const edgeId = (source: string, target: string): string => `${source}-${target}`

const ensureEdge = (edges: UIDLWorkflowEdge[], source: string, target: string): void => {
  if (edges.some((edge) => edge.source === source && edge.target === target)) {
    return
  }
  edges.push({ id: edgeId(source, target), source, target })
}

const setRecordParam = (
  record: UIDLWorkflowNode,
  key: string,
  value: ReturnType<typeof workflowContextRef>
): void => {
  const params = record.config.parameters
  if (!Array.isArray(params)) {
    return
  }
  const entry = params.find(
    (item) => item && typeof item === 'object' && (item as { key?: unknown }).key === key
  ) as { key: string; value?: unknown } | undefined
  if (entry) {
    entry.value = value
  } else {
    params.push({ key, value })
  }
}

const repairNewsletterAccountUnsubscribeEvents = (uidl: ProjectUIDL): void => {
  const workflows = uidl.workflows?.workflows || {}
  Object.values(workflows).forEach((workflow) => {
    if (!workflow || workflow.name !== NEWSLETTER_ACCOUNT_SWITCH_OFF) {
      return
    }
    const nodes = workflow.nodes || []
    const edges = workflow.edges || []
    const findNode = (type: string, label: string) =>
      nodes.find((node) => node.type === type && hasStepLabel(node, label))
    const account = findNode('account-get-current', NEWSLETTER_ACCOUNT_FETCH)
    const update = findNode('data-update-item', NEWSLETTER_UNSUBSCRIBE_UPDATE)
    const record = findNode('general-custom-node', NEWSLETTER_UNSUBSCRIBE_RECORD)
    if (!account || !update || !record || !Array.isArray(record.config.parameters)) {
      return
    }
    const eventType = record.config.parameters.find(
      (param) =>
        param && typeof param === 'object' && (param as { key?: unknown }).key === 'eventType'
    ) as { value?: unknown } | undefined
    if (eventType?.value !== 'newsletter-unsubscribed') {
      return
    }

    const timestamp = findNode('general-custom-js', NEWSLETTER_TIMESTAMP)
    if (timestamp) {
      timestamp.config.params = {}
    }

    let eventInputs = findNode('general-custom-js', NEWSLETTER_EVENT_INPUTS)
    if (!eventInputs) {
      eventInputs = {
        id: `${record.id}-event-inputs`,
        type: 'general-custom-js',
        label: NEWSLETTER_EVENT_INPUTS,
        config: {},
        executionEnv: 'server',
        stepNumber: record.stepNumber,
      }
      const recordIndex = nodes.indexOf(record)
      if (recordIndex >= 0) {
        nodes.splice(recordIndex, 0, eventInputs)
      } else {
        nodes.push(eventInputs)
      }
    }
    eventInputs.config = {
      code: NEWSLETTER_EVENT_INPUTS_CODE,
      context: 'server',
      params: {
        id: workflowContextRef(update.id, ['id']),
        email: workflowContextRef(update.id, ['email']),
        timestamp: timestamp ? workflowContextRef(timestamp.id, ['value']) : '',
      },
    }

    const off = findNode('state-update-local-state', NEWSLETTER_SWITCH_OFF_STATE)
    const redirected = edges.filter(
      (edge) =>
        edge.target === record.id &&
        edge.source !== eventInputs!.id &&
        (!off || edge.source === off.id)
    )
    redirected.forEach((edge) => {
      edge.target = eventInputs!.id
    })
    if (!edges.some((edge) => edge.target === eventInputs!.id) && off) {
      ensureEdge(edges, off.id, eventInputs.id)
    }
    ensureEdge(edges, eventInputs.id, record.id)

    setRecordParam(record, 'entityId', workflowContextRef(eventInputs.id, ['entityId']))
    setRecordParam(record, 'dedupeSubject', workflowContextRef(eventInputs.id, ['dedupe']))
    setRecordParam(record, 'actor', workflowContextRef(eventInputs.id, ['actor']))
    setRecordParam(record, 'subscriber', workflowContextRef(eventInputs.id, ['subscriber']))
  })
}

export class NextWorkflowProjectPlugin implements ProjectPlugin {
  private static INLINE_HANDLED_NODE_TYPES = new Set([
    'general-if-statement',
    'general-switch',
    'general-loop',
    'general-parallel',
  ])
  async runBefore(structure: ProjectPluginStructure): Promise<ProjectPluginStructure> {
    const { uidl, strategy } = structure

    stripEventHandlerAttrs(uidl)
    repairNewsletterAccountUnsubscribeEvents(uidl)

    // The workflow gates, before any code is emitted (publish-refusals.ts, the
    // one list the editor's AI tools check against too), in order:
    // - SECURITY NET — parameterize raw-SQL interpolations before ANY config is
    //   emitted. Rewrites each `{{ name }}` value token in a data-node's `query` /
    //   `rawQueryUserPart` into a positional `$N` placeholder and moves the bound
    //   value into the sibling params array, so the value binds via
    //   `client.query(sql, params)` and never reaches the SQL text. Throws (aborts
    //   generation) on an interpolation that cannot be safely bound — refusing to
    //   ship injectable SQL. Runs FIRST so the security gate below sees final SQL.
    // - Codegen-time security gate. Throws CodegenSecurityError if any
    //   `general-custom-js` body references a protected platform secret
    //   or uses an obvious sandbox-escape primitive. Backstop for the GUI
    //   and services-worker static checks.
    // - A push to every subscriber, or a step on any stored file, never sits on
    //   a route any visitor can call (see public-step-guards.ts).
    assertWorkflowPublishGates(uidl.workflows, uidl.authentication)
    // The author code a page runs on the server beside its workflows: state
    // mapping functions and the expressions Next prerenders (project-code-scanner.ts).
    assertProjectCodeIsSecure(uidl)

    if (uidl.workflows) {
      const pageRouteMap = this.buildPageRouteMap(uidl, strategy)

      // CUSTOM NODES are walked alongside workflows. They used to be skipped,
      // so a `navigation-go-to-page` inside a shared custom node reached
      // `custom-nodes.js` still carrying its raw page id and the runtime fell
      // through to `targetPage.staticUrl` — the mapper's best guess, which is
      // '/home' for the home page even though Next serves it at '/', and which
      // keeps pointing at a page the user has since DELETED. Both 404.
      const goToPageNodes: Array<{ config: Record<string, any> }> = []
      const nodeOwners = [uidl.workflows.workflows, uidl.workflows.customNodes]
      for (const owner of nodeOwners) {
        for (const entry of Object.values(owner || {}) as any[]) {
          for (const node of entry?.nodes || []) {
            if (node.type === 'navigation-go-to-page' && node.config?.pageId) {
              goToPageNodes.push(node)
            }
          }
        }
      }

      const unresolvedPageIds = new Set<string>()
      for (const node of goToPageNodes) {
        const resolved = pageRouteMap[node.config.pageId]
        if (resolved) {
          node.config.pageId = resolved
        } else {
          // The page id isn't in the route map (e.g. an auth page like
          // sign-in registered outside routeDef/authPages). The mapper
          // already stamped the real route on `targetPage.staticUrl`, so
          // prefer that over leaving a raw page id that 404s at runtime.
          const staticUrl = (node.config.targetPage as { staticUrl?: unknown } | undefined)
            ?.staticUrl
          if (typeof staticUrl === 'string' && staticUrl.charAt(0) === '/') {
            node.config.pageId = staticUrl
          } else {
            unresolvedPageIds.add(node.config.pageId)
          }
        }
      }

      if (unresolvedPageIds.size > 0) {
        const defaultRouteUrl = this.getDefaultRouteUrl(uidl, strategy)
        if (defaultRouteUrl !== null) {
          const mappedValues = new Set(Object.values(pageRouteMap))
          if (!mappedValues.has(defaultRouteUrl)) {
            for (const pid of unresolvedPageIds) {
              pageRouteMap[pid] = defaultRouteUrl
            }
            for (const node of goToPageNodes) {
              if (unresolvedPageIds.has(node.config.pageId)) {
                node.config.pageId = pageRouteMap[node.config.pageId]
              }
            }
          }
        }
      }
    }

    // Every app with server routes carries an app secret, with authentication
    // or without: it keys the signatures on server results relayed between
    // workflow steps and the internal-call token, and it is the credential
    // server code presents to its own data, invoice and notification routes.
    // Keyed from '' those are values anyone can compute, so the runtime
    // refuses them all without one. The deploy worker replaces this default
    // with the project's own secret.
    if (uidl.globals && hasServerRoutes(uidl)) {
      uidl.globals.env = uidl.globals.env || {}
      if (!uidl.globals.env.NEXTAUTH_SECRET) {
        uidl.globals.env.NEXTAUTH_SECRET = randomSecretHex()
      }
    }

    if (uidl.globals?.env) {
      // Declared empty beside the app secret, never random: the deploy worker
      // rotates the secret only for a build that declares this line, and
      // writes the secret it replaced here (see previousNewsletterTokenKey).
      if (
        typeof uidl.globals.env.NEXTAUTH_SECRET === 'string' &&
        typeof uidl.globals.env.NEXTAUTH_SECRET_PREVIOUS !== 'string'
      ) {
        uidl.globals.env.NEXTAUTH_SECRET_PREVIOUS = ''
      }
      const oauthCredentialKeys = collectOAuthCredentialEnvKeys(uidl.authentication)
      for (const key of Object.keys(uidl.globals.env)) {
        uidl.globals.env[key] = resolveAuthEnvValue(key, uidl.globals.env[key], oauthCredentialKeys)
      }
    }

    // Repair AI-generated customHandler nodes that hard-code values the
    // merchant configures via the e-commerce settings (low-stock
    // threshold, alert email payload). Must run BEFORE the segment
    // splitter / generator pipeline so the rewritten code lands in the
    // emitted segment files. See `ecommerce-customhandler-rewriter.ts`
    // for the patterns we recognise and the settings we source.
    rewriteLowStockCustomHandlers(uidl)

    return structure
  }

  async runAfter(structure: ProjectPluginStructure): Promise<ProjectPluginStructure> {
    const { uidl, files, dependencies } = structure

    // Every app with server routes carries the shared security runtime its
    // routes require (`utils/security-runtime.js`): the visitor's address,
    // constant-time compare, durable rate limits, generic client errors.
    if (hasServerRoutes(uidl)) {
      ensureSecurityRuntimeModule(structure)
    }

    // Automations (workflows started by a business event), and whether the
    // in-app event bus is generated for them: the routes that record or wake
    // business events (signup, account deletion, the data API, a server-side
    // signup) carry that code only then.
    const automationWorkflows = collectAutomationWorkflows(uidl.workflows)
    // Only with a database the queue runs on: without one no bus is generated
    // (generateAutomationFiles says why).
    const withAutomations = hasAutomationsBus(uidl)

    const hasAuthentication = uidl.authentication && uidl.authentication.enabled
    if (hasAuthentication) {
      this.generateAuthFiles(uidl.authentication, structure, withAutomations)
    }

    // The bookings' calendar feeds do not depend on any workflow, so they are
    // emitted before the early return for a project without workflows.
    generateBookingCalendarFeedFiles(structure)

    if (!uidl.workflows || !uidl.workflows.workflows) {
      if (uidl.invoiceSettings?.enabled) {
        const { dataSourceType, dataSourceConfig } = resolveInvoiceDataSource(structure)
        generateInvoiceFiles(uidl.invoiceSettings, structure, dataSourceType, dataSourceConfig)

        // The generated /api/invoices/generate route uploads the rendered PDF
        // to the runtime-storage worker via uploadInvoicePdfToRuntimeStorage.
        // Register the env vars here too — this early-return path would
        // otherwise bypass the env registration block lower down.
        if (!uidl.globals.env) {
          uidl.globals.env = {}
        }
        if (!uidl.globals.env.RUNTIME_STORAGE_URL) {
          uidl.globals.env.RUNTIME_STORAGE_URL = ''
        }
        if (!uidl.globals.env.RUNTIME_STORAGE_API_KEY) {
          uidl.globals.env.RUNTIME_STORAGE_API_KEY = ''
        }
        if (!uidl.globals.env.RUNTIME_STORAGE_PROJECT_ID) {
          uidl.globals.env.RUNTIME_STORAGE_PROJECT_ID = ''
        }
      }

      ensurePaymentDriversModule(structure, resolveStorePaymentDriverIds(uidl, []))
      generateWebhookFiles(structure, uidl.invoiceSettings)

      if (hasAuthentication) {
        this.injectSessionProviderIntoApp(structure)
      }
      declareVercelFunctionsWhereRequired(files, dependencies)
      return structure
    }

    // A Slack message bound whole to a value is escaped like a chip (slack-message-values.ts).
    escapeSlackMessageBindingsInWorkflows(uidl.workflows)
    const allWorkflows = uidl.workflows.workflows
    const customNodes = uidl.workflows.customNodes || {}
    const usedNodeTypes = collectUsedNodeTypes(uidl.workflows)
    // Automations run in their own handler modules, which carry their nodes'
    // handlers: the shared client and server handler files leave them out.
    let handlerFileNodeTypes = usedNodeTypes
    if (automationWorkflows.length > 0) {
      const browserAndRouteWorkflows: typeof allWorkflows = {}
      for (const [id, wf] of Object.entries(allWorkflows)) {
        if (!isAutomationWorkflow(wf)) {
          browserAndRouteWorkflows[id] = wf
        }
      }
      handlerFileNodeTypes = collectUsedNodeTypes({
        ...uidl.workflows,
        workflows: browserAndRouteWorkflows,
      })
    }

    // Server routes that run a mail-sending node require the sent-email
    // ledger module (see generateNodeHandlersForSegment).
    if (hasEmailSendingNodeType(usedNodeTypes)) {
      ensureSentEmailLogModule(structure)
    }

    // Routes that run a payment node or verify a payment webhook require the
    // store's payment drivers (see generatePaymentDriversPreamble).
    ensurePaymentDriversModule(structure, resolveStorePaymentDriverIds(uidl, usedNodeTypes))

    files.set('workflow-runtime-utils', {
      path: ['utils', 'workflows'],
      files: [
        {
          name: 'runtime-utils',
          fileType: FileType.JS,
          content: generateSharedRuntimeUtilsCode({
            emailLocales: resolveEmailLocaleConfig(uidl),
          }),
        },
      ],
    })

    files.set('workflow-client-runtime', {
      path: ['utils', 'workflows'],
      files: [
        {
          name: 'runtime',
          fileType: FileType.JS,
          content: generateClientRuntimeCode(),
        },
      ],
    })

    const clientHandlerCode = this.generateNodeHandlerFile(handlerFileNodeTypes, 'client')
    if (clientHandlerCode) {
      files.set('workflow-client-handlers', {
        path: ['utils', 'workflows'],
        files: [
          {
            name: 'node-handlers-client',
            fileType: FileType.JS,
            content: clientHandlerCode,
          },
        ],
      })
    }

    // Set true the moment we emit ANY route that bakes an auth policy, so the
    // shared guard file is emitted iff at least one route actually imports it.
    const routeHasPolicy = (p: any): boolean =>
      !!p && (p.requiresAuth || p.userScoped || p.serverOnly)
    let anyGuardedRouteEmitted = false

    // Build server segment info for custom nodes so they can call server-side API routes
    const customNodeServerUrls: Record<string, Record<string, string>> = {}
    if (Object.keys(customNodes).length > 0) {
      for (const [cnId, cn] of Object.entries(customNodes) as Array<[string, any]>) {
        const pseudoWorkflow = {
          nodes: cn.nodes || [],
          edges: cn.edges || [],
          trigger: { type: 'manual' },
        } as any
        const cnSegments = splitIntoSegments(pseudoWorkflow)
        const cnServerSegments = cnSegments.filter((s) => s.env === 'server')
        if (cnServerSegments.length > 0) {
          customNodeServerUrls[cnId] = {}
          // The same list, in the same order, the custom node's runner hands its
          // inner custom-js nodes as `params`.
          const cnGraph = {
            id: cnId,
            nodes: cn.nodes || [],
            edges: cn.edges || [],
            segments: cnSegments,
          }
          for (const seg of cnServerSegments) {
            const routeOptions = {
              customNodeIds: (cn.nodes || []).map((n: any) => n.id),
              trust: buildSegmentTrust(seg, cnGraph),
              customNodes,
            }
            assertSegmentRouteGates(seg, routeOptions.trust, {
              owner: cn.name || cnId,
              graphNodes: cn.nodes || [],
              protection: cn.protection,
              staffRoles: TableAccess.resolveStaffRoles(uidl.authentication),
            })
            const isStreaming = hasStreamingAINode(seg)
            if (routeHasPolicy(cn.protection)) {
              anyGuardedRouteEmitted = true
            }
            const apiContent = isStreaming
              ? generateStreamingServerSegmentAPIRoute(
                  seg,
                  cn.name || cnId,
                  cn.protection,
                  routeOptions
                )
              : generateServerSegmentAPIRoute(seg, cn.name || cnId, cn.protection, routeOptions)
            const fileName = getAPIRouteFileName(cnId, seg.id, cn.name || cnId)
            customNodeServerUrls[cnId][seg.id] = `/api/workflows/${fileName}`
            files.set(`workflow-api-cn-${cnId}-${seg.id}`, {
              path: ['pages', 'api', 'workflows'],
              files: [
                {
                  name: fileName,
                  fileType: FileType.JS,
                  content: apiContent,
                },
              ],
            })
          }
        }
      }

      // Nodes only the admin pages call get their own module, which only the
      // pages that call them import (see custom-node-modules.ts).
      const adminModuleIds = collectAdminModuleCustomNodeIds(customNodes)
      const customNodeCode =
        adminModuleIds.size > 0
          ? this.generateCustomNodesFile(customNodes, customNodeServerUrls, {
              exclude: adminModuleIds,
            })
          : this.generateCustomNodesFile(customNodes, customNodeServerUrls)
      files.set('workflow-custom-nodes', {
        path: ['utils', 'workflows'],
        files: [
          {
            name: 'custom-nodes',
            fileType: FileType.JS,
            content: customNodeCode,
          },
        ],
      })
      if (adminModuleIds.size > 0) {
        files.set('workflow-custom-nodes-admin', {
          path: ['utils', 'workflows'],
          files: [
            {
              name: ADMIN_CUSTOM_NODES_MODULE,
              fileType: FileType.JS,
              content: this.generateCustomNodesFile(customNodes, customNodeServerUrls, {
                only: adminModuleIds,
              }),
            },
          ],
        })
      }
    }

    let hasServerSegments = Object.keys(customNodeServerUrls).length > 0

    // Track which payment providers are already handled by a workflow-driven
    // webhook (event-webhook-received + webhookConfig) so we can skip the
    // legacy hard-coded webhook emission for those providers below.
    const webhookProvidersOwnedByWorkflows = new Set<PaymentDriverId>()

    for (const workflow of Object.values(allWorkflows) as any[]) {
      // An automation runs in a handler module of the in-app event bus
      // (generateAutomationFiles below), through the server runtime.
      if (isAutomationWorkflow(workflow)) {
        if (withAutomations) {
          hasServerSegments = true
        }
        continue
      }

      if (workflow.trigger.type === 'event-cron-triggered') {
        // A cron route runs its whole graph on the server through the same
        // runtime and handler file a server segment uses, so an app whose only
        // server work is a cron still needs them.
        hasServerSegments = true
        // The route refuses every request not signed with these keys; the
        // deploy fills them in (see cron-request-verification.ts).
        declareCronSecretEnv(uidl)
        const cronContent = generateCronAPIRoute(workflow, customNodes, { withAutomations })
        const cronFileName = getCronRouteFileName(workflow)
        files.set(`workflow-cron-${workflow.id}`, {
          path: ['pages', 'api', 'workflows'],
          files: [
            {
              name: cronFileName,
              fileType: FileType.JS,
              content: cronContent,
            },
          ],
        })
        continue
      }

      if (workflow.trigger.type === 'event-webhook-received' && workflow.webhookConfig) {
        hasServerSegments = true
        const webhookContent = generateWebhookWorkflowAPIRoute(workflow, customNodes, {
          withAutomations,
        })
        const webhookFileName = getWebhookRouteFileName(workflow)
        const webhookPath = getWebhookRoutePath(workflow)
        files.set(`workflow-webhook-${workflow.id}`, {
          path: webhookPath,
          files: [
            {
              name: webhookFileName,
              fileType: FileType.JS,
              content: webhookContent,
            },
          ],
        })

        // The provider this webhook handles, so the legacy hard-coded emission
        // (webhook-generator.ts) is skipped for it.
        const ownedProvider = readWebhookPaymentProvider(workflow.webhookConfig)
        if (ownedProvider) {
          webhookProvidersOwnedByWorkflows.add(ownedProvider)
        }
        // A payment webhook runs one delivery at a time; its route requires the lease.
        if (isPaymentWebhookConfig(workflow.webhookConfig)) {
          ensureWebhookDeliveryLeaseModule(structure)
        }

        // signatureSecret may arrive as either a bare env-var-name string or a
        // DynamicNode {type:'dynamic', content:{referenceType:'secret', id:'NAME'}}.
        // Extract the underlying env-var name in both cases so the project
        // correctly pre-registers it in .env / .env.example.
        if (workflow.webhookConfig.signatureSecret) {
          const rawSecret = workflow.webhookConfig.signatureSecret as unknown
          let secretEnvName = ''
          if (typeof rawSecret === 'string') {
            secretEnvName = rawSecret
          } else if (rawSecret && typeof rawSecret === 'object') {
            const anyVal = rawSecret as {
              type?: string
              content?: { referenceType?: string; id?: string }
            }
            if (
              anyVal.type === 'dynamic' &&
              anyVal.content &&
              anyVal.content.referenceType === 'secret' &&
              typeof anyVal.content.id === 'string'
            ) {
              secretEnvName = anyVal.content.id
            }
          }
          if (secretEnvName) {
            if (!uidl.globals.env) {
              uidl.globals.env = {}
            }
            if (!uidl.globals.env[secretEnvName]) {
              uidl.globals.env[secretEnvName] = ''
            }
          }
        }
        continue
      }

      const segments = splitIntoSegments(workflow)
      const serverSegments = segments.filter((s) => s.env === 'server')
      const workflowGraph = {
        id: workflow.id,
        triggerNodeId: workflow.trigger?.nodeId,
        nodes: workflow.nodes || [],
        edges: workflow.edges || [],
        segments,
      }

      for (const serverSeg of serverSegments) {
        hasServerSegments = true
        const isStreaming = hasStreamingAINode(serverSeg)
        if (routeHasPolicy(workflow.protection)) {
          anyGuardedRouteEmitted = true
        }
        const routeOptions = { trust: buildSegmentTrust(serverSeg, workflowGraph), customNodes }
        assertSegmentRouteGates(serverSeg, routeOptions.trust, {
          owner: workflow.name || workflow.id,
          graphNodes: workflow.nodes || [],
          protection: workflow.protection,
          staffRoles: TableAccess.resolveStaffRoles(uidl.authentication),
        })
        const apiContent = isStreaming
          ? generateStreamingServerSegmentAPIRoute(
              serverSeg,
              workflow.name,
              workflow.protection,
              routeOptions
            )
          : generateServerSegmentAPIRoute(
              serverSeg,
              workflow.name,
              workflow.protection,
              routeOptions
            )
        const fileName = getAPIRouteFileName(workflow.id, serverSeg.id, workflow.name)

        files.set(`workflow-api-${workflow.id}-${serverSeg.id}`, {
          path: ['pages', 'api', 'workflows'],
          files: [
            {
              name: fileName,
              fileType: FileType.JS,
              content: apiContent,
            },
          ],
        })
      }
    }

    if (automationWorkflows.length > 0) {
      // The fallback prefix means the project has no order details page to link.
      const orderPagePrefix = resolveOrderDetailsRoutePrefix(uidl)
      generateAutomationFiles(structure, automationWorkflows, {
        customNodes,
        usersTable: resolveAuthUsersTableName(uidl.authentication) || 'users',
        orderPagePrefix: orderPagePrefix === DEFAULT_ORDER_DETAILS_PREFIX ? null : orderPagePrefix,
      })
    }

    if (hasServerSegments) {
      files.set('workflow-server-runtime', {
        path: ['utils', 'workflows'],
        files: [
          {
            name: 'server-runtime',
            fileType: FileType.JS,
            content: generateServerRuntimeCode({
              withSessionRevocation: uidl.authentication?.enabled === true,
            }),
          },
        ],
      })

      // Shared stateless auth guard, emitted only when at least one emitted
      // route actually bakes a protection policy (so the file is never orphaned).
      // Enforcement is baked per-route as `const __WF_AUTH`; this file is the one
      // runtime that reads the session cookie via getToken.
      if (anyGuardedRouteEmitted) {
        files.set('workflow-auth-guard', {
          path: ['utils', 'workflows'],
          files: [
            {
              name: 'workflow-auth',
              fileType: FileType.JS,
              content: generateWorkflowAuthHelperFile({
                withSubscriberAccess:
                  uidl.authentication?.enabled === true &&
                  hasSubscriberOnlyPages(uidl.authentication),
                // The session reader checks revocation only with authentication.
                withSessionRevocation: uidl.authentication?.enabled === true,
              }),
            },
          ],
        })
      }

      const serverHandlerCode = this.generateNodeHandlerFile(handlerFileNodeTypes, 'server')
      if (serverHandlerCode) {
        files.set('workflow-server-handlers', {
          path: ['utils', 'workflows'],
          files: [
            {
              name: 'node-handlers-server',
              fileType: FileType.JS,
              content: serverHandlerCode,
            },
          ],
        })
      }
    }

    if (needsDataAPIRoute(usedNodeTypes)) {
      // Resolve the actual IDENTITY (users) table, not just the first auth-table
      // key. Getting this wrong is a security hole: the /api/data guard only
      // protects AUTH_USERS_TABLE, so if it points at an auxiliary table like
      // `password_reset_tokens`, the real `users` table is left mutable
      // unauthenticated. The identity table is the one storing credentials
      // (an email/login column AND a password column).
      const authUsersTableName = resolveAuthUsersTableName(uidl.authentication)
      // Low-stock auto-fire: the data-api wakes up the
      // /api/ecommerce/low-stock-alert endpoint on the place-order
      // workflow's stock-check SELECT. Both flags are sourced from
      // the ecommerce settings so the data-api short-circuits when
      // the merchant turned the feature off — no detection cost
      // when stock management isn't even configured.
      const ecom = uidl.ecommerceSettings
      const lowStockAlertsEnabled = !!(
        ecom &&
        ecom.stockManagement &&
        ecom.stockManagementConfig?.lowStockAlerts &&
        ecom.stockManagementConfig?.lowStockAlertConfig?.provider
      )
      const lowStockThreshold =
        typeof ecom?.stockManagementConfig?.lowStockThreshold === 'number'
          ? ecom.stockManagementConfig.lowStockThreshold
          : 5
      const dataAPIRouteOptions = {
        authUsersTableName,
        lowStockAlertsEnabled,
        lowStockThreshold,
        withAutomations,
        // Who reads and changes other customers' records (Task 1, owner scope).
        staffRoles: TableAccess.resolveStaffRoles(uidl.authentication),
        // Who reads which table from a browser (Task 1, exposure).
        dataExposure: DataExposure.resolveDataExposure(uidl),
        managedDataSourceIds: DataExposure.managedDataSourceIds(uidl),
      }
      // The low-stock events are recorded through utils/app-events.js.
      if (dataAPIRouteRecordsLowStock(dataAPIRouteOptions)) {
        ensureAppEventsModule(structure, withAutomations)
      }
      files.set('workflow-data-api-route', {
        path: ['pages', 'api', 'data'],
        files: [
          {
            name: '[...params]',
            fileType: FileType.JS,
            content: generateDataAPIRoute(dataAPIRouteOptions),
          },
        ],
      })
    }

    // Dedicated route backing the terminal `account-delete-current` node: it runs
    // the account-deletion DB transaction + farewell email server-side. The
    // farewell email's provider/sender/body are baked from the node config (the
    // credential is read from env at runtime; its placeholder is registered by the
    // generic secret-reference walk above).
    if (uidl.authentication?.enabled && usedNodeTypes.has('account-delete-current')) {
      const deleteConfig =
        findWorkflowNodeConfigByType(uidl.workflows, 'account-delete-current') || {}
      const providerNodeType =
        typeof deleteConfig.emailProvider === 'string' ? deleteConfig.emailProvider : ''
      const emailProvider = providerNodeType.startsWith('email-')
        ? providerNodeType.slice('email-'.length)
        : ''
      const emailSecretEnvName =
        extractSecretEnvName(deleteConfig.apiKey) || extractSecretEnvName(deleteConfig.serverToken)

      ensureEmailLocaleModule(structure)
      files.set('account-delete-current-route', {
        path: ['pages', 'api', 'account'],
        files: [
          {
            name: 'delete-current',
            fileType: FileType.JS,
            content: generateAccountDeleteRoute({
              authUsersTableName: resolveAuthUsersTableName(uidl.authentication),
              emailProvider,
              fromEmail: typeof deleteConfig.from === 'string' ? deleteConfig.from : '',
              fromName: typeof deleteConfig.fromName === 'string' ? deleteConfig.fromName : '',
              emailSecretEnvName,
              emailSubject: typeof deleteConfig.subject === 'string' ? deleteConfig.subject : '',
              emailBodyHtml: typeof deleteConfig.body === 'string' ? deleteConfig.body : '',
              localizedTemplates: readLocalizedEmailTemplates(deleteConfig.localizedTemplates),
              siteName: uidl.name || '',
              deletedEmailPattern:
                typeof deleteConfig.deletedEmailPattern === 'string'
                  ? deleteConfig.deletedEmailPattern
                  : undefined,
              withAutomations,
            }),
          },
        ],
      })

      const providerDeps = accountDeleteRouteDependencies(emailProvider)
      for (const [pkg, version] of Object.entries(providerDeps)) {
        if (!dependencies[pkg]) {
          dependencies[pkg] = version
        }
      }
      // A configured provider means the route records its sends.
      if (Object.keys(providerDeps).length > 0) {
        ensureSentEmailLogModule(structure)
      }
    }

    // The account form files new profile photos in their own storage folder;
    // this route deletes the photo a saved change replaced, when no account
    // still shows it.
    if (
      uidl.authentication?.enabled &&
      workflowsUploadIntoFolder(uidl.workflows, PROFILE_PHOTO_UPLOAD_FOLDER)
    ) {
      files.set('account-profile-photo-route', {
        path: ['pages', 'api', 'account'],
        files: [
          {
            name: 'profile-photo',
            fileType: FileType.JS,
            content: generateAccountProfilePhotoRoute({
              authUsersTableName: resolveAuthUsersTableName(uidl.authentication),
            }),
          },
        ],
      })
    }

    // A shopper's option files are uploaded by the add to cart into their own
    // folder; this route deletes those the cart did not take.
    if (workflowsUploadIntoFolder(uidl.workflows, PRODUCT_OPTION_UPLOAD_FOLDER)) {
      files.set('product-option-files-route', {
        path: ['pages', 'api', 'ecommerce'],
        files: [
          {
            name: 'option-files',
            fileType: FileType.JS,
            content: generateProductOptionFilesRoute(),
          },
        ],
      })
    }

    if (needsRuntimeStorageRoute(usedNodeTypes)) {
      files.set('runtime-storage-upload-route', {
        path: ['pages', 'api', 'runtime-storage'],
        files: [
          {
            name: 'upload',
            fileType: FileType.JS,
            content: generateRuntimeStorageUploadRoute({
              withSessionRevocation: uidl.authentication?.enabled === true,
            }),
          },
        ],
      })
    }

    // Runtime-storage env vars are needed whenever something in the generated
    // project will talk to the runtime-storage worker. Today that is either:
    //  - a workflow uses a file-storage-* node (uses /api/runtime-storage/upload), OR
    //  - invoice generation is enabled (server-side /api/invoices/generate uploads
    //    the rendered PDF directly via uploadInvoicePdfToRuntimeStorage). The
    //    invoice path does NOT add a file-storage-upload node to the UIDL, so it
    //    would otherwise be missed by needsRuntimeStorageRoute.
    const needsRuntimeStorageEnv =
      needsRuntimeStorageRoute(usedNodeTypes) || Boolean(uidl.invoiceSettings?.enabled)
    if (needsRuntimeStorageEnv) {
      if (!uidl.globals.env) {
        uidl.globals.env = {}
      }
      if (!uidl.globals.env.RUNTIME_STORAGE_URL) {
        uidl.globals.env.RUNTIME_STORAGE_URL = ''
      }
      if (!uidl.globals.env.RUNTIME_STORAGE_API_KEY) {
        uidl.globals.env.RUNTIME_STORAGE_API_KEY = ''
      }
      if (!uidl.globals.env.RUNTIME_STORAGE_PROJECT_ID) {
        uidl.globals.env.RUNTIME_STORAGE_PROJECT_ID = ''
      }
    }

    const secrets = collectSecrets(uidl.workflows)
    if (secrets.length > 0) {
      if (!uidl.globals.env) {
        uidl.globals.env = {}
      }
      for (const secret of secrets) {
        uidl.globals.env[secret.envVarName] = secret.value
      }
    }

    // Node-config credentials stored as project-secret references (SMS/AI/
    // integration/email keys, etc.) are pre-registered as
    // `teleporthq.secrets.<KEY>` placeholders so the deploy step resolves each
    // from the project secret store. The runtime resolves the reference object
    // to `process.env[<KEY>]` (see resolveSecret in executor-generator.ts).
    // Wrapped defensively: a malformed workflow must never abort generation.
    try {
      const secretReferenceEnvNames = collectSecretReferenceEnvNames(uidl.workflows)
      if (secretReferenceEnvNames.length > 0) {
        if (!uidl.globals.env) {
          uidl.globals.env = {}
        }
        for (const envName of secretReferenceEnvNames) {
          if (envName && !uidl.globals.env[envName]) {
            uidl.globals.env[envName] = `teleporthq.secrets.${envName}`
          }
        }
      }
    } catch (_secretRefErr) {
      // Non-fatal: the project still generates; only the placeholder
      // pre-registration is skipped if something is unexpectedly shaped.
    }

    if (usedNodeTypes.has('payment-charge-user')) {
      if (!uidl.globals.env) {
        uidl.globals.env = {}
      }
      if (!uidl.globals.env.STRIPE_SECRET_KEY) {
        uidl.globals.env.STRIPE_SECRET_KEY = ''
      }
      if (!uidl.globals.env.PAYPAL_CLIENT_ID) {
        uidl.globals.env.PAYPAL_CLIENT_ID = ''
      }
      if (!uidl.globals.env.PAYPAL_CLIENT_SECRET) {
        uidl.globals.env.PAYPAL_CLIENT_SECRET = ''
      }
      // No PAYPAL_ENV — the runtime detects sandbox vs live from the
      // credentials themselves (see `paypalAuthenticate` in
      // payment-charge-user.ts) and caches the result.
    }

    // Generation-time diagnostics for workflows that will be silently dropped
    // by the per-page/per-component routing (getRelevantWorkflows).
    ;(Object.values(allWorkflows) as any[]).forEach((wf: any) => {
      const trigger = wf?.trigger
      if (!trigger) {
        return
      }
      if (trigger.type === 'event-page-loaded' && trigger.scope === 'page') {
        const cfg = trigger.config || {}
        const hasSelectedPages = Array.isArray(cfg.selectedPages) && cfg.selectedPages.length > 0
        if (cfg.allPages !== true && !cfg.pageId && !hasSelectedPages) {
          console.warn(
            `[teleport-plugin-next-workflows] Workflow "${
              wf.name || wf.id
            }" (event-page-loaded) has no page scoping (pageId / selectedPages / allPages) - skipping code generation for it. Re-save the trigger and pick a page or "All pages".`
          )
        }
      }
      if (trigger.scope === 'component') {
        const cfg = trigger.config || {}
        if (!cfg.componentId && !cfg.componentName) {
          console.warn(
            `[teleport-plugin-next-workflows] Workflow "${wf.name || wf.id}" (${
              trigger.type
            }) is component-scoped but has no componentId/componentName - it will not match any component and is skipped. Re-save the trigger binding in the editor.`
          )
        }
      }
    })

    const globalWorkflows = (Object.values(allWorkflows) as any[]).filter(
      (wf: any) =>
        wf.trigger.scope === 'global' &&
        wf.trigger.type !== 'event-cron-triggered' &&
        wf.trigger.type !== 'event-webhook-received' &&
        !isAutomationWorkflow(wf)
    )

    if (globalWorkflows.length > 0) {
      const globalWorkflowCode = this.generateGlobalWorkflowsHook(globalWorkflows, customNodes)
      files.set('workflow-global-hook', {
        path: ['utils', 'workflows'],
        files: [
          {
            name: 'global-workflows',
            fileType: FileType.JS,
            content: globalWorkflowCode,
          },
        ],
      })

      this.injectGlobalWorkflowsIntoApp(structure)
    }

    dependencies['node-fetch'] = '^2.7.0'

    this.collectNodeDependencies(usedNodeTypes, dependencies)

    if (projectUsesRealtime(uidl.workflows)) {
      this.generateRealtimeFiles(structure)
    }

    if (uidl.invoiceSettings?.enabled) {
      const { dataSourceType, dataSourceConfig } = resolveInvoiceDataSource(structure)
      generateInvoiceFiles(uidl.invoiceSettings, structure, dataSourceType, dataSourceConfig)
    }

    generateWebhookFiles(structure, uidl.invoiceSettings, {
      skipProviders: webhookProvidersOwnedByWorkflows,
    })

    // Toast is now pure DOM-based, no React provider component needed

    if (hasAuthentication) {
      this.injectSessionProviderIntoApp(structure)
    }

    declareVercelFunctionsWhereRequired(files, dependencies)
    return structure
  }

  private injectToasterIntoApp(structure: ProjectPluginStructure): void {
    const { files } = structure

    let appFile: any = null
    for (const [key, record] of files.entries()) {
      if (key === '_app' || key.includes('_app')) {
        appFile = record.files?.find(
          (f: any) => f.name === '_app' && (f.fileType === 'js' || f.fileType === 'tsx')
        )
        if (appFile) {
          break
        }
      }
    }

    if (!appFile || typeof appFile.content !== 'string') {
      return
    }
    if (appFile.content.includes('Toaster')) {
      return
    }

    let content = appFile.content

    const importStatement = `import { Toaster } from 'sonner';\n`
    const firstImportIdx = content.indexOf('import ')
    if (firstImportIdx >= 0) {
      content = content.slice(0, firstImportIdx) + importStatement + content.slice(firstImportIdx)
    } else {
      content = importStatement + content
    }

    const returnMatch = content.match(/return\s*\(\s*/)
    if (returnMatch && returnMatch.index !== undefined) {
      const afterReturn = returnMatch.index + returnMatch[0].length
      const restContent = content.slice(afterReturn)
      const closingParenIdx = findMatchingClosingParen(restContent)
      if (closingParenIdx >= 0) {
        const innerJSX = restContent.slice(0, closingParenIdx)
        const afterClosing = restContent.slice(closingParenIdx)
        content =
          content.slice(0, afterReturn) + `<>${innerJSX}<Toaster richColors /></>` + afterClosing
      }
    }

    appFile.content = content
  }

  private generateRealtimeFiles(structure: ProjectPluginStructure): void {
    const { uidl, files, dependencies } = structure

    dependencies.ably = '^2.6.0'

    if (!uidl.globals.env) {
      uidl.globals.env = {}
    }
    if (!uidl.globals.env.REALTIME_SERVER_URL) {
      uidl.globals.env.ablyE_SERVER_URL = ''
    }
    if (!uidl.globals.env.REALTIME_SERVER_API_KEY) {
      uidl.globals.env.REALTIME_SERVER_API_KEY = ''
    }

    files.set('realtime-server-helper', {
      path: ['utils', 'realtime'],
      files: [
        {
          name: 'server',
          fileType: FileType.JS,
          content: generateRealtimeServerHelperCode(uidl.workflows, {
            withSessionRevocation: uidl.authentication?.enabled === true,
          }),
        },
      ],
    })

    files.set('realtime-client', {
      path: ['utils', 'realtime'],
      files: [
        {
          name: 'client',
          fileType: FileType.JS,
          content: generateRealtimeClientCode(),
        },
      ],
    })

    files.set('realtime-api-token', {
      path: ['pages', 'api', 'realtime'],
      files: [
        {
          name: 'token',
          fileType: FileType.JS,
          content: generateRealtimeTokenRoute(),
        },
      ],
    })

    files.set('realtime-api-join', {
      path: ['pages', 'api', 'realtime'],
      files: [
        {
          name: 'join',
          fileType: FileType.JS,
          content: generateRealtimeJoinRoute(),
        },
      ],
    })

    files.set('realtime-api-leave', {
      path: ['pages', 'api', 'realtime'],
      files: [
        {
          name: 'leave',
          fileType: FileType.JS,
          content: generateRealtimeLeaveRoute(),
        },
      ],
    })

    const usedRealtimeActions = collectUsedRealtimeActionTypes(uidl.workflows)

    if (projectCallsRealtimeRoute(uidl.workflows, 'message')) {
      files.set('realtime-api-message', {
        path: ['pages', 'api', 'realtime'],
        files: [
          {
            name: 'message',
            fileType: FileType.JS,
            content: generateRealtimeMessageRoute(),
          },
        ],
      })
    }

    if (projectCallsRealtimeRoute(uidl.workflows, 'event')) {
      files.set('realtime-api-event', {
        path: ['pages', 'api', 'realtime'],
        files: [
          {
            name: 'event',
            fileType: FileType.JS,
            content: generateRealtimeEventRoute(),
          },
        ],
      })
    }

    if (usedRealtimeActions.has('realtime-list-channels')) {
      files.set('realtime-api-channels-list', {
        path: ['pages', 'api', 'realtime', 'channels'],
        files: [
          {
            name: 'list',
            fileType: FileType.JS,
            content: generateRealtimeChannelsListRoute(),
          },
        ],
      })
    }

    if (usedRealtimeActions.has('realtime-list-channel-members')) {
      files.set('realtime-api-channels-members', {
        path: ['pages', 'api', 'realtime', 'channels'],
        files: [
          {
            name: 'members',
            fileType: FileType.JS,
            content: generateRealtimeChannelsMembersRoute(),
          },
        ],
      })
    }
  }

  private collectNodeDependencies(
    usedNodeTypes: Set<string>,
    dependencies: Record<string, string>
  ): void {
    usedNodeTypes.forEach((nodeType) => {
      const generator = nodeRegistry[nodeType]
      if (!generator || !generator.dependencies) {
        return
      }

      for (const [pkg, version] of Object.entries(generator.dependencies)) {
        if (!dependencies[pkg]) {
          dependencies[pkg] = version
        }
      }
    })
  }

  private injectGlobalWorkflowsIntoApp(structure: ProjectPluginStructure): void {
    const { files } = structure

    // Find the _app file in the files Map
    let appFile: any = null

    for (const [key, record] of files.entries()) {
      if (key === '_app' || key.includes('_app')) {
        appFile = record.files?.find(
          (f: any) => f.name === '_app' && (f.fileType === 'js' || f.fileType === 'tsx')
        )
        if (appFile) {
          break
        }
      }
    }

    if (!appFile || typeof appFile.content !== 'string') {
      return
    }

    const importStatement = `import { useGlobalWorkflows } from '../utils/workflows/global-workflows';\n`
    const hookCall = `  useGlobalWorkflows();\n`

    if (appFile.content.includes('useGlobalWorkflows')) {
      return
    }

    let content = appFile.content
    if (!content.includes(importStatement.trim())) {
      const firstImportIdx = content.indexOf('import ')
      if (firstImportIdx >= 0) {
        content = content.slice(0, firstImportIdx) + importStatement + content.slice(firstImportIdx)
      } else {
        content = importStatement + content
      }
    }

    const fnBodyMatch = content.match(/function\s+MyApp\s*\([^)]*\)\s*\{/)
    if (fnBodyMatch && fnBodyMatch.index !== undefined) {
      const insertPos = fnBodyMatch.index + fnBodyMatch[0].length
      content = content.slice(0, insertPos) + '\n' + hookCall + content.slice(insertPos)
    }

    appFile.content = content
  }

  private generateNodeHandlerFile(usedNodeTypes: Set<string>, env: 'client' | 'server'): string {
    const handlers: string[] = []
    const exportNames: string[] = []

    usedNodeTypes.forEach((nodeType) => {
      if (NextWorkflowProjectPlugin.INLINE_HANDLED_NODE_TYPES.has(nodeType)) {
        return
      }

      const generator = nodeRegistry[nodeType]
      if (!generator) {
        return
      }

      const nodeEnv = generator.executionEnv
      const isRelevant = nodeEnv === env || nodeEnv === 'universal'

      if (!isRelevant) {
        return
      }

      if (env === 'server' && generator.generateServerHandler) {
        // utils/workflows/node-handlers-server.js: two levels below the project root.
        handlers.push(generator.generateServerHandler({ relativePrefix: '../..' }))
      } else {
        handlers.push(generator.generateHandler())
      }
      exportNames.push(nodeType)
    })

    if (handlers.length === 0) {
      return ''
    }

    // Inline each handler as its `module.exports` map value inside a
    // self-invoking function that returns the handler's entry-point, rather
    // than emitting separate top-level `async function <name>` declarations
    // plus a map that references them by name. `handlers` and `exportNames`
    // are populated together in the loop above, so `handlers[index]` is
    // exactly the handler for `exportNames[index]`.
    //
    // Why the IIFE (not a bare inline expression): a handler is NOT always a
    // single function expression. AI nodes emit shared provider utils
    // (`var __ai_… = …`) BEFORE their entry function, and payment/rate-limiter
    // nodes append helper functions AFTER it. Splicing such a multi-statement
    // string directly as an object-literal value (`'ai-custom-prompt': var … `)
    // is a SyntaxError. Wrapping in `(function () { <handler>; return <fn>; })()`
    // runs every statement in an isolated scope and yields the entry function as
    // the value — so single- AND multi-statement handlers are both valid.
    //
    // Why not top-level declarations + a name reference: that forward-reference
    // shape is fragile in production. If a bundler/minifier drops a single-use
    // declaration (or a handler's emitted name ever drifts from its
    // `nodeType`-derived key), the map is left referencing an undefined
    // identifier — `ReferenceError: <name> is not defined` at MODULE-EVAL time,
    // which fails the Next.js/Vercel build during "Collecting page data". The
    // returned identifier is derived from the same `t` that keys the map and is
    // defined by the handler string right above the `return`, so there is no
    // cross-statement forward reference to dangle. The entry-function naming
    // contract (`handlerToString(fn)` preserves `fn.name`, and every handler
    // names its entry `nodeType.replace(/-/g, '_')`) is enforced by
    // node-handler-file-inline-map.test.ts across the whole node registry.
    //
    // That contract holds for the handler's OWN source (checked below via
    // resolveHandlerEntryName), but not necessarily for the RUNTIME name a
    // caller's bundler assigns it. Handlers built from `handlerToString(fn)`
    // embed `fn.toString()` — a snapshot of whatever `fn` was actually named
    // at the moment it's read. When this package is bundled and minified by a
    // consumer (e.g. teleport-gui's browser packer worker, built with
    // Next.js/Terser), the minifier freely renames `fn`'s declaration: nothing
    // in the bundle calls it by name, only `.toString()` reads it at runtime,
    // which is invisible to the minifier. The naive
    // `nodeType.replace(/-/g, '_')` name would then reference an identifier
    // that no longer exists in the embedded source — a Vercel-only
    // "Collecting page data" ReferenceError, since local dev never runs a
    // minifier. resolveHandlerEntryName reads the name the source text
    // ACTUALLY declares instead of assuming it matches the convention.
    const entries = exportNames
      .map((t, index) => {
        const source = handlers[index].trim()
        const entryFn = resolveHandlerEntryName(source, t)
        return `  '${t}': (function () {\n${source}\nreturn ${entryFn};\n})()`
      })
      .join(',\n')

    // Bound before the map so a handler can reach the runtime's helpers by the
    // shared alias (see workflow-utils-alias.ts).
    return `// Auto-generated workflow node handlers (${env})
${workflowUtilsRequireLine('./runtime-utils')}

module.exports = {
${entries}
};
`
  }

  private getDefaultRouteUrl(uidl: ProjectUIDL, strategy: ProjectStrategy): string | null {
    const routeDef = uidl.root?.stateDefinitions?.route
    if (!routeDef?.values || !routeDef.defaultValue) {
      return null
    }
    const defaultEntry = routeDef.values.find((rv: any) => rv.value === routeDef.defaultValue)
    if (!defaultEntry) {
      return null
    }
    if (defaultEntry.pageOptions?.navLink) {
      return defaultEntry.pageOptions.navLink
    }
    return '/'
  }

  private buildPageRouteMap(uidl: ProjectUIDL, strategy: ProjectStrategy): Record<string, string> {
    const map: Record<string, string> = {}
    const routeDef = uidl.root?.stateDefinitions?.route
    const useFileNameForNavigation = strategy.pages?.options?.useFileNameForNavigation ?? false

    if (routeDef?.values) {
      const defaultValue = routeDef.defaultValue
      for (const routeValue of routeDef.values as any[]) {
        if (!routeValue.pageId) {
          continue
        }
        if (routeValue.pageOptions?.fallback) {
          continue
        }
        const isHome = routeValue.value === defaultValue
        const navLink = routeValue.pageOptions?.navLink
        if (navLink) {
          map[routeValue.pageId] = navLink
        } else if (isHome) {
          map[routeValue.pageId] = '/'
        } else {
          const pageName = routeValue.value.toString()
          const fileName = pageName.replace(/\s+/g, '-').toLowerCase()
          map[routeValue.pageId] = '/' + (useFileNameForNavigation ? fileName : pageName)
        }
      }
    }

    const auth = (uidl as any).authentication
    if (auth?.authPages) {
      for (const authPage of Object.values(auth.authPages) as any[]) {
        if (authPage.pageId && authPage.route && !map[authPage.pageId]) {
          map[authPage.pageId] = authPage.route
        }
      }
    }

    return map
  }

  /**
   * `emit.only`: the nodes of `custom-nodes-admin.js`, whose registry starts
   * from the shared module's so their nested calls still resolve.
   * `emit.exclude`: the nodes left out of the shared module. Every node is
   * emitted when `emit` is absent. `customNodes` is always the full set, so
   * nested lookups (segment state keys) see every node.
   */
  private generateCustomNodesFile(
    customNodes: Record<string, any>,
    customNodeServerUrls: Record<string, Record<string, string>>,
    emit?: { only?: Set<string>; exclude?: Set<string> }
  ): string {
    const functions: string[] = []
    const emitted = Object.keys(customNodes).filter(
      (id) => (!emit?.only || emit.only.has(id)) && !(emit?.exclude && emit.exclude.has(id))
    )

    for (const id of emitted) {
      const cn = customNodes[id]
      const safeId = id.replace(/[^a-zA-Z0-9]/g, '_')
      // SECURITY: the custom-nodes file ships to the browser (imported as
      // `utils/workflows/custom-nodes`). Redact each server node's config down
      // to the client-safe whitelist so raw SQL / data-source config never
      // reaches the page bundle. The intrinsic node env is used here (the full
      // node list is env-agnostic); the segment loop below redacts per its own
      // resolved segment env.
      const nodesJson = JSON.stringify(
        (cn.nodes || []).map((n: any) => ({
          ...n,
          config: redactServerNodeConfig(n.config, resolveNodeExecutionEnv(n), n.type),
          // Runtime marker consumed by clientExecutableBranchNodes (client
          // runtime) so streaming on-stream/on-end branches never execute
          // server nodes (whose config was just redacted) client-side.
          executionEnv: resolveNodeExecutionEnv(n),
        }))
      )
      const edgesJson = JSON.stringify(cn.edges)
      const params = (cn.parameters || []).map((p: any) => p.key)

      // An `event-workflow-error` node in a custom node defines a rollback /
      // cleanup chain that must run when any upstream node throws. Without
      // plumbing its id into wfConfig + wrapping the segment loop in a
      // try/catch the chain is dead code (the top-level executor only looks
      // at the outer workflow's errorHandlerNodeId), so optimistic global
      // state updates would never be rolled back and toast-show error
      // notifications would never fire from inside a shared custom node.
      const errorHandlerNode = (cn.nodes || []).find(
        (n: any) => n && n.type === 'event-workflow-error'
      )
      const errorHandlerNodeId = errorHandlerNode ? errorHandlerNode.id : null

      const serverUrls = customNodeServerUrls[id]
      const hasServerSegments = serverUrls && Object.keys(serverUrls).length > 0

      if (hasServerSegments) {
        // Generate segment-based execution for custom nodes with server-side nodes
        const pseudoWorkflow = {
          nodes: cn.nodes || [],
          edges: cn.edges || [],
          trigger: { type: 'manual' },
        } as any
        const cnSegments = splitIntoSegments(pseudoWorkflow)
        const segmentsJson = JSON.stringify(
          cnSegments.map((s) => ({
            id: s.id,
            env: s.env,
            hasStreamingAI: hasStreamingAINode(s),
            // Every node in this segment runs fire-and-forget — dispatch it and
            // carry on instead of waiting for the database round trip.
            fireAndForget: isFireAndForgetSegment(s),
            // The page state an inner server segment may read — the outer
            // segment carried it this far (see segment-context-needs).
            ...(s.env === 'server'
              ? { stateKeys: collectSegmentStateKeys(s.nodes, customNodes) }
              : {}),
            nodes: s.nodes.map((n) => ({
              id: n.id,
              type: n.type,
              config: redactServerNodeConfig(n.config, s.env, n.type),
              stepNumber: n.stepNumber,
              label: n.label,
            })),
            edges: s.edges.map((e) => ({
              id: e.id,
              source: e.source,
              target: e.target,
              sourceHandle: e.sourceHandle,
              targetHandle: e.targetHandle,
              data: e.data,
            })),
          }))
        )
        const serverUrlsJson = JSON.stringify(serverUrls)

        functions.push(`
// Custom workflow node: ${cn.name || id}
// ${cn.description || ''}
// Parameters: ${params.join(', ')}
async function customNode_${safeId}(outerContext, parameters, nodeHandlers) {
  var nodes = ${nodesJson};
  var edges = ${edgesJson};
  var segments = ${segmentsJson};
  var serverUrls = ${serverUrlsJson};
  var context = Object.assign({}, outerContext);
  context.__customParams = parameters;
  context.__isInsideCustomNode = true;
  var nodeIds = nodes.map(function(n) { return n.id; });
  context.__customNodeIds = nodeIds;
  context.__previousNodeResult = null;
  var wfConfig = { customNodes: __customNodeRegistry, nodes: nodes, edges: edges${
    errorHandlerNodeId ? `, errorHandlerNodeId: '${errorHandlerNodeId}'` : ''
  } };
  var executionId = Date.now().toString();
  var streamingInfo = __runtime.findStreamingAINodes(nodes, edges);
  var handledNodeIds = {};

  try {
  for (var si = 0; si < segments.length; si++) {
    var seg = segments[si];
    if (seg.env === 'client') {
      var clientNodes = seg.nodes.filter(function(n) { return !handledNodeIds[n.id] && !(context.__skippedNodes && context.__skippedNodes[n.id]); });
      if (clientNodes.length > 0) {
        await __utils.executeNodes(clientNodes, seg.edges, context, nodeHandlers, wfConfig, null, executionId);
      }
      // After a client segment with if-statements, mark non-taken branch
      // nodes as skipped using the FULL nodes array so branches that span
      // across server/client segments are correctly skipped.
      var __cIfNodes = seg.nodes.filter(function(n) { return n.type === 'general-if-statement' && context[n.id]; });
      for (var __ci = 0; __ci < __cIfNodes.length; __ci++) {
        var __cIfNode = __cIfNodes[__ci];
        var __cIfRes = context[__cIfNode.id];
        if (typeof __cIfRes.result === 'boolean') {
          var __cSkipH = __cIfRes.result ? 'false' : 'true';
          var __cSkipEdge = edges.find(function(e) { return e.source === __cIfNode.id && e.sourceHandle === __cSkipH; });
          if (__cSkipEdge) {
            var __cSkipBranch = __utils.collectBranchNodes(__cSkipEdge.target, nodes, edges, __cIfNode.id);
            if (!context.__skippedNodes) context.__skippedNodes = {};
            for (var __csk = 0; __csk < __cSkipBranch.length; __csk++) {
              context.__skippedNodes[__cSkipBranch[__csk].id] = true;
            }
          }
        }
      }
    } else if (seg.env === 'server') {
      // Skip entire server segment if all its nodes are in __skippedNodes
      // (matches the skipping logic in executeWorkflowWithSegments)
      if (context.__skippedNodes && seg.nodes.length > 0) {
        var __allSkipped = seg.nodes.every(function(n) { return context.__skippedNodes[n.id]; });
        if (__allSkipped) continue;
      }
      var segUrl = serverUrls[seg.id];
      if (segUrl) {
        // seg.fireAndForget is static (EVERY node is a fire-and-forget data
        // node). A mixed segment stays blocking statically, but once branch
        // skipping has eliminated the awaited nodes at runtime, only
        // fire-and-forget work remains, and that case is upgraded here.
        //
        // What this does NOT decide is whether a node should have been
        // fire-and-forget in the first place. Not awaiting is safe when nothing
        // downstream reads the node's OUTPUT and nothing downstream depends on
        // the WRITE — and the second half is the one that gets missed. The
        // caller's next request is a separate round trip that can reach the
        // database first, so a row this segment was supposed to insert may not
        // exist yet when a later request references it under a foreign key.
        // Any write another request will point at must stay awaited.
        var __segLiveNodes = seg.nodes.filter(function(n) { return !(context.__skippedNodes && context.__skippedNodes[n.id]); });
        var __segIsFireAndForget = seg.fireAndForget ||
          (__segLiveNodes.length > 0 && __segLiveNodes.every(__utils.isFireAndForgetNode));
        if (__segIsFireAndForget) {
          // Nothing downstream can read this segment's output, so the visitor
          // never waits for it. The route still awaits each query before it
          // responds; we just ignore the response. A failure is logged and
          // cannot reach the custom node's error chain — the workflow has
          // already moved past this point.
          __utils.registerPendingNodePromise(
            context,
            __runtime.callServerSegment(segUrl, context, seg.stateKeys).catch(function(__ffErr) {
              console.error('[workflow] Segment "' + seg.id + '" failed (not awaited):', __ffErr);
            })
          );
          for (var __ffi = 0; __ffi < seg.nodes.length; __ffi++) {
            // A node on a branch that was not taken must stay absent from the
            // context, exactly as it would if the segment had been awaited.
            if (context.__skippedNodes && context.__skippedNodes[seg.nodes[__ffi].id]) continue;
            context[seg.nodes[__ffi].id] = null;
          }
          context.__previousNodeResult = null;
          continue;
        }
        if (seg.hasStreamingAI) {
          var streamHandled = await __runtime.callStreamingServerSegment(segUrl, context, streamingInfo, nodes, edges, nodeHandlers, wfConfig, executionId, seg.stateKeys);
          Object.assign(handledNodeIds, streamHandled);
        } else {
          var serverResults = await __runtime.callServerSegment(segUrl, context, seg.stateKeys);
          __runtime.mergeServerResults(context, serverResults);
          // Propagate non-taken if-statement branches from this server
          // segment into subsequent segments. Iterate every if-statement
          // in the segment (not just the last node), because mid-segment
          // if-statements followed by further nodes still affect
          // downstream segments.
          var segSorted = seg.nodes.slice().sort(function(a, b) { return (a.stepNumber || 0) - (b.stepNumber || 0); });
          var __segIfNodes = segSorted.filter(function(n) { return n.type === 'general-if-statement' && context[n.id]; });
          for (var __sifi = 0; __sifi < __segIfNodes.length; __sifi++) {
            var __sifNode = __segIfNodes[__sifi];
            var __sifRes = context[__sifNode.id];
            if (typeof __sifRes.result === 'boolean') {
              var __skH = __sifRes.result ? 'false' : 'true';
              var __skE = edges.find(function(e) { return e.source === __sifNode.id && e.sourceHandle === __skH; });
              if (__skE) {
                var __skNodes = __utils.collectBranchNodes(__skE.target, nodes, edges, __sifNode.id);
                if (!context.__skippedNodes) context.__skippedNodes = {};
                for (var __skI = 0; __skI < __skNodes.length; __skI++) {
                  context.__skippedNodes[__skNodes[__skI].id] = true;
                }
              }
            }
          }
          if (segSorted.length > 0 && context[segSorted[segSorted.length - 1].id]) {
            context.__previousNodeResult = context[segSorted[segSorted.length - 1].id];
          }
        }
      }
    }
    // If the last node returned __terminal, stop the segment loop
    if (context.__previousNodeResult && context.__previousNodeResult.__terminal) break;
  }
  } catch (__error) {
    if (__error && (__error.__skipErrorHandler || __error.__rateLimited)) {
      throw __error;
    }
    ${
      errorHandlerNodeId
        ? `var __firstErrorEdge = edges.filter(function(e) { return e.source === '${errorHandlerNodeId}'; })[0];
    if (__firstErrorEdge) {
      var __errorNodes = __utils.collectBranchNodes(__firstErrorEdge.target, nodes, edges, '${errorHandlerNodeId}');
      if (__errorNodes.length > 0) {
        context['${errorHandlerNodeId}'] = {
          error: { message: (__error && __error.message) || String(__error), stack: (__error && __error.stack) || '' },
          errorMessage: (__error && __error.message) || String(__error)
        };
        try {
          await __utils.executeNodes(__errorNodes, edges, context, nodeHandlers, wfConfig, null, executionId);
        } catch (__innerErr) {
          console.error('Custom workflow node error handler failed:', __innerErr);
        }
      } else {
        throw __error;
      }
    } else {
      throw __error;
    }`
        : 'throw __error;'
    }
  }

  // The custom node returns its last executed node's output. A fire-and-forget
  // node is excluded: it always stores \`null\`, so if it happens to be last it
  // would turn the whole custom node's result into null for every caller. So is
  // a node of a branch not taken: whatever a segment answered for it must never
  // stand in for the terminal of the branch that ran.
  var __returnableNodes = nodes
    .slice()
    .sort(function(a, b) { return a.stepNumber - b.stepNumber; })
    .filter(function(n) { return !__utils.isFireAndForgetNode(n); })
    .filter(function(n) { return !(context.__skippedNodes && context.__skippedNodes[n.id]); });
  var lastNodeId = null;
  for (var __ri = __returnableNodes.length - 1; __ri >= 0; __ri--) {
    if (context[__returnableNodes[__ri].id] !== undefined) { lastNodeId = __returnableNodes[__ri].id; break; }
  }
  return lastNodeId ? context[lastNodeId] : {};
}`)
      } else {
        // No server segments — simple client-only execution
        functions.push(`
// Custom workflow node: ${cn.name || id}
// ${cn.description || ''}
// Parameters: ${params.join(', ')}
async function customNode_${safeId}(outerContext, parameters, nodeHandlers) {
  var nodes = ${nodesJson};
  var edges = ${edgesJson};
  var context = Object.assign({}, outerContext);
  context.__customParams = parameters;
  context.__isInsideCustomNode = true;
  var nodeIds = nodes.map(function(n) { return n.id; });
  context.__customNodeIds = nodeIds;
  context.__previousNodeResult = null;

  var wfConfig = { customNodes: __customNodeRegistry${
    errorHandlerNodeId
      ? `, nodes: nodes, edges: edges, errorHandlerNodeId: '${errorHandlerNodeId}'`
      : ''
  } };
  var executionId = Date.now().toString();
  try {
    await __utils.executeNodes(nodes, edges, context, nodeHandlers, wfConfig, null, executionId);
  } catch (__error) {
    if (__error && (__error.__skipErrorHandler || __error.__rateLimited)) {
      throw __error;
    }
    ${
      errorHandlerNodeId
        ? `var __firstErrorEdge = edges.filter(function(e) { return e.source === '${errorHandlerNodeId}'; })[0];
    if (__firstErrorEdge) {
      var __errorNodes = __utils.collectBranchNodes(__firstErrorEdge.target, nodes, edges, '${errorHandlerNodeId}');
      if (__errorNodes.length > 0) {
        context['${errorHandlerNodeId}'] = {
          error: { message: (__error && __error.message) || String(__error), stack: (__error && __error.stack) || '' },
          errorMessage: (__error && __error.message) || String(__error)
        };
        try {
          await __utils.executeNodes(__errorNodes, edges, context, nodeHandlers, wfConfig, null, executionId);
        } catch (__innerErr) {
          console.error('Custom workflow node error handler failed:', __innerErr);
        }
      } else {
        throw __error;
      }
    } else {
      throw __error;
    }`
        : 'throw __error;'
    }
  }

  // The custom node returns its last executed node's output. A fire-and-forget
  // node is excluded: it always stores \`null\`, so if it happens to be last it
  // would turn the whole custom node's result into null for every caller. So is
  // a node of a branch not taken: whatever a segment answered for it must never
  // stand in for the terminal of the branch that ran.
  var __returnableNodes = nodes
    .slice()
    .sort(function(a, b) { return a.stepNumber - b.stepNumber; })
    .filter(function(n) { return !__utils.isFireAndForgetNode(n); })
    .filter(function(n) { return !(context.__skippedNodes && context.__skippedNodes[n.id]); });
  var lastNodeId = null;
  for (var __ri = __returnableNodes.length - 1; __ri >= 0; __ri--) {
    if (context[__returnableNodes[__ri].id] !== undefined) { lastNodeId = __returnableNodes[__ri].id; break; }
  }
  return lastNodeId ? context[lastNodeId] : {};
}`)
      }
    }

    const hasAnyServerSegments = emitted.some(
      (id) => !!customNodeServerUrls[id] && Object.keys(customNodeServerUrls[id]).length > 0
    )
    const registryEntries = emitted
      .map(
        (id) => `__customNodeRegistry['${id}'] = customNode_${id.replace(/[^a-zA-Z0-9]/g, '_')};`
      )
      .join('\n')
    const registryStart = emit?.only
      ? `// Loaded only by the pages that call these nodes. The registry starts from
// the shared module's, so a nested call to a shared node still resolves.
var __customNodeRegistry = Object.assign({}, require('./custom-nodes'));`
      : 'var __customNodeRegistry = {};'

    return `// Auto-generated custom workflow nodes
var __utils = require('./runtime-utils');
${hasAnyServerSegments ? "var __runtime = require('./runtime');" : ''}

${registryStart}
${functions.join('\n')}

${registryEntries}

module.exports = __customNodeRegistry;
`
  }

  private generateAuthFiles(
    auth: UIDLAuthentication,
    structure: ProjectPluginStructure,
    withAutomations: boolean
  ): void {
    const { files, dependencies, uidl } = structure

    const dataSourceConfig =
      (auth.dataSourceId && uidl.dataSources?.[auth.dataSourceId]?.config) || null
    const authOptionsCode = generateAuthOptionsFile(auth, dataSourceConfig)
    files.set('auth-options', {
      path: ['utils', 'auth'],
      files: [
        {
          name: 'auth-options',
          fileType: FileType.JS,
          content: authOptionsCode,
        },
      ],
    })

    // Shared by the NextAuth route (which uses it to reject an unresolved
    // NEXTAUTH_URL placeholder) and, when credentials are on, by `authorize`.
    // Emitted unconditionally because the route always exists.
    files.set('auth-db-health', {
      path: ['utils', 'auth'],
      files: [
        {
          name: 'db-health',
          fileType: FileType.JS,
          content: generateAuthDbHealthFile(),
        },
      ],
    })
    files.set('auth-error-messages', {
      path: ['utils', 'auth'],
      files: [
        {
          name: 'auth-error-messages',
          fileType: FileType.JS,
          content: generateAuthErrorMessagesFile(),
        },
      ],
    })

    if (auth.passwordAuthEnabled) {
      const hashPasswordCode = generateHashPasswordFile()
      files.set('auth-hash-password', {
        path: ['utils', 'auth'],
        files: [
          {
            name: 'hash-password',
            fileType: FileType.JS,
            content: hashPasswordCode,
          },
        ],
      })

      // Bake the WELCOME email (if configured on the account-signup node) into
      // the signup route so it sends after the user is created. The credential
      // is read from env at runtime; its placeholder is registered by the
      // generic secret-reference walk in runAfter.
      const signupConfig = findWorkflowNodeConfigByType(uidl.workflows, 'account-signup') || {}
      const welcomeProviderNodeType =
        typeof signupConfig.emailProvider === 'string' ? signupConfig.emailProvider : ''
      const welcomeProvider = welcomeProviderNodeType.startsWith('email-')
        ? welcomeProviderNodeType.slice('email-'.length)
        : ''
      const welcomeSecretEnvName =
        extractSecretEnvName(signupConfig.apiKey) || extractSecretEnvName(signupConfig.serverToken)

      // The route reads the signup page's language off the request, so the
      // locale module must exist whether or not a welcome email is configured.
      ensureEmailLocaleModule(structure)
      const signupRouteCode = generateSignupRouteFile(
        auth,
        {
          emailProvider: welcomeProvider,
          fromEmail: typeof signupConfig.from === 'string' ? signupConfig.from : '',
          fromName: typeof signupConfig.fromName === 'string' ? signupConfig.fromName : '',
          emailSecretEnvName: welcomeSecretEnvName,
          emailSubject: typeof signupConfig.subject === 'string' ? signupConfig.subject : '',
          emailBodyHtml: typeof signupConfig.body === 'string' ? signupConfig.body : '',
          localizedTemplates: readLocalizedEmailTemplates(signupConfig.localizedTemplates),
          siteName: uidl.name || '',
        },
        { withAutomations },
        // Only the fields this project's sign-up forms collect (never a privileged one).
        {
          fields: resolveSignupFields(
            auth,
            collectWorkflowNodeConfigs(uidl.workflows, 'account-signup')
          ),
          // The set-password link opens the page the reset link opens.
          ...resetLinkOf(uidl),
          // Without a sign-up email sender, the known-address emails use the reset one.
          noticeEmail: resetEmailSenderOf(uidl),
          // The ticked consent box also joins the newsletter (R-N15).
          newsletter: newsletterSignupSubscribes(uidl),
        }
      )
      files.set('auth-signup-route', {
        path: ['pages', 'api', 'auth'],
        files: [
          {
            name: 'signup',
            fileType: FileType.JS,
            content: signupRouteCode,
          },
        ],
      })

      const welcomeProviderDeps = transactionalEmailDependencies(welcomeProvider)
      for (const [pkg, version] of Object.entries(welcomeProviderDeps)) {
        if (!dependencies[pkg]) {
          dependencies[pkg] = version
        }
      }
      // A configured provider means the route records its sends.
      if (Object.keys(welcomeProviderDeps).length > 0) {
        ensureSentEmailLogModule(structure)
      }

      // Forgot / reset password routes, the session revocation check and the
      // AUTH_PEPPER_SECRET declaration (password-reset-route-generator.ts).
      emitPasswordAuthFiles(structure, auth)
    }

    // The shared session reader's revocation check (every server file reads
    // the session through it).
    ensureSessionRevocationModule(structure)

    const nextAuthRouteCode = generateNextAuthRouteFile({
      passwordAuthEnabled: auth.passwordAuthEnabled === true,
    })
    files.set('auth-nextauth-route', {
      path: ['pages', 'api', 'auth'],
      files: [
        {
          name: '[...nextauth]',
          fileType: FileType.JS,
          content: nextAuthRouteCode,
        },
      ],
    })

    // Subscriber-only pages: the entitlement query the middleware asks for
    // through pages/api/auth/subscriber-access.js, and that the workflow-route
    // guard requires directly. Emitted only when a page actually needs it.
    if (hasSubscriberOnlyPages(auth)) {
      files.set('auth-subscriber-access-helper', {
        path: ['utils', 'auth'],
        files: [
          {
            name: 'subscriber-access',
            fileType: FileType.JS,
            content: generateSubscriberAccessHelperModule({
              productDetails: resolveProductDetailsRoute(uidl),
              productPages: resolveCustomProductPageRoutes(uidl),
            }),
          },
        ],
      })
      files.set('auth-subscriber-access-route', {
        path: ['pages', 'api', 'auth'],
        files: [
          {
            name: 'subscriber-access',
            fileType: FileType.JS,
            content: generateSubscriberAccessRoute(),
          },
        ],
      })
    }

    const hasProtectedRoutes =
      (auth.pageProtection && Object.keys(auth.pageProtection).length > 0) ||
      (auth.folderProtection && Object.keys(auth.folderProtection).length > 0)

    if (hasProtectedRoutes) {
      const middlewareCode = generateMiddlewareFile(auth, {
        subscriptionFallbackRoute: resolveSubscriptionFallbackRoute(uidl),
      })
      files.set('auth-middleware', {
        path: [],
        files: [
          {
            name: 'middleware',
            fileType: FileType.JS,
            content: middlewareCode,
          },
        ],
      })
      // The server half of the same protection: every page the middleware
      // gates checks the session again in its getServerSideProps.
      files.set('auth-page-access', {
        path: ['utils', 'auth'],
        files: [
          {
            name: 'page-access',
            fileType: FileType.JS,
            content: generatePageAccessGuardModule(auth),
          },
        ],
      })
    }

    // Emitted BEFORE session-provider so its file lands next to it. session-provider
    // imports it first (`import './nextauth-url-guard'`) to strip an empty
    // NEXTAUTH_URL out of process.env before next-auth/react's module-load
    // `parseUrl('')` throws "Invalid URL" and crashes SSR. See
    // generateNextAuthUrlGuardModule.
    files.set('auth-nextauth-url-guard', {
      path: ['utils', 'auth'],
      files: [
        {
          name: 'nextauth-url-guard',
          fileType: FileType.JS,
          content: generateNextAuthUrlGuardModule(),
        },
      ],
    })

    const sessionProviderCode = generateSessionProviderWrapper()
    files.set('auth-session-provider', {
      path: ['utils', 'auth'],
      files: [
        {
          name: 'session-provider',
          fileType: FileType.JS,
          content: sessionProviderCode,
        },
      ],
    })

    dependencies['next-auth'] = '4.24.15'
    dependencies.bcryptjs = '^2.4.3'

    const driverDeps = getDatabaseDriverDependencies(auth.dataSourceType)
    for (const [pkg, version] of Object.entries(driverDeps)) {
      if (!dependencies[pkg]) {
        dependencies[pkg] = version
      }
    }

    if (auth.envKeys) {
      if (!uidl.globals.env) {
        uidl.globals.env = {}
      }
      const oauthCredentialKeys = collectOAuthCredentialEnvKeys(auth)
      for (const [key, value] of Object.entries(auth.envKeys)) {
        if (!uidl.globals.env[key]) {
          uidl.globals.env[key] = resolveAuthEnvValue(key, String(value), oauthCredentialKeys)
        }
      }
    }
  }

  private injectSessionProviderIntoApp(structure: ProjectPluginStructure): void {
    const { files } = structure

    // Find the _app file in the files Map
    let appFileRecord: any = null
    let appFile: any = null

    for (const [key, record] of files.entries()) {
      if (key === '_app' || key.includes('_app')) {
        appFileRecord = record
        appFile = record.files?.find(
          (f: any) => f.name === '_app' && (f.fileType === 'js' || f.fileType === 'tsx')
        )
        if (appFile) {
          break
        }
      }
    }

    if (!appFile || typeof appFile.content !== 'string') {
      return
    }

    if (
      appFile.content.includes('AuthSessionProvider') ||
      appFile.content.includes('SessionProvider')
    ) {
      return
    }

    let content = appFile.content

    const sessionImport = `import AuthSessionProvider from '../utils/auth/session-provider';\n`
    const firstImportIdx = content.indexOf('import ')
    if (firstImportIdx >= 0) {
      content = content.slice(0, firstImportIdx) + sessionImport + content.slice(firstImportIdx)
    } else {
      content = sessionImport + content
    }

    const returnMatch = content.match(/return\s*\(\s*/)
    if (returnMatch && returnMatch.index !== undefined) {
      const afterReturn = returnMatch.index + returnMatch[0].length
      const restContent = content.slice(afterReturn)
      const closingParenIdx = findMatchingClosingParen(restContent)
      if (closingParenIdx >= 0) {
        const innerJSX = restContent.slice(0, closingParenIdx)
        const afterClosing = restContent.slice(closingParenIdx)
        content =
          content.slice(0, afterReturn) +
          `<AuthSessionProvider pageProps={pageProps}>${innerJSX}</AuthSessionProvider>` +
          afterClosing
      }
    } else {
      const returnSimpleMatch = content.match(/return\s+(<[^;]+);?/)
      if (returnSimpleMatch && returnSimpleMatch.index !== undefined) {
        const returnStart = returnSimpleMatch.index
        const returnKeyword = content.slice(returnStart, returnStart + 7)
        const jsx = returnSimpleMatch[1]
        content =
          content.slice(0, returnStart) +
          `${returnKeyword}<AuthSessionProvider pageProps={pageProps}>${jsx}</AuthSessionProvider>` +
          content.slice(returnStart + returnSimpleMatch[0].length)
      }
    }

    appFile.content = content
  }

  private generateGlobalWorkflowsHook(workflows: any[], customNodes: Record<string, any>): string {
    const registrations: string[] = []
    const handlerTypes = new Set<string>()

    for (const wf of workflows) {
      const segments = splitIntoSegments(wf)
      wf.nodes.forEach((n: any) => {
        const seg = segments.find((s: any) => s.nodeIds.includes(n.id))
        if (seg && seg.env === 'client') {
          handlerTypes.add(n.type)
        }
      })

      const safeId = wf.id.replace(/[^a-zA-Z0-9]/g, '_')
      const trigger = wf.trigger

      if (trigger.type === 'event-unhandled-error') {
        registrations.push(`
    const handler_${safeId} = function(event) {
      const ctx = { message: event.message, stack: event.error ? event.error.stack : '', filename: event.filename, lineno: event.lineno, colno: event.colno };
      executeWorkflow_${safeId}(ctx).catch(function() {});
    };
    window.addEventListener('error', handler_${safeId});
    cleanups.push(function() { window.removeEventListener('error', handler_${safeId}); });`)
      } else if (trigger.type === 'event-custom-triggered') {
        const eventName = trigger.config.eventName as string
        registrations.push(`
    const handler_${safeId} = function(event) {
      const ctx = { eventName: '${eventName}', eventData: event.detail, timestamp: Date.now() };
      executeWorkflow_${safeId}(ctx).catch(function() {});
    };
    window.addEventListener('workflow:custom:${eventName}', handler_${safeId});
    cleanups.push(function() { window.removeEventListener('workflow:custom:${eventName}', handler_${safeId}); });`)
      } else if (trigger.type === 'event-user-logged-in') {
        registrations.push(`
    const handler_${safeId} = function(event) {
      const ctx = event.detail || { timestamp: Date.now() };
      executeWorkflow_${safeId}(ctx).catch(function() {});
    };
    window.addEventListener('workflow:user-logged-in', handler_${safeId});
    cleanups.push(function() { window.removeEventListener('workflow:user-logged-in', handler_${safeId}); });`)
      } else if (trigger.type === 'event-user-logged-out') {
        registrations.push(`
    const handler_${safeId} = function(event) {
      const ctx = event.detail || { timestamp: Date.now() };
      executeWorkflow_${safeId}(ctx).catch(function() {});
    };
    window.addEventListener('workflow:user-logged-out', handler_${safeId});
    cleanups.push(function() { window.removeEventListener('workflow:user-logged-out', handler_${safeId}); });`)
      } else if (trigger.type === 'event-route-changed') {
        registrations.push(`
    const prevUrl_${safeId} = { current: typeof window !== 'undefined' ? window.location.href : '' };
    const handler_${safeId} = function(url) {
      const ctx = { url: url, previousUrl: prevUrl_${safeId}.current, pathname: window.location.pathname, timestamp: Date.now() };
      prevUrl_${safeId}.current = window.location.href;
      executeWorkflow_${safeId}(ctx).catch(function() {});
    };
    Router.events.on('routeChangeComplete', handler_${safeId});
    cleanups.push(function() { Router.events.off('routeChangeComplete', handler_${safeId}); });`)
      }
    }

    const needsRouter = workflows.some((wf) => wf.trigger?.type === 'event-route-changed')

    // Emit a handler function AND a `clientNodeHandlers` map entry ONLY for node
    // types that actually have a registry generator. These two lists MUST stay
    // paired: previously `handlers` was gated on `if (gen)` while `handlerEntries`
    // mapped over EVERY handlerType, so a client-segment node whose type has no
    // generator (e.g. a `general-comment`, or a trigger/`event-*` node that got
    // collected into `handlerTypes`) produced a map entry `'x-y': x_y` with no
    // `x_y` defined anywhere in the file. That is a bare reference to an
    // undefined identifier, which throws `ReferenceError: x_y is not defined` at
    // MODULE-EVAL time — i.e. during Next's "Collecting page data" build step —
    // crashing the production build (Vercel). It is Vercel/production-only
    // because global-workflows.js is pulled into the global client bundle for
    // every page via `useGlobalWorkflows()` in _app, and chunk grouping decides
    // when the bad module is required. Pairing the lists keeps the map
    // referencing only functions that were emitted (this mirrors
    // node-handlers-client's loop above). Dropping a map entry is safe: the
    // runtime dispatch (`runtime-utils.js`) warns + `continue`s on an unknown
    // node type, and control-flow nodes (if/switch/loop/parallel) are handled by
    // the segment executor without ever looking up `clientNodeHandlers`.
    const handlers: string[] = []
    const emittedHandlerTypes: string[] = []
    handlerTypes.forEach((t) => {
      const gen = nodeRegistry[t]
      if (gen) {
        handlers.push(gen.generateHandler())
        emittedHandlerTypes.push(t)
      }
    })

    // See resolveHandlerEntryName: handlers built from `handlerToString(fn)`
    // on a real function (e.g. general-if-statement) can have `fn` renamed by
    // a consumer's own minifier (nothing in the bundle calls it by name, only
    // this runtime `.toString()` read does) — so the reference below must
    // match whatever `handlers[index]` actually declares, not the
    // `t.replace(/-/g, '_')` convention name.
    //
    // Each entry is ALSO isolated in its own IIFE, rather than declaring every
    // handler as a bare sibling statement inside `useGlobalWorkflows()`. Two
    // DIFFERENT node types are minified independently (each in its own
    // source file), so their real declared names can coincidentally collide —
    // e.g. state-update-local-state and payment-refund can both
    // legitimately mangle down to the same short name. Declared as siblings
    // in one shared function body, the second declaration would silently
    // shadow the first, so BOTH map entries end up pointing at the SAME
    // (wrong-for-one-of-them) function — a silent wrong-handler-executes bug,
    // not even a crash. An IIFE per entry gives every handler its own scope,
    // exactly like generateNodeHandlerFile already does, so a same-named
    // collision between two unrelated handlers can never shadow each other.
    const handlerEntries = emittedHandlerTypes
      .map((t, index) => {
        const source = handlers[index].trim()
        const entryFn = resolveHandlerEntryName(source, t)
        return `    '${t}': (function () {\n${source}\nreturn ${entryFn};\n})()`
      })
      .join(',\n')

    // NOTE: this module is pulled into the GLOBAL client bundle (every page,
    // via `useGlobalWorkflows()` in _app). It must use a single module system.
    // It previously mixed ESM `import`/`export` with a CommonJS
    // `require('./runtime')` in the same file; under SWC's production
    // minify+chunk-split that mix can emit a module reference whose factory is
    // undefined, so `__webpack_require__` hits `undefined.call` — the Vercel-
    // only "Cannot read properties of undefined (reading 'call')" crash. Using
    // a static ESM default import of the (CommonJS) runtime keeps the file
    // pure-ESM; SWC interop resolves the default to `module.exports`.
    return `// Auto-generated global workflow hooks
import { useEffect } from 'react';
${needsRouter ? `import Router from 'next/router';\n` : ''}import workflowRuntime from './runtime';
${workflowUtilsImportLine('./runtime-utils')}
const executeWorkflowWithSegments = workflowRuntime.executeWorkflowWithSegments;

export function useGlobalWorkflows() {
  const clientNodeHandlers = {
${handlerEntries}
  };

${workflows
  .map((wf) => {
    const safeId = wf.id.replace(/[^a-zA-Z0-9]/g, '_')
    const segments = splitIntoSegments(wf)
    const serverSegments = segments.filter((s: any) => s.env === 'server')
    const serverUrls: Record<string, string> = {}
    serverSegments.forEach((seg: any) => {
      serverUrls[seg.id] = `/api/workflows/${getAPIRouteFileName(wf.id, seg.id, wf.name)}`
    })

    return `  const executeWorkflow_${safeId} = async function(triggerContext) {
    const wfConfig = {
      triggerNodeId: '${wf.trigger.nodeId}',
      segments: ${JSON.stringify(
        segments.map((s: any) => ({
          id: s.id,
          env: s.env,
          hasStreamingAI: hasStreamingAINode(s),
          ...(s.env === 'server'
            ? { stateKeys: collectSegmentStateKeys(s.nodes, customNodes) }
            : {}),
          nodes: s.nodes.map((n: any) => ({
            id: n.id,
            type: n.type,
            config: n.config,
            stepNumber: n.stepNumber,
          })),
          edges: s.edges,
        }))
      )},
      ${wf.errorHandler ? `errorHandlerNodeId: '${wf.errorHandler.nodeId}',` : ''}
      nodes: ${JSON.stringify(
        wf.nodes.map((n: any) => ({
          id: n.id,
          type: n.type,
          config: n.config,
          stepNumber: n.stepNumber,
        }))
      )},
      edges: ${JSON.stringify(wf.edges)}
    };
    return executeWorkflowWithSegments(wfConfig, triggerContext, clientNodeHandlers, ${JSON.stringify(
      serverUrls
    )});
  };`
  })
  .join('\n')}

  useEffect(function() {
    const cleanups = [];
${registrations.join('\n')}
    return function() { cleanups.forEach(function(fn) { fn(); }); };
  }, []);
}
`
  }
}

/**
 * Whether the app has routes that must tell this deployment's own server code
 * apart from a browser: workflow steps, data routes, invoices, payment
 * webhooks, authentication.
 */
const hasServerRoutes = (uidl: ProjectUIDL): boolean =>
  Boolean(
    uidl.authentication?.enabled ||
      Object.keys(uidl.workflows?.workflows || {}).length > 0 ||
      Object.keys(uidl.workflows?.customNodes || {}).length > 0 ||
      Object.keys(uidl.dataSources || {}).length > 0 ||
      uidl.invoiceSettings?.enabled ||
      uidl.ecommerceSettings
  )

/**
 * 32 random bytes as hex. NEXTAUTH_SECRET signs every session and is the app
 * secret server code presents to its own routes, so its default must never be
 * a value anyone can read in this file: a published constant let anyone mint
 * an admin session, or pass as the store's own server, on any project that
 * shipped it. The deploy worker still replaces the line with the project's
 * persisted secret (it upserts `NEXTAUTH_SECRET=` whatever its value); this
 * only decides what an exported or locally generated project starts with.
 * Web Crypto where the generator runs in a browser (the editor), Node's crypto
 * module otherwise.
 */
const randomSecretHex = (): string => {
  const webCrypto = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } })
    .crypto
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    const bytes = webCrypto.getRandomValues(new Uint8Array(32))
    let hex = ''
    for (let i = 0; i < bytes.length; i++) {
      hex += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16)
    }
    return hex
  }
  // tslint:disable-next-line:no-var-requires
  return require('crypto').randomBytes(32).toString('hex')
}

/** The literal default earlier generations wrote; the deploy worker treats it as unset. */
const LEGACY_NEXTAUTH_SECRET = 'CHANGE_ME_TO_A_RANDOM_SECRET'

const AUTH_ENV_DEFAULTS: Record<string, () => string> = {
  NEXTAUTH_URL: () => 'http://localhost:3000',
  NEXTAUTH_SECRET: randomSecretHex,
}

// The two stable CMS env keys (teleport-gui's CMS_ENV_URL / CMS_ENV_ACCESS_TOKEN).
// Their `teleporthq.secrets.<name>` placeholder MUST survive to the deployed env
// so the deploy worker can resolve it — for the same reason OAuth credential
// keys are preserved. These are ALIASES: the env KEY differs from the secret
// name it references, e.g.
//   Contentful: CMS_ACCESS_TOKEN=teleporthq.secrets.CONTENTFUL_API_TOKEN2
//               (CMS_URL is a plain delivery-API URL, not a secret ref)
//   Strapi:     CMS_URL=teleporthq.secrets.STRAPI_URL
//               CMS_ACCESS_TOKEN=teleporthq.secrets.STRAPI_ACCESS_TOKEN
// The worker's `replaceSecretsFromEnvFile` empty-value fallback only refills a
// blank line by looking up a secret named exactly after the KEY (CMS_URL /
// CMS_ACCESS_TOKEN), which does not exist — only the referenced name
// (STRAPI_URL / CONTENTFUL_API_TOKEN2 / …) does. So emptying an alias is
// unrecoverable: the CMS base URL and/or token ship blank, and every CMS fetch
// on the deployed site fails (empty CMS_URL → hostless `/api/...` fetch; empty
// token → 401). The list renders in the GUI but is empty in the deployed
// project. Keeping the placeholder lets the worker resolve it via its
// `teleporthq.secrets.*` branch. (For values that are NOT secret refs — e.g. the
// Contentful CMS_URL — resolveAuthEnvValue passes them through untouched, so
// listing CMS_URL here is a no-op in that case.)
const ALWAYS_PRESERVE_SECRET_ENV_KEYS = new Set(['CMS_URL', 'CMS_ACCESS_TOKEN'])

// Every env key that holds an OAuth provider credential (e.g. AUTH_GOOGLE_ID,
// AUTH_GOOGLE_SECRET, AUTH_AUTH0_ISSUER). These are the keys in each configured
// provider's `credentials` map. The user's typed values are stored in the
// project secret store; the deployed env must keep the
// `teleporthq.secrets.<key>` placeholder so the deploy worker can inject the
// real value. (Everything else here is handled by other plugins / the worker.)
export function collectOAuthCredentialEnvKeys(auth: UIDLAuthentication | undefined): Set<string> {
  const keys = new Set<string>()
  const providers = auth && Array.isArray(auth.providers) ? auth.providers : []
  for (const provider of providers) {
    const creds = provider && provider.credentials
    if (creds && typeof creds === 'object') {
      for (const k of Object.keys(creds)) {
        keys.add(k)
      }
    }
  }
  return keys
}

export function resolveAuthEnvValue(
  key: string,
  value: string,
  preserveKeys?: Set<string>
): string {
  const isSecretPlaceholder = typeof value === 'string' && value.startsWith('teleporthq.secrets.')
  const isBlank = typeof value !== 'string' || value.trim() === ''

  // NEXTAUTH_URL / NEXTAUTH_SECRET must never reach the generated `.env` as an
  // EMPTY assignment. next-auth v4's `react/index.js` runs
  // `parseUrl(process.env.NEXTAUTH_URL)` at MODULE LOAD, and `new URL('')`
  // throws "Invalid URL" — which crashes server-side rendering for every page
  // that mounts SessionProvider through `_app` (an UNSET var is fine, because
  // parseUrl defaults it, but `createEnvFiles` writes every key, so a blank
  // value serializes as the crashing `NEXTAUTH_URL=`). The blank case is real
  // and self-perpetuating: once an older generation left `NEXTAUTH_URL=` on
  // disk, the standalone harness's `preserveExistingEnv` re-injects that empty
  // string, and this resolver used to pass it straight through. Healing a blank
  // (or still-unresolved placeholder) auth key to its local default keeps the
  // value a valid origin; the deploy worker and the runtime request-derivation
  // (`absolutizeNextAuthUrl`) override it with the real one in production.
  // The constant earlier generations shipped as the secret, carried over from an
  // on-disk `.env` by the standalone harness, is no secret at all: replaced too.
  const isPublishedSecret = key === 'NEXTAUTH_SECRET' && value === LEGACY_NEXTAUTH_SECRET
  if (
    Object.prototype.hasOwnProperty.call(AUTH_ENV_DEFAULTS, key) &&
    (isSecretPlaceholder || isBlank || isPublishedSecret)
  ) {
    return AUTH_ENV_DEFAULTS[key]()
  }

  if (isSecretPlaceholder) {
    // OAuth provider credential refs are PRESERVED so the deploy worker resolves
    // them from the project secret store — emptying them (the old behavior) left
    // the deployed env var blank, so NextAuth could not build the provider's
    // authorization URL (error=OAuthSignin / "nothing happens").
    if (ALWAYS_PRESERVE_SECRET_ENV_KEYS.has(key)) {
      return value
    }
    if (preserveKeys && preserveKeys.has(key)) {
      return value
    }
    return ''
  }
  return value
}

function findMatchingClosingParen(str: string): number {
  let depth = 0
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]
    if (ch === '(') {
      depth++
    }
    if (ch === ')') {
      if (depth === 0) {
        return i
      }
      depth--
    }
  }
  return -1
}
