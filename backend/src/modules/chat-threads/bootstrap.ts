import type { ChatwootClient } from '../../integrations/chatwoot/client.js'
import { ChatwootClientRequestError } from '../../integrations/chatwoot/errors.js'
import type { ChatThreadsRepository } from './repository.js'
import {
  buildThreadContext,
  createUnavailableRuntimeContext,
  mapPersistedThreadConversation,
} from './runtimeContext.js'
import type { CurrentUserChatThreadContext } from './types.js'

export type BootstrapRepository = Pick<
  ChatThreadsRepository,
  | 'claimThreadBootstrap'
  | 'beginThreadBootstrapCreate'
  | 'completeThreadBootstrap'
  | 'conflictThreadBootstrap'
>
export type BootstrapClient = Pick<
  ChatwootClient,
  | 'getBootstrapConnection'
  | 'findBootstrapContactSource'
  | 'findBootstrapConversation'
  | 'createContactInbox'
  | 'createConversation'
>

export async function bootstrapThreadConversation({
  context,
  repository,
  client,
  refresh,
  now,
  staleConversationId = null,
}: {
  context: CurrentUserChatThreadContext
  repository: BootstrapRepository
  client: BootstrapClient
  refresh: () => Promise<CurrentUserChatThreadContext>
  now: () => Date
  staleConversationId?: number | null
}): Promise<CurrentUserChatThreadContext> {
  const { activeThread, portalChatThreadId, targetChatwootContactId } = context
  if (
    !activeThread ||
    portalChatThreadId === null ||
    targetChatwootContactId === null
  )
    return context
  const pending = () =>
    buildThreadContext({
      ...context,
      chatwootConversation: null,
      reason: 'conversation_mapping_unavailable',
      result: 'unavailable',
    })
  const freshAccess = async () => {
    const current = await refresh()
    return (
      current.portalChatThreadId === portalChatThreadId &&
      current.targetChatwootContactId === targetChatwootContactId &&
      current.linkedContactId === context.linkedContactId &&
      current.activeThread?.id === activeThread.id &&
      (current.result === 'ready' || current.reason === 'conversation_missing')
    )
  }
  try {
    const outcome = await repository.claimThreadBootstrap({
      threadId: portalChatThreadId,
      contactId: targetChatwootContactId,
      connection: client.getBootstrapConnection(),
      staleConversationId,
      now: now(),
    })
    if (outcome.kind === 'unavailable') return pending()
    if (outcome.kind === 'ready')
      return buildThreadContext({
        ...context,
        chatwootContactSourceId: outcome.thread.chatwootContactSourceId,
        chatwootConversation: mapPersistedThreadConversation(outcome.thread),
        reason: 'none',
        result: 'ready',
      })
    let claim = outcome.claim
    let sourceId = await client.findBootstrapContactSource(
      targetChatwootContactId,
    )
    if (
      !sourceId &&
      claim.phase === 'preparing' &&
      claim.expectedSourceId === null &&
      claim.sourceId === null
    ) {
      if (!(await freshAccess())) return pending()
      try {
        await client.createContactInbox({
          contactId: targetChatwootContactId,
          sourceId: claim.proposedSourceId,
        })
      } catch (error) {
        if (!(error instanceof ChatwootClientRequestError)) throw error
        // A lost response is safe only because retries reuse the same unique
        // API ContactInbox source candidate. Never invent another candidate.
      }
      sourceId = await client.findBootstrapContactSource(
        targetChatwootContactId,
      )
      if (sourceId !== claim.proposedSourceId) return pending()
    }
    if (
      !sourceId ||
      (claim.sourceId !== null && claim.sourceId !== sourceId) ||
      (claim.expectedSourceId !== null && claim.expectedSourceId !== sourceId)
    )
      return pending()
    let lookup = await client.findBootstrapConversation({
      contactId: targetChatwootContactId,
      sourceId,
    })
    if (lookup.kind === 'zero' && claim.phase === 'preparing') {
      if (!(await freshAccess())) return pending()
      const dispatch = await repository.beginThreadBootstrapCreate(
        claim,
        sourceId,
        now(),
      )
      if (!dispatch) return pending()
      claim = dispatch
      const created = await client.createConversation({
        contactId: targetChatwootContactId,
        sourceId,
      })
      lookup = await client.findBootstrapConversation({
        contactId: targetChatwootContactId,
        sourceId,
      })
      if (
        lookup.kind !== 'one' ||
        lookup.conversation.id !== created.id ||
        created.inboxId !== claim.inboxId
      ) {
        if (lookup.kind === 'conflict')
          await repository.conflictThreadBootstrap(claim, now())
        return pending()
      }
    }
    if (lookup.kind === 'conflict') {
      await repository.conflictThreadBootstrap(claim, now())
      return pending()
    }
    if (lookup.kind !== 'one' || !(await freshAccess())) return pending()
    const thread = await repository.completeThreadBootstrap(
      claim,
      sourceId,
      lookup.conversation.id,
      now(),
    )
    if (!thread) return pending()
    return buildThreadContext({
      ...context,
      chatwootContactSourceId: sourceId,
      chatwootConversation: mapPersistedThreadConversation(thread),
      reason: 'none',
      result: 'ready',
    })
  } catch (error) {
    return createUnavailableRuntimeContext({
      activeThread,
      error,
      currentUserEmail: context.currentUserEmail,
      currentUserName: context.currentUserName,
      linkedContactId: context.linkedContactId,
      portalChatThreadId,
      targetChatwootContactId,
      threadType: context.threadType,
    })
  }
}
