import type {
  ChatwootClient,
  ChatwootContact,
} from '../../integrations/chatwoot/client.js'
import {
  bootstrapThreadConversation,
  type BootstrapRepository,
  type BootstrapClient,
} from './bootstrap.js'
import { ApiError } from '../../lib/errors.js'
import { assertPortalGroupContactEnabled } from './contactAttributes.js'
import type { ChatThreadsRepository } from './repository.js'
import {
  buildContextFromThreadRecord,
  buildThreadContext,
  createUnavailableRuntimeContext,
  parseRuntimeThreadId,
} from './runtimeContext.js'
import {
  buildGroupThread,
  buildPrivateThread,
  type CurrentUserChatThreadContext,
} from './types.js'

type ChatThreadRuntimeRepository = BootstrapRepository &
  Pick<
    ChatThreadsRepository,
    'findThreadById' | 'upsertGroupThread' | 'upsertPrivateThread'
  >

type ChatThreadRuntimeChatwootClient = BootstrapClient &
  Pick<ChatwootClient, 'findContactById'>

type PersonAttributes = {
  groupContactIds: number[]
}

type CreateChatThreadRuntimeResolverOptions = {
  chatThreadsRepository: ChatThreadRuntimeRepository
  chatwootClient: ChatThreadRuntimeChatwootClient
  findLinkedPersonContact: (userId: number) => Promise<ChatwootContact>
  now?: () => Date
  portalInboxId: number
  readPersonAttributes: (contact: ChatwootContact) => PersonAttributes
}

export function createChatThreadRuntimeResolver({
  chatThreadsRepository,
  chatwootClient,
  findLinkedPersonContact,
  now = () => new Date(),
  portalInboxId,
  readPersonAttributes,
}: CreateChatThreadRuntimeResolverOptions) {
  async function resolveCurrentUserThread({
    threadId,
    userId,
  }: {
    threadId: string
    userId: number
  }) {
    const parsedThread = parseRuntimeThreadId(threadId)

    if (!parsedThread) {
      return buildThreadContext({
        activeThread: null,
        chatwootConversation: null,
        currentUserEmail: null,
        currentUserName: null,
        linkedContactId: null,
        portalChatThreadId: null,
        reason: 'thread_invalid',
        result: 'not_ready',
        targetChatwootContactId: null,
        threadType: null,
      })
    }

    let personContact: ChatwootContact

    try {
      personContact = await findLinkedPersonContact(userId)
    } catch (error) {
      return createUnavailableRuntimeContext({
        activeThread: null,
        error,
        linkedContactId: null,
        portalChatThreadId: null,
        targetChatwootContactId: null,
        threadType: parsedThread.type,
      })
    }

    const personAttributes = readPersonAttributes(personContact)
    const refreshedAt = now()

    if (parsedThread.type === 'private') {
      const threadRecord = await chatThreadsRepository.upsertPrivateThread({
        chatwootContactId: personContact.id,
        chatwootInboxId: portalInboxId,
        now: refreshedAt,
        userId,
      })

      return buildContextFromThreadRecord({
        activeThread: buildPrivateThread(),
        linkedContactId: personContact.id,
        threadRecord,
        userContact: personContact,
      })
    }

    if (
      !personAttributes.groupContactIds.includes(
        parsedThread.chatwootGroupContactId,
      )
    ) {
      return buildThreadContext({
        activeThread: null,
        chatwootConversation: null,
        currentUserEmail: personContact.email,
        currentUserName: personContact.name,
        linkedContactId: personContact.id,
        portalChatThreadId: null,
        reason: 'thread_access_denied',
        result: 'not_ready',
        targetChatwootContactId: parsedThread.chatwootGroupContactId,
        threadType: 'group',
      })
    }

    const groupContact = await chatwootClient.findContactById(
      parsedThread.chatwootGroupContactId,
    )

    if (!groupContact) {
      return buildThreadContext({
        activeThread: null,
        chatwootConversation: null,
        currentUserEmail: personContact.email,
        currentUserName: personContact.name,
        linkedContactId: personContact.id,
        portalChatThreadId: null,
        reason: 'thread_access_denied',
        result: 'not_ready',
        targetChatwootContactId: parsedThread.chatwootGroupContactId,
        threadType: 'group',
      })
    }

    try {
      assertPortalGroupContactEnabled(groupContact)
    } catch (error) {
      if (error instanceof ApiError) {
        return buildThreadContext({
          activeThread: null,
          chatwootConversation: null,
          currentUserEmail: personContact.email,
          currentUserName: personContact.name,
          linkedContactId: personContact.id,
          portalChatThreadId: null,
          reason: 'thread_access_denied',
          result: 'not_ready',
          targetChatwootContactId: groupContact.id,
          threadType: 'group',
        })
      }

      throw error
    }

    const threadRecord = await chatThreadsRepository.upsertGroupThread({
      chatwootContactId: groupContact.id,
      chatwootInboxId: portalInboxId,
      now: refreshedAt,
    })

    return buildContextFromThreadRecord({
      activeThread: buildGroupThread(groupContact),
      linkedContactId: personContact.id,
      threadRecord,
      userContact: personContact,
    })
  }

  return {
    async ensureCurrentUserWritableThreadContext({
      threadId,
      userId,
    }: {
      threadId: string
      userId: number
    }): Promise<CurrentUserChatThreadContext> {
      const context = await resolveCurrentUserThread({
        threadId,
        userId,
      })

      if (context.result === 'ready') {
        return context
      }

      if (
        context.result === 'not_ready' &&
        context.reason === 'conversation_missing'
      ) {
        return bootstrapThreadConversation({
          context,
          repository: chatThreadsRepository,
          client: chatwootClient,
          refresh: () => resolveCurrentUserThread({ threadId, userId }),
          now,
        })
      }

      return context
    },

    async recoverCurrentUserWritableThreadContext({
      staleConversationId,
      threadId,
      userId,
    }: {
      staleConversationId: number
      threadId: string
      userId: number
    }): Promise<CurrentUserChatThreadContext> {
      const context = await resolveCurrentUserThread({
        threadId,
        userId,
      })

      if (
        context.result === 'ready' &&
        context.chatwootConversation?.id === staleConversationId
      ) {
        return bootstrapThreadConversation({
          context,
          repository: chatThreadsRepository,
          client: chatwootClient,
          refresh: () => resolveCurrentUserThread({ threadId, userId }),
          now,
          staleConversationId,
        })
      }

      if (
        context.result === 'not_ready' &&
        context.reason === 'conversation_missing'
      ) {
        return bootstrapThreadConversation({
          context,
          repository: chatThreadsRepository,
          client: chatwootClient,
          refresh: () => resolveCurrentUserThread({ threadId, userId }),
          now,
        })
      }

      return context
    },

    async getCurrentUserThreadContext({
      threadId,
      userId,
    }: {
      threadId: string
      userId: number
    }): Promise<CurrentUserChatThreadContext> {
      return resolveCurrentUserThread({
        threadId,
        userId,
      })
    },
  }
}
