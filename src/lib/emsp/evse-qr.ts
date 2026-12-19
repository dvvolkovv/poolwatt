/**
 * Что написано в QR на чужой зарядке — экран 4 ТЗ («Сканер QR: распознаёт EVSE
 * ID или URL оператора; ручной ввод EVSE ID»).
 *
 * Главное правило здесь — отказываться. Водитель стоит перед настоящей
 * розеткой, и ошибиться точкой значит запустить чужую зарядку за его деньги;
 * поэтому всё, что не разбирается однозначно, получает отказ с причиной, а не
 * догадку. Так же отвергается контракт водителя (`…*C…`): форма у него та же,
 * буква другая, и подставить его вместо точки — самый дорогой из возможных
 * промахов.
 *
 * Слитная форма приводится к звёздочкам, потому что каталог хранит EVSE ID
 * ровно в той форме, в какой его прислал хаб, а хаб присылает eMI3 с
 * разделителями. Внутренняя звёздочка перед номером (`E*5678`) сохраняется:
 * она часть идентификатора, а не наше оформление.
 */

const EVSE_ID_RE = /^([A-Z]{2})\*?([A-Z0-9]{3})\*?(E\*?[A-Z0-9*]{1,30})$/;

/** Параметры адреса, в которых операторы возят идентификатор точки. */
const URL_KEYS = ["evseId", "evse_id", "evse", "evseid", "id"] as const;

export type EvseQrResult =
  | { ok: true; evseId: string }
  | { ok: false; reason: "EMPTY" | "NO_EVSE_ID" };

function canonical(candidate: string): string | null {
  const m = EVSE_ID_RE.exec(candidate.trim().toUpperCase());
  if (!m) return null;
  return `${m[1]}*${m[2]}*${m[3]}`;
}

function fromUrl(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }

  for (const key of URL_KEYS) {
    const value = url.searchParams.get(key);
    if (value) {
      const id = canonical(value);
      if (id) return id;
    }
  }

  // Куски пути — с конца: идентификатор у операторов стоит последним.
  const parts = url.pathname.split("/").filter(Boolean).reverse();
  for (const part of parts) {
    const id = canonical(decodeURIComponent(part));
    if (id) return id;
  }

  return null;
}

export function parseEvseQr(text: string): EvseQrResult {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, reason: "EMPTY" };

  const direct = canonical(trimmed);
  if (direct) return { ok: true, evseId: direct };

  const fromAddress = fromUrl(trimmed);
  if (fromAddress) return { ok: true, evseId: fromAddress };

  return { ok: false, reason: "NO_EVSE_ID" };
}
