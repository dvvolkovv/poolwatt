// Удержания кошелька — §17, §12 (US-06).
//
// Одна правда о том, сколько у кошелька свободно: строка кошелька. Свободные
// кВт·ч — `kwhBalance − heldKwh`, свободные деньги — `fiatBalance −
// reservedFiat`. Всё, что обещает потратить чужое позже (стоящая заявка на
// бирже, принятая заявка матчера, авторизованная зарядка), сначала берёт
// удержание, и до снятия удержания эти кВт·ч и эти деньги не свободны ни для
// кого.
//
// **Почему удержание — один оператор SQL с условием внутри.** Матчер берёт
// удержание вне транзакции: он отвечает клиенту до расчёта, и откатывать ему
// нечего. Условие внутри `UPDATE` делает проверку и списание неделимыми, и
// два одновременных удержания на одни и те же кВт·ч не могут удаться оба.
// Проверка отдельным запросом с последующим `UPDATE` — ровно та ошибка,
// которую нагрузочный тест нашёл на старом пути в ноябре.

import { Prisma } from "@prisma/client";

import type { Db } from "./audit";
import { num } from "./decimal";
import { roundKwh, roundMoney } from "./precision";

/** Свободные кВт·ч кошелька. Ниже нуля не опускается. */
export function freeKwh(wallet: { kwhBalance: unknown; heldKwh: unknown }): number {
  return Math.max(0, roundKwh(num(wallet.kwhBalance as never) - num(wallet.heldKwh as never)));
}

/** Свободные деньги кошелька. Ниже нуля не опускается. */
export function freeFiat(wallet: { fiatBalance: unknown; reservedFiat: unknown }): number {
  return Math.max(
    0,
    roundMoney(num(wallet.fiatBalance as never) - num(wallet.reservedFiat as never)),
  );
}

/**
 * Удержать кВт·ч. `false` — свободных меньше, чем просят, и ничего не
 * изменилось. Исключение бывает только на бессмысленной величине.
 */
export async function holdKwh(db: Db, walletId: string, amountKwh: number): Promise<boolean> {
  const want = roundKwh(amountKwh);
  if (!(want > 0)) throw new RangeError(`Cannot hold a non-positive amount: ${amountKwh}`);
  const changed = await db.$executeRaw`
    UPDATE "Wallet"
    SET "heldKwh" = "heldKwh" + ${new Prisma.Decimal(want)}::numeric,
        "updatedAt" = NOW()
    WHERE id = ${walletId}
      AND "kwhBalance" - "heldKwh" >= ${new Prisma.Decimal(want)}::numeric - 0.0005
  `;
  return changed === 1;
}

/** Вернуть удержанные кВт·ч. Ниже нуля удержание не уходит. */
export async function releaseKwh(db: Db, walletId: string, amountKwh: number): Promise<void> {
  const back = roundKwh(amountKwh);
  if (!(back > 0)) return;
  await db.$executeRaw`
    UPDATE "Wallet"
    SET "heldKwh" = GREATEST("heldKwh" - ${new Prisma.Decimal(back)}::numeric, 0),
        "updatedAt" = NOW()
    WHERE id = ${walletId}
  `;
}

/** Удержать деньги (§12 US-06 «резерв средств»). */
export async function holdFiat(db: Db, walletId: string, amount: number): Promise<boolean> {
  const want = roundMoney(amount);
  if (!(want > 0)) throw new RangeError(`Cannot hold a non-positive amount: ${amount}`);
  const changed = await db.$executeRaw`
    UPDATE "Wallet"
    SET "reservedFiat" = "reservedFiat" + ${new Prisma.Decimal(want)}::numeric,
        "updatedAt" = NOW()
    WHERE id = ${walletId}
      AND "fiatBalance" - "reservedFiat" >= ${new Prisma.Decimal(want)}::numeric - 0.005
  `;
  return changed === 1;
}

/** Вернуть удержанные деньги. */
export async function releaseFiat(db: Db, walletId: string, amount: number): Promise<void> {
  const back = roundMoney(amount);
  if (!(back > 0)) return;
  await db.$executeRaw`
    UPDATE "Wallet"
    SET "reservedFiat" = GREATEST("reservedFiat" - ${new Prisma.Decimal(back)}::numeric, 0),
        "updatedAt" = NOW()
    WHERE id = ${walletId}
  `;
}

/**
 * Замок на строки кошельков — всегда в порядке идентификатора.
 *
 * Перевод кВт·ч держит два кошелька, откуда и куда. Два встречных перевода без
 * общего порядка берут замки крест-накрест, и Postgres снимает один из них
 * как взаимную блокировку. Порядок по id снимает эту возможность целиком.
 */
export async function lockWallets(tx: Db, walletIds: string[]): Promise<void> {
  const ids = [...new Set(walletIds)].sort();
  for (const id of ids) {
    await tx.$queryRaw`SELECT id FROM "Wallet" WHERE id = ${id} FOR UPDATE`;
  }
}
