// Перенос собранного `.next` — раздел 6 дополнения (ред. 6) от 2026-12-16.
//
// `.next` собирает pwtask, а живёт он у dv. Перенос идёт через tar по трубе, и
// именно он — самое опасное место всего канала: архив, собранный чужими руками,
// умеет и ссылаться наружу, и выходить из каталога, и подменять файл у dv
// жёсткой ссылкой.
//
// Поэтому между распаковкой и подменой стоит осмотр. Нашлось что угодно из
// трёх — needs-manual, staging удалить, у dv не менять ничего.
//
// Распаковка уже идёт с `--no-same-owner --no-same-permissions`: иначе архив
// сам назначал бы владельца и права файлам, которые окажутся у dv.

import { readdirSync, lstatSync } from "node:fs";
import { join, relative } from "node:path";

export type StagingFinding = { path: string; why: string };

/** Команда распаковки — ровно та, что в разделе 6, и проверяется тестом. */
export function untarCommand(stagingDir: string): string[] {
  return ["/usr/bin/tar", "-C", stagingDir, "-xf", "-", "--no-same-owner", "--no-same-permissions"];
}

export function tarFromCommand(nextDir: string): string[] {
  return ["/usr/bin/tar", "-C", nextDir, "-cf", "-", "."];
}

/**
 * Осмотр имён в самом архиве — до распаковки.
 *
 * Путь с «..» и путь от корня видно только здесь. После распаковки их не
 * найти: `readdir` имён «.» и «..» не отдаёт вовсе, а файл, уехавший за
 * пределы каталога, в этом каталоге и не лежит — он лежит там, куда уехал.
 * Поэтому список архива (`tar -tf`) читается первым, и «..» ловится до того,
 * как хоть один байт попал на диск.
 */
export function inspectTarListing(names: string[]): StagingFinding[] {
  const findings: StagingFinding[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const parts = name.split("/");
    if (parts.includes("..")) {
      findings.push({ path: name, why: "путь с «..» — выход за пределы каталога" });
      continue;
    }
    if (name.startsWith("/")) {
      findings.push({ path: name, why: "путь от корня — распаковка мимо каталога" });
    }
  }
  return findings;
}

/** Команда списка имён архива. Читается до распаковки. */
export function tarListCommand(nextDir: string): string[] {
  return ["/usr/bin/tar", "-C", nextDir, "-tf", "-"];
}

/**
 * Осмотр распакованного каталога.
 *
 * Два повода отказать:
 *  - символическая ссылка — ею архив целится в `~dv/.ssh` и во что угодно ещё;
 *  - жёсткая ссылка (`nlink > 1`) — ею подменяют файл, который уже есть у dv.
 *
 * Третий повод раздела 6, путь с «..», проверяется до распаковки — см.
 * `inspectTarListing`.
 *
 * Обход идёт через `lstat`, а не `stat`: `stat` ходит по ссылке и рассказывает
 * про цель, то есть про то самое, что мы ищем, — только не находя его.
 */
export function inspectStaging(stagingDir: string): StagingFinding[] {
  const findings: StagingFinding[] = [];

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const shown = relative(stagingDir, full) || entry.name;

      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        findings.push({ path: shown, why: "символическая ссылка" });
        continue;
      }
      if (stat.isDirectory()) {
        walk(full);
        continue;
      }
      if (stat.isFile() && stat.nlink > 1) {
        findings.push({ path: shown, why: `жёсткая ссылка (${stat.nlink} имени у одного файла)` });
      }
    }
  };

  walk(stagingDir);
  return findings;
}

/**
 * Подмена каталога без `--delete` по живому.
 *
 * `mv --exchange` меняет два каталога местами одной операцией ядра: сайт не
 * видит ни мгновения, когда `.next` наполовину старый. Где `--exchange` нет —
 * два переименования подряд, и это заметно хуже, но всё равно не «удалить и
 * распаковать поверх».
 */
export function exchangeCommands(
  liveNext: string,
  newNext: string,
  oldNext: string,
  hasExchange: boolean,
): string[][] {
  if (hasExchange) {
    return [
      ["mv", "--exchange", newNext, liveNext],
      // После обмена прежняя сборка лежит там, где был `.next.new`.
      ["rm", "-rf", oldNext],
      ["mv", newNext, oldNext],
    ];
  }
  return [
    ["rm", "-rf", oldNext],
    ["mv", liveNext, oldNext],
    ["mv", newNext, liveNext],
  ];
}
