import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { eq } from 'drizzle-orm'
import { loadEnv } from '../config/env.js'
import { createDatabaseClient } from '../db/client.js'
import { portalTenants } from '../db/schema.js'
import { createChatwootClientFactory } from '../integrations/chatwoot/client.js'
import { createThreadBootstrapRepository } from '../modules/chat-threads/bootstrapRepository.js'
import { recoverUncertainBootstrap } from '../modules/chat-threads/bootstrapRecovery.js'
import {
  decodeTenantSecretKey,
  decryptTenantSecret,
} from '../modules/tenants/secrets.js'

// No migrations, bootstrap, inbound API or native mutation in this command.
const receiptPath = process.argv
  .find((arg) => arg.startsWith('--receipt='))
  ?.slice(10)
if (!receiptPath)
  throw new Error(
    'Pass --receipt=<private maintenance receipt JSON>. See operations/thread-bootstrap-recovery.md.',
  )
const file = await open(receiptPath, constants.O_RDONLY | constants.O_NOFOLLOW)
let receipt: unknown
try {
  const stat = await file.stat()
  if (!stat.isFile() || stat.size > 16_384 || (stat.mode & 0o077) !== 0)
    throw new Error(
      'Receipt must be a regular private file (0600), at most 16 KiB.',
    )
  receipt = JSON.parse(await file.readFile('utf8'))
} finally {
  await file.close()
}
const tenantId = (receipt as { tenantId?: unknown })?.tenantId
if (!Number.isSafeInteger(tenantId) || Number(tenantId) <= 0)
  throw new Error('Receipt requires tenantId.')
const env = loadEnv()
if (!env.PORTAL_TENANT_SECRET_KEY)
  throw new Error('PORTAL_TENANT_SECRET_KEY is required.')
const database = createDatabaseClient({ connectionString: env.DATABASE_URL })
try {
  const [tenant] = await database.db
    .select()
    .from(portalTenants)
    .where(eq(portalTenants.id, Number(tenantId)))
  if (!tenant || tenant.status !== 'active')
    throw new Error('Active tenant not found.')
  const client = createChatwootClientFactory().forTenant({
    baseUrl: tenant.chatwootBaseUrl,
    accountId: tenant.chatwootAccountId,
    portalInboxId: tenant.chatwootPortalInboxId,
    apiAccessToken: decryptTenantSecret(
      tenant.chatwootApiAccessTokenCiphertext,
      decodeTenantSecretKey(env.PORTAL_TENANT_SECRET_KEY),
    ),
  })
  const changed = await recoverUncertainBootstrap({
    receipt,
    tenantId: tenant.id,
    client,
    repository: createThreadBootstrapRepository(database.db, tenant.id),
  })
  if (!changed) throw new Error('Claim changed or is busy; nothing reset.')
  console.log(
    JSON.stringify({ result: 'retry_authorized', tenantId: tenant.id }),
  )
} finally {
  await database.close()
}
