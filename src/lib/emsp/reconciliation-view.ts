// Чтение сверки для оператора — задача 1.2.5 бэклога этапа 1: «страница
// расхождений за период с выгрузкой и разбором по сеансам».
//
// Сам счёт расхождений живёт в `reconciliation.ts` и здесь не повторяется: этот
// файл только читает уже посчитанное и раскладывает его так, как смотрит
// человек. Два решения:
//
//   * **расхождение разбирается по сеансу.** Номер итоговой записи сам по себе
//     ничего не говорит: спрашивают «чья это была зарядка, на какой станции, что
//     мы списали». Поэтому строка несёт сеанс, водителя, точку, оператора и
//     списанное с холда;
//   * **строка «записи у нас нет» остаётся строкой.** У неё нет ни сеанса, ни
//     нашего итога — и это самое дорогое расхождение из трёх: оператор выставил
//     счёт за зарядку, которой мы не знаем. Пустые ячейки у такой строки
//     подписаны словами, а не оставлены пустыми.

import type {
  Prisma,
  PrismaClient,
  RoamingReconciliationItemKind,
  RoamingReconciliationKind,
  RoamingReconciliationStatus,
} from "@prisma/client";

import { csvCell } from "@/lib/accounting/export";
import { prisma } from "@/lib/prisma";

type Db = PrismaClient | Prisma.TransactionClient;

/** Сколько периодов показывает страница. */
export const PERIODS_SHOWN = 60;

