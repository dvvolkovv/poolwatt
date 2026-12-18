import { describe, expect, it } from "vitest";

import {
  PARTICIPANT_ROLES,
  rolesFromLinks,
  type ParticipantLinks,
} from "./participants";

const NOBODY: ParticipantLinks = {
  companyTypes: [],
  hasProducerCard: false,
  hasNetwork: false,
  isContractor: false,
  isCoopMember: false,
  isStaff: false,
  isPlatform: false,
  hasHouseholdAsset: false,
};

describe("rolesFromLinks", () => {
  it("у человека без единой связи нет ни одной роли участника", () => {
    expect(rolesFromLinks(NOBODY)).toEqual([]);
  });

  it("закреплённая сеть зарядок делает владельцем сети", () => {
    expect(rolesFromLinks({ ...NOBODY, hasNetwork: true })).toEqual([
      "NETWORK_OWNER",
    ]);
  });

  it("юрлицо оператора делает владельцем сети и без закреплённой карточки", () => {
    expect(rolesFromLinks({ ...NOBODY, companyTypes: ["OPERATOR"] })).toEqual([
      "NETWORK_OWNER",
    ]);
  });

  it("производитель — и по карточке витрины, и по юрлицу", () => {
    expect(rolesFromLinks({ ...NOBODY, hasProducerCard: true })).toEqual([
      "PRODUCER",
    ]);
    expect(rolesFromLinks({ ...NOBODY, companyTypes: ["PRODUCER"] })).toEqual([
      "PRODUCER",
    ]);
  });

  it("оптовый покупатель — отдельная роль: ему продают, а не он", () => {
    expect(rolesFromLinks({ ...NOBODY, companyTypes: ["WHOLESALE"] })).toEqual([
      "WHOLESALE_BUYER",
    ]);
  });

  it("подрядчик, член кооператива и сотрудник — каждый своей связью", () => {
    expect(rolesFromLinks({ ...NOBODY, isContractor: true })).toEqual([
      "CONTRACTOR",
    ]);
    expect(rolesFromLinks({ ...NOBODY, isCoopMember: true })).toEqual([
      "COOP_MEMBER",
    ]);
    expect(rolesFromLinks({ ...NOBODY, isStaff: true })).toEqual(["STAFF"]);
  });

  it("роль платформы приходит только от права ADMIN", () => {
    expect(rolesFromLinks({ ...NOBODY, isPlatform: true })).toEqual([
      "PLATFORM",
    ]);
  });

  it("у одного человека ролей может быть сколько угодно", () => {
    const many = rolesFromLinks({
      ...NOBODY,
      companyTypes: ["PRODUCER", "OPERATOR"],
      hasNetwork: true,
      isContractor: true,
      isCoopMember: true,
      isStaff: true,
      isPlatform: true,
    });
    expect(many).toEqual([
      "NETWORK_OWNER",
      "PRODUCER",
      "CONTRACTOR",
      "COOP_MEMBER",
      "STAFF",
      "PLATFORM",
    ]);
  });

  it("роль не повторяется, когда к ней ведут две связи сразу", () => {
    const roles = rolesFromLinks({
      ...NOBODY,
      hasNetwork: true,
      companyTypes: ["OPERATOR", "OPERATOR"],
    });
    expect(roles).toEqual(["NETWORK_OWNER"]);
  });

  it("порядок ролей всегда один и тот же — перечень ядра", () => {
    const roles = rolesFromLinks({
      ...NOBODY,
      isPlatform: true,
      isStaff: true,
      hasNetwork: true,
    });
    const order = PARTICIPANT_ROLES.filter((role) => roles.includes(role));
    expect(roles).toEqual(order);
  });

  it("домохозяйство — это своя строка участника, а не любой объект", () => {
    expect(rolesFromLinks({ ...NOBODY, companyTypes: ["PRODUCER"] })).not.toContain(
      "HOUSEHOLD",
    );
    expect(rolesFromLinks({ ...NOBODY, companyTypes: ["HOUSEHOLD"] })).toEqual([
      "HOUSEHOLD",
    ]);
    expect(rolesFromLinks({ ...NOBODY, hasHouseholdAsset: true })).toEqual([
      "HOUSEHOLD",
    ]);
  });

  it("дом и производитель уживаются у одного человека", () => {
    expect(
      rolesFromLinks({ ...NOBODY, companyTypes: ["HOUSEHOLD", "PRODUCER"] }),
    ).toEqual(["PRODUCER", "HOUSEHOLD"]);
  });
});
