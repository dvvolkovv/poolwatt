// Адрес клиента в журнале — ред. 7 §1.

import { describe, expect, it } from "vitest";
import * as clientAddressModule from "./client-address";
import { clientAddress, requestClientAddress, requestUserAgent } from "./client-address";

// Петля проверяется поведением: сокет-петля — адрес из XFF, иначе — сокет.
const viaLoopback = (socket: string) => clientAddress({ socketAddress: socket, forwardedFor: "203.0.113.9" }) === "203.0.113.9";

describe("адрес клиента", () => {
  it("через nginx берётся последний элемент X-Forwarded-For, а не первый", () => {
    // Первый прислал сам клиент — он может быть чем угодно; последний дописал nginx.
    expect(
      clientAddress({ socketAddress: "127.0.0.1", forwardedFor: "10.0.0.1, 198.51.100.7, 203.0.113.57" }),
    ).toBe("203.0.113.57");
  });

  it("сокет ::1 и ::ffff:127.0.0.1 — тоже nginx", () => {
    expect(clientAddress({ socketAddress: "::1", forwardedFor: "203.0.113.57" })).toBe("203.0.113.57");
    expect(clientAddress({ socketAddress: "::ffff:127.0.0.1", forwardedFor: "1.2.3.4, 203.0.113.9" })).toBe(
      "203.0.113.9",
    );
  });

  it("запрос с подделанным XFF не с петли пишет адрес сокета", () => {
    expect(clientAddress({ socketAddress: "198.51.100.20", forwardedFor: "127.0.0.1" })).toBe("198.51.100.20");
    expect(
      clientAddress({ socketAddress: "::ffff:198.51.100.20", forwardedFor: "8.8.8.8, 203.0.113.1" }),
    ).toBe("198.51.100.20");
  });

  it("с петли без заголовка — адрес самой петли: это местный процесс", () => {
    expect(clientAddress({ socketAddress: "127.0.0.1", forwardedFor: null })).toBe("127.0.0.1");
  });

  it("мусор в последнем элементе не попадает в журнал", () => {
    expect(clientAddress({ socketAddress: "127.0.0.1", forwardedFor: "1.2.3.4, <script>" })).toBeNull();
  });

  it("IPv6 клиента пишется как есть", () => {
    expect(clientAddress({ socketAddress: "127.0.0.1", forwardedFor: "2001:db8::5" })).toBe("2001:db8::5");
  });

  it("петля — это 127.0.0.0/8 и ::1, больше ничего", () => {
    expect(viaLoopback("127.0.0.1")).toBe(true);
    expect(viaLoopback("127.8.9.10")).toBe(true);
    expect(viaLoopback("::1")).toBe(true);
    expect(viaLoopback("128.0.0.1")).toBe(false);
    expect(viaLoopback("localhost")).toBe(false);
  });

  it("наружу — только функции адреса для журнала; isLoopback не экспортируется (ревью 7b, Б4)", () => {
    expect(Object.keys(clientAddressModule).sort()).toEqual(
      ["clientAddress", "requestClientAddress", "requestMeta", "requestUserAgent"].sort(),
    );
  });

  it("запрос к сайту: сокет — петля по построению, адрес — последний элемент", () => {
    const headers = new Headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.57" });
    expect(requestClientAddress(headers)).toBe("203.0.113.57");
  });

  it("user-agent режется до 200 знаков", () => {
    const headers = new Headers({ "user-agent": "x".repeat(500) });
    expect(requestUserAgent(headers)).toHaveLength(200);
    expect(requestUserAgent(new Headers())).toBeNull();
  });
});
