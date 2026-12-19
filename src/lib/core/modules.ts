// Модули ядра: что включено в этой стране и у этой роли.
//
// Этап 0 единого ТЗ требует, чтобы модули включались по стране и роли без
// переделки кода. Слоёв три, и порядок у них строгий:
//
//   1. глобально — построен ли модуль вообще и открыт ли его гейт;
//   2. страна — `MODULE_<KEY>_COUNTRIES=SK,LT`, пусто значит «везде»;
//   3. роль   — `MODULE_<KEY>_ROLES=NETWORK_OWNER,PRODUCER`, пусто — «всем».
//
// Закрытый первый слой не открывается вторым и третьим. Гейты держат границу
// с внешним миром — банком, эквайрингом, сетью Trientes, — и ни страна, ни
// роль не повод выдумать то, чего снаружи нет. Правила живут в окружении, а
// не в базе: страну открывает владелец, за которым договор и лицензия, а не
// администратор в панели.

import {
  FeatureClosedError,
  hubRoamingOpen,
  plwtHoldsOpen,
  cryptoAcquiringOpen,
} from "@/lib/exchange/gates";

// Тип ролей — из реестра участников: перечень один на всё ядро, иначе
// `MODULE_*_ROLES` однажды назовёт роль, которой никто не получает.
import type { ParticipantRole } from "./participants";

type Env = Record<string, string | undefined>;

/**
 * Глобальный слой модуля:
 * - `"open"` — построено и работает;
 * - `"notBuilt"` — в коде этого ещё нет, и переменной это не исправить;
 * - функция — модуль идёт за своим гейтом из `gates.ts`.
 */
type GlobalLayer = "open" | "notBuilt" | ((env: Env) => boolean);

type ModuleSpec = {
  /** Этап единого ТЗ, к которому модуль относится. */
  stage: 1 | 2 | 3 | 4 | 5;
  global: GlobalLayer;
  /** Для отчётов владельцу: словами, что модуль делает. */
  title: string;
};

export const CORE_MODULES = {
  /**
   * Этап 1: роуминг через хаб. Ядро шлюза есть — тарифный движок и машина
   * состояний сеанса (`src/lib/emsp/`); всё, что ходит к Hubject, ждёт ID
   * провайдера, договора и учётных данных, и это гейт.
   */
  hubRoaming: { stage: 1, global: hubRoamingOpen, title: "Роуминг через хаб" },
  /** Этап 2: листинг участников и их объектов. Работает. */
  listing: { stage: 2, global: "open", title: "Листинг участников" },
  /** Этап 2: выпуск токенов по подтверждённым показаниям. Работает. */
  tokenMinting: { stage: 2, global: "open", title: "Выпуск кВт·ч-токенов" },
  /** Этап 3: оплата зарядки PLWT удержанием в сети Trientes. */
  plwtPayments: { stage: 3, global: plwtHoldsOpen, title: "Оплата в PLWT" },
  /** Этап 3: приём криптовалюты через эквайринг. */
  cryptoAcquiring: {
    stage: 3,
    global: cryptoAcquiringOpen,
    title: "Крипто-эквайринг",
  },
  /** Этап 3: инфраструктурный эскроу владельца сети. Контракта нет. */
  escrow: { stage: 3, global: "notBuilt", title: "Инфраструктурный эскроу" },
  /** Этап 4: хранилища — телеметрия и заряд. Работает. */
  storage: { stage: 4, global: "open", title: "Хранилища (power banks)" },
  /** Этап 4: продажа энергии сетевым и сбытовым компаниям. */
  gridSales: { stage: 4, global: "notBuilt", title: "Продажа энергии сетям" },
  /** Этап 4: финансирование установки домохозяйству. */
  householdFunding: {
    stage: 4,
    global: "notBuilt",
    title: "Финансирование домохозяйств",
  },
  /** Этап 5: карта энергии и аналитика по подписке. */
  analytics: { stage: 5, global: "notBuilt", title: "Аналитика энергии" },
} as const satisfies Record<string, ModuleSpec>;

export type ModuleKey = keyof typeof CORE_MODULES;

export type ModuleWhere = {
  /** ISO-3166 alpha-2, как в `GridZone.country`. */
  country?: string | null;
  roles?: readonly ParticipantRole[];
};

/** `hubRoaming` → `HUB_ROAMING`. */
function envKey(key: ModuleKey): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
}

function listFrom(env: Env, name: string): string[] {
  return (env[name] ?? "")
    .split(",")
    .map((item) => item.trim().toUpperCase())
    .filter((item) => item.length > 0);
}

function globalOpen(spec: ModuleSpec, env: Env): boolean {
  if (spec.global === "open") return true;
  if (spec.global === "notBuilt") return false;
  return spec.global(env);
}

/** Включён ли модуль здесь и для этого человека. */
export function moduleEnabled(
  key: ModuleKey,
  where: ModuleWhere = {},
  env: Env = process.env,
): boolean {
  const spec: ModuleSpec | undefined = CORE_MODULES[key];
  if (!spec) throw new Error(`Неизвестный модуль ядра: ${String(key)}`);

  if (!globalOpen(spec, env)) return false;

  const countries = listFrom(env, `MODULE_${envKey(key)}_COUNTRIES`);
  if (countries.length > 0) {
    const country = where.country?.trim().toUpperCase();
    if (!country || !countries.includes(country)) return false;
  }

  const roles = listFrom(env, `MODULE_${envKey(key)}_ROLES`);
  if (roles.length > 0) {
    const mine = (where.roles ?? []).map((role) => role.toUpperCase());
    if (!mine.some((role) => roles.includes(role))) return false;
  }

  return true;
}

/** Состояние глобального слоя — то, что видит панель. */
export type ModuleState = "open" | "gateClosed" | "notBuilt";

export type ModuleStatus = {
  key: ModuleKey;
  stage: ModuleSpec["stage"];
  title: string;
  state: ModuleState;
  /** Страны, которыми модуль ограничен. Пусто — ограничения нет. */
  countries: string[];
  /** Роли, которыми модуль ограничен. Пусто — ограничения нет. */
  roles: string[];
};

/**
 * Все модули ядра и их состояние — для панели оператора. Порядок: по этапу
 * ТЗ, внутри этапа — как объявлены, то есть «где стоит работа», а не алфавит.
 */
export function moduleStatusList(env: Env = process.env): ModuleStatus[] {
  const keys = Object.keys(CORE_MODULES) as ModuleKey[];
  return keys
    .map((key) => {
      const spec: ModuleSpec = CORE_MODULES[key];
      const state: ModuleState =
        spec.global === "notBuilt"
          ? "notBuilt"
          : globalOpen(spec, env)
            ? "open"
            : "gateClosed";
      return {
        key,
        stage: spec.stage,
        title: spec.title,
        state,
        countries: listFrom(env, `MODULE_${envKey(key)}_COUNTRIES`),
        roles: listFrom(env, `MODULE_${envKey(key)}_ROLES`),
      };
    })
    .sort((a, b) => a.stage - b.stage);
}

/** Отказ ровно такой же, как у гейтов: маршрут отвечает 503, а не 400. */
export function assertModuleEnabled(
  key: ModuleKey,
  where: ModuleWhere = {},
  env: Env = process.env,
): void {
  if (!moduleEnabled(key, where, env)) {
    const spec = CORE_MODULES[key];
    throw new FeatureClosedError(
      `Модуль «${spec?.title ?? key}» здесь не включён`,
    );
  }
}
