// Features that stay shut until something outside the code exists: a bank that
// issues IBANs (ТЗ §19, §21), a lawyer's opinion on transfers (§24.4), a
// security token for the external price feed (§6, §16.5).

type Env = Record<string, string | undefined>;

/** The feature is not available yet; the API answers 503, not 400. */
export class FeatureClosedError extends Error {}

/**
 * §46 — a wrong *amount* on a receipt is not a wrong document, it is money the
 * driver should get back, and giving money back needs the payment provider
 * nobody has connected. Until then support can correct what a document says
 * about itself, and a claim about the amount is answered with this, not with
 * a document that says a refund happened.
 */
export function receiptRefundsOpen(env: Env = process.env): boolean {
  return env.RECEIPT_REFUNDS === "open" && env.PAYMENT_PROVIDER !== undefined;
}

export function assertReceiptRefundsOpen(): void {
  if (!receiptRefundsOpen()) {
    throw new FeatureClosedError(
      "A refund needs the payment provider, which is not connected yet: the amounts on a receipt cannot be corrected",
    );
  }
}

/**
 * IBANs are issued by the EMI. Until that integration exists the only source is
 * a local generator that invents account numbers, so it is a sandbox and never
 * runs in production: money sent to an invented IBAN is lost.
 */
export function ibansOpen(env: Env = process.env): boolean {
  return env.IBAN_PROVIDER === "sandbox" && env.NODE_ENV !== "production";
}

export function assertIbansOpen(): void {
  if (!ibansOpen()) {
    throw new FeatureClosedError("Settlement accounts are not available yet");
  }
}

/** The IBAN if it may be shown to anyone, otherwise null. */
export function publishableIban(
  iban: string | null | undefined,
  env: Env = process.env,
): string | null {
  return iban && ibansOpen(env) ? iban : null;
}

/** §24.4 — "подтвердить юридическим заключением до запуска функции". */
export function transfersOpen(env: Env = process.env): boolean {
  return env.KWH_TRANSFERS_ENABLED === "true";
}

export function assertTransfersOpen(): void {
  if (!transfersOpen()) {
    throw new FeatureClosedError("kWh transfers are not available yet");
  }
}

/**
 * §6, §16.5 — the day-ahead feed needs a security token from the ENTSO-E
 * Transparency Platform, which only the owner can obtain. Closed means zones
 * keep the price the operator set by hand; it never means "no corridor".
 */
export function spotFeedOpen(env: Env = process.env): boolean {
  return Boolean(env.ENTSOE_TOKEN?.trim());
}

export function assertSpotFeedOpen(): void {
  if (!spotFeedOpen()) {
    throw new FeatureClosedError("The external spot price feed is not configured yet");
  }
}

/**
 * §25, US-29 — push needs APNs and FCM credentials and a mobile build
 * registered with both stores. Closed means an alarm still reaches people by
 * mail and on the station console; it never means the alarm is lost.
 */
export function pushOpen(env: Env = process.env): boolean {
  return Boolean(env.APNS_KEY_ID?.trim() && env.FCM_PROJECT_ID?.trim());
}

export function assertPushOpen(): void {
  if (!pushOpen()) {
    throw new FeatureClosedError("Push notifications are not configured yet");
  }
}

/**
 * §42 "Источник финансирования: резерв с расчётного счёта партнёра или из его
 * выработки (токенов)" — and §42's "Бюджет … в деньгах".
 *
 * The money half needs the partner's settlement account, which only the EMI
 * can issue (§19), and a way to put money on it, which does not exist either
 * (US-07). A campaign funded with money we cannot hold would be a promise to
 * a driver nobody is paying for, so it stays shut. Closed never means "no
 * campaigns": a campaign funded by the partner's own generation works
 * end-to-end today.
 */
export function campaignFiatFundingOpen(env: Env = process.env): boolean {
  return env.CAMPAIGN_FIAT_FUNDING === "true";
}

export function assertCampaignFiatFundingOpen(): void {
  if (!campaignFiatFundingOpen()) {
    throw new FeatureClosedError(
      "Campaigns funded with money are not available yet; fund from your own generation",
    );
  }
}

