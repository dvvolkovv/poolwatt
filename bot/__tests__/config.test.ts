// Умолчания бота — то, что остаётся, когда `.env.local` пропал.
//
// Повод не теоретический: файл не в git, и синхронизация с ноутбука его уже
// стирала (см. CLAUDE.md). Значит, умолчания — это не «на всякий случай», а
// рабочее состояние бота в такой день.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CLAUDE_TIMEOUT_MS, loadConfig } from "../config";

const saved = { ...process.env };

beforeEach(() => {
  process.env.TELEGRAM_BOT_TOKEN = "test-token";
});

afterEach(() => {
  process.env = { ...saved };
});

describe("тайм-аут одного прогона claude", () => {
  it("умолчание — два часа, как назвал владелец 16.12", () => {
    expect(DEFAULT_CLAUDE_TIMEOUT_MS).toBe(7_200_000);
  });

  it("без переменной берётся умолчание, а не полчаса", () => {
    delete process.env.CLAUDE_TIMEOUT_MS;
    expect(loadConfig().claudeTimeoutMs).toBe(DEFAULT_CLAUDE_TIMEOUT_MS);
  });

  it("переменная окружения сильнее умолчания", () => {
    process.env.CLAUDE_TIMEOUT_MS = "600000";
    expect(loadConfig().claudeTimeoutMs).toBe(600_000);
  });
});
