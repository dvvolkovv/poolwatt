// §15 «Авторизация: OAuth 2.0 для пользователей» — личный токен доступа.
//
// Что именно сделано и чего нет, — в спецификации
// `docs/superpowers/specs/2026-12-02-api-tokens-design.md`. Коротко: токен в
// заголовке `Authorization: Bearer`, то есть то, что в конце концов посылает
// любой клиент OAuth. Чего нет — сервера авторизации с регистрацией чужих
// приложений и экраном согласия: он существует, чтобы **чужое** приложение
// действовало от имени человека, а такого приложения пока ни одного, и экран
// согласия для него был бы мебелью. Когда появится — поток кода будет выдавать
// токены сюда же, ничего не распуская.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { hasTwoFactor } from "@/lib/two-factor/two-factor";
import { writeAccessAudit } from "@/lib/audit/access-audit";

export class TokenError extends Error {}

/**
 * Права: токену для экрана машины нечего делать в деньгах.
 *
 * `account` — настройки аккаунта: пароль, адрес почты, удаление. Оно стоит
 * отдельным правом и не входит в набор по умолчанию (`["read"]` у
 * `POST /v1/auth/login`), потому что иначе утёкший токен для чтения означал
 * бы захват аккаунта: сменил пароль — и человек больше не хозяин.
 */
// `analytics` — продукт аналитики этапа 5 «в»: право само по себе ничего не
// открывает, доступ даёт действующая подписка. Право нужно, чтобы ключ для
// выгрузки данных не мог заодно тратить деньги и управлять зарядкой.
export const SCOPES = [
  "read", "charge", "trade", "book", "coop", "account", "staff", "analytics",
  "wholesale",
] as const;
export type Scope = (typeof SCOPES)[number];

export const MAX_TOKENS_PER_USER = 20;
/** Отличает токен человека от ключа оборудования (`pwt_…`). */
const TOKEN_PREFIX = "pwt_u_";
/** Реже одного раза в минуту отметка о пользовании не нужна. */
const LAST_USED_GRANULARITY_MS = 60_000;

/** Это вообще токен человека, а не ключ оборудования? */
export const isUserToken = (value: string): boolean => value.startsWith(TOKEN_PREFIX);

const hashToken = (plaintext: string): string =>
  createHash("sha256").update(plaintext).digest("hex");

export interface MintArgs {
  name: string;
  scopes: Scope[];
  /** Через сколько дней токен перестанет работать. Без этого — бессрочный. */
  expiresInDays?: number | null;
}

export interface MintedToken {
  id: string;
  /** Показывается один раз. Дальше в базе только хеш. */
  token: string;
  name: string;
  scopes: string[];
  expiresAt: Date | null;
}

export async function mintToken(userId: string, args: MintArgs): Promise<MintedToken> {
  const name = args.name.trim();
  if (name === "" || name.length > 60) throw new TokenError("a token needs a name");
  if (args.scopes.length === 0) throw new TokenError("a token needs at least one scope");
  for (const scope of args.scopes) {
    if (!SCOPES.includes(scope)) throw new TokenError(`unknown scope: ${scope}`);
  }

  // §47 — право сотрудника даётся только тому, кто вошёл бы сотрудником:
  // иначе токен стал бы дорогой в обход второго фактора. Работа в сети — это
  // роль в штате или своя сеть: кабинет §28–§31 открывается тем же правом, а
  // владелец сети в `Employee` не лежит, он её заявил.
  if (args.scopes.includes("staff")) {
    const [staff, owned] = await Promise.all([
      prisma.employee.count({ where: { userId } }),
      prisma.chargerOperator.count({ where: { claimedById: userId } }),
    ]);
    if (staff === 0 && owned === 0) throw new TokenError("you are not staff of any network");
    if (!(await hasTwoFactor(userId))) {
      throw new TokenError("turn on two-factor sign-in before minting a staff token");
    }
  }

  const mine = await prisma.userApiToken.count({ where: { userId, revokedAt: null } });
  if (mine >= MAX_TOKENS_PER_USER) {
    throw new TokenError(`at most ${MAX_TOKENS_PER_USER} live tokens per person`);
  }

  const plaintext = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const expiresAt =
    args.expiresInDays && args.expiresInDays > 0
      ? new Date(Date.now() + args.expiresInDays * 86_400_000)
      : null;

  const row = await prisma.userApiToken.create({
    data: {
      userId,
      name,
      tokenHash: hashToken(plaintext),
      prefix: plaintext.slice(0, TOKEN_PREFIX.length + 6),
      scopes: args.scopes,
      expiresAt,
    },
  });
  // ред. 7 §3 — с адресом; сам токен и его хеш в белый список не входят.
  await writeAccessAudit(prisma, {
    by: { actor: userId },
    action: "api_token.minted",
    entity: "UserApiToken",
    entityId: row.id,
    after: row,
  });

  return { id: row.id, token: plaintext, name, scopes: row.scopes, expiresAt };
}

export interface VerifiedToken {
  tokenId: string;
  userId: string;
  username: string;
  role: "USER" | "ADMIN";
  scopes: string[];
}

/**
 * Узнать токен. Отзыв и срок действия действуют сразу: проверка идёт по хешу
 * на каждый запрос, и переживать её нечему.
 */
export async function verifyUserToken(plaintext: string): Promise<VerifiedToken | null> {
  if (!plaintext.startsWith(TOKEN_PREFIX)) return null;
  const wanted = hashToken(plaintext);
  const row = await prisma.userApiToken.findUnique({
    where: { tokenHash: wanted },
    include: { user: { select: { username: true, role: true, blockedAt: true } } },
  });
  if (!row) return null;
  // Сравнение постоянного времени — на случай, если индекс однажды сменят на
  // перебор по префиксу.
  if (!timingSafeEqual(Buffer.from(row.tokenHash, "hex"), Buffer.from(wanted, "hex"))) {
    return null;
  }
  if (row.revokedAt) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
  // Закрытая учётка — закрыта и здесь. Роль читается из базы на каждом
  // запросе, и блокировка живёт там же: токен её пережить не должен.
  if (row.user.blockedAt) return null;

  const now = Date.now();
  if (!row.lastUsedAt || now - row.lastUsedAt.getTime() > LAST_USED_GRANULARITY_MS) {
    await prisma.userApiToken.update({
      where: { id: row.id },
      data: { lastUsedAt: new Date(now) },
    });
  }

  return {
    tokenId: row.id,
    userId: row.userId,
    username: row.user.username,
    role: row.user.role,
    scopes: row.scopes,
  };
}

export async function listTokens(userId: string) {
  return prisma.userApiToken.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      prefix: true,
      scopes: true,
      expiresAt: true,
      lastUsedAt: true,
      revokedAt: true,
      createdAt: true,
    },
  });
}

export async function revokeToken(userId: string, tokenId: string): Promise<void> {
  const { count } = await prisma.userApiToken.updateMany({
    where: { id: tokenId, userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (count === 0) throw new TokenError("no such live token of yours");
  await writeAccessAudit(prisma, {
    by: { actor: userId },
    action: "api_token.revoked",
    entity: "UserApiToken",
    entityId: tokenId,
    before: { revokedAt: null },
    after: { revokedAt: new Date() },
  });
}
