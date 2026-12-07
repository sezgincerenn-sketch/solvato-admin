// Test yardımcıları: D1 yerine node:sqlite (aynı SQL, aynı göç dosyası), sahte Apple ve Google (testte üretilen
// anahtarlarla imzalı kimlik belgeleri), ayarlanabilir saat ve dış istek kaydı.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { b64url, sha256Hex } from "../src/crypto";
import type { DB, Deps, Env, Stmt } from "../src/env";
import { APPLE_KEYS, APPLE_REVOKE, APPLE_TOKEN, GOOGLE_KEYS, GOOGLE_TOKEN, clearKeyCache } from "../src/providers";

// Vite "node:sqlite"i tanımıyor; Node'un kendi yükleyicisiyle
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
type DatabaseSync = InstanceType<typeof DatabaseSync>;

export function memoryDB(): DB & { raw: DatabaseSync } {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  for (const f of ["0001_hesap.sql", "0002_analitik.sql", "0003_mesajlar.sql", "0004_mesaj_platform.sql"]) {
    raw.exec(readFileSync(new URL("../migrations/" + f, import.meta.url), "utf8"));
  }
  const stmt = (sql: string, values: unknown[] = []): Stmt => ({
    bind: (...v) => stmt(sql, v),
    first: async <T>() => (raw.prepare(sql).get(...(values as never[])) as T) ?? null,
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...(values as never[])).changes) } }),
    all: async <T>() => ({ results: raw.prepare(sql).all(...(values as never[])) as T[] }),
  });
  return {
    raw,
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      raw.exec("BEGIN");
      try {
        const out = [];
        for (const s of list) out.push(await s.run());
        raw.exec("COMMIT");
        return out;
      } catch (e) {
        raw.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

const enc = new TextEncoder();

async function rsaKey(kid: string) {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const pub = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid, alg: "RS256", use: "sig" };
  return {
    pub,
    async sign(claims: object, overrideKid = kid) {
      const h = b64url(enc.encode(JSON.stringify({ alg: "RS256", kid: overrideKid })));
      const p = b64url(enc.encode(JSON.stringify(claims)));
      const s = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, enc.encode(h + "." + p));
      return h + "." + p + "." + b64url(s);
    },
  };
}

/** .p8 biçiminde EC anahtarı (Apple istemci sırrı için) */
async function p8(): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const b64 = btoa(String.fromCharCode(...der));
  return `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----`;
}

export const GOOGLE_ID = "123-abc.apps.googleusercontent.com";
/** Android girişinin alıcısı: web istemcisi */
export const GOOGLE_WEB_ID = "456-web.apps.googleusercontent.com";
/** Sitedeki hesap silme sayfası */
export const APPLE_WEB_ID = "com.solvato.app.web";
export const SITE = "https://site.example";
export const GOOGLE_REDIRECT = "com.googleusercontent.apps.123-abc:/oauth2redirect";

export async function setup() {
  clearKeyCache();
  const apple = await rsaKey("apple1");
  const google = await rsaKey("google1");
  const calls: { url: string; body: string }[] = [];
  /** Google'ın kod → kimlik belgesi eşlemesi */
  const googleCodes = new Map<string, string>();
  let now = Date.UTC(2026, 10, 29, 12);
  const deps: Deps = {
    now: () => now,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = String(init?.body ?? "");
      calls.push({ url, body });
      const ok = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
      if (url === APPLE_KEYS) return ok({ keys: [apple.pub] });
      if (url === GOOGLE_KEYS) return ok({ keys: [google.pub] });
      if (url === APPLE_TOKEN) {
        const code = new URLSearchParams(body).get("code");
        if (code === "saglik-kontrolu") return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
        return ok({ refresh_token: "apple-refresh-1" });
      }
      if (url === APPLE_REVOKE) return new Response(null, { status: 200 });
      if (url === GOOGLE_TOKEN) {
        const code = new URLSearchParams(body).get("code") ?? "";
        const t = googleCodes.get(code);
        return t ? ok({ id_token: t }) : new Response("{}", { status: 400 });
      }
      return new Response("", { status: 404 });
    }) as typeof fetch,
  };
  const db = memoryDB();
  const env: Env = {
    DB: db,
    APPLE_BUNDLE_ID: "com.solvato.app",
    GOOGLE_CLIENT_ID: GOOGLE_ID,
    GOOGLE_WEB_CLIENT_ID: GOOGLE_WEB_ID,
    APPLE_WEB_SERVICES_ID: APPLE_WEB_ID,
    SITE_ORIGIN: SITE,
    TICKET_KEY: b64url(crypto.getRandomValues(new Uint8Array(32))),
    APPLE_TEAM_ID: "TEAM123",
    APPLE_KEY_ID: "KEY123",
    APPLE_PRIVATE_KEY: await p8(),
  };

  const sec = () => Math.floor(now / 1000);
  return {
    env,
    deps,
    db,
    calls,
    advance(ms: number) {
      now += ms;
    },
    /** Apple kimlik belgesi (nonce'un SHA-256'sı içinde) */
    async appleToken(sub: string, nonce: string, over: Record<string, unknown> = {}) {
      return apple.sign({
        iss: "https://appleid.apple.com",
        aud: "com.solvato.app",
        sub,
        iat: sec(),
        exp: sec() + 600,
        nonce: await sha256Hex(nonce),
        email: "gizli@privaterelay.appleid.com",
        ...over,
      });
    },
    async appleNotification(type: string, sub: string) {
      return apple.sign({
        iss: "https://appleid.apple.com",
        aud: "com.solvato.app",
        iat: sec(),
        exp: sec() + 600,
        sub: "com.solvato.app",
        events: JSON.stringify({ type, sub, event_time: now }),
      });
    },
    /** Google'da `code` ile alınacak kimlik belgesi */
    async googleCode(code: string, sub: string, over: Record<string, unknown> = {}) {
      googleCodes.set(
        code,
        await google.sign({
          iss: "https://accounts.google.com",
          aud: GOOGLE_ID,
          sub,
          iat: sec(),
          exp: sec() + 600,
          ...over,
        }),
      );
    },
    /** Android'in Credential Manager'dan aldığı kimlik belgesi (alıcı web istemcisi, azp Android istemcisi) */
    async googleIdToken(sub: string, over: Record<string, unknown> = {}) {
      return google.sign({
        iss: "https://accounts.google.com",
        aud: GOOGLE_WEB_ID,
        azp: "789-android.apps.googleusercontent.com",
        sub,
        iat: sec(),
        exp: sec() + 3600,
        ...over,
      });
    },
    signWithAppleKey: apple.sign,
  };
}

export type Ctx = Awaited<ReturnType<typeof setup>>;