export type ReconciliationPeriodView = {
  id: string;
  hubId: string;
  kind: RoamingReconciliationKind;
  periodStart: Date;
  periodEnd: Date;
  status: RoamingReconciliationStatus;
  currency: string;
  ourCount: number;
  ourTotal: number;
  theirCount: number;
  theirTotal: number;
  diffCount: number;
  diffTotal: number;
  marginTotal: number;
  note: string | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ReconciliationItemView = {
  id: string;
  cdrId: string;
  kind: RoamingReconciliationItemKind;
  ourTotal: number | null;
  theirTotal: number | null;
  /** Величина спора — по модулю. */
  diff: number;
  note: string | null;
  /** Разбор по сеансу. `null` у строки «записи у нас нет». */
  sessionId: string | null;
  sessionStatus: string | null;
  driver: string | null;
  evseId: string | null;
  operatorName: string | null;
  endedAt: Date | null;
  capturedAmount: number | null;
  extraAmount: number | null;
  shortfall: number | null;
};

function num(value: Prisma.Decimal | null | undefined): number | null {
  return value == null ? null : Number(value);
}

function required(value: Prisma.Decimal): number {
  return Number(value);
}

/** Перечень периодов, свежий первым. */
export async function readReconciliationPeriods(
  hubId: string,
  limit: number = PERIODS_SHOWN,
  db: Db = prisma,
): Promise<ReconciliationPeriodView[]> {
  const rows = await db.roamingReconciliation.findMany({
    where: { hubId },
    orderBy: [{ periodStart: "desc" }, { kind: "asc" }],
    take: limit,
  });

  return rows.map((row) => ({
    id: row.id,
    hubId: row.hubId,
    kind: row.kind,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    status: row.status,
    currency: row.currency,
    ourCount: row.ourCount,
    ourTotal: required(row.ourTotal),
    theirCount: row.theirCount,
    theirTotal: required(row.theirTotal),
    diffCount: row.diffCount,
    diffTotal: required(row.diffTotal),
    marginTotal: required(row.marginTotal),
    note: row.note,
    closedAt: row.closedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

export type ReconciliationDetail = {
  period: ReconciliationPeriodView;
  items: ReconciliationItemView[];
};

/**
 * Период и его расхождения, каждое — с разбором по сеансу.
 *
 * Сеанс ищется через итоговую запись: `RoamingCdr` знает и номер записи, и
 * строку сеанса. Записи может не быть вовсе — тогда разбора нет, и строка так
 * и говорит.
 */
export async function readReconciliationPeriod(
  id: string,
  db: Db = prisma,
): Promise<ReconciliationDetail | null> {
  const row = await db.roamingReconciliation.findUnique({
    where: { id },
    include: { items: { orderBy: [{ kind: "asc" }, { cdrId: "asc" }] } },
  });
  if (!row) return null;

  const [period] = await readReconciliationPeriods(row.hubId, PERIODS_SHOWN, db).then((all) =>
    all.filter((p) => p.id === row.id),
  );

  const cdrIds = row.items.map((item) => item.cdrId);
  const cdrs = cdrIds.length
    ? await db.roamingCdr.findMany({
        where: { hubId: row.hubId, cdrId: { in: cdrIds } },
        select: {
          cdrId: true,
          evseId: true,
          endedAt: true,
          session: {
            select: {
              sessionId: true,
              status: true,
              user: { select: { username: true } },
              party: { select: { name: true } },
              hold: {
                select: { capturedAmount: true, extraAmount: true, shortfall: true },
              },
            },
          },
        },
      })
    : [];
  const byCdrId = new Map(cdrs.map((cdr) => [cdr.cdrId, cdr]));

  const items: ReconciliationItemView[] = row.items.map((item) => {
    const cdr = byCdrId.get(item.cdrId);
    const session = cdr?.session ?? null;
    const hold = session?.hold ?? null;
    const ourTotal = num(item.ourTotal);
    const theirTotal = num(item.theirTotal);

    return {
      id: item.id,
      cdrId: item.cdrId,
      kind: item.kind,
      ourTotal,
      theirTotal,
      diff: Math.abs((ourTotal ?? 0) - (theirTotal ?? 0)),
      note: item.note,
      sessionId: session?.sessionId ?? null,
      sessionStatus: session?.status ?? null,
      driver: session?.user?.username ?? null,
      evseId: cdr?.evseId ?? null,
      operatorName: session?.party?.name ?? null,
      endedAt: cdr?.endedAt ?? null,
      capturedAmount: num(hold?.capturedAmount),
      extraAmount: num(hold?.extraAmount),
      shortfall: num(hold?.shortfall),
    };
  });

  // `period` из перечня может не прийти, если периодов больше, чем показывает
  // страница: тогда строка берётся прямой сборкой из той же записи.
  const view: ReconciliationPeriodView = period ?? {
    id: row.id,
    hubId: row.hubId,
    kind: row.kind,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    status: row.status,
    currency: row.currency,
    ourCount: row.ourCount,
    ourTotal: required(row.ourTotal),
    theirCount: row.theirCount,
    theirTotal: required(row.theirTotal),
    diffCount: row.diffCount,
    diffTotal: required(row.diffTotal),
    marginTotal: required(row.marginTotal),
    note: row.note,
    closedAt: row.closedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };

  return { period: view, items };
}

/* ─────────────────────────── выгрузка ─────────────────────────── */

const SEP = ";";

export const RECONCILIATION_CSV_HEADER = [
  "kind",
  "period_start",
  "period_end",
  "cdr_id",
  "discrepancy",
  "our_total",
  "their_total",
  "diff",
  "currency",
  "session_id",
  "session_status",
  "driver",
  "evse_id",
  "operator",
  "session_ended",
  "captured",
  "extra",
  "shortfall",
] as const;

function day(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function money(value: number | null): string {
  return value === null ? "" : value.toFixed(2);
}

/** Строка расхождения с границами периода — выгрузку фильтруют в таблице. */
export function renderReconciliationCsv(
  period: ReconciliationPeriodView,
  items: readonly ReconciliationItemView[],
): string {
  const out = [RECONCILIATION_CSV_HEADER.join(SEP)];
  for (const item of items) {
    out.push(
      [
        period.kind,
        day(period.periodStart),
        day(period.periodEnd),
        item.cdrId,
        item.kind,
        money(item.ourTotal),
        money(item.theirTotal),
        money(item.diff),
        period.currency,
        item.sessionId ?? "",
        item.sessionStatus ?? "",
        item.driver ?? "",
        item.evseId ?? "",
        item.operatorName ?? "",
        item.endedAt ? item.endedAt.toISOString() : "",
        money(item.capturedAmount),
        money(item.extraAmount),
        money(item.shortfall),
      ]
        .map(csvCell)
        .join(SEP),
    );
  }
  return `${out.join("\n")}\n`;
}

/** Имя файла: вид сверки и последний день внутри полуоткрытого периода. */
export function reconciliationCsvFilename(period: ReconciliationPeriodView): string {
  const lastDay = new Date(period.periodEnd.getTime() - 24 * 60 * 60 * 1000);
  const kind = period.kind.toLowerCase().replace(/_/g, "-");
  return `poolwatt-roaming-${kind}-${day(lastDay)}.csv`;
}

/* ──────────────────── перечень чужой стороны ──────────────────── */

export class TheirListError extends Error {}

/**
 * Разбор перечня чужой стороны — `cdr_id;total` по строке на запись.
 *
 * **Это наш формат, а не формат портала Hubject.** Портала никто не видел:
 * договора нет, доступа нет, и выдумывать чужую выгрузку мы не будем. Человек с
 * открытым порталом вводит сюда номера и суммы; соответствие настоящей выгрузке
 * делается при онбординге. Числа чужой стороны вводит он, а не мы.
 */
export function parseTheirList(text: string): { cdrId: string; total: string }[] {
  const out: { cdrId: string; total: string }[] = [];
  const seen = new Set<string>();

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  for (const [index, line] of lines.entries()) {
    // Делим только по «;» и табуляции. Запятая — десятичный разделитель в
    // половине Европы, и строка «CDR-2;9,50» при делении по запятой
    // превращалась в сумму «9»: сорок центов теряются молча (своя находка
    // по ходу работы).
    const cells = line.split(/[;\t]/).map((cell) => cell.trim().replace(/^"|"$/g, ""));
    // Шапка из портала — не строка данных; пропускается, а не ломает разбор.
    if (index === 0 && cells[1] && !/^-?\d/.test(cells[1])) continue;

    const [cdrId, totalRaw] = cells;
    if (!cdrId || !totalRaw) {
      throw new TheirListError(`Строка ${index + 1}: нужны номер записи и сумма через «;»`);
    }
    const total = totalRaw.replace(/\s/g, "").replace(",", ".");
    if (!/^-?\d+(\.\d+)?$/.test(total)) {
      throw new TheirListError(`Строка ${index + 1}: «${totalRaw}» — не сумма`);
    }
    if (seen.has(cdrId)) {
      // Один номер дважды — это уже не перечень, а вопрос к порталу: сложить их
      // молча значило бы подогнать итог под наш.
      throw new TheirListError(`Номер ${cdrId} встречается дважды`);
    }
    seen.add(cdrId);
    out.push({ cdrId, total });
  }

  if (out.length === 0) throw new TheirListError("Перечень пуст: сверять не с чем");
  return out;
}
