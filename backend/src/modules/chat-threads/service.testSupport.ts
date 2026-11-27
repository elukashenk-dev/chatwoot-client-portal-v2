import type { BootstrapClaim, ClaimInput } from './bootstrapRepository.js'
import { vi } from 'vitest'

import type { ChatThreadContactRepository } from './contactRepository.js'
import { createChatThreadsService } from './service.js'

type ChatThreadsServiceOptions = Parameters<typeof createChatThreadsService>[0]

export type CountUnreadByThread = NonNullable<
  ChatThreadsServiceOptions['chatUnreadService']
>['countUnreadByThread']

type ChatwootClientStub = ChatThreadsServiceOptions['chatwootClient'] & {
  createContactInbox: ReturnType<typeof vi.fn>
  createConversation: ReturnType<typeof vi.fn>
  findContactByEmail: ReturnType<typeof vi.fn>
  findContactById: ReturnType<typeof vi.fn>
  findContactPortalInboxSourceId: ReturnType<typeof vi.fn>
  listContactConversations: ReturnType<typeof vi.fn>
}

export function createRepositoryStub(
  overrides: Partial<
    Pick<
      ChatThreadContactRepository,
      | 'createContactLink'
      | 'findContactLinkByUserId'
      | 'findPortalUserById'
      | 'listActivePortalUserContactLinks'
    >
  > = {},
): Pick<
  ChatThreadContactRepository,
  | 'createContactLink'
  | 'findContactLinkByUserId'
  | 'findPortalUserById'
  | 'listActivePortalUserContactLinks'
> {
  return {
    createContactLink: vi.fn().mockResolvedValue({
      chatwootContactId: 44,
      userId: 7,
    }),
    findContactLinkByUserId: vi.fn().mockResolvedValue({
      chatwootContactId: 44,
      userId: 7,
    }),
    findPortalUserById: vi.fn().mockResolvedValue({
      email: 'ivan@example.com',
      id: 7,
    }),
    listActivePortalUserContactLinks: vi.fn().mockResolvedValue([]),
    ...overrides,
  }
}

export function createChatwootClientStub({
  groupContactIds = '154',
  groupContactOverrides = {},
  overrides = {},
}: {
  groupContactIds?: string
  groupContactOverrides?: Record<string, unknown>
  overrides?: Partial<ChatwootClientStub>
} = {}): ChatwootClientStub {
  const client = {
    createContactInbox: vi.fn(),
    createConversation: vi.fn(),
    findContactByEmail: vi.fn(),
    findContactPortalInboxSourceId: vi.fn(),
    listContactConversations: vi.fn().mockResolvedValue([]),
    findContactById: vi.fn(async (contactId: number) => {
      if (contactId === 44) {
        return {
          customAttributes: {
            portal_client_group_contact_ids: groupContactIds,
            portal_enabled: true,
          },
          email: 'ivan@example.com',
          id: 44,
          name: 'Иван Петров',
        }
      }

      if (contactId === 154) {
        return {
          customAttributes: {
            portal_enabled: true,
            portal_is_group: true,
          },
          email: 'office@romashka.ru',
          id: 154,
          name: 'ООО "Ромашка"',
          ...groupContactOverrides,
        }
      }

      return null
    }),
    ...overrides,
  } as ChatwootClientStub
  client.getBootstrapConnection = () => ({
    baseUrl: 'https://chatwoot.example.test',
    accountId: 1,
    inboxId: 9,
  })
  client.findBootstrapContactSource = async (id) => {
    const source = await client.findContactPortalInboxSourceId(id)
    const created = client.createContactInbox.mock.results.at(-1)
    return source ?? (created ? (await created.value)?.sourceId : null)
  }
  client.findBootstrapConversation = async () => {
    const result = client.createConversation.mock.results.at(-1)
    return result
      ? { kind: 'one', conversation: await result.value }
      : { kind: 'zero' }
  }
  return client
}

