// Подпись задания — раздел 2 дополнения (ред. 6) от 2026-12-16.
//
// Проверка только внешней программой, `ssh-keygen -Y verify`. Своей проверки
// подписи здесь нет и не будет: подпись — единственное, что отличает задание
// команды Trientes от файла, который кто угодно положил в `inbox/tasks/`, и
// разбирать её своими руками значило бы написать криптографию в вечер пятницы.
//
// Тесты идут на настоящих ключах во временном каталоге: подпись, которую
// проверяет настоящий `ssh-keygen`, нельзя подделать выдуманной фикстурой.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyTaskSignature } from "./signature";

const NAMESPACE = "poolwatt-task";

let dir: string;
let allowedSigners: string;
let taskBytes: Buffer;
let goodSig: string;
let otherSig: string;
let wrongNamespaceSig: string;

/** Ключ, его подпись задания и строка для allowed_signers. */
function makeKey(name: string): { path: string; pub: string } {
  const path = join(dir, name);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", name, "-f", path]);
  return { path, pub: readFileSync(`${path}.pub`, "utf8").trim() };
}

/**
 * Имя у подписываемой копии своё на каждый вызов. `ssh-keygen -Y sign` пишет в
 * `<файл>.sig` и существующий файл не трогает — на общем имени второй вызов
 * молча оставлял бы первую подпись, и тест «чужой ключ отклоняется» проверял бы
 * свой же ключ. Поймано этим самым тестом.
 */
function sign(keyPath: string, bytes: Buffer, namespace: string, out: string): string {
  const copy = `${out}.src`;
  writeFileSync(copy, bytes);
  execFileSync("ssh-keygen", ["-Y", "sign", "-f", keyPath, "-n", namespace, copy], {
    stdio: "ignore",
  });
  const sig = readFileSync(`${copy}.sig`);
  writeFileSync(out, sig);
  return out;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pwt-sig-"));
  const trientes = makeKey("trientes");
  const stranger = makeKey("stranger");

  allowedSigners = join(dir, "allowed_signers");
  writeFileSync(
    allowedSigners,
    `trientes namespaces="${NAMESPACE}" ${trientes.pub.split(" ").slice(0, 2).join(" ")} ${NAMESPACE}\n`,
  );

  taskBytes = Buffer.from("poolwatt-task: 1\nid: pong-1\n\nСкажи «pong».\n", "utf8");
  goodSig = sign(trientes.path, taskBytes, NAMESPACE, join(dir, "good.sig"));
  otherSig = sign(stranger.path, taskBytes, NAMESPACE, join(dir, "other.sig"));
  wrongNamespaceSig = sign(trientes.path, taskBytes, "something-else", join(dir, "ns.sig"));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function verify(bytes: Buffer, signaturePath: string) {
  return verifyTaskSignature({
    bytes,
    signaturePath,
    allowedSigners,
    principal: "trientes",
    namespace: NAMESPACE,
  });
}

describe("проверка подписи", () => {
  it("верная подпись принимается", () => {
    expect(verify(taskBytes, goodSig)).toEqual({ ok: true });
  });

  it("чужой ключ отклоняется", () => {
    const result = verify(taskBytes, otherSig);
    expect(result.ok).toBe(false);
  });

  it("не то пространство имён отклоняется", () => {
    expect(verify(taskBytes, wrongNamespaceSig).ok).toBe(false);
  });

  it("правка после подписи отклоняется — хоть один знак", () => {
    const edited = Buffer.from(taskBytes.toString("utf8").replace("pong-1", "pong-2"), "utf8");
    expect(verify(edited, goodSig).ok).toBe(false);
  });

  it("подписи нет вовсе — отказ, а не исключение", () => {
    const result = verify(taskBytes, join(dir, "нет-такого.sig"));
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/подпис/i);
  });

  it("проверяются именно переданные байты, а не файл на диске", () => {
    // Файл задания подменён после проверки — но проверке дали байты, и она
    // про диск ничего не знает. Это и есть защита от подмены между шагами.
    const onDisk = join(dir, "task.md");
    writeFileSync(onDisk, taskBytes);
    expect(verify(taskBytes, goodSig).ok).toBe(true);
    writeFileSync(onDisk, "совсем другое");
    expect(verify(taskBytes, goodSig).ok).toBe(true);
  });
});
