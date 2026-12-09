// Отчёт владельцу должен быть слышен целиком. До этого теста голос бота
// обрезался на шестистах знаках: владелец слышал первые тридцать секунд
// отчёта и ни слова о том, что осталось сделать и какой вопрос задан.
//
// Проверяется ровно это: что в модель уходит весь текст, что кусков столько
// же, сколько голосовых сообщений, и что перевод на словацкий тоже делается
// по кускам, а не одной просьбой, которую модель вольна сократить.

import { describe, it, expect } from "vitest";
import type OpenAI from "openai";
import { synthesizeVoice, translateToSlovak, TTS_CHUNK_CHARS } from "../tts";

const report = [
  "Что сделано из ТЗ. " + "подробность ".repeat(400),
  "Что осталось сделать. " + "подробность ".repeat(400),
  "Вопрос владельцу — можно ли брать следующий блок и для чего он нужен.",
].join("\n\n");

const words = (s: string) => s.split(/\s+/).filter(Boolean);

function speechStub() {
  const spoken: string[] = [];
  const openai = {
    audio: {
      speech: {
        create: async ({ input }: { input: string }) => {
          spoken.push(input);
          return { arrayBuffer: async () => new TextEncoder().encode(input).buffer };
        },
      },
    },
  } as unknown as OpenAI;
  return { openai, spoken };
}

function chatStub() {
  const asked: string[] = [];
  const openai = {
    chat: {
      completions: {
        create: async ({ messages }: { messages: { content: string }[] }) => {
          asked.push(messages[messages.length - 1].content);
          return { choices: [{ message: { content: "SK " + asked.length } }] };
        },
      },
    },
  } as unknown as OpenAI;
  return { openai, asked };
}

describe("synthesizeVoice", () => {
  it("озвучивает весь отчёт, а не первые знаки", async () => {
    const { openai, spoken } = speechStub();

    const res = await synthesizeVoice(report, openai);

    expect(res.spokenText).toBe(report);
    expect(words(spoken.join(" "))).toEqual(words(report));
    expect(res.spokenText).not.toContain("…");
  });

  it("на каждый кусок — своё голосовое сообщение", async () => {
    const { openai, spoken } = speechStub();

    const res = await synthesizeVoice(report, openai);

    expect(spoken.length).toBeGreaterThan(1);
    expect(res.parts).toHaveLength(spoken.length);
    for (const part of spoken) expect(part.length).toBeLessThanOrEqual(TTS_CHUNK_CHARS);
  });

  it("короткий ответ остаётся одним сообщением", async () => {
    const { openai } = speechStub();

    const res = await synthesizeVoice("Готово.", openai);

    expect(res.parts).toHaveLength(1);
    expect(res.spokenText).toBe("Готово.");
  });
});

describe("translateToSlovak", () => {
  it("переводит длинный отчёт по кускам, а не одной просьбой", async () => {
    const { openai, asked } = chatStub();

    const sk = await translateToSlovak(report, openai);

    expect(asked.length).toBeGreaterThan(1);
    for (const chunk of asked) expect(chunk.length).toBeLessThanOrEqual(TTS_CHUNK_CHARS);
    expect(words(asked.join(" "))).toEqual(words(report));
    expect(sk).toBe(asked.map((_, i) => `SK ${i + 1}`).join("\n\n"));
  });

  it("короткий текст переводится одной просьбой", async () => {
    const { openai, asked } = chatStub();

    expect(await translateToSlovak("Готово.", openai)).toBe("SK 1");
    expect(asked).toEqual(["Готово."]);
  });
});
