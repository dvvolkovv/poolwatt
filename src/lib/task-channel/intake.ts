// Приём задания — раздел 2 дополнения (ред. 6) от 2026-12-16.
//
// Здесь собраны все поводы не исполнять задание. Порядок проверок выбран так,
// чтобы дешёвое и безопасное шло раньше дорогого: сначала выключатель канала и
// наличие пары файлов, потом размер, потом подпись, и только по проверенным
// байтам — шапка и журнал повторов.
//
// Главное правило раздела 2: файл задания читается ОДИН раз в память. И
// подпись, и шапка, и текст берутся из этих байтов. Прочитать второй раз
// значило бы оставить окно, в которое файл подменяют после проверки подписи.

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { MAX_TASK_BYTES, parseTaskHeader, type TaskHeader } from "./header";
import { verifyTaskSignature } from "./signature";
import type { SeenJournal } from "./seen";

export type IntakeResult =
  | { state: "accepted"; header: TaskHeader; body: string; bytes: Buffer }
  | { state: "refused"; reason: string; duplicate?: true };

export type IntakeArgs = {
  /** Каталог заданий, обычно `inbox/tasks`. */
  dir: string;
  /** Имя без расширений: `<id>` из `<id>.task.md`. */
  fileId: string;
  allowedSigners: string;
  principal: string;
  namespace: string;
  seen: SeenJournal;
  now: Date;
  /** Канал выключен — задание не исполняется вовсе. */
  enabled: boolean;
};

/** Имена пары файлов по идентификатору. Одно место, где это написано. */
export function taskPaths(dir: string, fileId: string): { task: string; sig: string } {
  const task = join(dir, `${fileId}.task.md`);
  return { task, sig: `${task}.sig` };
}

/** Полная пара на месте — только такую берёт наблюдатель. */
export function pairIsComplete(dir: string, fileId: string): boolean {
  const { task, sig } = taskPaths(dir, fileId);
  return existsSync(task) && existsSync(sig);
}

function refuse(reason: string): IntakeResult {
  return { state: "refused", reason };
}

export function acceptTask(args: IntakeArgs): IntakeResult {
  if (!args.enabled) return refuse("канал выключен");

  const { task, sig } = taskPaths(args.dir, args.fileId);
  if (!existsSync(task)) return refuse("файла задания нет");
  if (!existsSync(sig)) return refuse("подписи нет: файл .sig отсутствует");

  // Размер проверяется до чтения: 64 КБ — потолок задания, и грузить в память
  // гигабайт ради того, чтобы потом отказать, незачем.
  if (statSync(task).size > MAX_TASK_BYTES) return refuse("файл больше 64 КБ");

  // Единственное чтение. Дальше по диску не ходим.
  const bytes = readFileSync(task);
  if (bytes.byteLength > MAX_TASK_BYTES) return refuse("файл больше 64 КБ");

  const signature = verifyTaskSignature({
    bytes,
    signaturePath: sig,
    allowedSigners: args.allowedSigners,
    principal: args.principal,
    namespace: args.namespace,
  });
  if (!signature.ok) return refuse(signature.reason);

  const parsed = parseTaskHeader(bytes, { fileId: args.fileId, now: args.now });
  if (!parsed.ok) return refuse(parsed.reason);

  const already = args.seen.seenAs(parsed.header.id, parsed.header.nonce);
  // Повтор помечен отдельно: о нём владельцу не пишут — это не новое задание,
  // а тот же файл ещё раз (правка канала от 16.12, пункт 3).
  if (already === "id") {
    return { state: "refused", reason: `задание с таким id уже было: ${parsed.header.id}`, duplicate: true };
  }
  if (already === "nonce") return { state: "refused", reason: "nonce уже был", duplicate: true };

  return { state: "accepted", header: parsed.header, body: parsed.body, bytes };
}
