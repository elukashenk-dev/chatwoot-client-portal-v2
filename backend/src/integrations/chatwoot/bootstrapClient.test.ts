import { describe, expect, it, vi } from 'vitest'
import { createChatwootBootstrapClient } from './bootstrapClient.js'

const connection = {
  accountId: 3,
  baseUrl: 'https://cw.example.invalid',
  portalInboxId: 9,
}
const identity = { contactId: 44, sourceId: 'owned-source' }
const conversation = {
  id: 23,
  account_id: 3,
  inbox_id: 9,
  status: 'resolved',
  meta: { channel: 'Channel::Api', sender: { id: 44 } },
}
function client(payload: unknown) {
  const requestJson = vi.fn().mockResolvedValue(payload)
  return {
    requestJson,
    api: createChatwootBootstrapClient({
      assertConfigured: () => connection,
      requestJson,
      fetchContactDetails: vi.fn().mockResolvedValue(
        typeof payload === 'object' && payload !== null && 'id' in payload
          ? payload
          : {
              id: 44,
              contact_inboxes: [
                {
                  source_id: 'owned-source',
                  inbox: { id: 9, channel_type: 'Channel::Api' },
                },
              ],
            },
      ),
    }),
  }
}
describe('exact bootstrap source lookup', () => {
  it('refuses a non-API configured contact inbox before a zero conversation lookup', async () => {
    const { api, requestJson } = client({
      id: 44,
      contact_inboxes: [
        {
          source_id: 'owned-source',
          inbox: { id: 9, channel_type: 'Channel::WebWidget' },
        },
      ],
    })
    await expect(api.findBootstrapContactSource(44)).rejects.toThrow()
    expect(requestJson).not.toHaveBeenCalled()
  })
  it('checks the configured inbox channel when no contact binding exists yet', async () => {
    const { api, requestJson } = client({ id: 44, contact_inboxes: [] })
    requestJson.mockResolvedValue({ id: 9, channel_type: 'Channel::WebWidget' })
    await expect(api.findBootstrapContactSource(44)).rejects.toThrow()
    requestJson.mockResolvedValue({ id: 9, channel_type: 'Channel::Api' })
    expect(await api.findBootstrapContactSource(44)).toBeNull()
    expect((requestJson.mock.calls[0]![0] as URL).pathname).toBe(
      '/api/v1/accounts/3/inboxes/9',
    )
  })
  it('uses status=all and source; accepts only a complete zero or one result', async () => {
    const { api, requestJson } = client({
      data: { meta: { all_count: 1 }, payload: [conversation] },
    })
    expect(await api.findBootstrapConversation(identity)).toMatchObject({
      kind: 'one',
      conversation: { id: 23, status: 'resolved' },
    })
    const url = requestJson.mock.calls[0]![0] as URL
    expect(url.pathname).toBe('/api/v1/accounts/3/conversations')
    expect(url.searchParams.get('status')).toBe('all')
    expect(url.searchParams.get('source_id')).toBe('owned-source')
    expect(
      await client({
        data: { meta: { all_count: 0 }, payload: [] },
      }).api.findBootstrapConversation(identity),
    ).toEqual({ kind: 'zero' })
  })
  it.each([
    { data: { payload: [] } },
    { data: { meta: { all_count: '0' }, payload: [] } },
    { data: { meta: { all_count: 1 }, payload: [] } },
    { data: { meta: { all_count: 0 }, payload: [conversation] } },
    { data: { meta: { all_count: -1 }, payload: [] } },
  ])('fails closed on malformed or incomplete pages', async (payload) => {
    await expect(
      client(payload).api.findBootstrapConversation(identity),
    ).rejects.toThrow()
  })
  it('detects a second result outside the first page', async () => {
    expect(
      await client({
        data: { meta: { all_count: 21 }, payload: [conversation] },
      }).api.findBootstrapConversation(identity),
    ).toEqual({ kind: 'conflict' })
  })
  it.each([
    { ...conversation, inbox_id: 8 },
    { ...conversation, account_id: 4 },
    {
      ...conversation,
      meta: { channel: 'Channel::WebWidget', sender: { id: 44 } },
    },
    { ...conversation, meta: { channel: 'Channel::Api', sender: { id: 45 } } },
  ])('rejects foreign conversation identity', async (row) => {
    await expect(
      client({
        data: { meta: { all_count: 1 }, payload: [row] },
      }).api.findBootstrapConversation(identity),
    ).rejects.toThrow()
  })
  it('checks contact identity and rejects multiple inbox sources', async () => {
    const entry = {
      source_id: 'owned-source',
      inbox: { id: 9, channel_type: 'Channel::Api' },
    }
    expect(
      await client({
        id: 44,
        contact_inboxes: [entry],
      }).api.findBootstrapContactSource(44),
    ).toBe('owned-source')
    await expect(
      client({
        id: 45,
        contact_inboxes: [entry],
      }).api.findBootstrapContactSource(44),
    ).rejects.toThrow()
    await expect(
      client({
        id: 44,
        contact_inboxes: [entry, { ...entry, source_id: 'second' }],
      }).api.findBootstrapContactSource(44),
    ).rejects.toThrow()
  })
})
