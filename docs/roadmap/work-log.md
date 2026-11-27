# Work Log

Короткая карта крупных завершенных этапов в `chatwoot-client-portal-v2`.
Мелкие fixes, transient regressions, подробные test runs, deploy logs и
execution-plan детали здесь не хранятся.

## Core Product

- `v2` закреплен как самостоятельный tenant-aware клиентский portal поверх
  Chatwoot.
- Собран рабочий customer portal baseline: auth/session, primary email-code
  access, secondary password login, password reset, protected app shell, chat
  read/send, attachments, realtime, notifications, profile и PWA foundation.
- Password reset keeps a tenant/user-scoped current recovery generation:
  завершение нового reset атомарно лишает силы более старые pending/verified
  продолжения, не затрагивая более новые поколения.
- Passwordless email-code resend cooldown belongs to tenant, normalized email
  and purpose: invalidating, verifying or consuming the current proof does not
  permit another Chatwoot lookup or email before the stored deadline.
- Realtime message and typing delivery is bound to the exact customer session
  that opened each SSE stream: inactive, expired or logged-out sessions are
  removed before delivery through bounded authority batches.
- Browser не получает Chatwoot authority; portal backend остается единственной
  authority-зоной для auth, session, profile, send, realtime, webhooks,
  notifications, read/typing sync и Chatwoot access.
- Chatwoot остается system of record для contacts, conversations, messages и
  attachments; portal database хранит только portal-owned данные и runtime
  links.

## Tenant And Runtime Baseline

- `MT-0`-`MT-8` завершены: tenant определяется по Host/domain, runtime
  Chatwoot config принадлежит tenant, persistence/auth/chat/webhooks/frontend
  metadata/PWA identity стали tenant-aware.
- Dedicated install работает как тот же multi-tenant runtime с одним tenant;
  shared SaaS остается целевой моделью для многих tenants.
- Single-tenant `CHATWOOT_*` runtime compatibility удалена; bootstrap идет
  через tenant-owned `DEFAULT_TENANT_CHATWOOT_*`.
- Clean schema baseline принят: `portal_chat_threads` является единственной
  portal chat mapping schema, migration history сжата, старые portal users и
  старые chat mappings не сохраняются.
- Portal maintenance cleanup добавлен для service traces: send ledger,
  webhook deliveries, expired rate-limit buckets, sessions and verification
  records; Chatwoot-owned data and `portal_chat_threads` не удаляются.
- Local integration baseline aligned with Chatwoot CE `v4.15.1`: development
  runtime запускает Puma, Sidekiq и Vite вместе, а trusted
  `*.127.0.0.1.nip.io` API Channel webhooks используют local-only SafeFetch
  private-network opt-in.

## Chat And PWA Baseline

- Portal-owned `threadId` runtime реализован: `private:me` и групповые
  `group:<id>` threads валидируются backend через tenant/session/contact
  boundary, а Chatwoot conversation IDs не являются browser authority.
- Group send добавляет Chatwoot-visible Markdown author prefix; portal transcript
  показывает authors через structured metadata.
- Chatwoot recovery source IDs are scoped by portal user, so equal browser
  message keys from different group members cannot alias messages or authors.
- Chat info, media/files, search, bounded history context, support availability
  and working hours работают как chat-adjacent full-screen pages/flows через
  backend authority.
- Attachment, thread, message and participant avatars are exposed only through
  portal-owned proxy URLs; browser does not receive direct Chatwoot asset URLs.
- Attachment upload admission runs before multipart body reads: each user has
  five starts per minute across chats, each backend process holds at most two
  active uploads, and complete request receipt is limited to five minutes.
- Attachment UX program is implemented: one message can contain up to five
  ordered files within 40 MiB; picker, clipboard, file-only drag-and-drop and
  mobile photo/camera/file controls share one previewable local draft with
  progress, upload-only cancellation and manual retry. Supported installed
  PWAs can also receive PNG/JPEG/WebP through a bounded 15-minute
  host/tenant/user share draft that still requires live auth, explicit
  destination and `Отправить`; real-device share-sheet registration remains
  tracked in `F-PWA-006`.
- Group member avatars render in group info and transcript when backend can map
  a participant/contact; unknown group authors keep initials fallback.
