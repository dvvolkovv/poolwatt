// Ревью 7b, Б10: текст ошибки базы наружу не уходит.

import { describe, expect, it } from "vitest";
import { errorForLog, isDatabaseError, publicErrorMessage } from "./public-error";

class FakePrismaError extends Error {
  code = "P2002";
  constructor(message: string) {
    super(message);
    this.name = "PrismaClientKnownRequestError";
  }
}

describe("publicErrorMessage", () => {
  it("ошибка базы — общий текст, а не её сообщение", () => {
    const err = new FakePrismaError("Unique constraint failed on the fields: (`name`) args: secret-value");
    expect(isDatabaseError(err)).toBe(true);
    expect(publicErrorMessage(err, "Could not save.")).toBe("Could not save.");
  });

  it("доменная ошибка — её сообщение, как раньше", () => {
    expect(publicErrorMessage(new Error("A plan needs a name"), "Could not save.")).toBe("A plan needs a name");
  });

  it("не ошибка вовсе — общий текст", () => {
    expect(publicErrorMessage("строка", "Could not save.")).toBe("Could not save.");
  });

  it("в лог — имя и код без текста", () => {
    expect(errorForLog(new FakePrismaError("args: secret-value"))).toEqual({
      name: "PrismaClientKnownRequestError",
      code: "P2002",
    });
  });
});
