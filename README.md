# Chatwoot Client Portal v2

Tenant-aware клиентский PWA-портал поверх Chatwoot для B2B-компаний.

Один portal deploy может обслуживать много компаний-tenants в shared SaaS
режиме. Dedicated install остается той же архитектурой, только с одним tenant и
своим Chatwoot.

## Базовые Правила

- `v2` - самостоятельный portal project.
- Browser не работает с Chatwoot напрямую.
- Portal backend является authority-зоной для auth, session, access control,
  send и realtime fanout.
- Chatwoot остается system of record для contacts, conversations, messages и
  attachments.
- Portal database всегда отдельная от runtime-базы Chatwoot.
- Tenant определяется по `Host`/domain; production convention:
  `lk.<client-domain>`.
- Runtime Chatwoot config хранится у tenant. Глобальные `CHATWOOT_*` env values
  не являются backend runtime authority.

## Текущий Baseline

Завершены:

- tenant schema foundation;
- tenant resolution middleware;
- tenant-aware Chatwoot client;
- tenant-scoped persistence;
- tenant-aware email-code access, optional password login/setup and password
  reset;
- tenant-aware chat runtime;
- tenant-aware webhooks/provisioning;
- tenant-aware frontend/PWA metadata, manifest and icons;
- `MT-8.5` customer-facing UI/UX baseline;
- portal-owned `threadId` runtime для личного чата и групповых чатов;
- chat info, media/files, search, notification settings, unread, customer
  read sync and two-way typing;
- Offline-first PWA: cached tenant/auth/chat startup and durable text outbox;
- read-only `Профиль` with avatar upload synced to the linked Chatwoot contact;
- group member avatars through portal proxy URLs and `Поддержка` badge for
  support blocks in group transcript;
- рабочие миграции сохраняют пользователей портала и их связи с диалогами
  Chatwoot;
- primary production Chatwoot admin/runtime URL:
  `https://app.lancora.ru`;
- no legacy Chatwoot host is part of the active production runtime baseline;
- Netcup serves `https://lk.provgroup.ru` for the active tenant `provgroup`.
  The `pronalogi` portal and its Chatwoot inbox were retired on 27 November
  2026. Its Chatwoot account still serves `Matrix / Element`.

20 ноября 2026 владелец принял портал на Netcup с Chatwoot 4.20.0.
Backend собран из `fix/thread-bootstrap-claims` поверх `d85cb9a`, с миграцией
`0027`. Точные идентификаторы образа и исходников приведены в
[production server notes](docs/operations/production-server-notes.md).

## Карта документации

См. [docs/README.md](./docs/README.md).

## Стек

- Frontend: `React + TypeScript + Vite + Tailwind CSS + selective Preline plugins`
- Backend: `Node.js 24.x + Fastify + TypeScript`
- Database: `PostgreSQL + Drizzle ORM`
- Validation: `Zod`
- Realtime: `Server-Sent Events`
- Tests: `Vitest + Playwright`

## Локальная Разработка

Основной источник команд для локального запуска:

```text
docs/operations/local-testing.md
```

Коротко:

- локальный Chatwoot запускается отдельно;
- `v2` использует свой isolated Postgres из `infra/postgres/compose.yaml`;
- Mailpit используется для локальных email flows;
- tenants создаются через tenant-aware bootstrap scripts;
- backend и frontend запускаются отдельными командами `pnpm dev:backend` и
  `pnpm dev:web`.

`pnpm db:down` останавливает только database container портала и не трогает
Chatwoot.
