import type { UIDLWorkflow } from '@teleporthq/teleport-types'
import { TRACK_LEAD_SOURCE, generateTriggerCode } from '../src/trigger-generator'
import { generateElementHandler } from '../src/workflow-component-plugin'

/**
 * A form a feature owns (checkout, sign-up, newsletter, booking, search, a
 * review, the admin) is marked by the editor with `adsLead: false` on its
 * form-submitted trigger. Its lead report then carries `ads: false`, so the
 * ad pixels skip it; Teleport's own lead counting is unchanged. A trigger
 * without the flag generates exactly what it generated before.
 */

const PLAIN_LEAD =
  "if (typeof window !== 'undefined' && window.tpAnalytics && typeof window.tpAnalytics.track === 'function') { window.tpAnalytics.track('lead', { recordId: 'form-9' }); }"

const formWorkflow = (config: Record<string, unknown>) =>
  ({
    id: 'wf-contact',
    name: 'Contact',
    trigger: { nodeId: 'trigger', type: 'event-form-submitted', scope: 'element', config },
    nodes: [],
    edges: [],
  } as unknown as UIDLWorkflow)

const elementTrigger = (config: Record<string, unknown>) => ({
  workflow: formWorkflow(config),
  elementId: 'contact-form',
  reactProp: 'onSubmit',
  triggerConfig: config,
})

describe('lead report — the ads flag', () => {
  it('is unchanged without the flag', () => {
    expect(TRACK_LEAD_SOURCE('form-9')).toBe(PLAIN_LEAD)
    expect(TRACK_LEAD_SOURCE('form-9', true)).toBe(PLAIN_LEAD)
  })

  it('adds ads: false for a feature form', () => {
    expect(TRACK_LEAD_SOURCE('form-9', false)).toContain(
      "window.tpAnalytics.track('lead', { recordId: 'form-9', ads: false });"
    )
  })

  it('the native form trigger reads adsLead from its config', () => {
    const plain = generateTriggerCode(formWorkflow({ formNodeId: 'contact-form' }), 'wf')
    expect(plain).toContain("track('lead', { recordId: 'contact-form' })")
    expect(plain).not.toContain('ads: false')

    const feature = generateTriggerCode(
      formWorkflow({ formNodeId: 'contact-form', adsLead: false }),
      'wf'
    )
    expect(feature).toContain("track('lead', { recordId: 'contact-form', ads: false })")
  })

  it('the JSX form handler reads adsLead from its config', () => {
    const plain = generateElementHandler(elementTrigger({}))
    expect(plain).toContain("track('lead', { recordId: 'contact-form' })")
    expect(plain).not.toContain('ads: false')

    const feature = generateElementHandler(elementTrigger({ adsLead: false }))
    expect(feature).toContain("track('lead', { recordId: 'contact-form', ads: false })")
  })
})
