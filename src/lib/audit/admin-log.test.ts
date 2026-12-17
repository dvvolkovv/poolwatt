// Запись журнала администраторов без исключения — ревью 7b (dex-53, 16.12), Б3.
//
// Сервис уже сделал действие и откатить его нечем; тогда упавшая запись не
// должна отменять письмо о решении, а в лог идёт только имя и код. Клиент базы
// подменён.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: { adminAuditLog: { create: vi.fn() } } }));

import { prisma } from "@/lib/prisma";
import { recordAdminAction, recordAdminActionOrLog } from "./admin-log";

const create = (prisma as unknown as { adminAuditLog: { create: ReturnType<typeof vi.fn> } }).adminAuditLog.create;

const entry = {
  actor: { userId: "u-admin", ip: "203.0.113.5" },
  action: "listing.decided",
  targetType: "ListingApplication",
  targetId: "app-1",
};

beforeEach(() => create.mockReset());

describe("recordAdminActionOrLog", () => {
  it("легла строка — true", async () => {
    create.mockResolvedValue({});
    await expect(recordAdminActionOrLog(entry)).resolves.toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("упала запись — false, не бросает, в логе имя и код без текста ошибки", async () => {
    create.mockRejectedValueOnce(Object.assign(new Error("Invalid `prisma.adminAuditLog.create()` args: secret"), { code: "P2002" }));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(recordAdminActionOrLog(entry)).resolves.toBe(false);
    expect(create).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain("P2002");
    expect(logged).toContain("listing.decided");
    expect(logged).not.toContain("secret");
    errors.mockRestore();
  });
});

describe("recordAdminAction", () => {
  it("строгая запись бросает — для транзакции действия", async () => {
    create.mockRejectedValueOnce(new Error("сбой"));
    await expect(recordAdminAction(entry)).rejects.toThrow("сбой");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("пишет в переданный клиент транзакции, а не в общий", async () => {
    const tx = { adminAuditLog: { create: vi.fn().mockResolvedValue({}) } };
    await recordAdminAction(entry, tx as never);
    expect(tx.adminAuditLog.create).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });
});