/**
 * §53 "Карточные тарифы: выпуск и обслуживание white label карт,
 * интерчейндж."
 *
 * Interchange is not a number anybody at Poolwatt gets to choose: the card
 * scheme sets it and the EMI passes it on. Issuing and servicing fees come
 * from the same contract. Until there is one, a card tariff in this system
 * would be an invented price on a product that does not exist (§19).
 */
export function cardTariffsOpen(env: Env = process.env): boolean {
  return env.CARD_TARIFFS_ENABLED === "true";
}

export function assertCardTariffsOpen(): void {
  if (!cardTariffsOpen()) {
    throw new FeatureClosedError(
      "Card tariffs are set by the card scheme and the EMI, and there is no contract yet",
    );
  }
}

/**
 * §34 "Станция получает бронь через OCPP (ReserveNow / CancelReservation)",
 * §51 "поддержка отправляет команду через OCPP", US-20 старт по QR.
 *
 * Командовать чужой станцией можно только через мост к сети зарядок, и его
 * нет: первые сети с OCPP/OCPI — открытый вопрос к владельцу. Закрыто
 * означает, что оборудование отчитывается само — о занятости разъёмов и о
 * выданных кВт·ч, — а мы не делаем вид, что нажали кнопку на станции. Никогда
 * не означает «зарядку нельзя оплатить»: водопад §16.6 работает без моста.
 */
export function ocppOpen(env: Env = process.env): boolean {
  return Boolean(env.OCPP_BRIDGE_URL?.trim());
}

export function assertOcppOpen(env: Env = process.env): void {
  if (!ocppOpen(env)) {
    throw new FeatureClosedError("There is no bridge to a charging network yet");
  }
}

/**
 * §16.7 — "нет ликвидности на бирже — платёж исполняется через агрегатора по
 * внешней спотовой цене".
 *
 * Агрегатор — настоящая сторона с договором: кто-то продаёт нам кВт·ч вне
 * книги и отвечает за поставку. Такой стороны нет. До этого гейта расчёт уже
 * умел посчитать ступень агрегатора, а списание её не исполняло: водителю
 * показывалась цена, а потом сеанс падал с «market order could not be
 * filled». Закрыто означает, что ступени агрегатора в расчёте нет вовсе, и
 * водителю честно говорят «столько кВт·ч сейчас не из чего дать».
 */
export function aggregatorOpen(env: Env = process.env): boolean {
  return env.AGGREGATOR_FALLBACK === "true";
}

export function assertAggregatorOpen(env: Env = process.env): void {
  if (!aggregatorOpen(env)) {
    throw new FeatureClosedError("There is no aggregator to buy outside the book from");
  }
}

/**
 * §19 — приём криптовалюты через наш эквайринг. Владелец 2026-12-02: «нужно
 * сделать так, чтобы можно было видеть, принимают ли они криптовалюту. Мы, по
 * сути, предоставим туда возможность приёма криптовалюты через наш
 * эквайринг».
 *
 * Эквайринга нет: ни провайдера, ни кошельков, ни курса, ни лицензии на
 * обмен. Закрыто означает, что станция может объявить о готовности принимать
 * криптовалюту — и это видно в её карточке и в фильтре карты, — но платёж
 * криптовалютой у нас не исполняется, и карточка об этом честно говорит.
 * Никогда не означает «бейджа нет»: водителю важно знать, куда он сможет
 * приехать, когда эквайринг включат.
 */
export function cryptoAcquiringOpen(env: Env = process.env): boolean {
  return env.CRYPTO_ACQUIRING === "true";
}

export function assertCryptoAcquiringOpen(env: Env = process.env): void {
  if (!cryptoAcquiringOpen(env)) {
    throw new FeatureClosedError(
      "Crypto acquiring is not connected yet: a station may declare it, but we cannot settle it",
    );
  }
}

