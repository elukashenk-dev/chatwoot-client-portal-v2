import type { ChatwootConversation } from './client.js'
import { ChatwootClientRequestError } from './errors.js'

export type BootstrapConnection = {
  baseUrl: string
  accountId: number
  inboxId: number
}
export type BootstrapLookup =
  | { kind: 'zero' | 'conflict' }
  | { kind: 'one'; conversation: ChatwootConversation }

type Config = { baseUrl: string; accountId: number; portalInboxId: number }
type Options = {
  assertConfigured: () => Config
  requestJson: (url: URL, message: string) => Promise<unknown>
  fetchContactDetails: (id: number) => Promise<unknown>
}
function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
function invalid(): never {
  throw new ChatwootClientRequestError(
    'Chatwoot bootstrap identity or result is inconsistent.',
  )
}
const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) > 0

export function createChatwootBootstrapClient({
  assertConfigured,
  requestJson,
  fetchContactDetails,
}: Options) {
  async function findBootstrapContactSource(
    contactId: number,
  ): Promise<string | null> {
    const config = assertConfigured()
    if (!positive(contactId)) invalid()
    const contact = object(await fetchContactDetails(contactId))
    if (contact.id !== contactId || !Array.isArray(contact.contact_inboxes))
      invalid()
    const sources = new Set<string>()
    for (const raw of contact.contact_inboxes) {
      const binding = object(raw)
      const inbox = object(binding.inbox)
      if (!positive(inbox.id)) invalid()
      if (inbox.id !== config.portalInboxId) continue
      if (inbox.channel_type !== 'Channel::Api') invalid()
      if (typeof binding.source_id !== 'string' || !binding.source_id.trim())
        invalid()
      sources.add(binding.source_id)
    }
    if (sources.size > 1) invalid()
    if (sources.size === 0) {
      const inbox = object(
        await requestJson(
          new URL(
            `/api/v1/accounts/${config.accountId}/inboxes/${config.portalInboxId}`,
            config.baseUrl,
          ),
          'Chatwoot bootstrap inbox is unavailable.',
        ),
      )
      if (
        inbox.id !== config.portalInboxId ||
        inbox.channel_type !== 'Channel::Api'
      )
        invalid()
    }
    return [...sources][0] ?? null
  }
  return {
    getBootstrapConnection(): BootstrapConnection {
      const config = assertConfigured()
      return {
        baseUrl: config.baseUrl,
        accountId: config.accountId,
        inboxId: config.portalInboxId,
      }
    },
    findBootstrapContactSource,
    async findBootstrapConversation({
      contactId,
      sourceId,
    }: {
      contactId: number
      sourceId: string
    }): Promise<BootstrapLookup> {
      const config = assertConfigured()
      if (!positive(contactId) || !sourceId.trim()) invalid()
      // Conversation list is Jbuilder; unlike webhooks it has no contact_inbox.
      if ((await findBootstrapContactSource(contactId)) !== sourceId) invalid()
      const url = new URL(
        `/api/v1/accounts/${config.accountId}/conversations`,
        config.baseUrl,
      )
      url.searchParams.set('status', 'all')
      url.searchParams.set('source_id', sourceId)
      url.searchParams.set('page', '1')
      const data = object(
        object(
          await requestJson(url, 'Chatwoot bootstrap lookup is unavailable.'),
        ).data,
      )
      const count = object(data.meta).all_count
      const rows = data.payload
      if (
        !Number.isSafeInteger(count) ||
        Number(count) < 0 ||
        !Array.isArray(rows)
      )
        invalid()
      if (Number(count) > 1) return { kind: 'conflict' }
      if (rows.length !== count) invalid()
      if (count === 0) return { kind: 'zero' }
      const row = object(rows[0])
      const meta = object(row.meta)
      if (
        !positive(row.id) ||
        row.account_id !== config.accountId ||
        row.inbox_id !== config.portalInboxId ||
        object(meta.sender).id !== contactId ||
        meta.channel !== 'Channel::Api' ||
        typeof row.status !== 'string'
      )
        invalid()
      return {
        kind: 'one',
        conversation: {
          id: row.id,
          inboxId: config.portalInboxId,
          channelType: 'Channel::Api',
          assigneeName: null,
          status: row.status,
          createdAt: typeof row.created_at === 'number' ? row.created_at : null,
          lastActivityAt:
            typeof row.last_activity_at === 'number'
              ? row.last_activity_at
              : null,
        },
      }
    },
  }
}
