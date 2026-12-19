/**
 * Какое правило наценки действует в этом месте — арифметика решения владельца
 * от 2026-12-19: «базовая ставка 18 процентов, но чтобы её можно было
 * корректировать согласно локациям, согласно ценам оптовым, розничным».
 *
 * Чистая функция, потому что выбор правила обязан быть **одинаковым от запроса
 * к запросу**. Два правила, спорящих за один сеанс, иначе давали бы разную
 * цену при одинаковых условиях, и водитель, нажавший «обновить», видел бы
 * другую сумму.
 *
 * Порядок старшинства: точность, затем приоритет, затем дата. Точность — это
 * число заданных условий: правило «Словакия и постоянный ток» знает о сеансе
 * больше, чем правило «Словакия», а то — больше, чем базовое. Приоритет нужен
 * там, где точность равна: «Словакия» и «сеть SK*ABC» одинаково точны, и
 * выбирать между ними должен экономист, а не порядок строк в таблице.
 *
 * Условие, которое **задано, но проверить нечем**, считается невыполненным.
 * Правило «для дешёвой энергии» на станции, о цене которой мы ничего не
 * знаем, применять нельзя: это была бы наценка по догадке.
 */

export type MarkupRuleRow = {
  id: string;
  name: string;
  countryCode: string | null;
  zoneCode: string | null;
  operatorKey: string | null;
  stationKind: string | null;
  /** Вилка цены оператора за кВт·ч: нижняя включается, верхняя исключается. */
  cpoPriceFrom: number | null;
  cpoPriceTo: number | null;
  percent: number;
  perKwh: number;
  perSession: number;
  priority: number;
  activeFrom: Date;
};

export type MarkupContext = {
  countryCode: string | null;
  zoneCode: string | null;
  operatorKey: string | null;
  stationKind: string | null;
  cpoPricePerKwh: number | null;
};

/** Сколько условий задано: чем больше, тем правило точнее. */
export function specificityOf(rule: MarkupRuleRow): number {
  let count = 0;
  if (rule.countryCode !== null) count += 1;
  if (rule.zoneCode !== null) count += 1;
  if (rule.operatorKey !== null) count += 1;
  if (rule.stationKind !== null) count += 1;
  // Вилка цены — одно условие, из скольких бы концов она ни состояла.
  if (rule.cpoPriceFrom !== null || rule.cpoPriceTo !== null) count += 1;
  return count;
}

function matches(rule: MarkupRuleRow, context: MarkupContext): boolean {
  const same = (condition: string | null, value: string | null): boolean =>
    condition === null || (value !== null && condition === value);

  if (!same(rule.countryCode, context.countryCode)) return false;
  if (!same(rule.zoneCode, context.zoneCode)) return false;
  if (!same(rule.operatorKey, context.operatorKey)) return false;
  if (!same(rule.stationKind, context.stationKind)) return false;

  if (rule.cpoPriceFrom !== null || rule.cpoPriceTo !== null) {
    const price = context.cpoPricePerKwh;
    if (price === null) return false;
    if (rule.cpoPriceFrom !== null && price < rule.cpoPriceFrom) return false;
    if (rule.cpoPriceTo !== null && price >= rule.cpoPriceTo) return false;
  }

  return true;
}

export function pickMarkupRule(
  rules: readonly MarkupRuleRow[],
  context: MarkupContext,
): MarkupRuleRow | null {
  let best: MarkupRuleRow | null = null;
  let bestScore = -1;

  for (const rule of rules) {
    if (!matches(rule, context)) continue;
    const score = specificityOf(rule);

    if (best === null) {
      best = rule;
      bestScore = score;
      continue;
    }
    if (score !== bestScore) {
      if (score > bestScore) {
        best = rule;
        bestScore = score;
      }
      continue;
    }
    if (rule.priority !== best.priority) {
      if (rule.priority > best.priority) best = rule;
      continue;
    }
    if (rule.activeFrom.getTime() > best.activeFrom.getTime()) best = rule;
  }

  return best;
}

/**
 * Роды станций для выпадающего списка на странице. Тот же перечень, что
 * проверяет служба (`markup-service.ts`): второго списка в коде быть не должно,
 * иначе форма предложит род, которого правило не примет.
 */
export const STATION_KINDS_FOR_FORM = ["AC_1_PHASE", "AC_3_PHASE", "DC"] as const;
