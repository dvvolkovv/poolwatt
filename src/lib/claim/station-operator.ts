// «Эта зарядная станция моя» — ТЗ §27, заявка на владение чужим пином.
//
// Владелец 2026-12-02: «каждую зарядную станцию, которая там появляется,
// чтобы можно было за неё взять ответственность … тот, кто с этого домена
// отправит почту, по сути, к нам, в систему, то система будет считать, что
// эта карточка действительно является собственностью именно того, кто там
// зарегистрировался».
//
// Право, которое при этом выдаётся, в системе уже есть: `ChargerOperator`
// с `claimedById` — это кабинет сети, её тарифы, её контент, её наряды. Поэтому
// заявка на станцию не заводит третий вид сущности, а приводит к сети, которой
// эта станция принадлежит по тегам OpenStreetMap, и дальше работает прежний
// порядок: письмо с кодом на адрес в домене сети (`domain-match.ts`).
//
// Откуда берётся домен, по порядку доверия:
//   1. теги самого узла (`operator:website`, `contact:website`, `website`);
//   2. наш справочник крупных сетей (`OPERATOR_INFO`);
//   3. ниоткуда — и тогда подтвердить нечем. Сеть всё равно создаётся, но
//      страница заявки честно говорит, что домена у неё нет, и отправляет
//      человека в поддержку: присвоить чужую сеть, объявив её домен самому,
//      нельзя.

import { OPERATOR_INFO } from "@/lib/charger-operators";
import { fetchChargerByOsmId } from "@/lib/overpass-chargers";
import { prisma } from "@/lib/prisma";
import { slugify } from "@/lib/slugify";

export type StationOperator =
  | { ok: true; operatorId: string; displayName: string; website: string | null }
  | {
      ok: false;
      reason: "station-not-found" | "operator-unknown" | "no-domain";
      displayName?: string;
    };

/** Домен сети станции, если он откуда-нибудь известен. */
export function websiteFor(
  operator: string,
  fromTags: string | null | undefined,
): string | null {
  if (fromTags) return fromTags;
  return OPERATOR_INFO[operator]?.website ?? null;
}

/**
 * Сеть, которой принадлежит станция OpenStreetMap. Находит существующую по
 * псевдониму или создаёт новую — незанятую, то есть такую, на которую заявку
 * ещё можно подать.
 */
export async function resolveStationOperator(osmId: string): Promise<StationOperator> {
  const station = await fetchChargerByOsmId(osmId);
  if (!station) return { ok: false, reason: "station-not-found" };

  const operator = station.operator?.trim();
  // «Unknown» ставит наш же разбор тегов, когда у узла нет ни оператора, ни
  // сети, ни бренда. Присваивать «неизвестную сеть» нельзя: за ней нет
  // никого, кто мог бы оказаться её владельцем.
  if (!operator || operator === "Unknown") {
    return { ok: false, reason: "operator-unknown" };
  }

  const existing = await prisma.chargerOperator.findFirst({
    where: { aliases: { has: operator } },
    select: { id: true, displayName: true, websiteUrl: true },
  });
  if (existing) {
    const website = websiteFor(operator, existing.websiteUrl);
    // Домен из тегов узла — повод заполнить пустое поле сети, но не повод
    // переписать то, что сеть указала о себе сама.
    if (!existing.websiteUrl && website) {
      await prisma.chargerOperator.update({
        where: { id: existing.id },
        data: { websiteUrl: website },
      });
    }
    return {
      ok: true,
      operatorId: existing.id,
      displayName: existing.displayName,
      website,
    };
  }

  const website = websiteFor(operator, station.operatorInfo?.website ?? null);
  // Домена нет — подтвердить заявку нечем, и заводить пустую сеть не за чем:
  // иначе перебором номеров узлов OpenStreetMap можно насыпать в базу сотни
  // оболочек, которые никто никогда не заберёт. Разбирает поддержка.
  if (!website) return { ok: false, reason: "no-domain", displayName: operator };

  const base = slugify(operator);
  // Слаг уникален в схеме: если он занят сетью с другим псевдонимом,
  // дописываем различитель, а не падаем на заявке.
  let slug = base;
  for (let n = 2; await prisma.chargerOperator.findUnique({ where: { slug } }); n++) {
    slug = `${base}-${n}`;
  }

  const created = await prisma.chargerOperator.create({
    data: {
      slug,
      displayName: operator,
      aliases: [operator],
      websiteUrl: website,
    },
    select: { id: true, displayName: true },
  });
  return {
    ok: true,
    operatorId: created.id,
    displayName: created.displayName,
    website,
  };
}
