// Проверка подписи задания — раздел 2 дополнения (ред. 6) от 2026-12-16.
//
// Только внешней программой. `ssh-keygen -Y verify` умеет ровно то, что нужно,
// и умеет это давно; своя проверка подписи была бы новым, никем не читанным
// куском криптографии ради экономии одного процесса.
//
// Байты задания подаются на stdin — те самые, по которым потом разбирается
// шапка. Передать вместо них путь было бы дырой: между проверкой и разбором
// файл можно подменить, и подпись осталась бы «проверенной» для другого текста.

import { execFileSync } from "node:child_process";

export type SignatureResult = { ok: true } | { ok: false; reason: string };

export type VerifyArgs = {
  /** Байты задания — ровно те, что пойдут в разбор шапки. */
  bytes: Buffer;
  signaturePath: string;
  allowedSigners: string;
  principal: string;
  namespace: string;
};

export function verifyTaskSignature(args: VerifyArgs): SignatureResult {
  try {
    execFileSync(
      "ssh-keygen",
      [
        "-Y",
        "verify",
        "-f",
        args.allowedSigners,
        "-I",
        args.principal,
        "-n",
        args.namespace,
        "-s",
        args.signaturePath,
      ],
      { input: args.bytes, stdio: ["pipe", "pipe", "pipe"] },
    );
    return { ok: true };
  } catch (error) {
    // Чем именно не сошлось — в отчёт: «подпись не сходится» и «не тот
    // принципал» это разные новости для того, кто прислал задание.
    const stderr =
      error && typeof error === "object" && "stderr" in error
        ? String((error as { stderr?: Buffer }).stderr ?? "")
        : "";
    const detail = (stderr || (error instanceof Error ? error.message : String(error)))
      .trim()
      .split("\n")
      .slice(0, 2)
      .join("; ");
    return { ok: false, reason: `подпись не проверена: ${detail.slice(0, 200)}` };
  }
}
