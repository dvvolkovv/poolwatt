// Развёрнутый итог задания для Telegram — правка канала ред. 8 от 16.12.
//
// Стережём две вещи: в чат не уходит то, что похоже на секрет или на сырой
// вывод команды, и сообщение не длиннее одного сообщения Telegram.

import { describe, expect, it } from "vitest";
import { TELEGRAM_REPORT_LIMIT, routeTaskNotice, sanitizeReport, taskSummary } from "./notify-text";

// Поддельные значения собираются по частям: в файле нет строки, похожей на
// настоящий ключ, — ни для сканеров секретов, ни для глаза.
const FAKE_BOT_TOKEN = `${"1234567890"}:${"A".repeat(35)}`;
const FAKE_ANTHROPIC = `${"sk-ant-"}test-${"x".repeat(12)}`;
const FAKE_BLOB = "Q".repeat(48);
const FENCE = "`".repeat(3);

describe("sanitizeReport — что в чат не идёт", () => {
  it("блок с выводом команд заменяется пометкой", () => {
    const out = sanitizeReport(`было:\n${FENCE}\n$ env\nPATH=/usr/bin\n${FENCE}\nи всё`);
    expect(out).toBe("было:\n[вывод команд — в outbox]\nи всё");
  });

  it("закрытый ключ PEM — целиком", () => {
    const pem = ["-----BEGIN OPENSSH PRIVATE KEY-----", "abc", "-----END OPENSSH PRIVATE KEY-----"].join("\n");
    expect(sanitizeReport(`ключ: ${pem} конец`)).toBe("ключ: <скрыто> конец");
  });

  it("KEY=значение — имя остаётся, значение нет; в начале строки, в списке и в кавычках", () => {
    expect(sanitizeReport("NEXTAUTH_SECRET=abc")).toBe("NEXTAUTH_SECRET=<скрыто>");
    expect(sanitizeReport("- REDIS_URL=redis://h:6379")).toBe("- REDIS_URL=<скрыто>");
    expect(sanitizeReport("export OPENAI_API_KEY='a b c'")).toBe("export OPENAI_API_KEY=<скрыто>");
    expect(sanitizeReport("в .env стоит DATABASE_URL=postgres://u:p@h/db, и всё")).toBe(
      "в .env стоит DATABASE_URL=<скрыто> и всё",
    );
  });

  it("password=, token: и api_key= строчными", () => {
    expect(sanitizeReport("password=hunter2")).toBe("password=<скрыто>");
    expect(sanitizeReport("token: abcdef")).toBe("token: <скрыто>");
    expect(sanitizeReport("api_key=zzz")).toBe("api_key=<скрыто>");
  });

  it("пароль в адресе", () => {
    expect(sanitizeReport("адрес postgres://poolwatt:s3cr3t@127.0.0.1:5432/db")).toBe(
      "адрес postgres://poolwatt:<скрыто>@127.0.0.1:5432/db",
    );
  });

  it("ключ Anthropic, токен бота, Bearer и bcrypt", () => {
    expect(sanitizeReport(`ключ ${FAKE_ANTHROPIC}`)).toBe("ключ <скрыто>");
    expect(sanitizeReport(`бот ${FAKE_BOT_TOKEN} и`)).toBe("бот <скрыто> и");
    expect(sanitizeReport("Authorization: Bearer abcdefghijklmnop1234")).toBe("Authorization: Bearer <скрыто>");
    expect(sanitizeReport(`хеш $2b$10$${"a".repeat(53)}`)).toBe("хеш <скрыто>");
  });

  it("длинная строка вида ключа — в маску", () => {
    expect(sanitizeReport(`значение ${FAKE_BLOB}`)).toBe("значение <скрыто>");
  });

  it("пути к файлам, короткие sha и русский текст остаются как были", () => {
    const text = "Сделано: src/lib/task-channel/notify-text.ts, коммит 3fea069; раздел 4 — нет.";
    expect(sanitizeReport(text)).toBe(text);
  });
});

