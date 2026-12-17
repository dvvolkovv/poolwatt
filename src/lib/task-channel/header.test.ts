// Шапка подписанного задания — раздел 2 дополнения (ред. 6) от 2026-12-16.
//
// Шапка — это и есть договор: из неё берутся срок, тайм-аут, права и выкладка,
// и больше ниоткуда. Поэтому разбор строгий до придирчивости: всё, что не
// названо в разделе 2 дословно, — отказ, а не «ну, наверное, имелось в виду».

import { describe, expect, it } from "vitest";
import { parseTaskHeader } from "./header";

const NOW = new Date("2026-12-16T10:00:00.000Z");

function text(over: Record<string, string> = {}, drop: string[] = []): string {
  const base: Record<string, string> = {
    "poolwatt-task": "1",
    id: "pong-1",
    issued: "2026-12-16T09:55:00Z",
    expires: "2026-12-16T21:55:00Z",
    nonce: "0123456789abcdef0123456789abcdef",
    from: "trientes",
    "timeout-min": "30",
    session: "new",
    "owner-yes": "—",
    deploy: "—",
  };
  for (const key of drop) delete base[key];
  const head = Object.entries({ ...base, ...over })
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  return `${head}\n\nСкажи «pong» и закончи.\n`;
}

function parse(src: string, id = "pong-1", now = NOW) {
  return parseTaskHeader(Buffer.from(src, "utf8"), { fileId: id, now });
}

describe("хорошая шапка", () => {
  it("разбирается целиком, и текст задания отделён от неё", () => {
    const result = parse(text());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.header).toMatchObject({
      id: "pong-1",
      from: "trientes",
      timeoutMin: 30,
      session: { kind: "new" },
      ownerYes: null,
      deploy: null,
    });
    expect(result.header.nonce).toBe("0123456789abcdef0123456789abcdef");
    expect(result.body.trim()).toBe("Скажи «pong» и закончи.");
  });

  it("продолжение прошлого задания читается как resume", () => {
    const result = parse(text({ session: "resume:pong-1" }));
    expect(result.ok && result.header.session).toEqual({ kind: "resume", taskId: "pong-1" });
  });

  it("owner-yes словами сохраняется дословно — права читает другой модуль", () => {
    const result = parse(text({ "owner-yes": "выкладка и зависимости" }));
    expect(result.ok && result.header.ownerYes).toBe("выкладка и зависимости");
  });

  it("deploy с именами процессов разбирается в список", () => {
    const result = parse(text({ deploy: "push+restart poolwatt-web poolwatt-worker" }));
    expect(result.ok && result.header.deploy).toEqual(["poolwatt-web", "poolwatt-worker"]);
  });

  it("пробелы вокруг значения не значат ничего", () => {
    const result = parse(text({ from: "   trientes   " }));
    expect(result.ok && result.header.from).toBe("trientes");
  });
});