- Support messages in group transcripts are visually marked with compact
  `Поддержка` badges only on the first message of each support block.
- Customer read sync and two-way typing are implemented through backend
  Chatwoot Public API/webhook boundaries; portal user-sent messages still show
  `Отправлено`, not fake support-read receipts.
- Chat notifications are tenant/user/thread scoped: global settings,
  chat-level overrides, sound, Web Push subscription lifecycle, safe push
  routing metadata, backend-owned unread counts and app badge updates.
- Push registration keeps at most five recent active subscriptions per user,
  preserves one active owner per endpoint under concurrency and bounds each
  message delivery to five subscriptions.
- Offline-first PWA MVP is implemented: app shell cache, scoped IndexedDB
  tenant/auth/chat snapshots, durable text outbox, foreground drain,
  Background Sync progressive enhancement and unified startup/connection UX.

## Profile Baseline

- `Профиль` is available from the grouped right chat menu as a protected
  full-screen app route.
- Profile fields are read-only: `Имя`, `Email`, `Телефон`.
- Profile data uses portal user plus linked Chatwoot contact boundary; missing
  contact fails closed without exposing Chatwoot authority.
- Avatar upload/replace goes through portal backend, validates JPEG/PNG/GIF up
  to `15 MB`, updates only the current linked Chatwoot contact and returns a
  portal-owned `/api/profile/avatar` URL.

## Production Baseline

- Production Chatwoot uses the existing 4.17.1-based deployment (source
  `4feb653c44ffb7ad8e608f8f640630ac1c0652c1`, verified 2026-11-16); portal
  webhook signing uses the tenant API Channel `channel_api.secret`.
- Primary production Chatwoot admin/runtime URL is `https://app.lancora.ru`;
  no legacy Chatwoot host is part of the active production runtime baseline.
- Production portal is deployed at `https://lk.provgroup.ru` as tenant-aware
  install for `provgroup`, using Chatwoot base URL `https://app.lancora.ru`.
- `pronalogi` was archived on 2026-11-16 at the owner's request; its data
  is preserved. `provgroup` is the only active portal tenant. Telegram bridge
  remains disabled.
- Historical `MT-10` production tenant smoke completed for the first two
  customer tenants: `pronalogi` (`https://lk.pronalogi.pro`, Chatwoot account `2`, API
  inbox `6`) and `provgroup` (`https://lk.provgroup.ru`, Chatwoot account `1`,
  API inbox `5`) both resolved by tenant host, passed Chatwoot connection
  verification and supported customer login plus portal-to-Chatwoot messaging
  through `https://app.lancora.ru`.
- Production service mail sender is `Lancora <no-reply@lancora.ru>` through
  Yandex 360 SMTP for both portal verification emails and Chatwoot service
  mail.
- Custom client-domain ingress/cert automation is available through
  `scripts/configure-tenant-domain-ingress.sh`: it verifies DNS, prepares a
  dedicated host Nginx portal site, backs up changed files, issues/verifies
  Let’s Encrypt TLS and checks `/api/tenant` before and after `tenant:create`.
- Production code deployment tooling now has one exact-commit staged authority
  for local operators and GitHub Actions: prepare is non-cutover, activate uses
  prebuilt images, bounded all-tenant smoke, a pre-cutover journal and
  policy-aware exact rollback. Protocol 2 releases only backend/web and binds
  canonical host-gateway configuration to immutable release evidence. Migrated
  baselines have an explicit journaled recovery operation that restores source
  evidence without starting containers or changing the database.
- Clean reinstall source delivery uses a separately approved empty-root
  bootstrap that cannot configure or start production. The staged tooling is
  verified with fake runtime coverage and used for the completed November 16
  production releases. Release evidence is preserved in
  [cancel-prepared-release-plan.md](./cancel-prepared-release-plan.md) and
  [webhook-durable-ack-plan.md](./webhook-durable-ack-plan.md).
- Historical `F-CHAT-012` production rollout completed for both then-active tenants: ordinary
  portal contacts no longer require a manually selected type, while group
  contacts require the explicit `portal_is_group` checkbox. Operator smoke
  confirmed the ordinary and group chat paths. The unused legacy Chatwoot
  definition remains temporarily available only for rollback and is tracked by
  `F-CHAT-013` for a separate approved retirement window.