export function createChatThreadsPersistenceRepositoryStub({
  initialGroupConversationId = null,
  initialPrivateConversationId = null,
}: {
  initialGroupConversationId?: number | null
  initialPrivateConversationId?: number | null
} = {}) {
  let groupThread = {
    chatwootContactId: 154,
    chatwootContactSourceId: null as string | null,
    chatwootConversationId: initialGroupConversationId,
    chatwootInboxId: 9,
    id: 2,
    portalUserId: null,
    threadType: 'group' as const,
  }
  let privateThread = {
    chatwootContactId: 44,
    chatwootContactSourceId: null as string | null,
    chatwootConversationId: initialPrivateConversationId,
    chatwootInboxId: 9,
    id: 1,
    portalUserId: 7,
    threadType: 'private' as const,
  }

  const repository = {
    findThreadById: vi.fn(async (id: number) => {
      if (id === privateThread.id) {
        return privateThread
      }

      if (id === groupThread.id) {
        return groupThread
      }

      return null
    }),
    claimThreadBootstrap: vi.fn(async (input: ClaimInput) => {
      const thread = input.threadId === 1 ? privateThread : groupThread
      return {
        kind: 'owned' as const,
        claim: {
          id: input.threadId,
          tenantId: 1,
          threadId: input.threadId,
          contactId: input.contactId,
          ...input.connection,
          ownerToken: 'test-owner',
          proposedSourceId: 'portal-contact:generated',
          sourceId: null,
          expectedSourceId: thread.chatwootContactSourceId,
          expectedConversationId: thread.chatwootConversationId,
          resultConversationId: null,
          phase: 'preparing' as const,
          leaseUntil: new Date(input.now.getTime() + 90_000),
          createdAt: input.now,
          updatedAt: input.now,
        },
      }
    }),
    beginThreadBootstrapCreate: vi.fn(
      async (claim: BootstrapClaim, sourceId: string) => ({
        ...claim,
        sourceId,
        phase: 'creating' as const,
      }),
    ),
    completeThreadBootstrap: vi.fn(
      async (
        claim: BootstrapClaim,
        sourceId: string,
        conversationId: number,
        now: Date,
      ) => {
        await repository.updateThreadContactSourceId({
          id: claim.threadId,
          chatwootContactSourceId: sourceId,
          now,
        })
        return repository.updateThreadConversation({
          id: claim.threadId,
          chatwootConversationId: conversationId,
          chatwootInboxId: claim.inboxId,
          now,
        })
      },
    ),
    conflictThreadBootstrap: vi.fn().mockResolvedValue(true),
    updateThreadConversation: vi.fn(async (input) => {
      if (input.id === privateThread.id) {
        privateThread = {
          ...privateThread,
          chatwootConversationId: input.chatwootConversationId,
          chatwootInboxId: input.chatwootInboxId,
        }

        return privateThread
      }

      if (input.id === groupThread.id) {
        groupThread = {
          ...groupThread,
          chatwootConversationId: input.chatwootConversationId,
          chatwootInboxId: input.chatwootInboxId,
        }

        return groupThread
      }

      return null
    }),
    updateThreadContactSourceId: vi.fn(async (input) => {
      if (input.id === privateThread.id) {
        privateThread = {
          ...privateThread,
          chatwootContactSourceId: input.chatwootContactSourceId,
        }

        return privateThread
      }

      if (input.id === groupThread.id) {
        groupThread = {
          ...groupThread,
          chatwootContactSourceId: input.chatwootContactSourceId,
        }

        return groupThread
      }

      return null
    }),
    upsertGroupThread: vi.fn(async () => groupThread),
    upsertPrivateThread: vi.fn(async () => privateThread),
  }
  return repository
}

export function createService({
  chatUnreadService,
  chatThreadsRepository = createChatThreadsPersistenceRepositoryStub(),
  chatwootClient = createChatwootClientStub(),
  now = () => new Date('2026-05-15T10:00:00.000Z'),
  portalInboxId = 9,
  repository = createRepositoryStub(),
}: {
  chatUnreadService?: ChatThreadsServiceOptions['chatUnreadService']
  chatThreadsRepository?: unknown
  chatwootClient?: ReturnType<typeof createChatwootClientStub>
  now?: () => Date
  portalInboxId?: number
  repository?: ReturnType<typeof createRepositoryStub>
} = {}) {
  return createChatThreadsService({
    ...(chatUnreadService ? { chatUnreadService } : {}),
    contactRepository: repository,
    chatThreadsRepository:
      chatThreadsRepository as ChatThreadsServiceOptions['chatThreadsRepository'],
    chatwootClient:
      chatwootClient as ChatThreadsServiceOptions['chatwootClient'],
    now,
    portalInboxId,
  })
}
