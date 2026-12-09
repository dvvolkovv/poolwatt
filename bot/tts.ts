import OpenAI from "openai";

// `gpt-4o-mini-tts` принимает 2000 токенов за раз, то есть примерно семь
// тысяч знаков по-русски. Полный отчёт владельцу бывает длиннее, и обрезать
// его нельзя: отчёт, у которого отвалился конец, до владельца не дошёл.
// Поэтому длинный текст читается кусками и склеивается в один файл.
export const TTS_CHUNK_CHARS = 3500;

/**
 * Куски по границам абзацев, а если абзац сам длинный — по границам
 * предложений. Внутри предложения не режем никогда: на стыке слышен щелчок.
 */
export function splitForTts(text: string, limit = TTS_CHUNK_CHARS): string[] {
  const out: string[] = [];
  let current = "";

  const flush = () => {
    if (current.trim()) out.push(current.trim());
    current = "";
  };
  const push = (piece: string, separator: string) => {
    if (current && current.length + separator.length + piece.length > limit) flush();
    current = current ? current + separator + piece : piece;
  };

  for (const paragraph of text.split(/\n{2,}/)) {
    const block = paragraph.trim();
    if (!block) continue;
    if (block.length <= limit) {
      push(block, "\n\n");
      continue;
    }
    for (const sentence of block.split(/(?<=[.!?…])\s+/)) {
      if (sentence.length <= limit) {
        push(sentence, " ");
        continue;
      }
      // Предложение длиннее куска — такого в отчёте не бывает, но пусть
      // лучше прочтётся по частям, чем запрос упадёт. По словам, а не по
      // знакам: на стыке знаков слышно обрубленное слово.
      for (const word of sentence.split(/\s+/)) {
        if (word.length <= limit) {
          push(word, " ");
          continue;
        }
        flush();
        for (let i = 0; i < word.length; i += limit) out.push(word.slice(i, i + limit));
      }
    }
  }
  flush();
  return out.length > 0 ? out : [text];
}

export interface TtsResult {
  /**
   * OGG/Opus куски в порядке чтения — по одному голосовому сообщению на
   * кусок. Весь текст целиком: ничего не обрезано.
   */
  parts: Buffer[];
  /** Текст, который озвучен, — он же исходный, слово в слово. */
  spokenText: string;
}

/**
 * Synthesize speech with OpenAI TTS. Returns OGG/Opus buffers ready for
 * `bot.api.sendVoice(chat, new InputFile(buffer))` — one per chunk.
 *
 * Текст не обрезается никогда. До 2026-12-09 здесь стоял предел в 600
 * знаков, и отчёт владельцу звучал первыми тридцатью секундами: что
 * осталось сделать и какой задан вопрос, он не слышал вовсе. Длинный текст
 * читается кусками по границам абзацев и уходит несколькими сообщениями.
 *
 * The model `gpt-4o-mini-tts` is the lowest-latency option as of 2026-Q2;
 * `alloy` voice is neutral and works for both RU and EN content.
 */
export async function synthesizeVoice(
  text: string,
  openai: OpenAI,
): Promise<TtsResult> {
  const parts: Buffer[] = [];
  for (const chunk of splitForTts(text)) {
    const res = await openai.audio.speech.create({
      model: "gpt-4o-mini-tts",
      voice: "alloy",
      input: chunk,
      response_format: "opus",
    });
    parts.push(Buffer.from(await res.arrayBuffer()));
  }
  return { parts, spokenText: text };
}

/**
 * Translate Russian status text to spoken Slovak, prepared for
 * `gpt-4o-mini-tts`. Adapts email addresses and dotted identifiers so the
 * TTS model reads them naturally — see CLAUDE.md "Bot response mode" for
 * the quirk this works around.
 */
export async function translateToSlovak(
  textRu: string,
  openai: OpenAI,
): Promise<string> {
  const trimmed = textRu.trim();
  if (!trimmed) return "";

  // По кускам, как и чтение: длинную просьбу модель вольна пересказать
  // короче, и словацкий отчёт выходил бы пересказом русского.
  const chunks = splitForTts(trimmed);
  const out: string[] = [];
  for (const chunk of chunks) out.push(await translateChunk(chunk, openai));
  return out.filter(Boolean).join("\n\n");
}

async function translateChunk(textRu: string, openai: OpenAI): Promise<string> {
  const res = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    temperature: 0.2,
    messages: [
      {
        role: "system",
        content:
          "You translate short status messages from Russian to Slovak for a text-to-speech engine. " +
          "Return ONLY the Slovak translation — no quotes, no preface, no explanation. " +
          'Inside email addresses and dotted identifiers, spell "@" as "zavináč" and "." as "bodka" ' +
          '(so "Auth.js" → "Auth bodka js", "foo@bar.com" → "foo zavináč bar bodka com"). ' +
          "Keep numbers as digits. Keep the tone natural and concise.",
      },
      { role: "user", content: textRu },
    ],
  });
  return (res.choices[0]?.message?.content ?? "").trim();
}
