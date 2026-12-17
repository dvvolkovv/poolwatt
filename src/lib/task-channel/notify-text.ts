// Развёрнутый итог задания для Telegram — правка канала ред. 8 от 16.12,
// по слову владельца: «он может развёрнуто отвечать в телегу по выполненному
// заданию».
//
// Итог один на задание: статус, что сделано (текст сессии), коммиты и что не
// сделано. Но наружу — в чат — уходит только то, что не секрет: текст сессии
// пишет агент, и в нём может оказаться что угодно, от строки окружения до
// куска вывода команды. Поэтому перед отправкой текст чистится, а длинный —
// обрезается со ссылкой на полный отчёт в outbox.

/** Предел одного сообщения: у Telegram 4096, запас — на шапку и хвост. */
export const TELEGRAM_REPORT_LIMIT = 3500;

const MASK = "<скрыто>";

/** Слово BIP-39-вида, необязательный номер перед ним и разделители между ними. */
const SEED_WORD = "(?:\\d{1,2}[.):]?\\s*)?[a-z]{3,8}";
const SEED_PHRASE = new RegExp(`(?<![A-Za-z0-9])${SEED_WORD}(?:[\\s,;]+${SEED_WORD}){11,}(?![A-Za-z])`, "g");

/**
 * Убрать из текста сессии то, что в чат не идёт: секреты по виду и сырые выводы
 * команд. Это не доказательство отсутствия секрета — это сито по известным
 * формам; полный текст остаётся в outbox, куда смотрит команда Trientes.
 */
export function sanitizeReport(text: string): string {
  return (
    String(text)
      // Сырые выводы команд — блоки ``` … ```: в чат не идут вовсе.
      .replace(/```[\s\S]*?```/g, "[вывод команд — в outbox]")
      // Незакрытый блок (нечётное число ```): всё от него до конца текста.
      .replace(/```[\s\S]*$/, "[вывод команд — в outbox]")
      // Закрытые ключи целиком; незакрытый — до конца текста.
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, MASK)
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*$/, MASK)
      // Имя-секрет в любом регистре и виде — NEXTAUTH_SECRET: …, "apiKey": "…",
      // databaseUrl=…, password: … — имя кончается на secret, token, key,
      // password, passwd, pass, dsn или url, может стоять в кавычках, дальше
      // «=» или «:». Имя остаётся, значение — нет (ред. 8б, dex-53).
      .replace(
        /(["']?)\b([A-Za-z0-9_.-]*?(?:secret|token|key|password|passwd|pass|dsn|url))\1(\s*[=:]\s*)("[^"\n]*"|'[^'\n]*'|\S+)/gi,
        (_m, q: string, name: string, sep: string) => `${q}${name}${q}${sep}${MASK}`,
      )
      // Переменные окружения где угодно в строке: KEY=значение, в том числе в
      // кавычках, в пункте списка и после `export`. Имя оставляем — по нему
      // видно, о чём речь; значение — нет.
      .replace(/\b([A-Z][A-Z0-9_]{2,})\s*=\s*("[^"\n]*"|'[^'\n]*'|\S+)/g, `$1=${MASK}`)
      // Пароль в адресе: scheme://user:pass@host.
      .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+):[^\s@/]+@/gi, `$1:${MASK}@`)
      // Ключи Anthropic и токены Telegram.
      .replace(/sk-ant-[A-Za-z0-9_-]+/g, MASK)
      .replace(/\b\d{8,10}:[A-Za-z0-9_-]{30,}/g, MASK)
      // Bearer-токены и хеши bcrypt.
      // Заголовок Authorization с любой схемой и значением любой длины (ред. 9).
      .replace(/\b(Authorization\s*[:=]\s*(?:Basic|Bearer|Digest|Token|Negotiate))\s+\S+/gi, `$1 ${MASK}`)
      .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/gi, `$1 ${MASK}`)
      .replace(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{20,}/g, MASK)
      // Похоже на сид-фразу (BIP-39): двенадцать и больше строчных латинских
      // слов по 3–8 букв подряд — через пробелы, переводы строк, запятые или
      // «;», с номерами «1.», «2)» или без (ред. 9). Заденет и английскую фразу
      // такого вида — пусть: полный текст есть в outbox.
      .replace(SEED_PHRASE, MASK)
      // Длинные строки вида ключа: base64 и hex от 40 знаков. «/» в класс не
      // входит нарочно: иначе в маску ушли бы пути к файлам, ради которых
      // отчёт и читают.
      .replace(/[A-Za-z0-9+_=-]{40,}/g, MASK)
  );
}

export type TaskSummaryArgs = {
  id: string;
  state: string;
  reason?: string;
  firstLine?: string;
  /** `<короткий sha> <тема>` — коммиты сессии в клоне pwtask. */
  commits?: string[];
  /** Итоговый текст сессии, как он лёг в outbox. */
  report?: string;
  limit?: number;
};

/** Одно сообщение на задание: шапка, коммиты, текст сессии — очищенный и в пределе. */
export function taskSummary(args: TaskSummaryArgs): string {
  const limit = args.limit ?? TELEGRAM_REPORT_LIMIT;
  const head = `Задание Trientes ${args.id}${args.firstLine ? ` («${args.firstLine.slice(0, 120)}»)` : ""}: ${args.state}${args.reason ? ` — ${sanitizeReport(args.reason)}` : ""}`;
  const parts = [head];

  const commits = (args.commits ?? []).filter((c) => c.trim());
  if (commits.length) {
    const shown = commits.slice(0, 20).map((c) => `• ${sanitizeReport(c).slice(0, 160)}`);
    if (commits.length > 20) shown.push(`• … и ещё ${commits.length - 20}`);
    parts.push(`Коммиты в клоне pwtask (${commits.length}):\n${shown.join("\n")}`);
  }

  const report = sanitizeReport(args.report ?? "").trim();
  if (report && report !== "(пусто)") {
    const room = limit - parts.join("\n\n").length - 60;
    const tail = `\n… полный отчёт — outbox/${args.id}.md`;
    parts.push(report.length > room ? `${report.slice(0, Math.max(0, room))}${tail}` : report);
  }

  return parts.join("\n\n").slice(0, limit);
}

/** Уведомление канала: шапка годится в любой чат, развёрнутый итог — нет. */
export type TaskNotice = { head: string; full?: string };

/**
 * Кому что уходит (ред. 8б, dex-53).
 *
 * Развёрнутый итог — отчёт сессии и коммиты — только в личные чаты допущенных
 * людей: у личного чата в Telegram номер совпадает с номером человека, и он
 * положительный. Группам, где бот тоже бывает, — только шапка: статус и
 * причина. Отправить итог и в группы — это слово владельца, не наше.
 */
export function routeTaskNotice(
  chatIds: Iterable<number | string>,
  allowedUserIds: ReadonlySet<number>,
  notice: TaskNotice,
): { chatId: number | string; text: string }[] {
  const out: { chatId: number | string; text: string }[] = [];
  for (const chatId of chatIds) {
    const n = Number(chatId);
    const personal = Number.isSafeInteger(n) && n > 0 && allowedUserIds.has(n);
    out.push({ chatId, text: personal && notice.full ? notice.full : notice.head });
  }
  return out;
}
