import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { BootstrapClient } from './bootstrap.js'
import type { createThreadBootstrapRepository } from './bootstrapRepository.js'

const positive = z.number().int().positive()
const text = z.string().trim().min(1).max(500)
const receiptSchema = z
  .object({
    version: z.literal(1),
    tenantId: positive,
    threadId: positive,
    operator: text,
    ownerToken: text,
    sourceId: text,
    proposedSourceId: text,
    contactId: positive,
    inboxId: positive,
    accountId: positive,
    baseUrl: z.url(),
    expectedSourceId: text.nullable(),
    expectedConversationId: positive.nullable(),
    verifiedAt: z.iso.datetime(),
    evidenceReference: text,
    evidenceSha256: z.string().regex(/^[a-f0-9]{64}$/),
    portalExecutorsStopped: z.literal(true),
    chatwootExecutorsTerminated: z.literal(true),
    noInFlightChatwootTransactions: z.literal(true),
    terminatedExecutors: z.array(text).min(2).max(100),
  })
  .strict()
type Repository = Pick<
  ReturnType<typeof createThreadBootstrapRepository>,
  'readThreadBootstrap' | 'authorizeThreadBootstrapRetry'
>

export async function recoverUncertainBootstrap({
  receipt: raw,
  tenantId,
  repository,
  client,
  now = () => new Date(),
}: {
  receipt: unknown
  tenantId: number
  repository: Repository
  client: Pick<
    BootstrapClient,
    'getBootstrapConnection' | 'findBootstrapConversation'
  >
  now?: () => Date
}) {
  const receipt = receiptSchema.parse(raw)
  const checkedAt = now()
  const age = checkedAt.getTime() - Date.parse(receipt.verifiedAt)
  if (receipt.tenantId !== tenantId || age < 0 || age > 30 * 60_000)
    throw new Error('Recovery receipt is stale or belongs to another tenant.')
  const claim = await repository.readThreadBootstrap(receipt.threadId)
  if (!claim || claim.phase !== 'creating' || !claim.sourceId)
    throw new Error('No uncertain create claim.')
  const identityKeys = [
    'tenantId',
    'threadId',
    'ownerToken',
    'sourceId',
    'proposedSourceId',
    'contactId',
    'inboxId',
    'accountId',
    'baseUrl',
    'expectedSourceId',
    'expectedConversationId',
  ] as const
  if (identityKeys.some((key) => claim[key] !== receipt[key]))
    throw new Error('Claim changed; obtain a new maintenance receipt.')
  const connection = client.getBootstrapConnection()
  if (
    connection.baseUrl.replace(/\/+$/, '') !== claim.baseUrl ||
    connection.accountId !== claim.accountId ||
    connection.inboxId !== claim.inboxId
  )
    throw new Error('Connection changed.')
  const result = await client.findBootstrapConversation({
    contactId: claim.contactId,
    sourceId: claim.sourceId,
  })
  if (result.kind !== 'zero')
    throw new Error(
      'Recovery requires a fresh exact zero result. Reconcile existing conversations instead.',
    )
  // Quiescence is a human attestation backed by the referenced maintenance
  // evidence, not inferred from a lease, a timeout, or a browser request.
  const digest = createHash('sha256')
    .update(JSON.stringify(receipt))
    .digest('hex')
  return repository.authorizeThreadBootstrapRetry(
    claim,
    {
      operator: receipt.operator,
      digest,
      evidenceReference: receipt.evidenceReference,
    },
    now(),
  )
}
