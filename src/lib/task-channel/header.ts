// Шапка подписанного задания — раздел 2 дополнения (ред. 6) от 2026-12-16.
//
// Шапка и есть договор: срок, тайм-аут, права и выкладка берутся отсюда и
// больше ниоткуда. Поэтому разбор строгий — всё, что не названо в разделе 2
// дословно, отказ. Вольность здесь стоила бы дорого: «наверное, имелось в виду
// `push+restart`» — это выкладка без права на выкладку.
//
// Разбор идёт по тем же байтам, по которым проверена подпись. Файл читается
// один раз (`intake.ts`), и ни шапка, ни тело второй раз с диска не берутся:
// иначе между проверкой и разбором файл можно подменить.

/** Что делать с сеансом claude. */
export type TaskSession = { kind: "new" } | { kind: "resume"; taskId: string };

export type TaskHeader = {
  id: string;
  issued: Date;
  expires: Date;
  nonce: string;
  from: string;
  timeoutMin: number;
  session: TaskSession;
  /** Дословно то, что названо в шапке. `null` — это «—», то есть ничего. */
  ownerYes: string | null;
  /** Имена процессов pm2 для перезапуска. `null` — это «—». */
  deploy: string[] | null;
};

export type HeaderResult =
  | { ok: true; header: TaskHeader; body: string }
  | { ok: false; reason: string };

/** 64 КБ — потолок раздела 2. Задание это текст, а не вложение. */
export const MAX_TASK_BYTES = 64 * 1024;

/** Часы отправителя и наши расходятся; пять минут вперёд — ещё не будущее. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Идентификатор задания — одно правило на весь канал (ред. 9). Буква или цифра
 * первой, дальше буквы, цифры и дефис, не длиннее 64. Ведущий «-» запрещён:
 * id уходит в `mv`, `test` и `md5sum`, и `-rf` они прочли бы как ключ.
 * archive.ts берёт это же правило отсюда.
 */
export const TASK_ID_RE = /^[0-9A-Za-z][0-9A-Za-z-]{0,63}$/;
const NONCE_RE = /^[0-9a-f]{32}$/;
/** Строгий ISO UTC: без него «2026-12-16» прошло бы как полночь. */
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const REQUIRED = ["id", "issued", "expires", "nonce", "from", "timeout-min", "session"] as const;

function refuse(reason: string): HeaderResult {
  return { ok: false, reason };
}

function parseIsoUtc(raw: string): Date | null {
  if (!ISO_UTC_RE.test(raw)) return null;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? null : at;
}

export function parseTaskHeader(
  bytes: Buffer,
  opts: { fileId: string; now: Date },
): HeaderResult {
  if (bytes.byteLength > MAX_TASK_BYTES) return refuse("файл больше 64 КБ");

  const text = bytes.toString("utf8");
  const lines = text.split("\n");

  // Шапка — до первой пустой строки. Пустая первая строка значит, что шапки
  // нет вовсе, и это отказ, а не «шапка из нуля ключей».
  const fields = new Map<string, string>();
  let index = 0;
  for (; index < lines.length; index++) {
    const line = lines[index];
    if (line.trim() === "") break;
    const colon = line.indexOf(":");
    if (colon <= 0) return refuse(`строка шапки без ключа: ${line.slice(0, 40)}`);
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (fields.has(key)) return refuse(`ключ повторён в шапке: ${key}`);
    fields.set(key, value);
  }
  if (fields.size === 0) return refuse("шапки нет");

  const version = fields.get("poolwatt-task");
  if (version !== "1") return refuse(`не тот вид задания: poolwatt-task=${version ?? "нет"}`);

  for (const key of REQUIRED) {
    if (!fields.has(key)) return refuse(`в шапке нет ключа: ${key}`);
  }

  const id = fields.get("id")!;
  if (!TASK_ID_RE.test(id)) return refuse(`id не того вида: ${id.slice(0, 70)}`);
  if (id !== opts.fileId) return refuse(`id не равен имени файла: ${id} ≠ ${opts.fileId}`);

  const issued = parseIsoUtc(fields.get("issued")!);
  if (!issued) return refuse("issued не ISO UTC");
  const expires = parseIsoUtc(fields.get("expires")!);
  if (!expires) return refuse("expires не ISO UTC");

  if (issued.getTime() - opts.now.getTime() > CLOCK_SKEW_MS) return refuse("issued из будущего");
  if (expires.getTime() <= issued.getTime()) return refuse("expires не позже issued");
  if (expires.getTime() - issued.getTime() > DAY_MS) return refuse("срок больше суток от issued");
  if (expires.getTime() <= opts.now.getTime()) return refuse("срок задания истёк");

  const nonce = fields.get("nonce")!;
  if (!NONCE_RE.test(nonce)) return refuse("nonce не 32 знака шестнадцатеричных");

  const from = fields.get("from")!;
  if (!from) return refuse("в шапке нет ключа: from");

  const timeoutRaw = fields.get("timeout-min")!;
  const timeoutMin = /^\d+$/.test(timeoutRaw) ? Number(timeoutRaw) : NaN;
  if (!Number.isInteger(timeoutMin) || timeoutMin < 1 || timeoutMin > 240) {
    return refuse(`timeout-min не от 1 до 240: ${timeoutRaw.slice(0, 20)}`);
  }

  const sessionRaw = fields.get("session")!;
  let session: TaskSession;
  if (sessionRaw === "new") {
    session = { kind: "new" };
  } else if (sessionRaw.startsWith("resume:")) {
    const taskId = sessionRaw.slice("resume:".length).trim();
    if (!TASK_ID_RE.test(taskId)) return refuse(`session resume не того вида: ${sessionRaw.slice(0, 70)}`);
    session = { kind: "resume", taskId };
  } else {
    return refuse(`session не new и не resume:<id>: ${sessionRaw.slice(0, 40)}`);
  }

  // `owner-yes` и `deploy` необязательны только в том смысле, что «—» значит
  // «ничего». Отсутствие ключа читается так же: прав нет.
  const ownerYesRaw = fields.get("owner-yes") ?? "—";
  const ownerYes = ownerYesRaw === "—" || ownerYesRaw === "" ? null : ownerYesRaw;

  const deployRaw = fields.get("deploy") ?? "—";
  let deploy: string[] | null = null;
  if (deployRaw !== "—" && deployRaw !== "") {
    const match = /^push\+restart\s+(.+)$/.exec(deployRaw);
    if (!match) return refuse(`deploy не того вида: ${deployRaw.slice(0, 40)}`);
    deploy = match[1].split(/\s+/).filter(Boolean);
    if (!deploy.length) return refuse("deploy без имён процессов");
  }

  return {
    ok: true,
    header: { id, issued, expires, nonce, from, timeoutMin, session, ownerYes, deploy },
    body: lines.slice(index + 1).join("\n"),
  };
}