## Current Baseline

- Main source-of-truth docs are `docs/architecture/overview.md`,
  `docs/architecture/decisions.md`, `docs/roadmap/implementation-plan.md`,
  `docs/roadmap/work-log.md` and `docs/findings/`.
- `docs/superpowers/` execution artifacts are not stable source of truth after
  implementation; completed artifacts were removed during the current docs
  cleanup, while still-relevant deferred/partial artifacts remain there with
  explicit status headers.
- Open risks and deferred follow-ups remain in `docs/findings/` or, for
  preserved execution context, in `docs/superpowers/`.
- `F-MT-004` is closed: tenant admin verification has a separate nullable
  encrypted per-tenant Chatwoot admin-verification token, dedicated backend
  lookup/decryption boundary and fail-closed Agents API parser/service.
- `MT-9B` is closed: tenant admin auth backend foundation has tenant-scoped
  login challenges, separate admin sessions/cookie, email code verification,
  a live same-tenant Chatwoot administrator recheck immediately before session
  creation, durable invalid-code attempt limits, logout and tenant-scoped audit
  events without Chatwoot authority in browser.
- `MT-9C` is closed: React admin login/session UI uses the separate admin
  auth boundary, `/admin/branding` is a protected read-only console shell, and
  browser admin runtime stores no Chatwoot tokens or offline admin session data.
- `MT-9D` is closed: tenant-owned branding settings persistence,
  public/admin branding APIs, tenant admin audit events and first admin UI data
  wiring are implemented without binary asset upload or browser object keys.
- `MT-9E` is closed: branding asset binary upload/read/delete is backed by
  S3-compatible object storage through backend-owned routes, public/admin
  responses expose portal URLs and safe opaque asset versions only, uploads
  validate image signatures, and tenant PWA icon routes can use an active
  tenant-owned `pwa_icon` asset with fallback icons and cache-version guards
  preserved.
- `MT-9F` is closed: protected tenant admin branding UI can upload, replace and
  delete logo, PWA icon and configured auth/chat image slots, refreshes previews
  through portal-owned asset URLs and keeps settings saves isolated from asset
  operations.
- `MT-9G` is closed: customer auth, chat, chat-info and empty chat runtime
  surfaces consume public tenant branding background/text colors, copy and
  portal-owned image asset URLs, and tenant PWA manifest colors now follow saved
  branding settings without exposing object-storage authority.
- `MT-9H` admin preview parity checkpoint is closed: `/admin/branding` now
  shows read-only real portal preview screens for `Вход`, `Чат` and `Инфо`,
  updates from unsaved draft values and is covered against customer runtime API
  calls and desktop layout overflow.
- Branding reset/default visual parity is corrected: no-assets color reset
  restores production-like auth/chat/info defaults, keeps PWA manifest defaults
  and keeps chat header text readable when only header background changes.
- Auth branding now uses the approved Full Background design model: tenant
  admins can style login screens through a prepared full-screen auth
  background, light/dark appearance presets, overlay protection, field/button
  style presets and real runtime preview parity. Separate auth form background
  controls were removed from the active branding contract.
- Auth legal UX has public terms/privacy pages, informational login legal links
  and explicit customer access consent with backend persistence.
- Accepted customer UI visual baseline now uses the branded full-background
  auth/chat direction: Inter auth pages, logo alignment/size controls, explicit
  customer access consent, legal reader pages, translucent chat shell/composer,
  glass secondary chat surfaces and runtime/admin preview parity over the
  tenant-owned chat background asset.
- Branding asset storage is packaged as portal-owned production infrastructure:
  the default one-VM production stack runs internal object storage, while
  browser access stays through portal-owned asset URLs.
- `MT-9H` final branding QA/docs/deploy readiness is closed for production
  push readiness: automated backend/frontend/browser gates, production
  build/lint, production object-storage compose/init smoke and local runtime
  asset upload/readback smoke passed. Real-device installed PWA smoke remains a
  production post-deploy check.
- `MT-10` deployment/runbook documentation baseline is added: routine deploy,
  clean reinstall, tenant provisioning boundaries, domain rules, tenant
  Chatwoot verification, secret rotation, backup/restore and production
  acceptance checks are linked from one operations index.
