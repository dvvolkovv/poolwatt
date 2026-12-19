/**
 * Расчёт до старта для экрана подтверждения (экран 5 единого ТЗ).
 *
 * Один вход для страницы и для действия старта: страница показывает ту же
 * сумму, которую потом удержит действие. Разведи их по двум местам — и экран
 * однажды покажет одно, а удержит другое.
 *
 * Отказ здесь не исключение, а названная причина: у экрана 5 сегодня четыре
 * честных состояния — хаб не подключён, точки нет в каталоге, у разъёма нет
 * тарифа, наценка не задана, — и каждое говорится водителю своими словами, а
 * не «что-то пошло не так».
 */

import { hubRoamingOpen } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";
import { num } from "@/lib/exchange/decimal";

import { readTariffForConnector, UnknownEvseError } from "./catalogue";
import { TariffUnknownError } from "./tariff";
import { buildQuote, MarkupNotSetError, type Quote, type MarkupResolver } from "./quote";
import type { CpoTariff } from "./tariff";
import { resolveMarkup as defaultMarkup } from "./markup";
import { PRIMARY_HUB_ID } from "./hubs";

type Env = Record<string, string | undefined>;
type Db = typeof prisma;

export type QuoteFailure = "HUB_CLOSED" | "EVSE_UNKNOWN" | "TARIFF_UNKNOWN" | "MARKUP_NOT_SET";

export type QuoteAttempt =
  | {
      ok: true;
      quote: Quote;
      location: { id: string; name: string; address: string; city: string; countryCode: string; timeZone: string };
      operator: { key: string; name: string };
      evse: { evseId: string; status: string };
      connector: { connectorId: string; standard: string; maxPowerKw: number | null };
    }
  | { ok: false; code: QuoteFailure };

/**
 * Цена оператора за кВт·ч — первая энергетическая составляющая тарифа. Нужна
 * правилам наценки, которые различают уровень цены («оптовая или розничная» из
 * решения владельца). Нет энергетической составляющей — цены нет, и правило с
 * вилкой не применится.
 */
function energyPriceOf(tariff: CpoTariff): number | null {
  for (const element of tariff.elements) {
    for (const component of element.priceComponents) {
      if (component.type === "ENERGY") return component.price;
    }
  }
  return null;
}

export async function quoteForConnector(
  input: { hubId?: string; evseId: string; connectorId: string; targetKwh?: number; now?: Date },
  env: Env = process.env,
  db: Db = prisma,
  resolveMarkup: MarkupResolver = defaultMarkup,
): Promise<QuoteAttempt> {
  if (!hubRoamingOpen(env)) return { ok: false, code: "HUB_CLOSED" };

  const hubId = input.hubId ?? PRIMARY_HUB_ID;
  const now = input.now ?? new Date();

  const evse = await db.roamingEvse.findFirst({
    where: { hubId, evseId: input.evseId, removedAt: null },
    include: { location: { include: { party: true } } },
  });
  if (!evse) return { ok: false, code: "EVSE_UNKNOWN" };

  const connector = await db.roamingConnector.findFirst({
    where: { evseRowId: evse.id, connectorId: input.connectorId, removedAt: null },
  });
  if (!connector) return { ok: false, code: "TARIFF_UNKNOWN" };

  let quote: Quote;
  try {
    const tariff: CpoTariff = await readTariffForConnector(
      { hubId, evseId: input.evseId, connectorId: input.connectorId, at: now },
      env,
      db,
    );
    quote = buildQuote({
      tariff,
      targetKwh: input.targetKwh,
      // Мощность берётся с разъёма, а не со станции: на станции она «до», а
      // платит водитель за своё время на своём разъёме.
      powerKw: connector.maxPowerKw === null ? undefined : num(connector.maxPowerKw),
      now,
      markup: await resolveMarkup({
        country: evse.location.countryCode,
        operatorId: `${evse.location.party.countryCode}*${evse.location.party.partyId}`,
        stationKind: connector.powerType,
        // Цена оператора за кВт·ч — по ней работают правила «опт или розница».
        cpoPricePerKwh: energyPriceOf(tariff),
      }),
    });
  } catch (err) {
    if (err instanceof TariffUnknownError) return { ok: false, code: "TARIFF_UNKNOWN" };
    if (err instanceof UnknownEvseError) return { ok: false, code: "EVSE_UNKNOWN" };
    if (err instanceof MarkupNotSetError) return { ok: false, code: "MARKUP_NOT_SET" };
    throw err;
  }

  return {
    ok: true,
    quote,
    location: {
      id: evse.location.id,
      name: evse.location.name ?? evse.location.address,
      address: evse.location.address,
      city: evse.location.city,
      countryCode: evse.location.countryCode,
      timeZone: evse.location.timeZone,
    },
    operator: {
      key: `${evse.location.party.countryCode}*${evse.location.party.partyId}`,
      name: evse.location.party.name,
    },
    evse: { evseId: evse.evseId, status: evse.status },
    connector: {
      connectorId: connector.connectorId,
      standard: connector.standard,
      maxPowerKw: connector.maxPowerKw === null ? null : num(connector.maxPowerKw),
    },
  };
}