/**
 * §21 — выплата доли члену кооператива смарт-контрактом. Владелец 2026-12-11:
 * «построй эту систему, чтобы она была готова, чтобы к ней можно было
 * подключать смарт-контракты, и через смарт-контракты всё будет
 * выплачиваться».
 *
 * Готовность — это интерфейс исполнителя, неизменяемая ссылка наряда и
 * состояние «отправлено, ждём подтверждения». Самого контракта нет и выдумать
 * его нельзя: нужны ответы о цепочке, адресе контракта и о том, кто держит
 * ключи и платит газ (вопросы раздела 11 спецификации PLWT от 2026-12-04).
 * Поэтому гейт требует все три ответа сразу — цепочку, адрес и явное «open»,
 * — а закрытый означает, что выплата идёт кошельком Poolwatt и об исполнителе
 * говорится честно. Никогда не означает «выплатить нельзя».
 */
export function coopPayoutContractOpen(env: Env = process.env): boolean {
  return (
    env.COOP_PAYOUT_CONTRACT === "open" &&
    Boolean(env.PAYOUT_CHAIN_RPC?.trim()) &&
    Boolean(env.PAYOUT_CONTRACT_ADDRESS?.trim())
  );
}

export function assertCoopPayoutContractOpen(env: Env = process.env): void {
  if (!coopPayoutContractOpen(env)) {
    throw new FeatureClosedError(
      "Payouts through a smart contract are not connected yet: the chain, the contract address and the key custody are still open questions",
    );
  }
}

/**
 * Поручение команды Trientes от 2026-12-15: оплата зарядки токеном PLWT
 * удержанием в сети Trientes. Решения владельца по §11 спецификации от
 * 2026-12-04: сеть Trientes (не EVM L2), удержание и ваучер — готовые модули
 * сети, своего контракта нет, 1 PLWT = 1 кВт·ч = 1000 единиц.
 *
 * В сеть ходит не сайт, а оракул — служба команды Trientes на отдельном
 * сервере. Чтобы она могла что-то сообщить, нужны две вещи, которых у нас
 * нет и которые нельзя выдумать: адрес станции в сети и хеш служебного
 * токена, который создаёт установщик оракула. Поэтому гейт требует все три
 * ответа сразу.
 *
 * Закрыто означает: терминал станции честно пишет «оплата PLWT ещё не
 * подключена», а служебный API отвечает 503. Никогда не означает «зарядку
 * нельзя оплатить»: водопад §16.6 работает без PLWT.
 */
export function plwtHoldsOpen(env: Env = process.env): boolean {
  return (
    env.PLWT_HOLDS === "open" &&
    Boolean(env.PLWT_STATION_ADDRESS?.trim()) &&
    Boolean(env.PLWT_ORACLE_TOKEN_SHA256?.trim())
  );
}

export function assertPlwtHoldsOpen(env: Env = process.env): void {
  if (!plwtHoldsOpen(env)) {
    throw new FeatureClosedError(
      "Оплата зарядки в PLWT ещё не подключена: нет адреса станции в сети Trientes и служебного токена оракула",
    );
  }
}

/**
 * Этап 4 единого ТЗ, шаг 2 — «сетевые и сбытовые компании покупают энергию из
 * хранилищ… Для продажи в сеть и на балансирующий рынок нужен статус
 * агрегатора (оператора виртуальной электростанции) у оператора сети в каждой
 * стране — это вторым шагом».
 *
 * Статуса нет ни в одной стране, и получить его нельзя кодом: это договор с
 * оператором сети. Поэтому гейт требует два ответа сразу — слово владельца и
 * перечень стран, где статус действительно получен.
 *
 * Закрыто означает: лот хранилища поставляется **внутри реестра**, в кошелёк
 * участника площадки, и доска с API говорят это словами. Никогда не означает
 * «энергию из хранилища продать нельзя»: внутри биржи лот работает — это шаг 1
 * того же раздела ТЗ.
 */
export function gridSalesOpen(env: Env = process.env, country?: string): boolean {
  if (env.GRID_SALES !== "open") return false;
  const countries = (env.GRID_SALES_COUNTRIES ?? "")
    .split(",")
    .map((code) => code.trim().toUpperCase())
    .filter((code) => code.length > 0);
  if (countries.length === 0) return false;
  if (country === undefined) return true;
  return countries.includes(country.trim().toUpperCase());
}

