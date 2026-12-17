/**
 * Опись доступа — пункты 1–4 дополнения к поручению PLWT (ред. 5) от 2026-12-16.
 *
 * Только чтение. Скрипт ничего не меняет и ничего не удаляет: он отвечает на
 * четыре вопроса владельца по боевой базе — что делали две учётки-администратора
 * из прогонов, какие вообще есть учётки с правами, что за полгода выдавалось
 * такого, чем можно войти, и остались ли у фикстур другие двери кроме пароля.
 *
 * Паролей и хешей здесь нет и быть не может: ни одно поле с хешем не читается.
 * Логины в пункте 2 показаны первыми тремя знаками — этого хватает, чтобы
 * владелец узнал свою учётку, и не хватает, чтобы список стал списком целей.
 *
 *   npx tsx scripts/audit-access.ts
 */

import "./load-env"; // .env.local до клиента базы: tsx его сам не грузит (17.12)
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

/** Окна прогонов, названные владельцем: 30.05, 26–27.11, 15.12. */
const WINDOWS: Array<[string, Date, Date]> = [
  ["30.05", new Date("2026-05-30T00:00:00Z"), new Date("2026-05-31T00:00:00Z")],
  ["26–27.11", new Date("2026-11-26T00:00:00Z"), new Date("2026-11-28T00:00:00Z")],
  ["15.12", new Date("2026-12-15T00:00:00Z"), new Date("2026-12-16T00:00:00Z")],
];

/** Начало наблюдения — та же граница, что в пункте 3. */
const SINCE = new Date("2026-05-30T00:00:00Z");

function windowOf(at: Date): string | null {
  for (const [name, from, to] of WINDOWS) {
    if (at >= from && at < to) return name;
  }
  return null;
}

function iso(at: Date | null | undefined): string {
  return at ? at.toISOString().replace("T", " ").slice(0, 19) : "—";
}

/** Первые три знака и больше ничего. */
function mask(login: string): string {
  return `${login.slice(0, 3)}***`;
}

const out: string[] = [];
const alarms: string[] = [];
function say(line = "") {
  out.push(line);
}

// ─── Пункт 1 ────────────────────────────────────────────────────────────────

async function pointOne() {
  say("## Пункт 1 — e2e_br_admin и e2e_ctr_admin");
  const names = ["e2e_br_admin", "e2e_ctr_admin"];
  const users = await prisma.user.findMany({
    where: { username: { in: names } },
    select: { id: true, username: true, createdAt: true, role: true, blockedAt: true },
  });

  for (const name of names) {
    const user = users.find((u) => u.username === name);
    if (!user) {
      say(`${name}: такой учётки в базе нет`);
      continue;
    }
    say(
      `${name}: заведена ${iso(user.createdAt)} (окно ${windowOf(user.createdAt) ?? "ВНЕ ОКОН"}), ` +
        `роль ${user.role}, ${user.blockedAt ? `закрыта ${iso(user.blockedAt)}` : "открыта"}`,
    );
    if (!windowOf(user.createdAt)) {
      alarms.push(`п.1: ${name} заведена ${iso(user.createdAt)} — вне окон прогонов`);
    }
  }

  const ids = users.map((u) => u.id);
  if (!ids.length) return;

  const rows = await prisma.auditLog.findMany({
    where: {
      OR: [
        { actor: { in: ids } },
        { entityId: { in: ids } },
        ...ids.map((id) => ({ after: { path: ["userId"], equals: id } })),
        ...ids.map((id) => ({ before: { path: ["userId"], equals: id } })),
      ],
    },
    orderBy: { at: "asc" },
    select: { at: true, actor: true, entity: true, entityId: true, action: true },
  });

  say(`строк AuditLog, где они actor, userId или entityId: ${rows.length}`);
  const byWindow = new Map<string, number>();
  const outside: typeof rows = [];
  for (const row of rows) {
    const w = windowOf(row.at) ?? "ВНЕ ОКОН";
    byWindow.set(w, (byWindow.get(w) ?? 0) + 1);
    if (w === "ВНЕ ОКОН") outside.push(row);
  }
  for (const [w, n] of byWindow) say(`  окно ${w}: ${n}`);

  // Виды действий — чтобы владелец видел, чем эти учётки занимались.
  const kinds = new Map<string, { n: number; first: Date; last: Date }>();
  for (const row of rows) {
    const k = kinds.get(row.action);
    if (k) {
      k.n += 1;
      k.last = row.at;
    } else {
      kinds.set(row.action, { n: 1, first: row.at, last: row.at });
    }
  }
  say("виды действий:");
  for (const [action, k] of [...kinds].sort((a, b) => b[1].n - a[1].n)) {
    say(`  ${action} — ${k.n}, с ${iso(k.first)} по ${iso(k.last)}`);
  }

  // Наша же уборка от 16.12 — тоже вне окон, и это надо сказать прямо, иначе
  // первая строка пугает тем, что мы сами и сделали час назад.
  const OURS = new Set(["user.password.randomised", "user.tokens.revoked"]);
  const ours = outside.filter((r) => OURS.has(r.action) && r.at >= new Date("2026-12-16T00:00:00Z"));
  for (const row of outside) {
    if (ours.includes(row)) continue;
    alarms.push(
      `п.1: вне окон — ${iso(row.at)} ${row.action} (actor ${row.actor.slice(0, 8)}…, ` +
        `${row.entity}/${row.entityId.slice(0, 8)}…)`,
    );
  }
  if (ours.length) {
    say(`из них ${ours.length} — наша уборка 16.12 (подмена пароля и гашение токенов), а не чужое действие`);
  }
}

