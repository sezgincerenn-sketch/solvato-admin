// 60 günlük geçiş (solvato-ios docs/ozellikler/veri-kullanici-hesabinda.md "Sunucu ve geçiş"): yeni hesap açılmaz, belge
// yazılmaz; eski hesabın belgesi okunur ve hesap silinir. Geçişte Apple'daki izne dokunulmaz, gerçek silmede kaldırılır.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { type Ctx, setup } from "./helpers";

const BASE = "https://solvato.example.workers.dev";
const DOC = { format: 1, epoch: 0, devices: { a: { totalPoints: 40 } }, settings: {}, daily: {} };
let c: Ctx;
beforeEach(async () => {
  c = await setup();
});

async function call(method: string, path: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = "Bearer " + token;
  const res = await handle(new Request(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), c.env, c.deps);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const count = (t: string) => Number((c.db.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
const all = () => ["users", "identities", "sessions", "docs"].map(count);
const revoked = () => c.calls.filter((x) => x.url.includes("/auth/revoke"));

describe("Yeni kayıt yok", () => {
  it("giriş ve hesap açma hata döner; hiçbir şey saklanmaz, Apple/Google'a istek gitmez", async () => {
    for (const p of ["/auth/apple", "/auth/google", "/account"]) {
      expect((await call("POST", p, { identityToken: "x", idToken: "x", code: "x", ticket: "x" })).status).toBe(503);
    }
    expect(all()).toEqual([0, 0, 0, 0]);
    expect(c.calls).toEqual([]);
  });

  it("PUT /sync kaydetmez ve hata döner; belge olduğu gibi kalır", async () => {
    const s = await c.oldAccount("u", "apple", DOC);
    expect((await call("PUT", "/sync", { version: 3, doc: { format: 1, yeni: true } }, s)).status).toBe(503);
    expect((await call("GET", "/sync", undefined, s)).body).toEqual({ version: 3, doc: DOC });
    expect((await call("PUT", "/sync", { version: 0, doc: DOC })).status).toBe(401);
  });

  it("kaldırılan web silme yolu 404", async () => {
    expect((await call("POST", "/web/delete", {})).status).toBe(404);
  });
});

describe("Geçiş", () => {
  it("belge okunur; geçiş silmesi bütün kayıtları siler, Apple iznine dokunmaz; öteki cihaz 401 alır", async () => {
    const s = await c.oldAccount("u", "apple", DOC);
    expect((await call("GET", "/sync", undefined, s)).body.doc).toEqual(DOC);
    expect((await call("DELETE", "/account/moved", undefined, s)).status).toBe(204);
    expect(all()).toEqual([0, 0, 0, 0]);
    expect(revoked()).toEqual([]);
    expect((await call("GET", "/sync", undefined, s)).status).toBe(401);
    expect((await call("DELETE", "/account/moved", undefined, s)).status).toBe(401);
  });

  it("belgesiz hesap: sürüm 0", async () => {
    const s = await c.oldAccount("g", "google");
    expect((await call("GET", "/sync", undefined, s)).body).toEqual({ version: 0, doc: null });
  });

  it("gerçek silmede Apple'daki bağlantı kaldırılır; başka kullanıcının kayıtlarına dokunulmaz", async () => {
    const a = await c.oldAccount("a", "apple", DOC);
    const b = await c.oldAccount("b", "google", DOC);
    expect((await call("DELETE", "/account", undefined, a)).status).toBe(204);
    expect(new URLSearchParams(revoked()[0].body).get("token")).toBe("apple-refresh-1");
    expect(all()).toEqual([1, 1, 1, 1]);
    expect((await call("GET", "/sync", undefined, b)).body.doc).toEqual(DOC);
  });

  it("oturumsuz ya da uydurma anahtar 401", async () => {
    for (const [m, p] of [["GET", "/sync"], ["DELETE", "/account"], ["DELETE", "/account/moved"]]) {
      expect((await call(m, p)).status).toBe(401);
      expect((await call(m, p, undefined, "uydurma")).status).toBe(401);
    }
  });
});

describe("Apple bildirimleri", () => {
  it("izin kaldırılınca oturumlar silinir, hesap kalır; Apple hesabı silinince her şey silinir", async () => {
    await c.oldAccount("u1", "apple", DOC);
    expect((await call("POST", "/apple/notifications", { payload: await c.appleNotification("consent-revoked", "u1") })).status).toBe(200);
    expect(all()).toEqual([1, 1, 0, 1]);
    await call("POST", "/apple/notifications", { payload: await c.appleNotification("account-delete", "u1") });
    expect(all()).toEqual([0, 0, 0, 0]);
  });

  it("imzasız ya da bozuk bildirim reddedilir", async () => {
    await c.oldAccount("u1");
    expect((await call("POST", "/apple/notifications", { payload: "a.b.c" })).status).toBe(400);
    expect((await call("POST", "/apple/notifications", null)).status).toBe(400);
    expect(count("users")).toBe(1);
  });
});

describe("Genel", () => {
  it("kurulum kontrolü: Apple anahtarı geçerli, değerler gösterilmez", async () => {
    expect((await call("GET", "/health")).body).toEqual({ ticketKey: true, apple: "ok" });
    c.env.APPLE_PRIVATE_KEY = undefined;
    expect((await call("GET", "/health")).body.apple).toBe("missing");
    c.env.APPLE_PRIVATE_KEY = "bozuk";
    expect((await call("GET", "/health")).body.apple).toBe("invalid_key");
  });

  it("bilinmeyen yol 404; istek sınırı aşılınca 429", async () => {
    expect((await call("GET", "/yok")).status).toBe(404);
    c.env.RATE = { limit: async () => ({ success: false }) };
    expect((await call("GET", "/sync")).status).toBe(429);
  });
});