describe("taskSummary — одно сообщение на задание", () => {
  it("без отчёта и коммитов — одна строка, как прежде", () => {
    expect(taskSummary({ id: "t-1", state: "done", firstLine: "Скажи pong" })).toBe(
      "Задание Trientes t-1 («Скажи pong»): done",
    );
  });

  it("пустой отчёт «(пусто)» не показывается", () => {
    expect(taskSummary({ id: "t-1", state: "failed", reason: "код выхода 2", report: "(пусто)" })).toBe(
      "Задание Trientes t-1: failed — код выхода 2",
    );
  });

  it("коммиты и отчёт идут за шапкой", () => {
    const text = taskSummary({
      id: "t-1",
      state: "done",
      commits: ["abc1234 feat: журнал входов"],
      report: "Сделано: раздел 1.\nНе сделано: раздел 4 — нет прав.",
    });
    expect(text).toBe(
      [
        "Задание Trientes t-1: done",
        "Коммиты в клоне pwtask (1):\n• abc1234 feat: журнал входов",
        "Сделано: раздел 1.\nНе сделано: раздел 4 — нет прав.",
      ].join("\n\n"),
    );
  });

  it("больше двадцати коммитов — первые двадцать и счёт остальных", () => {
    const commits = Array.from({ length: 25 }, (_, i) => `c${String(i).padStart(6, "0")} шаг ${i}`);
    const text = taskSummary({ id: "t-1", state: "done", commits });
    expect(text).toContain("Коммиты в клоне pwtask (25):");
    expect(text).toContain("• c000019 шаг 19");
    expect(text).not.toContain("шаг 20");
    expect(text).toContain("• … и ещё 5");
  });

  it("длинный отчёт обрезается и ведёт в outbox, предел не превышен", () => {
    const text = taskSummary({ id: "t-1", state: "done", report: "слово ".repeat(3000) });
    expect(text.length).toBeLessThanOrEqual(TELEGRAM_REPORT_LIMIT);
    expect(text.endsWith("… полный отчёт — outbox/t-1.md")).toBe(true);
  });

  it("секреты в отчёте, в причине и в теме коммита маскируются", () => {
    const text = taskSummary({
      id: "t-1",
      state: "failed",
      reason: `упало на ${FAKE_ANTHROPIC}`,
      commits: ["abc1234 добавил NEXTAUTH_SECRET=zzz"],
      report: `строка DATABASE_URL=postgres://u:p@h/db\nбот ${FAKE_BOT_TOKEN}`,
    });
    expect(text).not.toContain("sk-ant-");
    expect(text).not.toContain("zzz");
    expect(text).not.toContain("postgres://");
    expect(text).not.toContain(FAKE_BOT_TOKEN);
    expect(text).toContain("DATABASE_URL=<скрыто>");
  });
});

