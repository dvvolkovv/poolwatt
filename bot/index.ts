import { setDefaultResultOrder } from "node:dns";
// Node 22+ defaults to "verbatim" DNS, which on hosts with broken IPv6 to
// api.telegram.org makes outbound requests hang for ~10s. Force IPv4 first.
setDefaultResultOrder("ipv4first");

import { basename, join, relative } from "node:path";
import { Bot, InputFile, type Context } from "grammy";
import OpenAI from "openai";
import { loadConfig } from "./config";
import { dispatch } from "./commands";
import { isAllowed } from "./auth";
import { knownChats, rememberChat } from "./chats";
import { routeTaskNotice } from "../src/lib/task-channel/notify-text";
import { SessionStore } from "./session";
import { ClaudeRunner } from "./claudeRunner";
import { StatusUpdater, truncate } from "./telegramView";
import { renderToolStatus } from "./statusRender";
import { downloadTelegramVoice, transcribeBuffer } from "./voice";
import { synthesizeVoice, translateToSlovak } from "./tts";
import { formatDocumentAck, saveTelegramDocument } from "./documents";
import { ClaudeLock } from "./lock";
import { BotTaskChannel } from "./task-channel";
import { checkRestartRecord } from "./restart-check";


const config = loadConfig();
const bot = new Bot(config.telegramBotToken);
const session = new SessionStore();
const runner = new ClaudeRunner({
  cwd: config.claudeCwd,
  timeoutMs: config.claudeTimeoutMs,
});
const openai = config.openaiApiKey ? new OpenAI({ apiKey: config.openaiApiKey }) : null;

// Раздел 3 дополнения (ред. 6): замок один на весь бот, а не на человека. Две
// сессии claude в одном дереве git — это две руки в одном коммите.
const lock = new ClaudeLock();

