// Сторож нагрузочной оснастки шлюза — задачи 1.2.3 и 1.2.4 этапа 1.
//
// Оснастка опасна ровно двумя способами, и оба проверяются здесь, а не
// внимательностью:
//
//   * **подставной узел, доставшийся приложению.** Узел отвечает согласием на
//     любую команду старта зарядки. Включённый переменной окружения или
//     импортированный приложением, он стал бы хабом, которым может назваться
//     кто угодно, — тот же урок, что с `x-forwarded-for` и с `next start` на
//     `*:3000`;
//   * **проба, ушедшая в боевую базу.** Миллион станций в боевом каталоге
//     надёжно не убрать, а нагрузка на кластер боевой базы бьёт по сайту.
//
// Третья проверка — про документы: проба, названная в плане тестирования, но не
// существующая в скрипте, выглядит сделанной и не меряет ничего.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

const STUB = readFileSync(join(ROOT, "src/lib/emsp/testing/hub-stub.ts"), "utf8");
const SERVER = readFileSync(join(ROOT, "scripts/hub-stub.ts"), "utf8");
const PROBES = readFileSync(join(ROOT, "scripts/load-roaming.ts"), "utf8");
const ENDPOINTS = readFileSync(join(ROOT, "src/lib/emsp/oicp/endpoints.ts"), "utf8");

const PLAN = join(ROOT, "docs/integration/roaming-test-plan.md");
const plan = existsSync(PLAN) ? readFileSync(PLAN, "utf8") : "";

/** Шесть проб плана: ключ скрипта → строка таблицы плана. */
const SIX_PROBES: Readonly<Record<string, string>> = {
  catalogue: "Наполнение каталога",
  status: "Поток состояний",
  authorize: "Авторизация карты",
  starts: "Одновременные старты",
  cdr: "Приём итоговых записей",
  availability: "Доступность",
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(ROOT, dir))) {
    const full = join(ROOT, dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(join(dir, entry)));
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry)) out.push(join(dir, entry));
  }
  return out;
}

describe("подставной узел не достаётся приложению", () => {
  it("не включается переменной окружения: только передачей объекта", () => {
    // `process.env` узел не читает вовсе; окружение приходит параметром, и
    // служит оно одному — построить боевой адрес через `endpointFor`.
    const code = STUB.split("\n")
      .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
      .join("\n");
    expect(code).not.toMatch(/process\.env\.[A-Z_]+/);
    expect(code).not.toMatch(/HUB_STUB|STUB_ENABLED|USE_STUB/);
  });

  it("глобальный fetch не подменяется: узел не отвечает за весь интернет прогона", () => {
    expect(STUB).not.toMatch(/globalThis\.fetch\s*=|global\.fetch\s*=|stubGlobal/);
  });

  it("приложение, воркер и бот оснастку не импортируют", () => {
    const offenders = [
      ...sourceFiles("src/app"),
      ...sourceFiles("src/components"),
      ...sourceFiles("src/lib").filter((file) => !file.startsWith("src/lib/emsp/testing")),
      ...sourceFiles("worker"),
      ...sourceFiles("bot"),
    ]
      // Этот сторож оснастку называет по делу — он её и сторожит.
      .filter((file) => file !== "src/lib/ops/roaming-load-harness.test.ts")
      .filter((file) => /emsp\/testing|testing\/hub-/.test(readFileSync(join(ROOT, file), "utf8")))
      .map((file) => relative(".", file));

    expect(offenders).toEqual([]);
  });

  it("адресный сторож хаба не ослаблен: петли среди узлов Hubject нет", () => {
    const hosts = /const HOSTS[^=]*=\s*\[([^\]]*)\]/.exec(ENDPOINTS)?.[1] ?? "";
    expect(hosts).toContain("service.hubject.com");
    expect(hosts).toContain("service-qa.hubject.com");
    expect(hosts).not.toMatch(/127\.0\.0\.1|localhost|::1/);
    // TLS тоже на месте: без него клиентский сертификат не предъявляется вовсе.
    expect(ENDPOINTS).toMatch(/protocol !== "https:"/);
  });
});