describe("ред. 8б: сито — то, что проходило мимо", () => {
  it("YAML и двоеточие: NEXTAUTH_SECRET: abc", () => {
    expect(sanitizeReport("NEXTAUTH_SECRET: abc")).toBe("NEXTAUTH_SECRET: <скрыто>");
    expect(sanitizeReport("  DATABASE_URL: postgres://u:p@h/db")).toBe("  DATABASE_URL: <скрыто>");
  });

  it("JSON: имя в кавычках, значение в кавычках", () => {
    expect(sanitizeReport('{"apiKey": "k-123", "password": "p w"}')).toBe(
      '{"apiKey": <скрыто>, "password": <скрыто>}',
    );
    expect(sanitizeReport("{'clientSecret': 'x'}")).toBe("{'clientSecret': <скрыто>}");
  });

  it("имя в любом регистре: databaseUrl=, sentryDsn=, authToken:", () => {
    expect(sanitizeReport("databaseUrl=postgres://x")).toBe("databaseUrl=<скрыто>");
    expect(sanitizeReport("sentryDsn=https://k@o.ingest")).toBe("sentryDsn=<скрыто>");
    expect(sanitizeReport("authToken: t1")).toBe("authToken: <скрыто>");
  });

  it("незакрытый блок команд — маска до конца текста", () => {
    expect(sanitizeReport(`итог\n${FENCE}\nNEXTAUTH_SECRET abc\nещё`)).toBe("итог\n[вывод команд — в outbox]");
    expect(sanitizeReport(`а ${FENCE}x${FENCE} б ${FENCE} хвост`)).toBe(
      "а [вывод команд — в outbox] б [вывод команд — в outbox]",
    );
  });

  it("незакрытый PEM — маска до конца текста", () => {
    expect(sanitizeReport("ключ -----BEGIN RSA PRIVATE KEY-----\nabc")).toBe("ключ <скрыто>");
  });

  it("двенадцать строчных слов подряд — похоже на сид-фразу, в маску", () => {
    const twelve = "abandon ability able about above absent absorb abstract absurd abuse access accident";
    expect(sanitizeReport(`фраза: ${twelve}.`)).toBe("фраза: <скрыто>.");
    expect(sanitizeReport(twelve.split(" ").join("\n"))).toBe("<скрыто>");
  });

  it("одиннадцать слов — ещё не фраза", () => {
    const eleven = "abandon ability able about above absent absorb abstract absurd abuse access";
    expect(sanitizeReport(eleven)).toBe(eleven);
  });

  it("обычные слова с теми же окончаниями без «=» и «:» не трогаются", () => {
    const text = "tokenVersion растёт; keyboard и bypass — просто слова; монтаж url-адреса";
    expect(sanitizeReport(text)).toBe(text);
  });
});

describe("ред. 8б: кому что уходит", () => {
  const allowed = new Set([111, 222]);
  const notice = { head: "шапка", full: "шапка\n\nотчёт и коммиты" };

  it("личный чат допущенного — развёрнутый итог; группа и чужой — только шапка", () => {
    expect(routeTaskNotice([111, -100222, 333, "222", -111], allowed, notice)).toEqual([
      { chatId: 111, text: "шапка\n\nотчёт и коммиты" },
      { chatId: -100222, text: "шапка" },
      { chatId: 333, text: "шапка" },
      { chatId: "222", text: "шапка\n\nотчёт и коммиты" },
      { chatId: -111, text: "шапка" },
    ]);
  });

  it("без развёрнутого — шапка всем", () => {
    expect(routeTaskNotice([111, -100222], allowed, { head: "шапка" })).toEqual([
      { chatId: 111, text: "шапка" },
      { chatId: -100222, text: "шапка" },
    ]);
  });
});

describe("ред. 9: сито — сид-фраза с номерами и запятыми, Authorization любой длины", () => {
  const words = "abandon ability able about above absent absorb abstract absurd abuse access accident".split(" ");

  it("с номерами «1. …» и «1) …» — в маску", () => {
    expect(sanitizeReport(`фраза: ${words.map((w, i) => `${i + 1}. ${w}`).join(" ")}`)).toBe("фраза: <скрыто>");
    expect(sanitizeReport(words.map((w, i) => `${i + 1}) ${w}`).join("\n"))).toBe("<скрыто>");
  });

  it("через запятую и через «;» — в маску", () => {
    expect(sanitizeReport(words.join(", "))).toBe("<скрыто>");
    expect(sanitizeReport(words.join("; "))).toBe("<скрыто>");
  });

  it("одиннадцать слов с номерами или запятыми — ещё не фраза", () => {
    const eleven = words.slice(0, 11);
    expect(sanitizeReport(eleven.join(", "))).toBe(eleven.join(", "));
    const numbered = eleven.map((w, i) => `${i + 1}. ${w}`).join(" ");
    expect(sanitizeReport(numbered)).toBe(numbered);
  });

  it("Authorization: Basic любой длины, любой регистр, Proxy-Authorization", () => {
    expect(sanitizeReport("Authorization: Basic dTpw")).toBe("Authorization: Basic <скрыто>");
    expect(sanitizeReport("authorization=Basic abc")).toBe("authorization=Basic <скрыто>");
    expect(sanitizeReport("Proxy-Authorization: Bearer x")).toBe("Proxy-Authorization: Bearer <скрыто>");
  });
});
