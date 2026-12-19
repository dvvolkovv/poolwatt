# Адаптер OICP 2.3 — план

Замысел: `docs/superpowers/specs/2026-12-19-emsp-oicp-adapter-design.md`.
Всё в `src/lib/emsp/oicp/`. Миграций нет: адаптер ничего не хранит сам, он
приводит сообщения к типам каталога и сеанса.

- [x] 1. Типы сообщений OICP (`types.ts`) — только то, что читаем и пишем.
- [x] 2. Страны и пояса (`places.ts` + тест): alpha-3 → alpha-2, страна → пояс,
      неизвестная или многопоясная — отказ с причиной.
- [x] 3. Разъёмы (`plugs.ts` + тест): название OICP → стандарт и форма OCPI,
      неизвестное — `UNKNOWN` и в `unknownPlugs`; `ChargingFacilities` →
      мощность, напряжение, ток, род тока.
- [x] 4. Каталог точек (`evse-data.ts` + тест): `EVSEDataRecord[]` →
      `CatalogueLocation[]` группировкой, `OperatorID` → сторона,
      `EVSEStatusRecord` → статус, `skipped` с причинами.
- [ ] 5. Тарифы (`pricing.ts` + тест): `PricingProductData` → элементы движка,
      `EVSEPricing` → `tariffIds` точек, минимальная и максимальная плата —
      отказ.
- [ ] 6. CDR (`cdr.ts` + тест): `ChargeDetailRecord` → измеренная часть и один
      период, расхождение со счётчиком признаком, нет цены — ошибка.
- [ ] 7. Команды и ответ (`commands.ts` + тест): сборка старта и стопа, чтение
      `eRoamingAcknowledgement`, таблица кодов отказа.
- [ ] 8. Токены (`tokens.ts` + тест): `eRoamingPushAuthenticationData`, EvcoID,
      UID карты.
- [ ] 9. Адреса и сертификат (`endpoints.ts` + тест): узлы Hubject, пути
      модулей, отказ на чужом узле.
- [ ] 10. Транспорт (`client.ts` + тест): гейт, две строки журнала, команды без
      повторов, выгрузки с повторами.
- [ ] 11. Весь прогон, `tsc --noEmit`, eslint; трекер и отчёт владельцу.
