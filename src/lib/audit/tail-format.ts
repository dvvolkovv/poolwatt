// Строки `scripts/audit-tail.ts` — ред. 7 §4: последние N записей журналов для
// команды Trientes. Ничего секретного: логин — три знака и звёздочки, адрес —
// маской /24 (у IPv6 — первые три группы, /48), «до» и «после» не печатаются
// вовсе — в них бывает почта.

/** «bio***»: три знака, дальше звёздочки. Короче трёх — всё звёздочками. */
export function maskLogin(login: string | null | undefined): string {
  if (!login) return "—";
  const chars = Array.from(login);
  return chars.length <= 3 ? "***" : `${chars.slice(0, 3).join("")}***`;
}

/** 203.0.113.57 → 203.0.113.0/24; 2001:db8:1:2::5 → 2001:db8:1::/48. */
export function maskAddress(address: string | null | undefined): string {
  if (!address) return "—";
  const v4 = address.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (address.includes(":")) {
    const groups = address.split("::")[0].split(":").filter(Boolean).slice(0, 3);
    return `${groups.join(":")}::/48`;
  }
  return "?";
}

/** Подпись действующего лица: учётка — маской ника, скрипт — как есть. */
export function maskActor(actor: string, usernames: Map<string, string>): string {
  if (actor.startsWith("script:") || actor === "system" || actor.startsWith("ops:")) return actor;
  const name = usernames.get(actor);
  return name ? maskLogin(name) : "id:" + actor.slice(0, 6) + "…";
}

export type TailLogin = {
  at: Date;
  username: string | null;
  login: string | null;
  method: string;
  outcome: string;
  ip: string | null;
};

export type TailAction = {
  at: Date;
  source: "admin" | "access";
  actor: string;
  action: string;
  targetType: string;
  ip: string | null;
};

const stamp = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ") + "Z";

export function formatLoginLine(row: TailLogin): string {
  // «<не ник>» — уже не ник; маскировать нечего, печатаем как есть.
  // Учётки нет — в строке только пометка («<не ник>» или «<вид ника>»), её и печатаем (ревью 7b, Б7).
  const who = row.username ? maskLogin(row.username) : row.login?.startsWith("<") ? row.login : maskLogin(row.login);
  return `${stamp(row.at)}  вход      ${row.method.padEnd(8)} ${row.outcome.padEnd(28)} ${who.padEnd(10)} ${maskAddress(row.ip)}`;
}

export function formatActionLine(row: TailAction, usernames: Map<string, string>): string {
  const journal = row.source === "admin" ? "админ" : "права";
  return `${stamp(row.at)}  ${journal.padEnd(8)}  ${row.action.padEnd(28)} ${row.targetType.padEnd(22)} ${maskActor(row.actor, usernames).padEnd(24)} ${maskAddress(row.ip)}`;
}