describe("узел по HTTP слушает только петлю", () => {
  it("адрес зашит строкой, и ключа «слушать всё» нет", () => {
    expect(SERVER).toMatch(/const HOST = "127\.0\.0\.1"/);
    expect(SERVER).toMatch(/server\.listen\(port, HOST/);
    expect(SERVER).not.toMatch(/0\.0\.0\.0|--host/);
  });
});

describe("пробы не уходят в боевую базу", () => {
  it("отказ по имени базы есть и обхода у него нет", () => {
    expect(PROBES).toMatch(/function assertThrowawayDatabase/);
    expect(PROBES).toMatch(/if \(writes\) assertThrowawayDatabase\(\)/);
    // У пробы матчинга ключ обхода есть; здесь его быть не должно.
    expect(PROBES).not.toMatch(/--force|options\.force|o\.force/);
  });

  it("пишет ли проба — отвечает сама проба, а не стадия", () => {
    // У «одновременных стартов» стадии разбора нет вовсе: правило «пишет только
    // на --stage=apply» пустило бы её в боевую базу при стадии по умолчанию.
    expect(PROBES).toMatch(/writes: \(o: Options\) => boolean/);
    expect(PROBES).toMatch(/starts: \{[^}]*writes: always/);
    expect(PROBES).toMatch(/availability: \{[^}]*writes: never/);
  });

  it("HTTP-проба бьёт только по петле", () => {
    expect(PROBES).toMatch(/function assertLoopback/);
    expect(PROBES).toMatch(/assertLoopback\(o\.baseUrl\)/);
  });

  it("строки пробы заводятся под своим хабом, а не под боевым", () => {
    expect(PROBES).toMatch(/return `load-probe-\$\{probe\}`/);
    expect(PROBES).not.toMatch(/PRIMARY_HUB_ID/);
  });

  it("уборка идёт по тому же хабу, которым проба писала", () => {
    const cleanUp = /async function cleanUp[\s\S]*?\n}/.exec(PROBES)?.[0] ?? "";
    expect(cleanUp).toMatch(/hubIdOf\(probe\)/);
    for (const table of [
      "roamingCdr",
      "roamingSession",
      "roamingEvse",
      "roamingLocation",
      "roamingParty",
      "hubMessage",
    ]) {
      expect(cleanUp, table).toContain(`${table}.deleteMany`);
    }
  });
});

describe("шесть проб плана существуют", () => {
  it("каждая проба таблицы плана есть в скрипте, и лишних нет", () => {
    const registry = /const PROBES: Record<string, Probe> = \{([\s\S]*?)\n\};/.exec(PROBES)?.[1] ?? "";
    const keys = [...registry.matchAll(/^\s{2}([a-z]+):/gm)].map((m) => m[1]).sort();
    expect(keys).toEqual(Object.keys(SIX_PROBES).sort());
  });

  it("план называет все шесть и для каждой — состояние прогона", () => {
    for (const title of Object.values(SIX_PROBES)) {
      expect(plan, title).toContain(title);
    }
    expect(plan).toContain("scripts/load-roaming.ts");
    expect(plan).toContain("src/lib/emsp/testing/hub-stub.ts");
  });

  it("у каждого порога ТЗ в скрипте — названная величина, а не число по месту", () => {
    for (const threshold of [
      "CATALOGUE_WINDOW_MS",
      "STATUS_RATE",
      "PIN_AGE_BUDGET_MS",
      "AUTHORIZE_P95_BUDGET_MS",
      "AVAILABILITY_FLOOR",
    ]) {
      expect(PROBES, threshold).toContain(`const ${threshold}`);
    }
  });

  it("окно суточной выгрузки названо нашим числом, а не выдано за требование ТЗ", () => {
    // ТЗ говорит «укладывается в окно суточной выгрузки», самого окна не
    // называя. Выдать свой час за требование — это соврать в документе.
    const comment = PROBES.slice(0, PROBES.indexOf("const CATALOGUE_WINDOW_MS"));
    expect(comment).toMatch(/наше число, а не число ТЗ/);
  });

  it("пустой журнал не считается выдержанным порогом доступности", () => {
    const probe = /async function probeAvailability[\s\S]*?\n}/.exec(PROBES)?.[0] ?? "";
    expect(probe).toMatch(/rows\.length === 0/);
    expect(probe).toMatch(/return \{ ok: false/);
  });
});
