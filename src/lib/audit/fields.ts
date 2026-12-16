// «До» и «после» в журналах — ред. 7 §2, §3. Белым списком, не чёрным.
//
// Каждая сущность называет поля, которые в журнал попадать могут; всё прочее
// не попадает, в том числе поля, которых сегодня ещё нет. Чёрный список здесь
// не годится: завтрашнее поле `webhookSecret` прошло бы мимо него в журнал, а
// мимо белого не пройдёт. `FORBIDDEN_FIELD` — не фильтр, а проверка самого
// списка: тест падает, если в белый список попало поле с паролем, секретом,
// токеном, ключом или хешем.

/** Имена полей, которым в журнале не место ни при каком белом списке. */
export const FORBIDDEN_FIELD = /password|secret|token|hash|key|nextauth|cipher|enc$|iv$/i;

export const AUDIT_FIELDS = {
  User: ["id", "username", "role", "email", "blockedAt", "blockedReason"],
  UserTwoFactor: ["confirmedAt"],
  UserApiToken: ["id", "name", "prefix", "scopes", "expiresAt", "revokedAt"],
  ChargerOperatorApiKey: ["id", "operatorId", "label", "revokedAt"],
  PointApiKey: ["id", "pointId", "label", "prefix", "revokedAt"],
  AssetApiKey: ["id", "assetId", "label", "prefix", "revokedAt"],

  // Действия админки (ред. 7 §2). Адрес объекта, контакты и тексты
  // описаний не берём: для «кто что решил» они не нужны, а журнал живёт долго.
  BuildRequest: [
    "id", "userId", "source", "country", "city", "status", "adminNote",
    "statusChangedAt", "statusChangedById", "createdAt",
  ],
  Contractor: [
    "id", "slug", "entityType", "displayName", "legalName", "registrationNumber",
    "country", "city", "status", "adminNote", "reviewedAt", "reviewedById", "createdAt",
  ],
  PlatformFeePlan: [
    "id", "name", "tier", "participantType", "tradeFeePct", "chargeFeePct",
    "bookingFeePct", "subscriptionFiat", "subscriptionPeriod", "currency",
    "includedInvoices", "includedCampaigns", "isDefault", "active",
  ],
  // `overrides` — JSON-объект, он бы всё равно стал null; ставки поверх плана
  // пишутся в `details` числами.
  PartnerPlan: ["id", "companyId", "operatorId", "planId", "note", "activeFrom"],
  // `documents` — список файлов KYB, ему в журнале не место.
  ListingApplication: [
    "id", "companyId", "status", "reviewerId", "decisionComment",
    "submittedAt", "decidedAt", "createdAt",
  ],
  ScreeningCheck: ["id", "companyId", "kind", "result", "provider", "evidence", "checkedById", "checkedAt"],
  MarketingContent: [
    "id", "operatorId", "type", "title", "status", "startsAt", "endsAt",
    "submittedAt", "reviewedAt", "reviewedById", "reviewNote",
  ],
  AcceptancePoint: [
    "id", "operatorId", "type", "name", "status", "country", "city",
    "submittedAt", "reviewedAt", "reviewedById", "reviewNote", "publishedAt",
  ],
  // `openKey` — служебный ключ уникальности, не поле дела; и имя под запретом.
  ReceiptClaim: [
    "id", "receiptId", "operatorId", "claimedById", "reason", "status",
    "resolvedById", "resolution", "resolvedAt", "createdAt",
  ],
  RoamingAgreement: [
    "id", "homeZoneId", "visitedZoneId", "partnerName", "feePct", "enabled",
    "dailyLimitKwh", "createdAt", "updatedAt",
  ],
  GridZone: ["id", "code", "country", "name", "currency", "spotSource", "spotAreaCode", "spotPrice", "spotPriceAt"],
  // Сверка по требованию: строки сущности нет, всё — в `details`.
  Reconciliation: [],
} as const satisfies Record<string, readonly string[]>;

export type AuditEntity = keyof typeof AUDIT_FIELDS;

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

function toJson(value: unknown): Json {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "object" && "toFixed" in (value as object)) return String(value); // Decimal
  if (Array.isArray(value)) return value.map(toJson);
  if (typeof value === "object") return null; // вложенные объекты — не поле, а дверь в обход списка
  return value as Json;
}

/** Только поля из белого списка сущности; неизвестная сущность — ничего. */
export function auditSnapshot(entity: string, row: unknown): Record<string, Json> | null {
  if (row === null || row === undefined || typeof row !== "object") return null;
  const allowed = (AUDIT_FIELDS as Record<string, readonly string[]>)[entity];
  if (!allowed) return null;
  const out: Record<string, Json> = {};
  for (const field of allowed) {
    if (field in (row as Record<string, unknown>)) {
      out[field] = toJson((row as Record<string, unknown>)[field]);
    }
  }
  return out;
}
