// Длинный отчёт читается кусками — иначе TTS отказывает на двух тысячах
// токенов, а отчёт с отвалившимся концом до владельца не дошёл.
//
// Главное, что проверяется: ни один кусок не превышает предел, склейка кусков
// даёт исходный текст без потерь, и резать внутри предложения мы не умеем.

import { describe, it, expect } from "vitest";
import { TTS_CHUNK_CHARS, splitForTts } from "../tts";

describe("splitForTts", () => {
  it("короткий текст остаётся одним куском", () => {
    expect(splitForTts("Привет, это короткий отчёт.")).toEqual([
      "Привет, это короткий отчёт.",
    ]);
  });

  it("режет по абзацам и не превышает предел", () => {
    const paragraph = (n: number) => `Абзац номер ${n}. ` + "слово ".repeat(60);
    const text = [1, 2, 3, 4, 5, 6, 7, 8].map(paragraph).join("\n\n");

    const parts = splitForTts(text, 500);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(500);
  });

  it("ни одно слово не теряется и не повторяется", () => {
    const text = [
      "Первая часть отчёта про то, что сделано.",
      "Вторая часть про то, что осталось сделать.",
      "Третья часть — вопрос владельцу, и его нельзя потерять.",
    ].join("\n\n");

    const words = (s: string) => s.split(/\s+/).filter(Boolean);
    expect(words(splitForTts(text, 45).join(" "))).toEqual(words(text));
  });

  it("длинный абзац режется по предложениям, а не посреди слова", () => {
    const text = "Раз два три. Четыре пять шесть. Семь восемь девять.";
    const parts = splitForTts(text, 20);
    expect(parts).toEqual(["Раз два три.", "Четыре пять шесть.", "Семь восемь девять."]);
  });

  it("предложение длиннее предела всё равно читается, а не падает", () => {
    const giant = "а".repeat(40);
    const parts = splitForTts(giant, 15);
    expect(parts.join("")).toBe(giant);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(15);
  });

  it("предел по умолчанию укладывается в две тысячи токенов модели", () => {
    // Примерно четыре знака на токен по-русски — 3500 знаков это ~900 токенов,
    // то есть с запасом даже для текста, который токенизируется плохо.
    expect(TTS_CHUNK_CHARS).toBeLessThanOrEqual(4000);
  });
});
