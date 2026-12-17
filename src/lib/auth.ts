// Auth.js v5 configuration: Credentials (User.username + User.passwordHash) and
// Taler ID (OpenID Connect, when configured). JWT sessions (no per-request DB
// lookup). Server actions read the session via `auth()`; Next route handlers
// import { GET, POST } from "@/lib/auth"' export.
//
// No PrismaAdapter: it would create users without the mandatory username and
// store provider tokens. The signIn callback below finds, creates or links the
// local user itself (src/lib/talerid/resolve-user.ts).

import NextAuth, { CredentialsSignin, type DefaultSession } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { prisma } from "@/lib/prisma";
import type { CredentialsRefusal } from "@/lib/two-factor/credentials";
import { signInWithPassword } from "@/lib/two-factor/sign-in";
import { TALERID_OUTCOME, recordLoginEvent } from "@/lib/audit/login-events";
import { currentRequestMeta } from "@/lib/audit/request-meta";
import {
  TALERID_PROVIDER_ID,
  talerIdProvider,
  toTalerIdClaims,
  type TalerIdProfile,
} from "@/lib/talerid/config";
import { TALERID_REFUSAL_CODE } from "@/lib/talerid/errors";
import { takeLinkIntent } from "@/lib/talerid/link-intent-cookie";
import { findTalerIdUser, resolveTalerIdUser } from "@/lib/talerid/resolve-user";
import {
  issueSessionToken,
  refreshSessionToken,
} from "@/lib/account-state/session-token";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      username: string;
      role: "USER" | "ADMIN";
      hasEmail: boolean;
    } & DefaultSession["user"];
  }
  // Set by Credentials.authorize(). A Taler ID sign-in starts from the provider
  // profile, which has none of these; the jwt callback reads the local user.
  interface User {
    username?: string;
    role?: "USER" | "ADMIN";
    hasEmail?: boolean;
  }
}

// The JWT type augmentation lives under "@auth/core/jwt" in Auth.js v5 (the
// core module is what holds the runtime types; "next-auth/jwt" is a re-export
// that doesn't expose the augmentation slot in this beta).
declare module "@auth/core/jwt" {
  interface JWT {
    userId: string;
    username: string;
    role: "USER" | "ADMIN";
    hasEmail: boolean;
    /**
     * Версия выданных токенов на момент выписки. Сверяется с `User.tokenVersion`
     * на каждом запросе; токен, выписанный до появления поля, версии не несёт и
     * считается нулевым — см. `src/lib/account-state/account-state.ts`.
     */
    tokenVersion: number;
  }
}

/**
 * Отказ из-за второго фактора §47, а не из-за пароля.
 *
 * Auth.js доносит до места вызова `signIn()` только `code` ошибки класса
 * `CredentialsSignin` — отсюда и этот класс: по нему форма понимает, спросить
 * код или сказать «неверный ник или пароль».
 */
export class SecondFactorSignin extends CredentialsSignin {
  constructor(public reason: Exclude<CredentialsRefusal, "invalid">) {
    super(reason);
    this.code = reason;
  }
}

const talerId = talerIdProvider();

export const { handlers, auth, signIn, signOut } = NextAuth({
  // We sit behind nginx in production; Auth.js v5 rejects the forwarded host
  // unless told to trust the reverse-proxy chain. Equivalent to setting
  // AUTH_TRUST_HOST=true but kept in code so a missing env var doesn't break
  // the whole sign-in flow silently.
  trustHost: true,
  session: { strategy: "jwt", maxAge: 60 * 60 * 24 * 30 },  // 30-day rolling
  pages: {
    signIn: "/login",
    error: "/login",
  },
  providers: [
    Credentials({
      credentials: {
        username: { label: "Username", type: "text" },
        password: { label: "Password", type: "password" },
        // §47 — the second factor, when the account has one. Empty on the
        // first submit: the form does not know yet whether to ask.
        code: { label: "Code", type: "text" },
      },
      async authorize(raw, request) {
        // ред. 7 §1 — каждая попытка входа формой пишет строку журнала входов.
        const outcome = await signInWithPassword(raw, { method: "password", headers: request.headers });
        if (outcome.ok) return outcome.user;
        // A flat null would tell the form only "wrong username or password",
        // and it has to be able to ask for a code instead. CredentialsSignin
        // carries a code through Auth.js to the sign-in call site.
        if (outcome.reason !== "invalid") throw new SecondFactorSignin(outcome.reason);
        return null;
      },
    }),
    ...(talerId ? [talerId] : []),
  ],
  callbacks: {
    async signIn({ account, profile }): Promise<boolean | string> {
      if (account?.provider !== TALERID_PROVIDER_ID) return true;

      // Link only when the person signed in right now is the one who asked to.
      const intendedUserId = await takeLinkIntent();
      const currentUserId = intendedUserId ? (await auth())?.user?.id : undefined;
      const linkToUserId =
        intendedUserId && intendedUserId === currentUserId ? intendedUserId : undefined;

      const result = await resolveTalerIdUser(
        toTalerIdClaims(profile as unknown as TalerIdProfile),
        { linkToUserId },
      );
      if (result.ok) return true;
      // ред. 7 §1 — отказ Taler ID на входе. Исход — по причине отказа, а не
      // «учётки нет» на любой отказ (ревью 7b, Б8). Ника здесь не вводили:
      // login пустой. Отказ привязки из настроек — не попытка входа, его не пишем.
      if (!linkToUserId) {
        await recordLoginEvent({
          method: "talerid",
          outcome: TALERID_OUTCOME[result.reason],
          userId: null,
          typedLogin: null,
          ...(await currentRequestMeta()),
        });
      }
      // Returning a path makes Auth.js redirect there instead of signing in.
      return `${linkToUserId ? "/me/settings" : "/login"}?error=${TALERID_REFUSAL_CODE[result.reason]}`;
    },
    async jwt({ token, user, account }) {
      // user is only present on initial sign-in; afterwards the token is
      // rehydrated from the database on every single request — see
      // `refreshSessionToken`. Этот запрос в базу на каждом запросе к сайту —
      // цена того, что блокировка, смена пароля и смена роли действуют сразу,
      // а не через 30 суток. Решение владельца от 2026-12-16.
      if (!user) return refreshSessionToken(token);

      if (account?.provider === TALERID_PROVIDER_ID) {
        const local = await findTalerIdUser(account.providerAccountId);
        if (!local) throw new Error("[talerid] signed in without a linked account");
        token.sub = local.id;
        token.name = local.name ?? local.username;
        token.userId = local.id;
        token.username = local.username;
        token.role = local.role;
        token.hasEmail = local.email != null;
        // Выписка, а не сверка: версию токен ещё не несёт, и сверять её не с
        // чем — см. `issueSessionToken`. Сверка начинается со следующего запроса.
        const issued = await issueSessionToken(token);
        // ред. 7 §1 — вход через Taler ID: удачный или отказ закрытой учётке.
        await recordLoginEvent({
          method: "talerid",
          outcome: issued ? "ok" : "blocked",
          userId: local.id,
          ...(await currentRequestMeta()),
        });
        return issued;
      }

      // authorize() always sets these, so the assertions hold for Credentials.
      token.userId = user.id!;
      token.username = user.username!;
      token.role = user.role!;
      token.hasEmail = user.hasEmail!;
      // Тоже выписка: пароль уже проверен, остаётся взять версию из базы.
      return issueSessionToken(token);
    },
    session({ session, token }) {
      session.user.id = token.userId;
      session.user.username = token.username;
      session.user.role = token.role;
      session.user.hasEmail = token.hasEmail;
      return session;
    },
  },
});
