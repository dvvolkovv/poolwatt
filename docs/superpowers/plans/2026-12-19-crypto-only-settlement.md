# План: только криптоэквайринг — 2026-12-19

Спецификация: `docs/superpowers/specs/2026-12-19-crypto-only-settlement-design.md`.

- [ ] 1. Сторож и гейты. В `gates.test.ts` — случай «в gates.ts нет банковских
      реквизитов и карточного гейта». Удалить `ibansOpen`,
      `assertIbansOpen`, `publishableIban`, `cardTariffsOpen`,
      `assertCardTariffsOpen`; `receiptRefundsOpen` и денежный бюджет кампании
      перевести на `cryptoAcquiringOpen`.
- [ ] 2. Счёт без номера. Убрать из `settlement-service.ts` генератор IBAN,
      проверку контрольных цифр и `nextIban`; открытие счёта больше ничего не
      ждёт. Тесты `settlement-service.test.ts` переписать.
- [ ] 3. Миграция: `SettlementAccount` без `iban` и `bic` (в боевой базе 0
      строк). Применить к `poolwatt_test` и к боевой.
- [ ] 4. Маршруты и страницы: `/v1/accounts`, `/v1/companies`,
      `/v1/wallets/me`, выписка, `/me/wallet`, `/admin/listings/[id]`,
      `/admin/fee-plans`, кабинет кампаний — без реквизитов и карточных
      тарифов.
- [ ] 5. Телефон: удалить плитки `account` и `card`, экраны `/app/account` и
      `/app/card`, переводы к ним во всех словарях; `boards.test.ts` обновить.
- [ ] 6. Выдача счёта при одобрении листинга — без гейта.
- [ ] 7. `docs/integration/api-catalogue.md` — убрать поля реквизитов.
- [ ] 8. Трекер: решение владельца одной строкой, вопросы про EMI/банк/IBAN/
      SEPA/карты убрать, статусы US-07, US-13, US-16, US-22 и денежных строк
      переписать.
- [ ] 9. Прогон, `tsc`, eslint, сборка, перезапуск web, отчёт по всем текущим
      вопросам.