describe("отказы раздела 2", () => {
  it("нет метки poolwatt-task", () => {
    expect(parse(text({}, ["poolwatt-task"])).ok).toBe(false);
    expect(parse(text({ "poolwatt-task": "2" }))).toMatchObject({
      ok: false,
      reason: "не тот вид задания: poolwatt-task=2",
    });
  });

  it("повтор ключа в шапке", () => {
    const src = `poolwatt-task: 1\nid: pong-1\nid: pong-2\n\nтекст\n`;
    expect(parse(src)).toMatchObject({ ok: false, reason: "ключ повторён в шапке: id" });
  });

  it("id не того вида", () => {
    for (const bad of ["pong 1", "pong/1", "../etc", "pong_1", "a".repeat(65), ""]) {
      expect(parse(text({ id: bad }), bad).ok).toBe(false);
    }
  });

  it("id не равен имени файла", () => {
    expect(parse(text({ id: "pong-1" }), "pong-2")).toMatchObject({
      ok: false,
      reason: "id не равен имени файла: pong-1 ≠ pong-2",
    });
  });

  it("expires уже прошёл", () => {
    expect(
      parse(text({ issued: "2026-12-15T09:00:00Z", expires: "2026-12-15T21:00:00Z" })).ok,
    ).toBe(false);
  });

  it("issued из будущего больше чем на пять минут", () => {
    expect(parse(text({ issued: "2026-12-16T10:06:00Z" })).ok).toBe(false);
    // А пять минут вперёд — ещё не будущее: часы расходятся.
    expect(parse(text({ issued: "2026-12-16T10:04:00Z" })).ok).toBe(true);
  });

  it("срок больше суток", () => {
    expect(
      parse(text({ issued: "2026-12-16T09:00:00Z", expires: "2026-12-17T09:00:01Z" })),
    ).toMatchObject({ ok: false, reason: "срок больше суток от issued" });
  });

  it("expires раньше issued", () => {
    expect(parse(text({ expires: "2026-12-16T09:00:00Z" })).ok).toBe(false);
  });

  it("nonce не 32 знака шестнадцатеричных", () => {
    for (const bad of ["abc", "0123456789abcdef0123456789abcdeg", "0".repeat(31)]) {
      expect(parse(text({ nonce: bad })).ok).toBe(false);
    }
  });

  it("timeout-min больше 240 или не число", () => {
    expect(parse(text({ "timeout-min": "241" })).ok).toBe(false);
    expect(parse(text({ "timeout-min": "0" })).ok).toBe(false);
    expect(parse(text({ "timeout-min": "тридцать" })).ok).toBe(false);
    expect(parse(text({ "timeout-min": "240" })).ok).toBe(true);
  });

  it("session не new и не resume:<id>", () => {
    expect(parse(text({ session: "старая" })).ok).toBe(false);
    expect(parse(text({ session: "resume:" })).ok).toBe(false);
    expect(parse(text({ session: "resume:не тот вид" })).ok).toBe(false);
  });

  it("deploy не того вида", () => {
    expect(parse(text({ deploy: "push" })).ok).toBe(false);
    expect(parse(text({ deploy: "push+restart" })).ok).toBe(false);
    expect(parse(text({ deploy: "restart poolwatt-web" })).ok).toBe(false);
  });

  it("нет обязательного ключа", () => {
    for (const key of ["id", "issued", "expires", "nonce", "from", "timeout-min", "session"]) {
      expect(parse(text({}, [key])).ok).toBe(false);
    }
  });

  it("файл больше 64 КБ", () => {
    const big = text() + "x".repeat(65 * 1024);
    expect(parse(big)).toMatchObject({ ok: false, reason: "файл больше 64 КБ" });
  });

  it("шапки нет вовсе — файл начинается с пустой строки", () => {
    expect(parse("\nтекст задания\n").ok).toBe(false);
  });

  it("строка без двоеточия в шапке", () => {
    expect(parse("poolwatt-task: 1\nпросто строка\n\nтекст\n").ok).toBe(false);
  });
});

describe("ред. 9: id задания — без ведущего «-», до 64 знаков", () => {
  it("id с ведущим «-» отклоняется: его прочли бы как ключ mv, test и md5sum", () => {
    for (const id of ["-rf", "--help", "-"]) {
      const result = parse(text({ id }), id);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain("id не того вида");
    }
  });

  it("64 знака — проходит, 65 — нет", () => {
    const ok = "a".repeat(64);
    expect(parse(text({ id: ok }), ok).ok).toBe(true);
    const long = "a".repeat(65);
    const result = parse(text({ id: long }), long);
    expect(result.ok).toBe(false);
  });

  it("дефис внутри — можно", () => {
    expect(parse(text({ id: "a-b-1" }), "a-b-1").ok).toBe(true);
  });

  it("session resume — по тому же правилу", () => {
    for (const bad of ["-x", "--help", "a".repeat(65)]) {
      const result = parse(text({ session: `resume:${bad}` }));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain("session resume не того вида");
    }
    expect(parse(text({ session: `resume:${"b".repeat(64)}` })).ok).toBe(true);
  });
});
