import { randomUUID } from 'node:crypto'
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  copyFile,
  rm,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Pool } from 'pg'
import { describe, expect, it } from 'vitest'

const testUrl = process.env.PORTAL_POSTGRES_TEST_URL
;(testUrl ? describe : describe.skip)('additive bootstrap migration', () => {
  it('upgrades populated schema0026 without changing any existing table rows', async () => {
    const name = `bootstrap_migration_${randomUUID().replaceAll('-', '')}`
    const admin = new Pool({ connectionString: testUrl, max: 1 })
    const folder = await mkdtemp(join(tmpdir(), 'portal-schema26-'))
    let target: Pool | undefined
    try {
      await admin.query(`CREATE DATABASE ${name}`)
      const url = new URL(testUrl!)
      url.pathname = `/${name}`
      target = new Pool({ connectionString: url.href, max: 1 })
      const db = drizzle(target)
      const journal = JSON.parse(
        await readFile('drizzle/meta/_journal.json', 'utf8'),
      )
      journal.entries = journal.entries.filter(
        (entry: { idx: number }) => entry.idx <= 26,
      )
      await mkdir(join(folder, 'meta'))
      await writeFile(
        join(folder, 'meta/_journal.json'),
        JSON.stringify(journal),
      )
      for (const entry of journal.entries)
        await copyFile(
          `drizzle/${entry.tag}.sql`,
          join(folder, `${entry.tag}.sql`),
        )
      await migrate(db, { migrationsFolder: folder })
      await target.query(`INSERT INTO portal_tenants (id, slug, display_name, primary_domain, public_base_url, chatwoot_base_url, chatwoot_account_id, chatwoot_portal_inbox_id, chatwoot_api_access_token_ciphertext, chatwoot_webhook_secret_ciphertext) VALUES (1,'migration','Migration','migration.invalid','https://migration.invalid','https://cw.invalid',1,1,'synthetic','synthetic');
        INSERT INTO portal_users (id,tenant_id,email) VALUES (1,1,'migration@example.invalid');
        INSERT INTO portal_chat_threads (id,tenant_id,thread_type,portal_user_id,chatwoot_contact_id,chatwoot_inbox_id,chatwoot_contact_source_id,chatwoot_conversation_id) VALUES (1,1,'private',1,44,1,'source',23);
        INSERT INTO portal_admin_audit_events (tenant_id,action,outcome,metadata) VALUES (1,'migration_fixture','success','{"preserve":true}');`)
      const tables = (
        await target.query(
          "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
        )
      ).rows.map((r) => r.tablename as string)
      const snapshot = async () => {
        const result: Record<string, unknown> = {}
        for (const table of tables) {
          if (!/^[a-z_]+$/.test(table)) throw new Error('Unexpected test table')
          result[table] = (
            await target!.query(
              `SELECT row_to_json(t) AS data FROM "${table}" t ORDER BY row_to_json(t)::text`,
            )
          ).rows
        }
        return result
      }
      const before = await snapshot()
      await migrate(db, { migrationsFolder: 'drizzle' })
      expect(await snapshot()).toEqual(before)
      expect(
        (await target.query('SELECT * FROM portal_chat_thread_bootstraps'))
          .rows,
      ).toEqual([])
      const after = (
        await target.query(
          "SELECT tablename FROM pg_tables WHERE schemaname='public'",
        )
      ).rows.map((r) => r.tablename as string)
      expect(after.filter((table) => !tables.includes(table))).toEqual([
        'portal_chat_thread_bootstraps',
      ])
    } finally {
      await target?.end()
      await admin.query(`DROP DATABASE IF EXISTS ${name}`)
      await admin.end()
      await rm(folder, { recursive: true, force: true })
    }
  })
})
