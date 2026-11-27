import { createHash, randomUUID } from 'node:crypto'
import { and, eq, or, sql } from 'drizzle-orm'
import type { AppDatabase } from '../../db/client.js'
import {
  portalAdminAuditEvents,
  portalChatThreadBootstraps as claims,
  portalChatThreads as threads,
  portalTenants,
} from '../../db/schema.js'
import type { BootstrapConnection } from '../../integrations/chatwoot/bootstrapClient.js'
import type { PortalChatThreadRecord } from './repository.js'

export type BootstrapClaim = typeof claims.$inferSelect
export type ClaimInput = {
  connection: BootstrapConnection
  threadId: number
  contactId: number
  staleConversationId: number | null
  now: Date
}
export type BootstrapClaimResult =
  | { kind: 'unavailable' }
  | { kind: 'owned'; claim: BootstrapClaim }
  | { kind: 'ready'; thread: PortalChatThreadRecord }
const unavailable = { kind: 'unavailable' } as const
const lease = (now: Date) => new Date(now.getTime() + 90_000)
const normalizedUrl = (value: string) => value.trim().replace(/\/+$/, '')
function record(row: typeof threads.$inferSelect): PortalChatThreadRecord {
  if (row.threadType !== 'group' && row.threadType !== 'private')
    throw new Error('Invalid thread type')
  return { ...row, threadType: row.threadType }
}
function sameConnection(
  claim: BootstrapConnection,
  current: BootstrapConnection,
) {
  return (
    normalizedUrl(claim.baseUrl) === normalizedUrl(current.baseUrl) &&
    claim.accountId === current.accountId &&
    claim.inboxId === current.inboxId
  )
}
function sameThread(claim: BootstrapClaim, row: typeof threads.$inferSelect) {
  return (
    row.id === claim.threadId &&
    row.tenantId === claim.tenantId &&
    row.chatwootContactId === claim.contactId &&
    row.chatwootInboxId === claim.inboxId &&
    row.chatwootConversationId === claim.expectedConversationId &&
    row.chatwootContactSourceId === claim.expectedSourceId
  )
}
export function createThreadBootstrapRepository(
  db: AppDatabase,
  tenantId: number,
) {
  // No callback escapes this module. Every transaction below contains DB I/O only.
  async function locked<T>(
    contactId: number,
    fallback: T,
    operation: (tx: AppDatabase) => Promise<T>,
  ): Promise<T> {
    return db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '1s'`)
      const digest = createHash('sha256')
        .update(`chat-threads:conversation-bootstrap:${tenantId}:${contactId}`)
        .digest()
      const result = await tx.execute(
        sql`SELECT pg_try_advisory_xact_lock(${digest.readInt32BE(0)}, ${digest.readInt32BE(4)}) AS acquired`,
      )
      if (!(result as { rows: { acquired?: boolean }[] }).rows[0]?.acquired)
        return fallback
      return operation(tx)
    })
  }
  async function activeConnection(
    tx: AppDatabase,
    connection: BootstrapConnection,
  ) {
    const [tenant] = await tx
      .select()
      .from(portalTenants)
      .where(eq(portalTenants.id, tenantId))
      .for('share')
    return (
      tenant?.status === 'active' &&
      sameConnection(connection, {
        baseUrl: tenant.chatwootBaseUrl,
        accountId: tenant.chatwootAccountId,
        inboxId: tenant.chatwootPortalInboxId,
      })
    )
  }
  async function fenced(
    tx: AppDatabase,
    input: BootstrapClaim,
    now: Date,
    allowExpired = false,
  ) {
    if (input.tenantId !== tenantId || !(await activeConnection(tx, input)))
      return null
    const [thread] = await tx
      .select()
      .from(threads)
      .where(
        and(eq(threads.tenantId, tenantId), eq(threads.id, input.threadId)),
      )
      .for('update')
    const [claim] = await tx
      .select()
      .from(claims)
      .where(
        and(eq(claims.tenantId, tenantId), eq(claims.threadId, input.threadId)),
      )
      .for('update')
    if (
      !claim ||
      !thread ||
      claim.ownerToken !== input.ownerToken ||
      !sameConnection(claim, input) ||
      claim.contactId !== input.contactId ||
      claim.proposedSourceId !== input.proposedSourceId ||
      claim.expectedSourceId !== input.expectedSourceId ||
      claim.expectedConversationId !== input.expectedConversationId ||
      !sameThread(claim, thread) ||
      (!allowExpired && claim.leaseUntil <= now)
    )
      return null
    return { claim, thread }
  }
  return {
    async claimThreadBootstrap(
      input: ClaimInput,
    ): Promise<BootstrapClaimResult> {
      return locked<BootstrapClaimResult>(
        input.contactId,
        unavailable,
        async (tx) => {
          if (!(await activeConnection(tx, input.connection)))
            return unavailable
          const [thread] = await tx
            .select()
            .from(threads)
            .where(
              and(
                eq(threads.tenantId, tenantId),
                eq(threads.id, input.threadId),
              ),
            )
            .for('update')
          if (
            !thread ||
            thread.chatwootContactId !== input.contactId ||
            thread.chatwootInboxId !== input.connection.inboxId
          )
            return unavailable
          if (
            thread.chatwootConversationId !== null &&
            thread.chatwootConversationId !== input.staleConversationId
          )
            return { kind: 'ready', thread: record(thread) }
          const existingClaims = await tx
            .select()
            .from(claims)
            .where(
              and(
                eq(claims.tenantId, tenantId),
                or(
                  eq(claims.threadId, input.threadId),
                  and(
                    eq(claims.contactId, input.contactId),
                    eq(claims.inboxId, input.connection.inboxId),
                  ),
                ),
              ),
            )
            .orderBy(claims.id)
            .for('update')
          if (existingClaims.length > 1) return unavailable
          const [existing] = existingClaims
          if (
            existing &&
            (existing.threadId !== thread.id ||
              existing.contactId !== input.contactId ||
              !sameConnection(existing, input.connection))
          )
            return unavailable
          if (existing?.phase === 'conflict') return unavailable
          if (existing && existing.phase !== 'complete') {
            if (
              !sameThread(existing, thread) ||
              existing.leaseUntil > input.now
            )
              return unavailable
            const [claimed] = await tx
              .update(claims)
              .set({
                ownerToken: randomUUID(),
                leaseUntil: lease(input.now),
                updatedAt: input.now,
              })
              .where(eq(claims.id, existing.id))
              .returning()
            return { kind: 'owned', claim: claimed! }
          }
          if (
            existing &&
            (existing.resultConversationId !== input.staleConversationId ||
              input.staleConversationId === null)
          )
            return unavailable
          const values = {
            tenantId,
            threadId: thread.id,
            contactId: input.contactId,
            ...input.connection,
            baseUrl: normalizedUrl(input.connection.baseUrl),
            ownerToken: randomUUID(),
            proposedSourceId:
              existing?.proposedSourceId ?? `portal-contact:${randomUUID()}`,
            sourceId: null,
            expectedSourceId: thread.chatwootContactSourceId,
            expectedConversationId: thread.chatwootConversationId,
            resultConversationId: null,
            phase: 'preparing' as const,
            leaseUntil: lease(input.now),
            updatedAt: input.now,
          }
          const [claim] = existing
            ? await tx
                .update(claims)
                .set(values)
                .where(eq(claims.id, existing.id))
                .returning()
            : await tx
                .insert(claims)
                .values({ ...values, createdAt: input.now })
                .returning()
          return { kind: 'owned', claim: claim! }
        },
      )
    },
    async beginThreadBootstrapCreate(
      input: BootstrapClaim,
      sourceId: string,
      now: Date,
    ): Promise<BootstrapClaim | null> {
      if (!sourceId.trim()) return null
      return locked<BootstrapClaim | null>(
        input.contactId,
        null,
        async (tx) => {
          const state = await fenced(tx, input, now)
          if (!state || state.claim.phase !== 'preparing') return null
          if (
            state.claim.expectedSourceId !== null &&
            state.claim.expectedSourceId !== sourceId
          )
            return null
          const [claim] = await tx
            .update(claims)
            .set({
              phase: 'creating',
              sourceId,
              leaseUntil: lease(now),
              updatedAt: now,
            })
            .where(eq(claims.id, state.claim.id))
            .returning()
          return claim ?? null
        },
      )
    },
    async completeThreadBootstrap(
      input: BootstrapClaim,
      sourceId: string,
      conversationId: number,
      now: Date,
    ): Promise<PortalChatThreadRecord | null> {
      if (
        !sourceId.trim() ||
        !Number.isSafeInteger(conversationId) ||
        conversationId <= 0 ||
        conversationId === input.expectedConversationId
      )
        return null
      return locked<PortalChatThreadRecord | null>(
        input.contactId,
        null,
        async (tx) => {
          const state = await fenced(tx, input, now)
          if (
            !state ||
            !['preparing', 'creating'].includes(state.claim.phase) ||
            (state.claim.sourceId !== null &&
              state.claim.sourceId !== sourceId) ||
            (state.claim.expectedSourceId !== null &&
              state.claim.expectedSourceId !== sourceId)
          )
            return null
          const [thread] = await tx
            .update(threads)
            .set({
              chatwootContactSourceId: sourceId,
              chatwootConversationId: conversationId,
              updatedAt: now,
            })
            .where(eq(threads.id, state.thread.id))
            .returning()
          await tx
            .update(claims)
            .set({
              phase: 'complete',
              sourceId,
              resultConversationId: conversationId,
              updatedAt: now,
            })
            .where(eq(claims.id, state.claim.id))
          return thread ? record(thread) : null
        },
      )
    },
    async conflictThreadBootstrap(input: BootstrapClaim, now: Date) {
      return locked(input.contactId, false, async (tx) => {
        const state = await fenced(tx, input, now)
        if (!state || !['preparing', 'creating'].includes(state.claim.phase))
          return false
        await tx
          .update(claims)
          .set({ phase: 'conflict', updatedAt: now })
          .where(eq(claims.id, state.claim.id))
        return true
      })
    },
    async readThreadBootstrap(threadId: number) {
      const [claim] = await db
        .select()
        .from(claims)
        .where(
          and(eq(claims.tenantId, tenantId), eq(claims.threadId, threadId)),
        )
      return claim ?? null
    },
    async authorizeThreadBootstrapRetry(
      input: BootstrapClaim,
      receipt: { operator: string; digest: string; evidenceReference: string },
      now: Date,
    ) {
      return locked(input.contactId, false, async (tx) => {
        const state = await fenced(tx, input, now, true)
        if (
          !state ||
          state.claim.phase !== 'creating' ||
          state.claim.sourceId !== input.sourceId
        )
          return false
        await tx
          .update(claims)
          .set({
            phase: 'preparing',
            ownerToken: randomUUID(),
            leaseUntil: now,
            updatedAt: now,
          })
          .where(eq(claims.id, state.claim.id))
        await tx.insert(portalAdminAuditEvents).values({
          tenantId,
          actorEmail: receipt.operator,
          action: 'thread_bootstrap_retry_authorized',
          outcome: 'success',
          metadata: {
            threadId: input.threadId,
            previousOwnerToken: input.ownerToken,
            sourceId: input.sourceId,
            accountId: input.accountId,
            inboxId: input.inboxId,
            contactId: input.contactId,
            baseUrl: input.baseUrl,
            receiptDigest: receipt.digest,
            evidenceReference: receipt.evidenceReference,
          },
          createdAt: now,
        })
        return true
      })
    },
  }
}
