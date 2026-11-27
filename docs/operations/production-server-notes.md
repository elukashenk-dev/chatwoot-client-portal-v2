# Production Server Notes

## Netcup с 20 ноября 2026

| Сервис | Принятое состояние |
| --- | --- |
| Chatwoot | 4.20.0, `app.lancora.ru`, меню «Компании» восстановлено |
| Портал | `lk.provgroup.ru`, tenant `provgroup`, Chatwoot account 1, API inbox 5 |
| Backend | OCI digest `sha256:96c0bfb9abecea66a56d2c8ba486aab81ed7490e0f74bd1deb1bdad40cdda2c8`, 28 миграций до `0027` включительно |
| `pronalogi` на момент приёмки M4 | Данные сохранены, публичный vhost и продление сертификата отключены |

Netcup `62.83.74.182` принимает рабочие записи. Исходная VM Timeweb
ограждена от записи. В базе портала сохраняются реальные данные клиентов.
Для эксплуатации и следующего обновления использовать
[инфраструктурный runbook](../../../lancora-production-infrastructure/docs/runbooks/netcup-provgroup-source-baseline.md).
Для воспроизведения backend поверх `d85cb9aa57be3e36c3b1c2bde35c452d06abfe84`
берутся 24 файла из раздела `backend/` [манифеста исходников](../../../lancora-production-infrastructure/evidence/2026-11-18-netcup-m3/portal-claims-candidate-manifest.json).
SHA-256 манифеста — `b69635ed99c4cf81344495568f0aeadaca7db47f5742b6403fd8787a8a66f615`.
Коммит портала `c2847fc` фиксирует эти исходники в Git. Его каталог
`backend/` соответствует базе с применёнными 24 файлами из манифеста.

### Удаление портала Pronalogi 27 ноября 2026

По решению владельца из рабочей базы удалены tenant `pronalogi` (ID 3) и два
его юридических документа. В аккаунте Chatwoot `Pronalogi` (ID 2) удалён канал
`Portal pronalogi` (inbox 6) с его диалогом. Аккаунт сохранил канал
`Matrix / Element` (inbox 16), контакты и участников. Портал `provgroup`
продолжает работать с аккаунтом 1 и inbox 5.

При восстановлении из копии, сделанной до удаления, перед открытием трафика
сверить это решение с восстановленной базой, включая сохранность inbox 16.

## Исторические сведения до переноса

Ниже приведены прежние параметры VM, примеры команд, путей и конфигурации
Timeweb. Адреса, пути и команды Netcup определяет инфраструктурный runbook.

## VM И Доступ

Известные VM данные:

```text
hostname: lancora-support-01
ssh user: lancora
home: /home/lancora
public IPv4: 5.129.253.99
```

SSH из WSL был настроен через добавление local public key в:

```text
/home/lancora/.ssh/authorized_keys
```

Перед deploy нужно заново проверить актуальность SSH-доступа и IP.

## Existing Reverse Proxy

На VM работает host `nginx`.

Известная baseline-конфигурация:

```text
80/tcp  занят host nginx
443/tcp занят host nginx
```

Enabled Nginx sites:

```text
/etc/nginx/sites-enabled/default
/etc/nginx/sites-enabled/nginx_chatwoot_app_lancora.conf
/etc/nginx/sites-enabled/chatwoot-client-portal-pronalogi.conf
```

New custom client portal domains should use the repository helper instead of
hand-editing host Nginx files:

```bash
cd /opt/chatwoot-client-portal-v2
sudo scripts/configure-tenant-domain-ingress.sh \
  --domain=lk.<client-domain> \
  --letsencrypt-email=no-reply@lancora.ru \
  --expected-ip=5.129.253.99
```

Changed Nginx files are backed up under:

```text
/home/ubuntu/domain-ingress-backups
```

`lk.pronalogi.pro` was created manually before this helper existed; do not
rename or rewrite that site during routine onboarding unless a separate
maintenance step requires it.

Chatwoot Nginx configs use:

```text
app.lancora.ru
```

Предпочтительный подход для portal deploy рядом с Chatwoot:

- не редактировать Chatwoot Nginx config без необходимости;
- держать отдельный Nginx site для `lk.provgroup.ru`;
- проксировать portal в отдельный local container port;
- сертификат для `lk.provgroup.ru` выпускать отдельно;
- не открывать portal backend/Postgres ports наружу.

## Portal App Path

Production portal app path:

```text
/opt/chatwoot-client-portal-v2
```

Portal-owned artifacts at this path may include:

- `.env.production`;
- `.install`;
- Docker compose state;
- portal Docker volumes;
- portal DB data;
- portal object-storage data;
- generated logs and deployment artifacts.

Production cleanup must affect only portal-owned resources. Production Chatwoot,
its database, uploads, services, Nginx site and runtime artifacts must not be
removed or changed without a separate explicit Chatwoot maintenance plan.

Allowed `MT-10` Chatwoot-side change is limited to tenant API Channel setup:

- enable single-conversation mode if needed;
- set the portal webhook URL;
- store the returned `Channel::Api.secret` in portal DB.

## Portal Object Storage

- Branding assets are stored in the portal-owned object-storage Docker volume,
  not in Chatwoot uploads and not in the frontend/backend image.
- Backups must include both `portal-db-data` and
  `portal-object-storage-data`.

## Docker Build Cache

Docker BuildKit cache on the production VM is disposable build acceleration
state. It is created by `docker build` / `docker compose build` during portal
image builds and may grow after future deploys.

This cache is not runtime state and is not a backup source:

- it does not contain Chatwoot PostgreSQL data, Chatwoot uploads, portal DB data
  or portal object-storage data;
- it is not required for rollback;
- deleting it only makes the next local Docker image build slower.

Before large maintenance operations such as Chatwoot backup/upgrade, portal
clean reinstall or disk-pressure troubleshooting, check disk and Docker usage:

```bash
df -h /
docker system df
```

If `/` is near or above `75-80%` used, it is acceptable to clean only Docker
build cache:

```bash
docker builder prune -af
```

Do not use broader cleanup commands such as `docker system prune` or volume
prune as routine maintenance. Those require a separate operator decision and a
verified backup/restore plan.

## План Развертывания

Обычный feature deploy использует только staged authority из
`docs/operations/production-deployment.md`: сначала clean reviewed `main`
готовит exact candidate, затем отдельное approval разрешает activation. Этот
файл не дублирует release-команды. Direct service rebuild, bridge-only release
или WIP/device preview на production не являются допустимыми путями.

Clean reinstall нужен только для пересоздания или глубокой reconfigure
portal-owned production stack. Его отдельный `bootstrap` допускается лишь для
пустого inactive root после собственных approvals и backups; bootstrap не
запускает production.

Clean reinstall коротко:

1. Проверить, что Chatwoot работает на `app.lancora.ru`, и что legacy
   Chatwoot host не настроен как active Nginx/certbot surface.
2. Подготовить clean portal-owned runtime path.
3. Залить актуальный `v2`.
4. Запустить tenant-aware installer.
5. Поднять portal v2 на `lk.provgroup.ru`.
6. Проверить tenant bootstrap, Chatwoot account/inbox verification, API Channel
   webhook setup, auth, email-code access, chat, realtime and PWA identity.

## Что Не Хранить В Этом Файле

- secrets;
- passwords;
- Chatwoot API tokens;
- webhook secrets;
- SMTP passwords;
- длинные command logs;
- troubleshooting, который уже перенесен в актуальный runbook.
