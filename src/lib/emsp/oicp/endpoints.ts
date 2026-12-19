// Адреса хаба — то, чем в OICP заменены модули Versions и Credentials.
//
// Обмена токенами и списка версий в протоколе нет: адреса фиксированы, а
// подлинность сторон держится на клиентском сертификате (mTLS), выданном
// Hubject при онбординге. Отсюда два правила этого файла:
//
//   * ходим только на известные узлы Hubject. Опечатка в `HUB_OICP_URL`
//     отправила бы контракты водителей и UID карт постороннему, а выглядел бы
//     обмен при этом совершенно обычно;
//   * только по TLS. Без него клиентский сертификат не предъявляется вовсе.
//
// Пути модулей взяты из описания OICP 2.3 и подлежат сверке при онбординге —
// гейт закрыт, и до договора проверить их не на чем.

type Env = Record<string, string | undefined>;

/** Адрес хаба не тот, на который можно отправлять данные водителей. */
export class HubAddressError extends Error {}

const PROVIDER_RE = /^[A-Z]{2}-[A-Z0-9]{3}$/;

/** Узлы Hubject: боевой и испытательный. */
const HOSTS: readonly string[] = ["service.hubject.com", "service-qa.hubject.com"];

const PATHS = {
  pullEvseData: "/api/oicp/evsepull/v23/providers/{providerId}/data-records",
  pullEvseStatus: "/api/oicp/evsepull/v21/providers/{providerId}/status-records",
  pullPricingProductData:
    "/api/oicp/dynamicpricing/v10/providers/{providerId}/pricing-products",
  pullEvsePricing: "/api/oicp/dynamicpricing/v10/providers/{providerId}/evse-pricing",
  authorizeRemoteStart: "/api/oicp/charging/v21/providers/{providerId}/authorize-remote/start",
  authorizeRemoteStop: "/api/oicp/charging/v21/providers/{providerId}/authorize-remote/stop",
  pushAuthenticationData: "/api/oicp/authdata/v21/providers/{providerId}/push-request",
} as const;

export type OicpModule = keyof typeof PATHS;

export const OICP_MODULES = Object.keys(PATHS) as readonly OicpModule[];

export function providerIdOf(env: Env): string {
  const id = (env.EMSP_PROVIDER_ID ?? "").trim().toUpperCase();
  if (!PROVIDER_RE.test(id)) {
    throw new Error(`ID провайдера ${id || "<пусто>"} не в форме OICP «СТ-ТРИ»`);
  }
  return id;
}

export function hubBaseUrl(env: Env): URL {
  const raw = (env.HUB_OICP_URL ?? "").trim();
  if (!raw) throw new HubAddressError("Адрес хаба не задан");

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HubAddressError(`Адрес хаба не разбирается: ${raw}`);
  }

  if (url.protocol !== "https:") {
    throw new HubAddressError(`Адрес хаба без TLS: ${raw}`);
  }
  if (!HOSTS.includes(url.hostname.toLowerCase())) {
    throw new HubAddressError(
      `Узел ${url.hostname} не узел Hubject: данные водителей туда не отправляются`,
    );
  }
  return url;
}

export function endpointFor(module: OicpModule, env: Env): string {
  const base = hubBaseUrl(env);
  const path = PATHS[module].replace("{providerId}", providerIdOf(env));
  return new URL(path, base).toString();
}
