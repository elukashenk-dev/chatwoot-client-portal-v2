import { createHash, randomUUID } from 'node:crypto'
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
} from 'vitest'
import { runDatabaseMigrations } from '../../db/migrate.js'
import * as schema from '../../db/schema.js'
import { seedTestTenant } from '../../test/testTenants.js'
import { createChatThreadsRepository } from './repository.js'
import { createThreadBootstrapRepository } from './bootstrapRepository.js'

const testUrl = process.env.PORTAL_POSTGRES_TEST_URL
const connection = {
  baseUrl: 'https://chatwoot.example.test',
  accountId: 1,
  inboxId: 1,
}
const start = new Date('2026-11-19T00:00:00Z')
const later = new Date(start.getTime() + 91_000)
;(testUrl ? describe : describe.skip)(
  'durable bootstrap ownership in Postgres',
  () => {
    const pool = new Pool({
      connectionString: testUrl,
      max: 2,
      connectionTimeoutMillis: 1500,
    })
    const db = drizzle({ client: pool, schema })
    let tenantId: number
    let threadId: number
    let repository: ReturnType<typeof createThreadBootstrapRepository>
    beforeAll(() => runDatabaseMigrations(db))
    beforeEach(async () => {
      const slug = `claims-${randomUUID()}`
      tenantId = (
        await seedTestTenant(db, { slug, primaryDomain: `${slug}.invalid` })
      ).id
      repository = createThreadBootstrapRepository(db, tenantId)
      threadId = (
        await createChatThreadsRepository(db, { tenantId }).upsertGroupThread({
          chatwootContactId: 44,
          chatwootInboxId: 1,
          now: start,
        })
      ).id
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
    afterAll(() => pool.end())
    const input = () => ({
      connection,
      threadId,
      contactId: 44,
      staleConversationId: null,
      now: start,
    })
    async function owned(now = start) {
      const result = await repository.claimThreadBootstrap({ ...input(), now })
      expect(result.kind).toBe('owned')
      if (result.kind !== 'owned') throw new Error('Missing owner')
      return result.claim
    }
    it('fences expired owners and reuses the source candidate', async () => {
      const first = await owned()
      expect((await repository.claimThreadBootstrap(input())).kind).toBe(
        'unavailable',
      )
      const next = await owned(later)
      expect(next.ownerToken).not.toBe(first.ownerToken)
      expect(next.proposedSourceId).toBe(first.proposedSourceId)
      expect(
        await repository.beginThreadBootstrapCreate(first, 'source', later),
      ).toBeNull()
      expect(
        await repository.beginThreadBootstrapCreate(next, 'source', later),
      ).toMatchObject({ phase: 'creating' })
    })
    it('never turns an uncertain create into another create permission', async () => {
      const first = await owned()
      expect(
        await repository.beginThreadBootstrapCreate(first, 'source', start),
      ).not.toBeNull()
      const retry = await owned(later)
      expect(retry.phase).toBe('creating')
      expect(
        await repository.beginThreadBootstrapCreate(retry, 'source', later),
      ).toBeNull()
      expect(
        await repository.completeThreadBootstrap(retry, 'source', 45, later),
      ).toMatchObject({ chatwootConversationId: 45 })
    })
    it('reserves a complete bounded publication window at the create transition', async () => {
      const claim = await owned()
      const creatingAt = new Date(start.getTime() + 89_000)
      const creating = await repository.beginThreadBootstrapCreate(
        claim,
        'source',
        creatingAt,
      )
      expect(creating?.leaseUntil).toEqual(
        new Date(creatingAt.getTime() + 90_000),
      )
      expect(
        await repository.completeThreadBootstrap(
          creating!,
          'source',
          45,
          later,
        ),
      ).toMatchObject({ chatwootConversationId: 45 })
    })
    it('rejects a foreign tenant and a changed connection before dispatch', async () => {
      expect(
        (
          await createThreadBootstrapRepository(
            db,
            tenantId + 999999,
          ).claimThreadBootstrap(input())
        ).kind,
      ).toBe('unavailable')
      const claim = await owned()
      await db
        .update(schema.portalTenants)
        .set({ chatwootAccountId: 2 })
        .where(eq(schema.portalTenants.id, tenantId))
      expect(
        await repository.beginThreadBootstrapCreate(claim, 'source', start),
      ).toBeNull()
      expect(
        await repository.completeThreadBootstrap(claim, 'source', 45, start),
      ).toBeNull()
    })
    it('rejects thread identity drift and stale publication', async () => {
      const claim = await owned()
      await db
        .update(schema.portalChatThreads)
        .set({ chatwootContactId: 99 })
        .where(eq(schema.portalChatThreads.id, threadId))
      expect(
        await repository.beginThreadBootstrapCreate(claim, 'source', start),
      ).toBeNull()
      expect(
        await repository.completeThreadBootstrap(claim, 'source', 45, start),
      ).toBeNull()
      expect(
        await repository.claimThreadBootstrap({
          ...input(),
          contactId: 99,
          now: later,
        }),
      ).toEqual({ kind: 'unavailable' })
    })
    it('returns immediately while a competing transaction holds the contact lock', async () => {
      const holder = await pool.connect()
      const digest = createHash('sha256')
        .update(`chat-threads:conversation-bootstrap:${tenantId}:44`)
        .digest()
      try {
        await holder.query('BEGIN')
        await holder.query(
          'SELECT pg_advisory_xact_lock($1::integer, $2::integer)',
          [digest.readInt32BE(0), digest.readInt32BE(4)],
        )
        expect((await repository.claimThreadBootstrap(input())).kind).toBe(
          'unavailable',
        )
      } finally {
        await holder.query('ROLLBACK')
        holder.release()
      }
    })

    it('rolls back an operator reset if the audit cannot commit', async () => {
      const original = await owned()
      const claim = await repository.beginThreadBootstrapCreate(
        original,
        'source',
        start,
      )
      expect(claim).not.toBeNull()
      const functionName = `bootstrap_audit_fail_${tenantId}`
      await pool.query(
        `CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$`,
      )
      await pool.query(
        `CREATE TRIGGER ${functionName} BEFORE INSERT ON portal_admin_audit_events FOR EACH ROW WHEN (NEW.tenant_id = ${tenantId}) EXECUTE FUNCTION ${functionName}()`,
      )
      try {
        await expect(
          repository.authorizeThreadBootstrapRetry(
            claim!,
            {
              operator: 'test@example.invalid',
              digest: 'a'.repeat(64),
              evidenceReference: 'synthetic',
            },
            later,
          ),
        ).rejects.toThrow()
        expect(await repository.readThreadBootstrap(threadId)).toMatchObject({
          phase: 'creating',
          ownerToken: claim!.ownerToken,
        })
        expect(
          await db
            .select()
            .from(schema.portalAdminAuditEvents)
            .where(eq(schema.portalAdminAuditEvents.tenantId, tenantId)),
        ).toEqual([])
      } finally {
        await pool.query(
          `DROP TRIGGER ${functionName} ON portal_admin_audit_events`,
        )
        await pool.query(`DROP FUNCTION ${functionName}()`)
      }
    })

    it('returns bounded unavailable for same-key contenders', async () => {
      const first = await owned()
      const outcomes = await Promise.all(
        Array.from({ length: 12 }, () =>
          repository.claimThreadBootstrap(input()),
        ),
      )
      expect(outcomes.every((r) => r.kind === 'unavailable')).toBe(true)
      expect(first.phase).toBe('preparing')
    })
  },
)
