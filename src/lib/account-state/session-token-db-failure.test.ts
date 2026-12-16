// Пункт 0 дополнения (ред. 5) — что делать, когда базу спросить не удалось.
//
// Сверка сеанса ходит в базу на каждом запросе. Если запрос упал, ответа «пускать
// или нет» у сайта нет, и вариантов ровно два: пустить по одному лишь токену или
// отказать. Выбран отказ, и выбран явно, через `catch`: иначе исключение
// пролетело бы в Auth.js, и повод, по которому человека выбросило, не отличить от
// истёкшего токена. Роль тут важнее удобства — при недоступной базе токен
// администратора ничем не подтверждён.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./account-state", async (importOriginal) => {
  const real = await importOriginal<typeof import("./account-state")>();
  return { ...real, readAccountState: vi.fn() };
});

const { readAccountState } = await import("./account-state");
const { issueSessionToken, refreshSessionToken } = await import("./session-token");

const token = {
  sub: "u1",
  userId: "u1",
  username: "someone",
  role: "ADMIN" as const,
  hasEmail: false,
  tokenVersion: 3,
};

beforeEach(() => {
  vi.mocked(readAccountState).mockReset();
});

describe("база недоступна", () => {
  it("сверка на запросе отказывает, а не пропускает", async () => {
    vi.mocked(readAccountState).mockRejectedValue(new Error("connection refused"));
    expect(await refreshSessionToken(token)).toBeNull();
  });

  it("выписка на входе тоже отказывает", async () => {
    vi.mocked(readAccountState).mockRejectedValue(new Error("connection refused"));
    expect(await issueSessionToken(token)).toBeNull();
  });

  it("исключение наружу не выходит — Auth.js видит «сеанса нет»", async () => {
    vi.mocked(readAccountState).mockRejectedValue(new Error("connection refused"));
    await expect(refreshSessionToken(token)).resolves.toBeNull();
    await expect(issueSessionToken(token)).resolves.toBeNull();
  });
});
