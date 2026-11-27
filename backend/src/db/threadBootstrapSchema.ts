import { sql } from 'drizzle-orm'
import {
  check,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { portalChatThreads, portalTenants } from './schema.js'

const tz = { mode: 'date', withTimezone: true } as const
export const portalChatThreadBootstraps = pgTable(
  'portal_chat_thread_bootstraps',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .notNull()
      .references(() => portalTenants.id, { onDelete: 'restrict' }),
    threadId: integer('thread_id')
      .notNull()
      .references(() => portalChatThreads.id, { onDelete: 'cascade' }),
    contactId: integer('contact_id').notNull(),
    inboxId: integer('inbox_id').notNull(),
    baseUrl: text('base_url').notNull(),
    accountId: integer('account_id').notNull(),
    ownerToken: text('owner_token').notNull(),
    proposedSourceId: text('proposed_source_id').notNull(),
    sourceId: text('source_id'),
    expectedSourceId: text('expected_source_id'),
    expectedConversationId: integer('expected_conversation_id'),
    resultConversationId: integer('result_conversation_id'),
    phase: text('phase')
      .$type<'preparing' | 'creating' | 'complete' | 'conflict'>()
      .notNull(),
    leaseUntil: timestamp('lease_until', tz).notNull(),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', tz).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('portal_chat_bootstrap_thread_unique').on(
      t.tenantId,
      t.threadId,
    ),
    uniqueIndex('portal_chat_bootstrap_contact_unique').on(
      t.tenantId,
      t.contactId,
      t.inboxId,
    ),
    check(
      'portal_chat_bootstrap_phase_check',
      sql`${t.phase} in ('preparing', 'creating', 'complete', 'conflict')`,
    ),
    check(
      'portal_chat_bootstrap_creating_source_check',
      sql`${t.phase} <> 'creating' or ${t.sourceId} is not null`,
    ),
  ],
)