- `MT-10A` operator tenant lifecycle tooling is implemented: CLI tenant
  creation provisions Chatwoot account/admin/service users/API Channel inbox
  and portal tenant secrets, provider-owned subdomain mode derives
  `<tenant-slug>.<PORTAL_PROVIDER_TENANT_DOMAIN_SUFFIX>`, reconciliation detects
  Chatwoot account drift, and deprovisioning supports explicit-confirmation
  archive or Chatwoot account delete request.
- `MT-10A` tenant provisioning now reconciles the required Chatwoot contact
  custom attribute definitions for portal operation:
  `portal_enabled`, `portal_is_group`, `portal_client_group_contact_ids` and
  `curator_name`. Enabled ordinary contacts default to person when the checkbox
  is absent or off; known group contacts require an explicit checked
  `portal_is_group`. Existing tenants can be repaired with the operator
  `tenant:chatwoot:ensure-portal-attributes` command.
- Agent execution governance now uses risk-based efficiency rules: full review
  flow remains mandatory for high-risk auth/security/migration/runtime work,
  while low-risk docs/UI-polish work should avoid duplicate subagent/review
  cycles and verbose generated-output churn.
- Portal-owned backward compatibility is not preserved before a separate
  real-customer data decision: old portal cache/data/API/env/UI contracts are
  removed in the same scope when replaced, unless the user explicitly approves a
  temporary compatibility shim with a removal trigger.
- Tenant legal document and support contact baseline is implemented:
  tenant admins upload active terms/privacy documents as PDF/DOCX/TXT without
  inline editing, backend stores extracted active versions in portal DB,
  customer access consent records use those active versions, public legal pages
  load document text from backend, and support phone is tenant branding contact
  metadata instead of a frontend default.
- PWA offline launch regression baseline is added: installed-app cold launch
  from `/` while offline is covered after online chat cache warmup, and
  foreground badge clearing no longer depends on worker-side platform badging.
- Installed PWA startup shell now pre-caches the blocking startup surface
  script, so VPN-like half-open launches can leave the native splash and reach
  cached chat state instead of waiting on a network fetch before first paint.
- Chat avatar proxy cacheability is enabled for offline-first reads: chat
  avatar routes use private cookie-varying cache headers, service worker
  handles only chat avatar proxy images from `/api`, cached avatar entries are
  scoped by current tenant/user identity, and attachment/API routes stay outside
  the service-worker cache boundary.
- Offline read-only auth window follows backend `sessionExpiresAt`, not a
  separate 24 hour browser grace; expired backend sessions and explicit local
  sign-out still require online/session-check before exposing cached chat, and
  cached auth records remember the latest observed client clock to reject later
  rollback behind that observation.
- Customer `portal_session` now uses a 30-day idle timeout with a 15-day renewal
  window: explicit same-origin `/api/auth/me` checks can refresh valid customer
  sessions and cookies, ordinary protected APIs do not write sessions, and
  offline auth snapshots persist the refreshed backend `sessionExpiresAt`.
- Lazy-loaded older chat history reuses scoped IndexedDB older-page cache when
  an online history request falls to connection-unavailable, so warmed older
  pages can still render during degraded/offline PWA sessions.
- Chat recovery no longer depends only on a fresh browser `online` event after
  request-detected offline: the open chat now probes backend snapshot recovery
  while the browser hint says online or local text is queued, drains queued text
  after proven recovery, and treats network failure from any same-user text
  outbox thread as a tenant-level offline signal without rewriting another
  thread's transcript.
- Chat recovery requests are bounded for degraded/half-open networks:
  non-startup snapshot, unread, stale-marker, older-history, support
  availability, attachment send and service-worker background text-send paths
  now abort into controlled retry/error handling, and background text recovery
  has a real same-origin service-worker network smoke.
- PWA install prompt is a progressive enhancement: Chromium `beforeinstallprompt`
  is captured for an explicit chat-ready install CTA, iOS keeps manual
  Add-to-Home-Screen instructions, standalone launches suppress install UI, and
  dismissals are scoped to the current tenant host.
