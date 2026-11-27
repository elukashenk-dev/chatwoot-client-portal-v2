import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { runDatabaseMigrations } from '../../db/migrate.js'
import * as schema from '../../db/schema.js'
import { seedTestTenant } from '../../test/testTenants.js'
import { ChatwootClientRequestError } from '../../integrations/chatwoot/errors.js'
import { recoverUncertainBootstrap } from './bootstrapRecovery.js'
import { createChatThreadsRepository } from './repository.js'
import { createChatThreadRuntimeResolver } from './runtime.js'

const testUrl = process.env.PORTAL_POSTGRES_TEST_URL
const pgDescribe = testUrl ? describe : describe.skip

pgDescribe('thread bootstrap with a bounded real Postgres pool', () => {
  // One connection makes an accidental second pool checkout deterministic.
  // These timeouts belong to the test, not the application configuration.
  const pool = new Pool({
    connectionString: testUrl,
    max: 1,
    connectionTimeoutMillis: 1500,
    options: '-c statement_timeout=3000',
  })
  const db = drizzle({ client: pool, schema })
  let tenantId: number

  beforeAll(async () => {
    await runDatabaseMigrations(db)
  })
  beforeEach(async () => {
    const slug = `bootstrap-${randomUUID()}`
    tenantId = (
      await seedTestTenant(db, { slug, primaryDomain: `${slug}.localhost` })
    ).id
    await db
      .update(schema.portalTenants)
      .set({ chatwootPortalInboxId: 9 })
      .where(eq(schema.portalTenants.id, tenantId))
  })
  afterEach(async () => {
    await db
      .delete(schema.portalAdminAuditEvents)
      .where(eq(schema.portalAdminAuditEvents.tenantId, tenantId))
    await db
      .delete(schema.portalChatThreads)
      .where(eq(schema.portalChatThreads.tenantId, tenantId))
    await db
      .delete(schema.portalTenants)
      .where(eq(schema.portalTenants.id, tenantId))
  })
  afterAll(async () => {
    await pool.end()
  })

  function runtime({ failFirstMappingWrite = false } = {}) {
    const repository = createChatThreadsRepository(db, { tenantId })
    // Deliberately non-idempotent: every POST creates another conversation.
    const externalConversations = new Map<string, number>()
    let clock = new Date()
    let creates = 0
    const createConversation = vi.fn(
      async ({
        contactId,
        sourceId,
      }: {
        contactId: number
        sourceId: string
      }) => {
        externalConversations.set(sourceId, contactId + 1000 + creates++)
        return {
          assigneeName: null,
          channelType: 'Channel::Api' as const,
          createdAt: 1_776_000_000,
          id: externalConversations.get(sourceId)!,
          inboxId: 9,
          lastActivityAt: 1_776_000_000,
          status: 'open',
        }
      },
    )
    const complete = repository.completeThreadBootstrap
    repository.completeThreadBootstrap = async (...args) => {
      if (failFirstMappingWrite) {
        failFirstMappingWrite = false
        throw new Error('synthetic mapping persistence failure')
      }
      return complete(...args)
    }
    const client: Parameters<
      typeof createChatThreadRuntimeResolver
    >[0]['chatwootClient'] = {
      findContactById: async (id) => ({
        customAttributes: { portal_enabled: true, portal_is_group: true },
        email: null,
        id,
        name: 'Group',
        phoneNumber: null,
      }),
      getBootstrapConnection: () => ({
        baseUrl: 'https://chatwoot.example.test',
        accountId: 1,
        inboxId: 9,
      }),
      findBootstrapContactSource: async (id) => `owned-source-${id}`,
      findBootstrapConversation: async ({ sourceId }) => {
        const id = externalConversations.get(sourceId)
        return id
          ? {
              kind: 'one',
              conversation: {
                assigneeName: null,
                channelType: 'Channel::Api',
                createdAt: null,
                id,
                inboxId: 9,
                lastActivityAt: null,
                status: 'open',
              },
            }
          : { kind: 'zero' }
      },
      createContactInbox: vi.fn(),
      createConversation,
    }
    const resolver = createChatThreadRuntimeResolver({
      chatThreadsRepository: repository,
      now: () => clock,
      portalInboxId: 9,
      findLinkedPersonContact: async () => ({
        customAttributes: { portal_enabled: true },
        email: 'customer@example.invalid',
        id: 44,
        name: 'Customer',
        phoneNumber: null,
      }),
      readPersonAttributes: () => ({ groupContactIds: [154, 155] }),
      chatwootClient: client,
    })
    return {
      repository,
      resolver,
      client,
      clock: () => clock,
      createConversation,
      externalConversations,
      advance: () => {
        clock = new Date(clock.getTime() + 91_000)
      },
    }
  }

  it('releases the only DB connection while Chatwoot is still responding', async () => {
    const { resolver, createConversation } = runtime()
    let entered!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const original = createConversation.getMockImplementation()!
    createConversation.mockImplementationOnce(async (input) => {
      entered()
      await held
      return original(input)
    })
    const pending = resolver.ensureCurrentUserWritableThreadContext({
      threadId: 'group:154',
      userId: 7,
    })
    await started
    try {
      // This is a different operation on the same pool, not a second handle
      // borrowed from the bootstrap transaction.
      await expect(pool.query('SELECT 1 AS ready')).resolves.toMatchObject({
        rows: [{ ready: 1 }],
      })
    } finally {
      release()
      await pending
    }
  })

  it('recovers the same external conversation after mapping persistence fails', async () => {
    const {
      repository,
      resolver,
      createConversation,
      externalConversations,
      advance,
    } = runtime({ failFirstMappingWrite: true })
    const input = { threadId: 'group:154', userId: 7 }
    await expect(
      resolver.ensureCurrentUserWritableThreadContext(input),
    ).rejects.toThrow('synthetic mapping persistence failure')
    expect(externalConversations.size).toBe(1)
    const [rolledBack] = await db
      .select()
      .from(schema.portalChatThreads)
      .where(eq(schema.portalChatThreads.tenantId, tenantId))
    expect(rolledBack).toMatchObject({
      chatwootContactSourceId: null,
      chatwootConversationId: null,
    })
    expect(
      (await resolver.ensureCurrentUserWritableThreadContext(input)).result,
    ).toBe('unavailable')
    advance()
    const retry = await resolver.ensureCurrentUserWritableThreadContext(input)
    expect(retry).toMatchObject({
      result: 'ready',
      chatwootConversation: { id: 1154 },
    })
    expect(createConversation).toHaveBeenCalledTimes(1)
    expect(
      createConversation.mock.calls.every(
        ([call]) => call.sourceId === 'owned-source-154',
      ),
    ).toBe(true)
    expect(externalConversations.size).toBe(1)
    expect(await repository.findThreadById(rolledBack!.id)).toMatchObject({
      chatwootContactSourceId: 'owned-source-154',
      chatwootConversationId: 1154,
    })
  })

  it('completes first-send bootstrap without checking out a second connection', async () => {
    const { resolver, repository, createConversation } = runtime()
    const result = await resolver.ensureCurrentUserWritableThreadContext({
      threadId: 'group:154',
      userId: 7,
    })
    expect(result).toMatchObject({
      result: 'ready',
      chatwootConversation: { id: 1154 },
    })
    expect(createConversation).toHaveBeenCalledTimes(1)
    expect(
      await repository.findThreadById(result.portalChatThreadId!),
    ).toMatchObject({
      chatwootContactSourceId: 'owned-source-154',
      chatwootConversationId: 1154,
    })
  })

  it('serves parallel cold threads and creates each shared conversation only once', async () => {
    const { resolver, createConversation } = runtime()
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        resolver.ensureCurrentUserWritableThreadContext({
          threadId: `group:${154 + (i % 2)}`,
          userId: 7,
        }),
      ),
    )
    expect(
      results.every(
        (r) =>
          r.status === 'fulfilled' &&
          ['ready', 'unavailable'].includes(r.value.result),
      ),
    ).toBe(true)
    expect(createConversation).toHaveBeenCalledTimes(2)
    expect(
      (
        await db
          .select()
          .from(schema.portalChatThreads)
          .where(eq(schema.portalChatThreads.tenantId, tenantId))
      ).length,
    ).toBe(2)
  })

  it('reconciles a committed create after the HTTP response is lost', async () => {
    const { resolver, createConversation, advance } = runtime()
    const create = createConversation.getMockImplementation()!
    createConversation.mockImplementationOnce(async (input) => {
      await create(input)
      throw new ChatwootClientRequestError('lost response')
    })
    const input = { threadId: 'group:154', userId: 7 }
    expect(
      (await resolver.ensureCurrentUserWritableThreadContext(input)).result,
    ).toBe('unavailable')
    advance()
    expect(
      (await resolver.ensureCurrentUserWritableThreadContext(input)).result,
    ).toBe('ready')
    expect(createConversation).toHaveBeenCalledTimes(1)
  })

  it('does not publish from a late old owner or retry its pending POST', async () => {
    const { resolver, createConversation, advance } = runtime()
    let entered!: () => void
    let release!: () => void
    const started = new Promise<void>((r) => {
      entered = r
    })
    const held = new Promise<void>((r) => {
      release = r
    })
    const create = createConversation.getMockImplementation()!
    createConversation.mockImplementationOnce(async (input) => {
      entered()
      await held
      return create(input)
    })
    const input = { threadId: 'group:154', userId: 7 }
    const old = resolver.ensureCurrentUserWritableThreadContext(input)
    await started
    try {
      advance()
      expect(
        (await resolver.ensureCurrentUserWritableThreadContext(input)).result,
      ).toBe('unavailable')
    } finally {
      release()
    }
    expect((await old).result).toBe('unavailable')
    advance()
    expect(
      (await resolver.ensureCurrentUserWritableThreadContext(input)).result,
    ).toBe('ready')
    expect(createConversation).toHaveBeenCalledTimes(1)
  })

  it('recovers a crash before POST only through the quiesced zero operator path', async () => {
    const { repository, resolver, client, clock, createConversation, advance } =
      runtime()
    const begin = repository.beginThreadBootstrapCreate
    repository.beginThreadBootstrapCreate = async (...args) => {
      await begin(...args)
      throw new Error('crash after creating commit, before POST')
    }
    const input = { threadId: 'group:154', userId: 7 }
    await expect(
      resolver.ensureCurrentUserWritableThreadContext(input),
    ).rejects.toThrow('crash after creating')
    repository.beginThreadBootstrapCreate = begin
    advance()
    expect(
      (await resolver.ensureCurrentUserWritableThreadContext(input)).result,
    ).toBe('unavailable')
    expect(createConversation).not.toHaveBeenCalled()
    const [claim] = await db
      .select()
      .from(schema.portalChatThreadBootstraps)
      .where(eq(schema.portalChatThreadBootstraps.tenantId, tenantId))
    const {
      threadId,
      ownerToken,
      sourceId,
      proposedSourceId,
      contactId,
      inboxId,
      accountId,
      baseUrl,
      expectedSourceId,
      expectedConversationId,
    } = claim!
    const receipt = {
      version: 1,
      tenantId,
      threadId,
      ownerToken,
      sourceId,
      proposedSourceId,
      contactId,
      inboxId,
      accountId,
      baseUrl,
      expectedSourceId,
      expectedConversationId,
      operator: 'operator@example.invalid',
      verifiedAt: clock().toISOString(),
      evidenceReference: 'synthetic-quiescence',
      evidenceSha256: 'a'.repeat(64),
      portalExecutorsStopped: true,
      chatwootExecutorsTerminated: true,
      noInFlightChatwootTransactions: true,
      terminatedExecutors: ['synthetic-portal', 'synthetic-native'],
    }
    expect(
      await recoverUncertainBootstrap({
        receipt,
        tenantId,
        repository,
        client,
        now: clock,
      }),
    ).toBe(true)
    await expect(
      recoverUncertainBootstrap({
        receipt,
        tenantId,
        repository,
        client,
        now: clock,
      }),
    ).rejects.toThrow()
    const audit = await db
      .select()
      .from(schema.portalAdminAuditEvents)
      .where(eq(schema.portalAdminAuditEvents.tenantId, tenantId))
    expect(audit).toHaveLength(1)
    expect(audit[0]!.action).toBe('thread_bootstrap_retry_authorized')
    expect(
      (await resolver.ensureCurrentUserWritableThreadContext(input)).result,
    ).toBe('ready')
    expect(createConversation).toHaveBeenCalledTimes(1)
  })

  it('reuses its durable ContactInbox candidate after source creation loses a response', async () => {
    const { resolver, client, createConversation } = runtime()
    let source: string | null = null
    client.findBootstrapContactSource = async () => source
    client.createContactInbox = vi.fn(async ({ sourceId }) => {
      source = sourceId
      throw new ChatwootClientRequestError('source response lost')
    })
    expect(
      (
        await resolver.ensureCurrentUserWritableThreadContext({
          threadId: 'group:154',
          userId: 7,
        })
      ).result,
    ).toBe('ready')
    expect(source).toMatch(/^portal-contact:/)
    expect(createConversation).toHaveBeenCalledWith({
      contactId: 154,
      sourceId: source,
    })
  })

  it('refreshes group access before dispatch and refuses revoked access', async () => {
    const { resolver, client, createConversation } = runtime()
    const lookup = client.findBootstrapConversation
    client.findBootstrapConversation = async (input) => {
      client.findContactById = async () => null
      return lookup(input)
    }
    expect(
      (
        await resolver.ensureCurrentUserWritableThreadContext({
          threadId: 'group:154',
          userId: 7,
        })
      ).result,
    ).toBe('unavailable')
    expect(createConversation).not.toHaveBeenCalled()
  })
})