export function assertGridSalesOpen(env: Env = process.env, country?: string): void {
  if (!gridSalesOpen(env, country)) {
    throw new FeatureClosedError(
      "Продажа в сеть и на балансирующий рынок закрыта: статуса агрегатора у оператора сети нет",
    );
  }
}

/**
 * §17 — матчинг в памяти с журналом и расчётом пачками (`engine.ts`).
 *
 * Измерено 18.12 на отдельной базе: старый путь (транзакция на заявку) — 44
 * заявки в секунду, новый — 8374 при p95 26,9 мс, то есть требование §17 («от
 * 5000 заявок в секунду на зону, исполнение до 100 мс») на новом пути
 * выполняется, а на старом недостижимо.
 *
 * **Препятствие снято 18.12.** Матчер больше не держит резервы у себя: он
 * берёт удержание в строке кошелька (`wallet-holds.ts`), а свободным считается
 * `kwhBalance − heldKwh`. Это же число уважают все остальные пути расхода —
 * зарядка, перевод другу, поставка по лоту, подарок, уход к агрегатору, — так
 * что двух правд о свободном запасе больше нет. Замер с удержаниями: 10 415
 * заявок в секунду на зону, p95 31,4 мс.
 *
 * **Почему всё-таки закрыт.** Выключатель открывает владелец, и только он
 * (правило 5 playbook). Код к открытию готов; открытие — решение, а не шаг.
 *
 * Закрыто означает: биржа работает прежним путём, каждая заявка — одна
 * транзакция. Никаких «частично новый путь» не бывает: книга либо в памяти у
 * одного писателя, либо в базе. Переход между путями делает подъём матчера
 * (`adoptHolds`): он выставляет удержания под унаследованную книгу и
 * отклоняет заявки, под которыми кВт·ч уже нет.
 */
export function matchingEngineOn(env: Env = process.env): boolean {
  return env.MATCHING_ENGINE === "on";
}

export function assertMatchingEngineOn(env: Env = process.env): void {
  if (!matchingEngineOn(env)) {
    throw new FeatureClosedError(
      "Матчинг в памяти выключен: остальные пути расхода кВт·ч ещё не переведены на его резервы",
    );
  }
}

/**
 * Этап 1 единого ТЗ — «Роуминг через Hubject: Poolwatt как eMSP».
 *
 * Чтобы в системе появилась хоть одна чужая станция, нужны три вещи, и ни
 * одну из них нельзя написать кодом: ID провайдера мобильности `SK-xxx` из
 * Министерства экономики СР, договор eMSP с Hubject с доступом к тестовой
 * среде и учётные данные хаба. Поэтому гейт требует все три ответа сразу.
 *
 * ID проверяется формой (`SK-PWT`) нарочно: заглушка вроде `PROVIDER` или
 * `SK-xxx` из самого ТЗ гейт не открывает — иначе шлюз начнёт представляться
 * хабу именем, которого никто не присваивал.
 *
 * Закрыто означает: чужих станций нет вовсе, команд хабу не уходит, CDR
 * неоткуда взяться. Никогда не означает «зарядка не работает»: свои пункты
 * (§27–§35) к хабу отношения не имеют и работают без него. Арифметику гейт
 * не закрывает: тарифный движок и машина состояний сеанса (`src/lib/emsp/`)
 * ничего наружу не отправляют, и проверить их можно до договора.
 */
const EMSP_PROVIDER_ID_RE = /^[A-Z]{2}-[A-Z0-9]{3}$/;

export function hubRoamingOpen(env: Env = process.env): boolean {
  return (
    env.HUB_ROAMING === "open" &&
    EMSP_PROVIDER_ID_RE.test(env.EMSP_PROVIDER_ID?.trim() ?? "") &&
    Boolean(env.HUB_OICP_URL?.trim()) &&
    Boolean(env.HUB_OICP_TOKEN?.trim())
  );
}

export function assertHubRoamingOpen(env: Env = process.env): void {
  if (!hubRoamingOpen(env)) {
    throw new FeatureClosedError(
      "Роуминг через хаб не подключён: нет ID провайдера мобильности, договора с Hubject и учётных данных хаба",
    );
  }
}
