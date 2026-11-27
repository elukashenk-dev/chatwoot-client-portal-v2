# F-CI-002. Проверка prepare читает данные соседнего теста

- status: open
- found_in: локальная проверка Netcup M4 на базе `d85cb9a`, 2026-11-27.
- risk: medium
- urgency: исправить перед следующей выкладкой.
- area: тесты staged deploy.
- evidence: в `scripts/test-production-staged-deploy.sh` сценарий
  `recovery_rejects_unsafe_history_and_validates_archived_evidence` намеренно оставляет
  ссылку на тестовый `.env.production`. После следующего `prepare_*` функция
  `assert_all_prepare_outputs_are_redacted` обходит общий `TMP_DIR`, переходит по
  ссылке из предыдущего сценария и сообщает об утечке синтетического маркера.
- fix_short: завершать сценарий отказа с удалением созданной им тестовой ссылки
  после проверки отказа. Сохранить проверку всех выходных файлов prepare.
- acceptance: оба сценария проходят в штатном порядке в `pnpm test:ops`.
  Проверка по-прежнему обнаруживает маркер в выходных файлах prepare.