// Канал заданий Trientes живёт внутри этого процесса. Уведомления уходят в те
// же чаты, что и отчёты, и их недоступность работу канала не останавливает.
const taskChannel = new BotTaskChannel({
  root: config.claudeCwd,
  lock,
  // Ред. 8б: шапка — во все знакомые чаты, развёрнутый итог — только в личные
  // чаты людей из allowedUserIds; группам — шапка (routeTaskNotice).
  notify: async (text, full) => {
    for (const { chatId, text: body } of routeTaskNotice(knownChats(), config.allowedUserIds, {
      head: text,
      full,
    })) {
      await bot.api.sendMessage(chatId, body).catch((err: unknown) => {
        console.error(
          `[channel] чат ${chatId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
  },
});

// Любое сообщение от своего — повод запомнить чат. Файлы отчёта уходят туда,
// где с ботом говорят: номер человека для этого не годится, разговор может
// идти в группе, и Телеграм на номер отвечает «chat not found».
bot.use(async (ctx, next) => {
  const userId = ctx.from?.id ?? 0;
  if (ctx.chat && isAllowed(userId, config.allowedUserIds)) {
    rememberChat(ctx.chat.id, ctx.chat.type);
  }
  await next();
});

bot.on("message:text", async (ctx) => {
  const text = ctx.message.text;
  const userId = ctx.from?.id ?? 0;
  const authorized = isAllowed(userId, config.allowedUserIds);
  const reply = (body: string, opts?: { parseMode?: "MarkdownV2" }) =>
    ctx.reply(body, opts?.parseMode ? { parse_mode: opts.parseMode } : undefined);
  const sendPhoto = (png: Buffer, caption?: string) =>
    ctx.replyWithPhoto(new InputFile(png, "image.png"), caption ? { caption } : undefined);

  if (text.startsWith("/")) {
    const handled = await dispatch(text, reply, {
      webBaseUrl: config.webBaseUrl,
      locale: "en",
      userId,
      isAuthorized: authorized,
      session,
      runner,
      openai,
      sendPhoto,
      channel: taskChannel,
    });
    if (!handled) {
      await reply(
        "Неизвестная команда\\. Отправь /help — покажу что умею\\.",
        { parseMode: "MarkdownV2" },
      );
    }
    return;
  }

  // Free-form text — route to Claude for whitelisted users only.
  if (!authorized) {
    await reply(
      "Я отвечаю на команды\\. Отправь /help — список\\.",
      { parseMode: "MarkdownV2" },
    );
    return;
  }

  await processPrompt(ctx, userId, text, { speakReply: true });
});

bot.on("message:voice", async (ctx) => {
  const userId = ctx.from?.id ?? 0;
  if (!isAllowed(userId, config.allowedUserIds)) {
    await ctx.reply("Голос принимаю только от whitelisted пользователей.");
    return;
  }
  if (!openai) {
    await ctx.reply("OPENAI_API_KEY не задан — голос не распознаю.");
    return;
  }
  let prompt: string;
  try {
    const { buffer, filename } = await downloadTelegramVoice(
      ctx.message.voice.file_id,
      config.telegramBotToken,
    );
    prompt = await transcribeBuffer(buffer, filename, openai);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await ctx.reply(`Не разобрал голос: ${msg.slice(0, 200)}`);
    return;
  }
  if (!prompt) {
    await ctx.reply("Голос пустой или Whisper не разобрал — повтори текстом.");
    return;
  }
  await ctx.reply(`🎤 услышал: ${prompt}`);
  await processPrompt(ctx, userId, prompt, { speakReply: true });
});

// Documents (ТЗ, specs, attachments) are saved to ./inbox/ and NOT fed to
// Claude immediately: Telegram delivers a multi-file upload as several
// separate messages, so auto-running a prompt per file would trip
// `runner.isActive` and drop every file after the first. The user sends the
// files, then says what to do with them in a normal text message.
bot.on("message:document", async (ctx) => {
  const userId = ctx.from?.id ?? 0;
  if (!isAllowed(userId, config.allowedUserIds)) {
    await ctx.reply("Файлы принимаю только от whitelisted пользователей.");
    return;
  }

  const doc = ctx.message.document;
  try {
    const saved = await saveTelegramDocument({
      fileId: doc.file_id,
      fileName: doc.file_name,
      botToken: config.telegramBotToken,
      inboxDir: join(config.claudeCwd, "inbox"),
    });
    const savedName = basename(saved.path);
    await ctx.reply(
      formatDocumentAck({
        sentName: doc.file_name ?? savedName,
        savedName,
        relPath: relative(config.claudeCwd, saved.path),
        bytes: saved.bytes,
      }),
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await ctx.reply(`Не смог сохранить файл: ${msg.slice(0, 300)}`);
  }
});

interface PromptOptions {
  /** When true, also reply with a TTS voice message (truncated). */
  speakReply: boolean;
}

async function processPrompt(
  ctx: Context,
  userId: number,
  prompt: string,
  opts: PromptOptions,
): Promise<void> {
  // Общий замок: пока идёт задание канала, владельцу говорят, чем занято и как
  // прервать, — «занято» без имени задания не подсказывает ничего.
  if (!lock.acquire({ kind: "owner", userId })) {
    await ctx.reply(lock.busyMessage() ?? "Текущая задача ещё идёт — /cancel или подожди.");
    return;
  }
  try {
    await runPrompt(ctx, userId, prompt, opts);
  } finally {
    lock.release({ kind: "owner", userId });
  }
}

async function runPrompt(
  ctx: Context,
  userId: number,
  prompt: string,
  opts: PromptOptions,
): Promise<void> {

  const placeholder = await ctx.reply("🤔 думаю над задачей…");
  const status = new StatusUpdater(bot, ctx.chat!.id, placeholder.message_id);
  const verbose = session.getVerbose(userId);
  const existing = session.get(userId);
  let writtenSessionId: string | null = existing?.claudeSessionId ?? null;

  try {
    const result = await runner.run({
      userId,
      prompt,
      sessionId: existing?.claudeSessionId ?? null,
      onEvent: (ev) => {
        if (ev.kind === "init" && !writtenSessionId) {
          writtenSessionId = ev.sessionId;
          session.set(userId, ev.sessionId);
        }
        if (ev.kind === "tool_use") {
          const line = renderToolStatus(ev.toolName, ev.input);
          if (verbose) {
            void ctx.reply(line);
          } else {
            status.update(line);
          }
        }
      },
    });

    await status.flush();

    if (writtenSessionId) {
      session.touch(userId);
    }

    const partial = (result.finalText || "").trim();
    let body: string;
    let textForVoice: string;

    if (result.exitCode === 0) {
      body = truncate(partial || "(пусто)", 3500) + "\n\n✅ готово";
      textForVoice = partial || "Готово.";
    } else if (result.canceled) {
      body =
        "⏹ Остановил по твоей команде." +
        (partial ? "\n\nЧто успел сделать:\n" + truncate(partial, 3000) : "");
      textForVoice = "Остановил по твоей команде.";
    } else if (result.timedOut) {
      const mins = Math.round(config.claudeTimeoutMs / 60000);
      body =
        `⏳ Задача шла дольше ${mins} мин — остановил по таймауту.` +
        (partial ? "\n\nЧто успел к этому моменту:\n" + truncate(partial, 3000) : "") +
        "\n\nНапиши «продолжи» — доделаю с того же места.";
      textForVoice = `Задача шла дольше ${mins} минут, остановил по таймауту. Напиши продолжи чтобы доделать.`;
    } else {
      body =
        `⚠️ Сессия завершилась нештатно (код ${result.exitCode}). Хвост лога:\n` +
        "```\n" +
        truncate(result.stderrTail || "(пусто)", 1500) +
        "\n```";
      textForVoice = `Сессия завершилась нештатно, код ${result.exitCode}.`;
    }

    try {
      await ctx.reply(body, { parse_mode: "Markdown" });
    } catch {
      // Markdown parser fails on stray underscores etc. — fall back to plain text.
      await ctx.reply(body);
    }

    // Voice reply — Russian first, then Slovak per CLAUDE.md "Bot response
    // mode" (bilingual audio rule). Slovak failure is logged but never
    // breaks the Russian reply. If Russian synthesis itself fails, skip
    // Slovak too — almost always the same OpenAI outage.
    if (opts.speakReply && openai) {
      try {
        // Весь текст, сколько бы его ни было: длинный отчёт уходит
        // несколькими голосовыми подряд с подписью «2 из 3», чтобы было
        // слышно, где конец. Обрезать отчёт нельзя — отчёт без остатка
        // работ и без вопроса до владельца не дошёл.
        const { parts, spokenText } = await synthesizeVoice(textForVoice, openai);
        await sendVoiceParts(ctx, parts, "");

        try {
          const sk = await translateToSlovak(spokenText, openai);
          if (sk) {
            const { parts: partsSk } = await synthesizeVoice(sk, openai);
            await sendVoiceParts(ctx, partsSk, "🇸🇰");
          }
        } catch (err) {
          console.error(
            "[bot] Slovak TTS failed:",
            err instanceof Error ? err.message : err,
          );
        }
      } catch (err) {
        console.error("[bot] TTS failed:", err instanceof Error ? err.message : err);
      }
    }
  } catch (err) {
    await ctx.reply(
      "Бот упал: " +
        (err instanceof Error ? err.message : String(err)).slice(0, 200),
    );
  }
}

async function sendVoiceParts(
  ctx: Context,
  parts: Buffer[],
  flag: string,
): Promise<void> {
  for (const [index, ogg] of parts.entries()) {
    const name = flag ? "reply-sk" : "reply";
    const file = new InputFile(ogg, `${name}-${index + 1}.ogg`);
    const counter = parts.length > 1 ? `${index + 1} из ${parts.length}` : "";
    const caption = [flag, counter].filter(Boolean).join(" ");
    await ctx.replyWithVoice(file, caption ? { caption } : undefined);
  }
}

bot.catch((err) => {
  console.error("[bot] error:", err.error);
});

void bot.start({
  onStart: (me) => {
    taskChannel.start();
    // Ревью 7b, Б12: рестарт без строки журнала — шапкой владельцу во все чаты.
    void checkRestartRecord(config.claudeCwd, async (text) => {
      for (const { chatId, text: body } of routeTaskNotice(knownChats(), config.allowedUserIds, { head: text })) {
        await bot.api.sendMessage(chatId, body).catch(() => {});
      }
    });
    console.log(
      `[bot] @${me.username} is up. cwd=${config.claudeCwd}, whitelist=${[...config.allowedUserIds].join(",") || "(empty)"}, openai=${openai ? "ON" : "OFF"}`,
    );
  },
});
