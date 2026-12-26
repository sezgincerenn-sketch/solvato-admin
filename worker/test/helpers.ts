// Test yardımcıları: D1 yerine node:sqlite (aynı SQL, aynı göç dosyası), sahte Apple (testte üretilen
// anahtarla imzalı bildirimler), eski sürümle açılmış hesap, ayarlanabilir saat ve dış istek kaydı.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { b64url, randomToken, seal, sha256Hex } from "../src/crypto";
import type { DB, Deps, Env, Stmt } from "../src/env";
import { APPLE_KEYS, APPLE_REVOKE, APPLE_TOKEN, clearKeyCache } from "../src/providers";

// Vite "node:sqlite"i tanımıyor; Node'un kendi yükleyicisiyle
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
type DatabaseSync = InstanceType<typeof DatabaseSync>;

export function memoryDB(): DB & { raw: DatabaseSync } {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  for (const f of ["0001_hesap.sql", "0002_analitik.sql", "0003_mesajlar.sql", "0004_mesaj_platform.sql", "0005_sayimlar.sql"]) {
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

export async function setup() {
  clearKeyCache();
  const apple = await rsaKey("apple1");
  const calls: { url: string; body: string }[] = [];
  let now = Date.UTC(2026, 10, 29, 12);
  const deps: Deps = {
    now: () => now,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = String(init?.body ?? "");
      calls.push({ url, body });
      const ok = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
      if (url === APPLE_KEYS) return ok({ keys: [apple.pub] });
      if (url === APPLE_TOKEN) return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      if (url === APPLE_REVOKE) return new Response(null, { status: 200 });
      return new Response("", { status: 404 });
    }) as typeof fetch,
  };
  const db = memoryDB();
  const env: Env = {
    DB: db,
    APPLE_BUNDLE_ID: "com.solvato.app",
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
    /** Eski sürümle açılmış hesap (sunucu artık hesap açmadığı için kayıtlar doğrudan yazılır); dönen: oturum anahtarı */
    async oldAccount(sub = "001234.apple", provider: "apple" | "google" = "apple", doc?: object) {
      const token = randomToken();
      const refresh = provider === "apple" ? await seal(env.TICKET_KEY, "apple_refresh", "apple-refresh-1") : null;
      const id = "u-" + provider + "-" + sub;
      db.raw.prepare("INSERT INTO users (id, created_at) VALUES (?, ?)").run(id, now);
      db.raw.prepare("INSERT INTO identities (provider, sub, user_id, apple_refresh) VALUES (?, ?, ?, ?)").run(provider, sub, id, refresh);
      db.raw.prepare("INSERT INTO sessions (token_hash, user_id, created_at, last_used_at) VALUES (?, ?, ?, ?)")
        .run(await sha256Hex(token), id, now, now);
      if (doc) db.raw.prepare("INSERT INTO docs (user_id, version, body, updated_at) VALUES (?, 3, ?, ?)").run(id, JSON.stringify(doc), now);
      return token;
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
  };
}

export type Ctx = Awaited<ReturnType<typeof setup>>;
