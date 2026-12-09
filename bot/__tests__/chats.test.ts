// Отчёт-файл надо куда-то отправить, а список `BOT_ALLOWED_USER_IDS` — это
// номера людей, а не чатов: если разговор идёт в группе, Телеграм на номер
// человека отвечает «chat not found». Поэтому бот запоминает чаты, в которых
// с ним говорили, и отчёт уходит туда.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { knownChats, rememberChat } from "../chats";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "poolwatt-chats-"));
  file = join(dir, "telegram-chats.json");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("память о чатах", () => {
  it("пустой список, пока ни одного разговора не было", () => {
    expect(knownChats(file)).toEqual([]);
  });

  it("запомненный чат возвращается", () => {
    rememberChat(42, "private", file);
    expect(knownChats(file)).toEqual([42]);
  });

  it("один чат не удваивается, сколько бы раз в нём ни писали", () => {
    rememberChat(42, "private", file);
    rememberChat(42, "private", file);
    rememberChat(-100, "group", file);
    expect(knownChats(file).sort()).toEqual([-100, 42]);
  });

  it("свежий чат первым — отчёт уходит туда, где говорят сейчас", () => {
    rememberChat(1, "private", file);
    rememberChat(2, "group", file);
    rememberChat(1, "private", file);
    expect(knownChats(file)).toEqual([1, 2]);
  });

  it("испорченный файл не валит бота", () => {
    writeFileSync(file, "{ это не json");
    expect(knownChats(file)).toEqual([]);
    rememberChat(7, "private", file);
    expect(knownChats(file)).toEqual([7]);
  });

  it("папки под файл может не быть — она создаётся", () => {
    const nested = join(dir, "var", "telegram-chats.json");
    rememberChat(5, "private", nested);
    expect(knownChats(nested)).toEqual([5]);
  });
});
