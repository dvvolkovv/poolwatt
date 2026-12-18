import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import {
  CardTemplateError,
  addCardField,
  readAssetCard,
  readCardFields,
  removeCardField,
  saveAssetCard,
  seedCardTemplates,
} from "./card-template-service";

const PREFIX = "cardtpl-test-";
const ZONE = "CARDTPL";

let assetId = "";

async function cleanup() {
  // Шаблон — общая на всю площадку настройка, префиксом его не пометить:
  // прогон идёт только по черновой базе, и за собой он убирает целиком.
  await prisma.cardTemplate.deleteMany({});
  await prisma.asset.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await prisma.company.deleteMany({ where: { legalName: { startsWith: PREFIX } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
}

beforeAll(async () => {
  await cleanup();
  const zone = await prisma.gridZone.create({
    data: { code: ZONE, country: "SK", name: PREFIX + "zone", currency: "EUR" },
  });
  const company = await prisma.company.create({
    data: {
      legalName: PREFIX + "company",
      country: "SK",
      regNumber: PREFIX + "1",
      type: "PRODUCER",
    },
  });
  const asset = await prisma.asset.create({
    data: {
      companyId: company.id,
      kind: "WIND",
      name: PREFIX + "asset",
      capacityKw: 1000,
      gridZoneId: zone.id,
    },
  });
  assetId = asset.id;
});

afterAll(cleanup);

describe("засев полей по умолчанию", () => {
  it("заводит поля всем типам источников, включая геотермию и дом", async () => {
    const { created } = await seedCardTemplates();
    expect(created).toBeGreaterThan(0);
    expect((await readCardFields("GEOTHERMAL")).length).toBeGreaterThan(0);
    expect((await readCardFields("HOUSEHOLD")).length).toBeGreaterThan(0);
  });

  it("второй запуск ничего не заводит и не переписывает правку админки", async () => {
    const field = (await readCardFields("WIND"))[0];
    await prisma.cardTemplate.updateMany({
      where: { kind: "WIND", key: field.key },
      data: { label: "Переименовано человеком" },
    });

    const { created } = await seedCardTemplates();

    expect(created).toBe(0);
    expect((await readCardFields("WIND"))[0].label).toBe("Переименовано человеком");
  });

  it("поля идут в порядке, а не как лягут", async () => {
    const positions = (await readCardFields("WIND")).map((f) => f.position);
    expect(positions).toEqual([...positions].sort((a, b) => Number(a) - Number(b)));
  });
});

describe("правка шаблона из админки", () => {
  it("новое поле встаёт в конец списка", async () => {
    const before = await readCardFields("WIND");
    await addCardField("WIND", { key: "noiseLimitDb", label: "Предел шума", valueType: "NUMBER", unit: "дБ" });
    const after = await readCardFields("WIND");
    expect(after.length).toBe(before.length + 1);
    expect(after.at(-1)?.key).toBe("noiseLimitDb");
  });

  it("ключ не латиницей не принимается", async () => {
    await expect(
      addCardField("WIND", { key: "высота", label: "Высота", valueType: "NUMBER" }),
    ).rejects.toBeInstanceOf(CardTemplateError);
  });

  it("поле с тем же ключом дважды не заводится", async () => {
    await expect(
      addCardField("WIND", { key: "noiseLimitDb", label: "Ещё раз", valueType: "NUMBER" }),
    ).rejects.toBeInstanceOf(CardTemplateError);
  });

  it("у выбора должно быть хотя бы два варианта", async () => {
    await expect(
      addCardField("WIND", {
        key: "towerType",
        label: "Тип башни",
        valueType: "SELECT",
        options: ["стальная"],
      }),
    ).rejects.toBeInstanceOf(CardTemplateError);
  });
});

describe("карточка объекта", () => {
  it("обязательное поле не заполнено — не пишется ничего", async () => {
    const result = await saveAssetCard(assetId, { hubHeightM: "98" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.turbineCount).toBe("required");
    const { values } = await readAssetCard(assetId);
    expect(values).toEqual({});
  });

  it("заполненная карточка сохраняется и читается обратно", async () => {
    const result = await saveAssetCard(assetId, {
      turbineCount: "4",
      turbinePowerKw: "2500",
      hubHeightM: "98,5",
      capacityFactorPct: "31",
      noiseLimitDb: "45",
    });
    expect(result.ok).toBe(true);

    const { values } = await readAssetCard(assetId);
    expect(values.turbineCount).toBe(4);
    expect(values.hubHeightM).toBe(98.5);
    expect(values.noiseLimitDb).toBe(45);
  });

  it("убранное из шаблона поле перестаёт показываться, но значение цело", async () => {
    const field = await prisma.cardTemplate.findUniqueOrThrow({
      where: { kind_key: { kind: "WIND", key: "noiseLimitDb" } },
      select: { id: true },
    });
    await removeCardField(field.id);

    const { values } = await readAssetCard(assetId);
    expect(values.noiseLimitDb).toBeUndefined();

    const stored = await prisma.asset.findUniqueOrThrow({
      where: { id: assetId },
      select: { attributes: true },
    });
    expect((stored.attributes as Record<string, unknown>).noiseLimitDb).toBe(45);
  });

  it("у объекта, которого нет, карточки нет — это ошибка, а не пустота", async () => {
    await expect(readAssetCard("нет-такого")).rejects.toBeInstanceOf(
      CardTemplateError,
    );
  });
});