- Tenant-aware Telegram bridge baseline is implemented: tenant admins can
  create bridge configs from the portal admin UI after creating a Chatwoot
  Telegram inbox, Telegram updates are handled by a separate bridge service
  with encrypted tenant config, webhook owner preflight, path/header secrets,
  Postgres update dedupe, Chatwoot exact phone lookup, group message
  transformation and production operations runbook.
- Telegram bridge webhook URLs are tenant-owned: admin setup and operator
  webhook configure/info now derive `/telegram-bridge/*` public URLs from
  `tenant.publicBaseUrl`, and the old global
  `TELEGRAM_BRIDGE_PUBLIC_BASE_URL` env contract is removed from runtime,
  Compose, env upgrade helpers and current operations docs.
- Telegram bridge review hardening baseline is implemented: bot replacement
  through an existing bridge is rejected, webhook route secrets are redacted
  from request logs, private phone-contact retries do not repeat external side
  effects, processed/failed bridge delivery rows are covered by retention
  cleanup, admin setup has app-level tenant isolation coverage, and the
  production backend image uses a test-excluding build config.
- Unified email-code customer access replaces separate registration:
  `/auth/login` requests an email code, existing active portal users can enter
  after verification and current legal acceptance, eligible Chatwoot contacts
  are provisioned only after code verification plus `customer_access` legal
  consent, and legacy `/api/auth/register/*` routes are removed from the active
  contract.
- Password-later backend setup is implemented for passwordless portal users:
  protected password setup derives identity from the current customer session,
  requires an email-code proof before first password storage, rejects already
  configured passwords, rotates customer sessions after success, and guards
  stale delivery cleanup from invalidating newer setup codes.
- Password reset behavior is covered for nullable customer passwords: logged-out
  passwordless users can set their first password through the existing email-code
  reset flow, and reset completion still returns the user to login.
- Frontend auth API contracts now use unified code-login completion responses,
  expose the legal continuation step and protected password-setup client
  methods, and require `passwordConfigured` in authenticated user snapshots.
- Frontend auth state handoff is implemented: authenticated backend completion
  responses can hydrate the customer auth context, persist online auth
  snapshots, and ignore stale startup session-check results.
- Frontend auth UI now makes email-code access the primary path, keeps password
  login secondary and removes separate registration/activation routes.
- Profile security UI now lets passwordless users set their first password while
  logged in through a protected email-code challenge and rotated authenticated
  session handoff; configured-password users see status only.
- Mandatory entry documentation and the production-operations map are
  reconciled with the completed MT-9 and exact-commit staged deployment
  baseline; historical audit evidence remains preserved separately.
- Staged activation now retains bounded, non-secret Compose-readiness evidence
  (exit code plus candidate service image, running, health and restart state)
  before automatic rollback removes failed candidate artifacts.
- Profile name, phone and avatar and group participant names use the current
  linked Chatwoot contact; the corporate login email stays portal-owned.
  Historical group author snapshots and prefixes remain unchanged, and missing
  contact names no longer fall back to a previous employee's registration name.

- Staged release tooling supports explicitly approved cancellation of an
  unactivated preparation by exact SHA and manifest checksum, with durable
  archived evidence, resumable tag retirement and unchanged running services.

- Chatwoot message webhooks now commit dedupe and durable bounded work before
  acknowledgement; background processing recovers after restart and preserves
  unread/read ordering with source-scoped message-ID watermarks. This baseline
  runs on Timeweb production as `4f83429`; `provgroup` is the active tenant,
  `pronalogi` stays archived and Telegram bridge stays disabled. See
  [webhook-processing.md](../operations/webhook-processing.md).

- Thread creation uses durable tenant-scoped claims and short transactions.
  Slow Chatwoot requests release the database connection. Ambiguous creates
  use bounded reconciliation and explicit operator recovery. See the
  [bootstrap plan](./thread-bootstrap-claims-plan.md) and
  [recovery procedure](../operations/thread-bootstrap-recovery.md).

## Recommended Next Step

- Observe ordinary webhook processing after the completed production release.
  No message resend or old Chatwoot status repair is part of the fix. Release
  evidence and the forward-only recovery boundary are in
  [webhook-durable-ack-plan.md](./webhook-durable-ack-plan.md).
- PWA share-target code is already in `main`;
  complete the real-device platform smoke from `F-PWA-006` before advertising
  system sharing support.
