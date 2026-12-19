// Сообщения OICP 2.3 — только те поля, которые шлюз действительно читает и
// пишет. Полную схему Hubject мы не повторяем: лишнее поле в типе означает
// обещание, что оно где-то учтено.

/** Род тока записи о мощности. */
export type OicpPowerType = "AC_1_PHASE" | "AC_3_PHASE" | "DC" | string;

export type OicpChargingFacility = {
  PowerType?: OicpPowerType;
  /** Киловатты. */
  Power?: number;
  Voltage?: number;
  Amperage?: number;
  ChargingModes?: readonly string[];
};

export type OicpAddress = {
  /** ISO 3166-1 alpha-3 («SVK»). */
  Country?: string;
  City?: string;
  Street?: string;
  PostalCode?: string;
  HouseNum?: string;
  Floor?: string;
  Region?: string;
  /** Пояс IANA. В 2.3 необязателен и почти всегда отсутствует. */
  Timezone?: string;
};

export type OicpGeoCoordinates = {
  DecimalDegree?: { Latitude?: string | number; Longitude?: string | number };
  Google?: { Coordinates?: string };
};

export type OicpEvseDataRecord = {
  EvseID?: string;
  ChargingStationNames?: readonly { lang?: string; value?: string }[];
  ChargingPoolID?: string;
  Address?: OicpAddress;
  GeoCoordinates?: OicpGeoCoordinates;
  Plugs?: readonly string[];
  ChargingFacilities?: readonly OicpChargingFacility[];
  AuthenticationModes?: readonly string[];
  PaymentOptions?: readonly string[];
  ValueAddedServices?: readonly string[];
  Accessibility?: string;
  OpeningTimes?: unknown;
  IsOpen24Hours?: boolean;
  OperatorID?: string;
  OperatorName?: string;
  SubOperatorName?: string;
  RenewableEnergy?: boolean;
  DynamicInfoAvailable?: string;
  IsHubjectCompatible?: boolean;
  LastUpdate?: string;
  DeltaType?: string;
};

/** Состояние точки, как его называет OICP. */
export type OicpEvseStatus =
  | "Available"
  | "Reserved"
  | "Occupied"
  | "OutOfService"
  | "EvseNotFound"
  | "Unknown"
  | string;

export type OicpEvseStatusRecord = {
  EvseID?: string;
  EvseStatus?: OicpEvseStatus;
};

export type OicpAvailabilityTime = {
  /** Everyday | Workdays | Weekend | Monday … Sunday. */
  on?: string;
  Periods?: readonly { begin?: string; end?: string }[];
};

export type OicpAdditionalReference = {
  /** PARKING FEE | MINIMUM FEE | MAXIMUM FEE | FEE. */
  AdditionalReference?: string;
  AdditionalReferenceUnit?: string;
  PricePerAdditionalReferenceUnit?: number;
};

export type OicpPricingProductDataRecord = {
  ProductID?: string;
  /** HOUR | KILOWATT_HOUR | MINUTE. */
  ReferenceUnit?: string;
  ProductPriceCurrency?: string;
  PricePerReferenceUnit?: number;
  MaximumProductChargingPower?: number;
  IsValid24hours?: boolean;
  ProductAvailabilityTimes?: readonly OicpAvailabilityTime[];
  AdditionalReferences?: readonly OicpAdditionalReference[];
};

export type OicpPricingProductData = {
  OperatorID?: string;
  OperatorName?: string;
  ProviderID?: string;
  PricingDefaultPrice?: number;
  PricingDefaultPriceCurrency?: string;
  PricingDefaultReferenceUnit?: string;
  PricingProductDataRecords?: readonly OicpPricingProductDataRecord[];
};

export type OicpEvsePricing = {
  EvseID?: string;
  ProviderID?: string;
  EvseIDProductList?: readonly string[];
};

export type OicpIdentification = {
  RFIDMifareFamilyIdentification?: { UID?: string };
  RFIDIdentification?: { UID?: string; RFID?: string; EvcoID?: string };
  QRCodeIdentification?: { EvcoID?: string; HashedPIN?: unknown; PIN?: string };
  RemoteIdentification?: { EvcoID?: string };
  PlugAndChargeIdentification?: { EvcoID?: string };
};

export type OicpChargeDetailRecord = {
  SessionID?: string;
  CPOPartnerSessionID?: string;
  EMPPartnerSessionID?: string;
  PartnerProductID?: string;
  EvseID?: string;
  Identification?: OicpIdentification;
  ChargingStart?: string;
  ChargingEnd?: string;
  SessionStart?: string;
  SessionEnd?: string;
  /** Киловатт-часы. */
  MeterValueStart?: number;
  MeterValueEnd?: number;
  MeterValueInBetween?: { meterValues?: readonly number[] };
  ConsumedEnergy?: number;
  HubOperatorID?: string;
  HubProviderID?: string;
  CalibrationLawVerificationInfo?: unknown;
};

export type OicpStatusCode = {
  Code?: string;
  Description?: string;
  AdditionalInfo?: string;
};

export type OicpAcknowledgement = {
  Result?: boolean;
  StatusCode?: OicpStatusCode;
  SessionID?: string;
  CPOPartnerSessionID?: string;
  EMPPartnerSessionID?: string;
};
