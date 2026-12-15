import { projectUIDLDecoder } from '../../src/decoders/project-decoder'
import projectSample from '../../../../examples/test-samples/project-sample.json'

/**
 * ⛔ THE DECODER IS THE SCHEMA: a top-level field it does not name is dropped,
 * and the generator only ever sees the decoded UIDL. The ad pixels runtime
 * (`lib/teleport-ad-pixels.js`) is emitted by NextAnalyticsProjectPlugin only
 * when `adTracking` reaches it.
 */
const decode = (extra: Record<string, unknown>) =>
  projectUIDLDecoder.runWithException({ ...projectSample, ...extra }) as unknown as Record<
    string,
    unknown
  >

const AD_TRACKING = {
  requiresConsent: false,
  skipPaths: ['/admin-panel', '/admin-panel/*'],
  productionHosts: ['example.com', 'www.example.com'],
  platforms: {
    meta: { pixelId: '123456789012345', events: true },
    googleAds: { adsId: 'AW-123456789', purchaseLabel: 'AbC-1_x', events: true },
    linkedin: { partnerId: '1234567' },
  },
}

describe('project decoder — ad tracking', () => {
  it('keeps adTracking whole', () => {
    expect(decode({ adTracking: AD_TRACKING }).adTracking).toEqual(AD_TRACKING)
  })

  it('leaves a project without ad tracking untouched', () => {
    const decoded = decode({})
    expect(decoded.adTracking).toBeUndefined()
    expect('adTracking' in decoded).toBe(false)
    expect(decoded).toEqual(projectUIDLDecoder.runWithException({ ...projectSample }))
  })
})
