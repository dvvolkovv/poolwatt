// Окружение браузерных прогонов — пункт 1 дополнения к поручению PLWT от
// 2026-12-16.
//
// Единственный файл дерева `tests/e2e`, которому положено знать имена
// переменных окружения. Всё остальное дерево берёт адрес сборки, базу и пароли
// отсюда, и ни у одного из трёх нет значения по умолчанию.
//
// Почему так строго. Браузерные тесты заводят своих сотрудников и водителей
// прямо в той базе, на которую смотрит сборка. Пока адрес сборки по умолчанию
// был боевым сайтом, а база бралась из `DATABASE_URL`, обычный прогон заводил
// в боевой базе живую учётку с паролем из публичного репозитория — и оставлял
// её там, если падал до уборки. Теперь назвать боевые адрес и базу можно
// только намеренно, отдельной строкой в команде запуска.
//
// Запуск:
//
//   E2E_DATABASE_URL=postgresql://…/poolwatt_test \
//   PUBLIC_BASE_URL=http://127.0.0.1:3002 \
//   E2E_PASSWORD="$(openssl rand -base64 18)" \
//     npx playwright test
//
// Сборка по адресу `PUBLIC_BASE_URL` должна смотреть в ту же базу, что
// `E2E_DATABASE_URL`: тест кладёт фикстуру в базу, а проверяет её через сайт.

import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

/** Пустая строка — это «не задано», а не «задано пустым». */
function named(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

/** База, в которую прогон кладёт свои фикстуры. */
export const E2E_DATABASE_URL = named("E2E_DATABASE_URL");

/** Адрес сборки, по которому идёт браузер. */
export const E2E_BASE_URL_RAW = named("PUBLIC_BASE_URL") ?? named("BASE_URL");

/** Пароль фикстур. В коде его нет и быть не должно. */
export const E2E_PASSWORD = named("E2E_PASSWORD");

/** Все три названы — прогон возможен. */
export const E2E_READY = Boolean(E2E_DATABASE_URL && E2E_BASE_URL_RAW && E2E_PASSWORD);

/**
 * Адрес отданный Playwright. Если окружение не названо, это заведомо
 * недоступный порт: тест, который всё же дошёл до запроса, упрётся в отказ
 * соединения, а не в боевой сайт.
 */
export const E2E_BASE_URL = E2E_BASE_URL_RAW ?? "http://127.0.0.1:9";

/**
 * Вторая репетиционная сборка — та, у которой открыт `hubRoamingOpen`.
 *
 * Экраны 1–5 роуминга без этого гейта данных не имеют вовсе: карта отдаёт
 * пустой список, карточка станции — 404, сканер — «такой зарядки у нас нет»,
 * расчёт — `HUB_CLOSED`. Это их честные пустые состояния, и они проверяются на
 * обычной сборке; а вид тех же экранов со станциями проверяется на второй,
 * запущенной с `HUB_ROAMING=open` на другом порту и той же базе прогона.
 *
 * Не названа — случаи, которым она нужна, помечаются пропущенными с причиной
 * (`ROAMING_SKIP`), а прогон идёт дальше. В `missingEnv()` её нет нарочно:
 * без второй сборки прогон обязан состояться, пусть и не целиком.
 */
export const E2E_ROAMING_BASE_URL = named("E2E_ROAMING_BASE_URL");

/** Причина пропуска словами — чтобы отчёт прогона её называл, а не молчал. */
export const ROAMING_SKIP =
  "E2E_ROAMING_BASE_URL не названа: второй сборки с открытым HUB_ROAMING нет";

/** Пароль фикстуры в месте, где нужна строка. */
export const FIXTURE_PASSWORD = E2E_PASSWORD ?? "";

/**
 * Второй пароль — для проверок смены пароля. Случайный на каждый прогон:
 * постоянный в коде был бы ровно той же бедой, что и первый, потому что после
 * такой проверки он остаётся настоящим паролем учётки.
 */
export const FIXTURE_NEW_PASSWORD = `${randomBytes(12).toString("base64url")}a1`;

/** Заведомо неверный пароль — для проверок отказа. */
export const FIXTURE_WRONG_PASSWORD = `${randomBytes(12).toString("base64url")}z9`;

/** Короче восьми знаков — для проверки правила длины. */
export const FIXTURE_SHORT_PASSWORD = randomBytes(2).toString("hex");

/**
 * Хеш, которым войти нельзя: это не bcrypt, и `verifyPassword` на нём не
 * сойдётся ни с каким паролем. Им помечаются фикстуры, которым вход по паролю
 * не нужен вовсе — они нужны как владелец строки в базе, а не как человек у
 * формы входа.
 */
export const NO_PASSWORD_HASH = "x";

/**
 * Публичный адрес самой сборки — тот, что сайт подставляет в абсолютные
 * ссылки (`NEXTAUTH_URL`). За nginx он не совпадает с адресом, по которому
 * стучится браузер, поэтому проверки абсолютных ссылок сверяются с ним.
 */
export const APP_PUBLIC_ORIGIN = (() => {
  const url = named("NEXTAUTH_URL");
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
})();

/** Где сборка держит фотографии пунктов. */
export const POINT_PHOTOS_DIR = named("POINT_PHOTOS_DIR") ?? "var/point-photos";

/** Служебный API оракула PLWT — только на репетиционной сборке. */
export const PLWT_API_BASE = named("PLWT_API_BASE") ?? E2E_BASE_URL_RAW;

/** Токен оракула PLWT. В репозитории его нет. */
export const PLWT_ORACLE_TOKEN = named("PLWT_ORACLE_TOKEN");

/**
 * Prisma прогона. Адрес базы задаётся явно: `playwright.config.ts` грузит
 * `.env.local` поверх окружения ради `API_KEY_ENC_KEY`, а в нём лежит боевая
 * строка подключения, и клиент без явного адреса взял бы именно её.
 */
export function e2ePrisma(): PrismaClient {
  return new PrismaClient(
    E2E_DATABASE_URL ? { datasources: { db: { url: E2E_DATABASE_URL } } } : undefined,
  );
}

/** Чего не хватает — словами, для понятного отказа в global-setup. */
export function missingEnv(): string[] {
  const missing: string[] = [];
  if (!E2E_DATABASE_URL) missing.push("E2E_DATABASE_URL — база прогона");
  if (!E2E_BASE_URL_RAW) missing.push("PUBLIC_BASE_URL — адрес сборки");
  if (!E2E_PASSWORD) missing.push("E2E_PASSWORD — пароль фикстур");
  return missing;
}
