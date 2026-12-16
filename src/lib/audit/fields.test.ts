// Белый список полей журналов — ред. 7 §2, §3.
//
// Список проверяется сам: поле с паролем, секретом, токеном, ключом или хешем
// не должно попасть в него ни у одной сущности, даже по ошибке при добавлении
// новой. Снимок проверяется на том, ради чего он есть: хеш пароля из строки
// `User` в журнал не попадает, а вложенный объект не становится обходом списка.

import { describe, expect, it } from "vitest";
import { AUDIT_FIELDS, FORBIDDEN_FIELD, auditSnapshot } from "./fields";

describe("белый список полей журнала", () => {
  it("ни одно разрешённое поле не похоже на секрет", () => {
    const offenders = Object.entries(AUDIT_FIELDS).flatMap(([entity, fields]) =>
      (fields as readonly string[])
        .filter((field) => FORBIDDEN_FIELD.test(field))
        .map((field) => `${entity}.${field}`),
    );
    expect(offenders).toEqual([]);
  });

  it("сама проверка запрещённых имён не слепа", () => {
    for (const name of ["passwordHash", "webhookSecret", "accessToken", "apiKey", "ibanEnc", "iv"]) {
      expect(FORBIDDEN_FIELD.test(name)).toBe(true);
    }
  });

  it("хеш пароля из строки User в снимок не попадает", () => {
    const snap = auditSnapshot("User", {
      id: "u1",
      username: "alice",
      passwordHash: "$2b$10$abcdef",
      role: "ADMIN",
    });
    expect(snap).toEqual({ id: "u1", username: "alice", role: "ADMIN" });
    expect(snap).not.toHaveProperty("passwordHash");
  });

  it("неизвестная сущность — ничего", () => {
    expect(auditSnapshot("NoSuchEntity", { id: "x", name: "y" })).toBeNull();
  });

  it("пустая строка — ничего", () => {
    expect(auditSnapshot("User", null)).toBeNull();
    expect(auditSnapshot("User", undefined)).toBeNull();
  });

  it("вложенный объект становится null, а не обходом списка", () => {
    const snap = auditSnapshot("User", {
      id: "u1",
      email: { passwordHash: "$2b$10$abcdef" },
    });
    expect(snap).toEqual({ id: "u1", email: null });
  });

  it("дата становится строкой ISO", () => {
    const at = new Date("2026-12-16T10:00:00.000Z");
    const snap = auditSnapshot("User", { id: "u1", blockedAt: at });
    expect(snap).toEqual({ id: "u1", blockedAt: "2026-12-16T10:00:00.000Z" });
  });
});
