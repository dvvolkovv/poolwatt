import { test, expect } from "@playwright/test";
import { signInWithPassword } from "./login";

import bcrypt from "bcryptjs";
import { FIXTURE_PASSWORD, e2ePrisma } from "./env";

const prisma = e2ePrisma();
const PREFIX = "e2e_match_";

const HOMEOWNER = { username: `${PREFIX}homeowner`, password: FIXTURE_PASSWORD };
const CONTRACTOR_USER = { username: `${PREFIX}ctr_owner`, password: FIXTURE_PASSWORD };

let buildRequestId: string;
let contractorId: string;

test.beforeAll(async () => {
  const ho = await prisma.user.upsert({
    where: { username: HOMEOWNER.username },
    update: {
      passwordHash: await bcrypt.hash(HOMEOWNER.password, 10),
      name: "E2E Homeowner",
      phone: "+421900111111",
    },
    create: {
      username: HOMEOWNER.username,
      passwordHash: await bcrypt.hash(HOMEOWNER.password, 10),
      name: "E2E Homeowner",
      phone: "+421900111111",
    },
  });

  const ctrUser = await prisma.user.upsert({
    where: { username: CONTRACTOR_USER.username },
    update: { passwordHash: await bcrypt.hash(CONTRACTOR_USER.password, 10) },
    create: {
      username: CONTRACTOR_USER.username,
      passwordHash: await bcrypt.hash(CONTRACTOR_USER.password, 10),
    },
  });

  await prisma.buildRequestClaim.deleteMany({});
  await prisma.buildRequest.deleteMany({ where: { user: { username: HOMEOWNER.username } } });
  await prisma.contractor.deleteMany({ where: { slug: { startsWith: PREFIX } } });

  const ctr = await prisma.contractor.create({
    data: {
      slug: `${PREFIX}solarco`,
      entityType: "LEGAL_ENTITY",
      displayName: "MatchCo Solar s.r.o.",
      legalName: "MatchCo Solar Renewable s.r.o.",
      registrationNumber: "55667788",
      country: "SK",
      city: "Bratislava",
      workCategories: ["DESIGN", "INSTALLATION"],
      renewableTypes: ["SOLAR"],
      countriesServed: ["SK"],
      bio: "We design and install rooftop solar systems for residential and commercial clients across Slovakia.",
      contactEmail: "info@matchco-solar.test",
      contactPhone: "+421900222222",
      status: "APPROVED",
      members: { create: { userId: ctrUser.id, role: "OWNER" } },
    },
  });
  contractorId = ctr.id;

  const br = await prisma.buildRequest.create({
    data: {
      userId: ho.id,
      source: "SOLAR",
      peakKw: 10,
      country: "SK",
      city: "Bratislava",
      addressLine: "Hlavná 99",
      siteType: "PRIVATE_HOUSE",
      roofOrientation: "S",
      budget: "FROM_15K_TO_30K",
      timeline: "URGENT_1_3M",
      status: "OPEN",
    },
  });
  buildRequestId = br.id;
});

test.afterAll(async () => {
  await prisma.buildRequestClaim.deleteMany({});
  await prisma.buildRequest.deleteMany({ where: { user: { username: HOMEOWNER.username } } });
  await prisma.contractor.deleteMany({ where: { slug: { startsWith: PREFIX } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  await prisma.$disconnect();
});

test("contractor expresses interest → homeowner accepts → both see contacts", async ({ page }) => {
  await signInWithPassword(page, CONTRACTOR_USER);

  await page.goto(`/en/me/contractor/${contractorId}/requests`);
  await expect(page.locator("text=Available build requests")).toBeVisible();
  await expect(page.locator("text=Solar").first()).toBeVisible();

  await page.locator('button:has-text("Express interest")').first().click();
  await page.fill('textarea', "We can deliver in 6 weeks with full turnkey.");
  await page.click('button:has-text("Send")');
  await expect(page.locator("text=You expressed interest")).toBeVisible();

  await page.context().clearCookies();
  await signInWithPassword(page, HOMEOWNER);

  await page.goto(`/en/me/build-requests/${buildRequestId}`);
  await expect(page.locator("text=Interested contractors")).toBeVisible();
  await expect(page.locator("text=MatchCo Solar s.r.o.")).toBeVisible();
  await expect(page.locator("text=We can deliver in 6 weeks")).toBeVisible();

  page.once("dialog", (d) => d.accept());
  await page.click('button:has-text("Accept this contractor")');

  await expect(page.locator("text=Your matched contractor")).toBeVisible();
  await expect(page.locator("text=info@matchco-solar.test")).toBeVisible();
  await expect(page.locator("text=+421900222222")).toBeVisible();
});
