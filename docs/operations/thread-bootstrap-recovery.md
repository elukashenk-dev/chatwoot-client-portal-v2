# Восстановление неопределённого создания диалога

Применяется только к `portal_chat_thread_bootstraps.phase = creating`, когда
точный поиск по source возвращает ноль. Обычный запрос клиента не повторяет
POST: прежний запрос мог продолжить выполнение после сетевого таймаута.
Один найденный диалог восстанавливается обычным runtime после истечения
90-секундного lease. Несколько результатов требуют разбора, а не выбора первого.

## До команды

1. Получить отдельное разрешение на окно обслуживания. Остановить входящий
   трафик портала и **все** его исполнители, включая старые релизы. Сохранить
   свежий backup и инвентаризацию выполнявшихся процессов.
2. Завершить/дренировать HTTP-исполнители Chatwoot, способные выполнять прежний
   POST. Проверить отсутствие соответствующих незавершённых транзакций БД.
   Только истёкший таймаут/lease или отмена HTTP не доказывают остановку.
   Не завершать произвольные транзакции клиентов.
3. При остановленном портале запустить только изолированный HTTP Chatwoot.
   Запретить параллельное создание диалогов этого источника другими средствами.
   Записать идентификаторы завершённых процессов и свидетельства остановки в
   maintenance evidence. Если остановку доказать нельзя — оставить claim заблокированным.
4. Прочитать точный claim и создать приватный JSON receipt (0600, не в Git):

```json
{
  "version": 1,
  "tenantId": 1,
  "threadId": 123,
  "operator": "operator@example.invalid",
  "ownerToken": "copy exact current owner_token",
  "sourceId": "copy exact source_id",
  "proposedSourceId": "copy exact proposed_source_id",
  "contactId": 44,
  "inboxId": 9,
  "accountId": 1,
  "baseUrl": "https://chatwoot.example.invalid",
  "expectedSourceId": null,
  "expectedConversationId": null,
  "verifiedAt": "2026-11-19T00:00:00Z",
  "evidenceReference": "path or identifier of maintenance evidence",
  "evidenceSha256": "64 lowercase hexadecimal characters",
  "portalExecutorsStopped": true,
  "chatwootExecutorsTerminated": true,
  "noInFlightChatwootTransactions": true,
  "terminatedExecutors": [
    "portal executor identity",
    "Chatwoot HTTP executor identity"
  ]
}
```

Все identity-поля копируются из claim, включая nullable ожидаемую связь.
Receipt действует 30 минут. Это удостоверение оператора, не автоматическое
обнаружение остановки процессов. Полный receipt/evidence сохраняется вне Git;
его digest связывается с постоянной записью admin audit.

## Команда

В текущем проверенном backend artifact с его штатным окружением, при остановленных
portal workers:

```sh
node dist/scripts/recover-thread-bootstrap.js --receipt=/private/maintenance-receipt.json
```

Для локальной разработки после активации Node 24:

```sh
pnpm --dir backend exec tsx src/scripts/recover-thread-bootstrap.ts --receipt=/private/maintenance-receipt.json
```

Команда не запускает миграции, не создаёт диалог и не меняет Chatwoot. Она повторяет
точный GET по source с `status=all`, требует полный нулевой результат, проверяет
tenant/contact/inbox/connection/token и атомарно сбрасывает claim в `preparing`,
сохраняя candidate/source, с записью `thread_bootstrap_retry_authorized` в
`portal_admin_audit_events`. Новый токен делает старый receipt непригодным.

После успеха проверить claim и audit, сохранить вывод команды и возобновить
портал. Обычная первая отправка завершит создание. Сбой до commit не меняет ни
claim, ни audit; после commit сохранены обе записи. При конфликте/ошибке не
повторять с подменёнными полями: заново проверить состояние и evidence.