// ─── Пункт 2 ────────────────────────────────────────────────────────────────

async function pointTwo() {
  say();
  say("## Пункт 2 — учётки с ролью ADMIN и с правами персонала");

  const admins = await prisma.user.findMany({
    where: { role: "ADMIN" },
    select: { id: true, username: true, createdAt: true, blockedAt: true, email: true },
    orderBy: { createdAt: "asc" },
  });

  const staff = await prisma.employee.findMany({
    select: {
      userId: true,
      createdAt: true,
      invitedBy: true,
      operator: { select: { slug: true } },
      role: { select: { name: true, permissions: true } },
      user: { select: { username: true, createdAt: true, blockedAt: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const claimers = await prisma.chargerOperator.findMany({
    where: { claimedById: { not: null } },
    select: {
      slug: true,
      claimedAt: true,
      claimedBy: { select: { id: true, username: true, createdAt: true, blockedAt: true } },
    },
  });

  /** Кто завёл учётку или выдал ей роль — по журналу. */
  async function creatorOf(userId: string): Promise<string> {
    const row = await prisma.auditLog.findFirst({
      where: {
        entity: "User",
        entityId: userId,
        action: { in: ["user.created", "user.role.changed", "user.promoted", "admin.granted"] },
      },
      orderBy: { at: "asc" },
      select: { actor: true, action: true, at: true },
    });
    if (!row) return "в журнале нет";
    return `${row.action} от ${row.actor.slice(0, 12)} в ${iso(row.at)}`;
  }

  say(`ADMIN: ${admins.length}`);
  for (const u of admins) {
    const isFixture = /^(e2e_|test_)/.test(u.username);
    say(
      `  ${mask(u.username)} — заведена ${iso(u.createdAt)}, ` +
        `${u.blockedAt ? "закрыта" : "ОТКРЫТА"}, кто дал права: ${await creatorOf(u.id)}`,
    );
    if (isFixture && !u.blockedAt) {
      alarms.push(
        `п.2: открытая ADMIN-учётка из прогонов ${mask(u.username)} (${iso(u.createdAt)}) — ` +
          "владелец её не заводил",
      );
    }
    // Права администратора, выданные мимо журнала, учётке без почты — ровно то,
    // чего владелец может не помнить: по такой строке не видно ни кто её завёл,
    // ни кому она принадлежит, а войти по паролю в неё можно.
    if (!isFixture && !u.blockedAt && !u.email && (await creatorOf(u.id)) === "в журнале нет") {
      alarms.push(
        `п.2: ADMIN ${mask(u.username)} от ${iso(u.createdAt)} — почты нет, выдачи прав в журнале нет, ` +
          "вход по паролю работает: владельцу опознать",
      );
    }
  }

  say(`сотрудники сетей (Employee): ${staff.length}`);
  for (const e of staff) {
    const isFixture = /^(e2e_|test_)/.test(e.user.username);
    say(
      `  ${mask(e.user.username)} — сеть ${e.operator.slug}, роль «${e.role.name}» ` +
        `(${e.role.permissions.length} прав), заведён ${iso(e.createdAt)}, ` +
        `пригласил ${e.invitedBy ? e.invitedBy.slice(0, 12) : "никто не записан"}, ` +
        `${e.user.blockedAt ? "учётка закрыта" : "учётка ОТКРЫТА"}`,
    );
    if (isFixture && !e.user.blockedAt) {
      alarms.push(
        `п.2: открытая учётка персонала из прогонов ${mask(e.user.username)} в сети ${e.operator.slug}`,
      );
    }
  }

  say(`операторы, присвоенные учёткой (claimedBy): ${claimers.length}`);
  for (const c of claimers) {
    if (!c.claimedBy) continue;
    say(
      `  сеть ${c.slug} присвоена ${mask(c.claimedBy.username)} в ${iso(c.claimedAt)} ` +
        `(учётка от ${iso(c.claimedBy.createdAt)}, ${c.claimedBy.blockedAt ? "закрыта" : "ОТКРЫТА"})`,
    );
    if (/^(e2e_|test_)/.test(c.claimedBy.username) && !c.claimedBy.blockedAt) {
      alarms.push(`п.2: сеть ${c.slug} присвоена открытой учёткой прогона ${mask(c.claimedBy.username)}`);
    }
  }
}

// ─── Пункт 3 ────────────────────────────────────────────────────────────────

async function pointThree() {
  say();
  say("## Пункт 3 — что выдавалось с 30.05 по 16.12 и даёт доступ");

  const byFixture: string[] = [];

  /**
   * Автор из прогонов и вне окна. Складывается по дням, а не по строкам: один
   * прогон пишет сотню строк за минуту, и сотня одинаковых тревог прячет
   * настоящую новость — в какие дни прогон вообще ходил в боевую базу.
   */
  const outsideByDay = new Map<string, Map<string, number>>();
  function flag(kind: string, actor: string, at: Date) {
    const fixture = /^(e2e_|test_|ops:e2e)/.test(actor) || actor.startsWith("неизвестный:");
    if (!fixture || windowOf(at)) return;
    const day = at.toISOString().slice(0, 10);
    const perDay = outsideByDay.get(day) ?? new Map<string, number>();
    perDay.set(kind, (perDay.get(kind) ?? 0) + 1);
    outsideByDay.set(day, perDay);
  }

  /** Ник по id, чтобы «автор» читался словами. */
  const nameCache = new Map<string, string>();
  async function nameOf(userId: string): Promise<string> {
    if (!userId) return "—";
    const hit = nameCache.get(userId);
    if (hit) return hit;
    const u = await prisma.user.findUnique({
      where: { id: userId },
      select: { username: true },
    });
    // Автора может уже не быть: прогон заводит сотрудника, пишет журнал и
    // стирает учётку за собой. Строка журнала остаётся, человек — нет.
    const name = u?.username ?? `неизвестный:${userId.slice(0, 8)}`;
    nameCache.set(userId, name);
    return name;
  }

  // Личные токены /v1.
  const tokens = await prisma.userApiToken.findMany({
    where: { createdAt: { gte: SINCE } },
    select: {
      name: true,
      scopes: true,
      createdAt: true,
      revokedAt: true,
      expiresAt: true,
      lastUsedAt: true,
      user: { select: { username: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  say(`личные токены /v1: ${tokens.length}`);
  for (const t of tokens) {
    say(
      `  ${mask(t.user.username)} «${t.name}» [${t.scopes.join(",")}] выдан ${iso(t.createdAt)} ` +
        `(окно ${windowOf(t.createdAt) ?? "ВНЕ ОКОН"}), ` +
        `${t.revokedAt ? `отозван ${iso(t.revokedAt)}` : "ДЕЙСТВУЕТ"}, последний раз ${iso(t.lastUsedAt)}`,
    );
    flag("личный токен /v1", t.user.username, t.createdAt);
  }

  // Ключи API — три вида.
  const keyKinds: Array<[string, Promise<Array<{ label: string; createdAt: Date; revokedAt: Date | null }>>]> = [
    [
      "ключи пунктов (PointApiKey)",
      prisma.pointApiKey
        .findMany({
          where: { createdAt: { gte: SINCE } },
          select: { id: true, createdAt: true, revokedAt: true, point: { select: { name: true } } },
          orderBy: { createdAt: "asc" },
        })
        .then((rows) => rows.map((r) => ({ label: r.point?.name ?? r.id, createdAt: r.createdAt, revokedAt: r.revokedAt }))),
    ],
    [
      "ключи сетей (ChargerOperatorApiKey)",
      prisma.chargerOperatorApiKey
        .findMany({
          where: { createdAt: { gte: SINCE } },
          select: { id: true, createdAt: true, revokedAt: true, operator: { select: { slug: true } } },
          orderBy: { createdAt: "asc" },
        })
        .then((rows) => rows.map((r) => ({ label: r.operator?.slug ?? r.id, createdAt: r.createdAt, revokedAt: r.revokedAt }))),
    ],
    [
      "ключи активов (AssetApiKey)",
      prisma.assetApiKey
        .findMany({
          where: { createdAt: { gte: SINCE } },
          select: { id: true, createdAt: true, revokedAt: true, asset: { select: { name: true } } },
          orderBy: { createdAt: "asc" },
        })
        .then((rows) => rows.map((r) => ({ label: r.asset?.name ?? r.id, createdAt: r.createdAt, revokedAt: r.revokedAt }))),
    ],
  ];
  for (const [title, promise] of keyKinds) {
    const rows = await promise;
    say(`${title}: ${rows.length}`);
    for (const r of rows) {
      say(
        `  ${r.label} — выдан ${iso(r.createdAt)} (окно ${windowOf(r.createdAt) ?? "ВНЕ ОКОН"}), ` +
          `${r.revokedAt ? `отозван ${iso(r.revokedAt)}` : "ДЕЙСТВУЕТ"}`,
      );
    }
  }

  // Приглашения персонала, смены ролей, смены второго фактора и почты — всё
  // это видно в журнале по виду действия.
  //
  // Виды берутся ИЗ БАЗЫ, а не из списка в коде. Первый обход 16.12 список
  // вшил руками и пропустил `two_factor.recovery_used` — 38 использований
  // кодов восстановления просто не попали в опись. Перечислять виды руками
  // значит каждый раз заново угадывать, что бывает; поэтому здесь спрашивается
  // сама база, а отбирается по смыслу имени.
  const everyAction = await prisma.auditLog.groupBy({
    by: ["action"],
    where: { at: { gte: SINCE } },
  });
  const ACCESS_WORDS = [
    "role",
    "user.created",
    "staff",
    "employee",
    "two_factor",
    "email",
    "password",
    "token",
    // «key» целиком, а не «api_key»: ключи пунктов и объектов пишутся как
    // `point.key.issued` и `asset.key.issued`, и по «api_key» они не ловились.
    "key",
    "invite",
    "invitation",
    "permission",
    "admin",
  ];
  const actions = everyAction
    .map((row) => row.action)
    .filter((action) => ACCESS_WORDS.some((word) => action.toLowerCase().includes(word)));
  say(`видов действий в журнале с ${iso(SINCE)}: ${everyAction.length}, из них про доступ: ${actions.length}`);
  const skipped = everyAction
    .map((row) => row.action)
    .filter((action) => !actions.includes(action));
  if (skipped.length) say(`не про доступ (и потому не разбираются): ${skipped.join(", ")}`);

  const journal = await prisma.auditLog.findMany({
    where: { at: { gte: SINCE }, action: { in: actions } },
    orderBy: { at: "asc" },
    select: { at: true, actor: true, action: true, entity: true, entityId: true },
  });
  say(`записи журнала о выдаче прав и смене входа: ${journal.length}`);
  const grouped = new Map<string, number>();
  for (const row of journal) {
    grouped.set(row.action, (grouped.get(row.action) ?? 0) + 1);
  }
  for (const [action, n] of [...grouped].sort((a, b) => b[1] - a[1])) {
    say(`  ${action} — ${n}`);
  }
  for (const row of journal) {
    const actorName = row.actor.startsWith("ops:") || row.actor === "system"
      ? row.actor
      : await nameOf(row.actor);
    flag(row.action, actorName, row.at);
  }

  // Сколько авторов журнала уже нет в базе — это и объясняет «неизвестных».
  const liveAuthors = new Set<string>();
  const goneAuthors = new Set<string>();
  for (const row of journal) {
    if (row.actor.startsWith("ops:") || row.actor === "system") continue;
    (nameCache.get(row.actor) ?? "").startsWith("неизвестный:")
      ? goneAuthors.add(row.actor)
      : liveAuthors.add(row.actor);
  }
  say(`авторов этих записей всего ${liveAuthors.size + goneAuthors.size}, из них стёртых — ${goneAuthors.size}`);

  // Вебхуков и внешних интеграций в схеме нет — это тоже ответ.
  say("вебхуки и внешние интеграции: в схеме таких моделей нет");

  say("дни, когда прогон писал в журнал вне названных окон:");
  for (const [day, kinds] of [...outsideByDay].sort()) {
    const total = [...kinds.values()].reduce((a, b) => a + b, 0);
    say(`  ${day} — ${total} записей: ${[...kinds].map(([k, n]) => `${k}×${n}`).join(", ")}`);
  }
  if (outsideByDay.size) {
    byFixture.push(
      `п.3: прогоны писали в боевой журнал в ${outsideByDay.size} дней вне окон 30.05 / 26–27.11 / 15.12 — ` +
        [...outsideByDay.keys()].sort().join(", "),
    );
  }

  alarms.unshift(...byFixture);
}

// ─── Пункт 4 ────────────────────────────────────────────────────────────────

async function pointFour() {
  say();
  say("## Пункт 4 — другие двери: Account/Taler ID, OAuth, восстановление по почте");

  const fixtures = await prisma.user.findMany({
    where: {
      OR: [{ username: { startsWith: "e2e_" } }, { username: { startsWith: "test_" } }, { passwordHash: "x" }],
    },
    select: {
      id: true,
      username: true,
      email: true,
      emailVerified: true,
      blockedAt: true,
      accounts: { select: { provider: true, providerAccountId: true } },
      twoFactor: { select: { confirmedAt: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  say(`учёток-фикстур в обзоре: ${fixtures.length}`);
  const withDoors: string[] = [];
  for (const u of fixtures) {
    const doors: string[] = [];
    if (u.accounts.length) {
      doors.push(`привязки: ${u.accounts.map((a) => a.provider).join(", ")}`);
    }
    if (u.email) doors.push(`почта есть${u.emailVerified ? " и подтверждена" : ""}`);
    if (doors.length) {
      withDoors.push(u.username);
      say(`  ${u.username} — ${doors.join("; ")}, ${u.blockedAt ? "закрыта" : "ОТКРЫТА"}`);
    }
  }
  if (!withDoors.length) {
    say("  ни одной привязки Account/OAuth и ни одного адреса почты — других дверей нет");
  }

  const resets = await prisma.passwordResetToken.findMany({
    where: { user: { OR: [{ username: { startsWith: "e2e_" } }, { username: { startsWith: "test_" } }] } },
    select: { createdAt: true, usedAt: true, expiresAt: true, user: { select: { username: true } } },
  });
  say(`ссылок восстановления пароля у фикстур: ${resets.length}`);
  for (const r of resets) {
    say(
      `  ${r.user.username} — выдана ${iso(r.createdAt)}, ` +
        `${r.usedAt ? `потрачена ${iso(r.usedAt)}` : `живёт до ${iso(r.expiresAt)}`}`,
    );
  }

  const verif = await prisma.emailVerificationToken.findMany({
    where: { user: { OR: [{ username: { startsWith: "e2e_" } }, { username: { startsWith: "test_" } }] } },
    select: { createdAt: true, user: { select: { username: true } } },
  });
  say(`ссылок подтверждения почты у фикстур: ${verif.length}`);

  // Отдельно — по ВСЕЙ базе, а не только по фикстурам. Первый обход 16.12
  // смотрел только на фикстуры и написал «привязок нет»; привязок нет у
  // фикстур, а в базе их две, и обе у живых людей. Отличие важное: это
  // настоящий второй путь входа, просто не у фикстуры.
  const allAccounts = await prisma.account.findMany({
    select: { provider: true, user: { select: { username: true, role: true, blockedAt: true, email: true, createdAt: true } } },
  });
  say(`внешних входов (Account) во всей базе: ${allAccounts.length}`);
  for (const a of allAccounts) {
    say(
      `  ${mask(a.user.username)} — ${a.provider}, роль ${a.user.role}, ` +
        `${a.user.blockedAt ? "закрыта" : "открыта"}, почта ${a.user.email ? "есть" : "нет"}, ` +
        `заведена ${iso(a.user.createdAt)}`,
    );
  }

  const liveFactors = await prisma.userTwoFactor.findMany({
    where: { confirmedAt: { not: null } },
    select: { confirmedAt: true, user: { select: { username: true, role: true, blockedAt: true } } },
  });
  say(`подтверждённых вторых факторов во всей базе: ${liveFactors.length}`);
  for (const f of liveFactors) {
    say(
      `  ${mask(f.user.username)} — роль ${f.user.role}, ` +
        `${f.user.blockedAt ? "закрыта" : "открыта"}, подтверждён ${iso(f.confirmedAt)}`,
    );
    if (/^(e2e_|test_)/.test(f.user.username) && !f.user.blockedAt) {
      alarms.push(
        `п.4: живой второй фактор у открытой фикстуры ${mask(f.user.username)} — ` +
          `подтверждён ${iso(f.confirmedAt)}`,
      );
    }
  }

  if (withDoors.length) {
    alarms.push(
      `п.4: другие двери есть у ${withDoors.length} фикстур — ${withDoors.map(mask).join(", ")}; ` +
        "их надо закрыть block-account.ts",
    );
  }
}

// ─── Пункт 5 ────────────────────────────────────────────────────────────────

async function pointFive() {
  say();
  say("## Пункт 5 — test_admin_user и test_admin_ctr_user");
  for (const name of ["test_admin_user", "test_admin_ctr_user"]) {
    const u = await prisma.user.findUnique({
      where: { username: name },
      select: {
        id: true,
        username: true,
        role: true,
        createdAt: true,
        blockedAt: true,
        blockedReason: true,
        tokenVersion: true,
        email: true,
        accounts: { select: { provider: true } },
        staffMemberships: { select: { operator: { select: { slug: true } }, role: { select: { name: true } } } },
      },
    });
    if (!u) {
      say(`${name}: такой учётки в базе нет`);
      continue;
    }
    const logs = await prisma.auditLog.findMany({
      where: { OR: [{ actor: u.id }, { entityId: u.id }] },
      orderBy: { at: "asc" },
      select: { at: true, action: true, actor: true },
    });
    say(
      `${name}: роль ${u.role}, заведена ${iso(u.createdAt)} (окно ${windowOf(u.createdAt) ?? "ВНЕ ОКОН"}), ` +
        `${u.blockedAt ? `закрыта ${iso(u.blockedAt)} («${u.blockedReason}»)` : "ОТКРЫТА"}, ` +
        `версия токенов ${u.tokenVersion}, почта ${u.email ? "есть" : "нет"}, ` +
        `привязок ${u.accounts.length}, мест в сетях ${u.staffMemberships.length}`,
    );
    for (const m of u.staffMemberships) {
      say(`  место: сеть ${m.operator.slug}, роль «${m.role.name}»`);
    }
    say(`  строк журнала: ${logs.length}` + (logs.length ? `, первая ${iso(logs[0].at)} ${logs[0].action}` : ""));
  }
}

async function main() {
  await pointOne();
  await pointTwo();
  await pointThree();
  await pointFour();
  await pointFive();

  console.log("# Первой строкой — то, что вне окон и чего владелец мог не заводить");
  if (alarms.length) {
    for (const a of alarms) console.log(`! ${a}`);
  } else {
    console.log("! ничего вне окон прогонов и ничего неизвестного владельцу не нашлось");
  }
  console.log();
  console.log(out.join("\n"));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
