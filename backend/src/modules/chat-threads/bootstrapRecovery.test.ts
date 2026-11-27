import { describe, expect, it, vi } from 'vitest'
import { recoverUncertainBootstrap } from './bootstrapRecovery.js'

const now = new Date('2026-11-19T01:00:00Z')
const claim = {
  id: 1,
  tenantId: 2,
  threadId: 3,
  contactId: 44,
  inboxId: 9,
  accountId: 1,
  baseUrl: 'https://cw.invalid',
  ownerToken: 'owner',
  sourceId: 'source',
  proposedSourceId: 'candidate',
  expectedSourceId: null,
  expectedConversationId: null,
  resultConversationId: null,
  phase: 'creating' as const,
  leaseUntil: now,
  createdAt: now,
  updatedAt: now,
}
const receipt = {
  version: 1,
  operator: 'operator@example.invalid',
  tenantId: 2,
  threadId: 3,
  ownerToken: 'owner',
  sourceId: 'source',
  proposedSourceId: 'candidate',
  contactId: 44,
  inboxId: 9,
  accountId: 1,
  baseUrl: 'https://cw.invalid',
  expectedSourceId: null,
  expectedConversationId: null,
  verifiedAt: now.toISOString(),
  evidenceReference: 'maintenance-20261119',
  evidenceSha256: 'a'.repeat(64),
  portalExecutorsStopped: true,
  chatwootExecutorsTerminated: true,
  noInFlightChatwootTransactions: true,
  terminatedExecutors: ['portal-old-release', 'chatwoot-web-old'],
}
function setup() {
  return {
    tenantId: 2,
    now: () => now,
    repository: {
      readThreadBootstrap: vi.fn().mockResolvedValue(claim),
      authorizeThreadBootstrapRetry: vi.fn().mockResolvedValue(true),
    },
    client: {
      getBootstrapConnection: () => ({
        baseUrl: claim.baseUrl,
        accountId: 1,
        inboxId: 9,
      }),
      findBootstrapConversation: vi.fn().mockResolvedValue({ kind: 'zero' }),
    },
  }
}
describe('explicit uncertain-zero recovery', () => {
  it('checks fresh zero and records receipt only for the exact claim', async () => {
    const deps = setup()
    expect(await recoverUncertainBootstrap({ ...deps, receipt })).toBe(true)
    expect(deps.client.findBootstrapConversation).toHaveBeenCalledWith({
      contactId: 44,
      sourceId: 'source',
    })
    expect(deps.repository.authorizeThreadBootstrapRetry).toHaveBeenCalledWith(
      claim,
      expect.objectContaining({
        digest: expect.stringMatching(/^[a-f0-9]{64}$/),
        operator: receipt.operator,
      }),
      now,
    )
  })
  it.each([
    { ownerToken: 'old-owner' },
    { sourceId: 'foreign' },
    { tenantId: 3 },
    { inboxId: 8 },
    { accountId: 2 },
    { contactId: 45 },
    { proposedSourceId: 'foreign' },
    { verifiedAt: '2026-11-19T00:00:00Z' },
    { portalExecutorsStopped: false },
    { chatwootExecutorsTerminated: false },
    { noInFlightChatwootTransactions: false },
    { evidenceSha256: '' },
    { terminatedExecutors: [] },
  ])('rejects stale, mismatched or incomplete receipt', async (change) => {
    const deps = setup()
    await expect(
      recoverUncertainBootstrap({
        ...deps,
        receipt: { ...receipt, ...change },
      }),
    ).rejects.toThrow()
    expect(deps.repository.authorizeThreadBootstrapRetry).not.toHaveBeenCalled()
  })
  it.each(['one', 'conflict'])(
    'never resets on nonzero lookup',
    async (kind) => {
      const deps = setup()
      deps.client.findBootstrapConversation.mockResolvedValue({ kind })
      await expect(
        recoverUncertainBootstrap({ ...deps, receipt }),
      ).rejects.toThrow()
      expect(
        deps.repository.authorizeThreadBootstrapRetry,
      ).not.toHaveBeenCalled()
    },
  )
})
