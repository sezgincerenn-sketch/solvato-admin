// Bize yaz mesajları (solvato-ios docs/ozellikler/kullanici-testi-revize-2.md "Sunucu sözleşmesi"): doğrulama (yalnız
// sözleşmedeki alanlar), kayıt (IP saklanmaz), IP başına dakikada 3 mesaj, 12 aydan eskilerin silinmesi, panelde
// listeleme, okundu işareti ve silme (yalnız yönetici, değiştiren istek `x-panel` başlığıyla).
import { beforeEach, describe, expect, it } from "vitest";
import { b64url } from "../src/crypto";
import type { Deps, PanelEnv } from "../src/env";
import default_, { handle } from "../src/index";
import { MESSAGE_RETENTION_DAYS, cleanupMessages } from "../src/messages";
import { clearAccessCache, handlePanel } from "../src/panel";
import { type Ctx, setup } from "./helpers";

let c: Ctx;
beforeEach(async () => {
  c = await setup();
  clearAccessCache();
});

const good = { message: "Ses gelmiyor", email: "veli@ornek.com", app: "1.0 (2042)", ios: "26.1", form: "phone" };

async function post(body: unknown, ip = "203.0.113.9") {
  const res = await handle(
    new Request("https://solvato.example.workers.dev/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": ip },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    c.env,
    c.deps,
  );
  return res.status;
}
const rows = () => c.db.raw.prepare("SELECT * FROM messages ORDER BY id").all() as Record<string, unknown>[];

describe("POST /v1/messages", () => {
  it("geçerli mesaj kaydedilir (201); IP ve başka bir şey saklanmaz", async () => {
    expect(await post({ ...good, message: "  Ses gelmiyor\nİkinci satır  " })).toBe(201);
    expect(rows()).toEqual([
      {
        id: 1,
        created_at: c.deps.now(),
        message: "Ses gelmiyor\nİkinci satır",
        email: "veli@ornek.com",
        app: "1.0 (2042)",
        ios: "26.1",
        form: "phone",
        read: 0,
        platform: "ios",
      },
    ]);
    expect(JSON.stringify(rows())).not.toContain("203.0.113.9");
  });

  it("Android'den gelen mesaj platformuyla kaydedilir; alan yoksa iOS", async () => {
    expect(await post({ ...good, ios: "15", platform: "android" })).toBe(201);
    expect(await post(good)).toBe(201);
    expect(rows().map((r) => [r.platform, r.ios])).toEqual([
      ["android", "15"],
      ["ios", "26.1"],
    ]);
  });

  it("e-posta isteğe bağlı: yok ya da boşsa null", async () => {
    const { email: _, ...noEmail } = good;
    expect(await post(noEmail)).toBe(201);
    expect(await post({ ...good, email: "  ", form: "tablet" })).toBe(201);
    expect(rows().map((r) => [r.email, r.form])).toEqual([
      [null, "phone"],
      [null, "tablet"],
    ]);
  });

  it("1000 karakter (emoji bir sayılır) kabul, 1001 değil", async () => {
    expect(await post({ ...good, message: "a".repeat(1000) })).toBe(201);
    expect(await post({ ...good, message: "🎵".repeat(1000) })).toBe(201);
    expect(await post({ ...good, message: "a".repeat(1001) })).toBe(400);
  });

  it("geçersiz gövde 400; hiçbir şey kaydedilmez", async () => {
    const bad: unknown[] = [
      "bozuk",
      [],
      { ...good, message: "   " },
      { ...good, message: 5 },
      { ...good, email: "eposta-degil" },
      { ...good, email: "a @b.com" },
      { ...good, email: "a@" + "b".repeat(253) },
      { ...good, form: "watch" },
      { ...good, platform: "web" },
      { ...good, app: "" },
      { ...good, ios: "x".repeat(33) },
      { ...good, device: "8F4E2C1A-1B2C-4D5E-8F90-123456789ABC" },
      { ...good, message: "a\u0000b" },
    ];
    for (const b of bad) expect(await post(b), JSON.stringify(b)).toBe(400);
    const { message: _, ...noMessage } = good;
    expect(await post(noMessage)).toBe(400);
    expect(rows()).toEqual([]);
  });

  it("aynı IP'den dakikada 3'ten fazla 429; anahtar IP'nin kendisi değil sayaçta kalır", async () => {
    const keys: string[] = [];
    const counts = new Map<string, number>();
    c.env.MSG_RATE = {
      async limit({ key }) {
        keys.push(key);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        return { success: counts.get(key)! <= 3 };
      },
    };
    for (let i = 0; i < 3; i++) expect(await post(good)).toBe(201);
    expect(await post(good)).toBe(429);
    expect(await post(good, "198.51.100.1")).toBe(201);
    expect(rows()).toHaveLength(4);
    expect(new Set(keys)).toEqual(new Set(["m:203.0.113.9", "m:198.51.100.1"]));
    // Diğer yollar bu sınıra girmez
    await handle(new Request("https://solvato.example.workers.dev/health"), c.env, c.deps);
    expect(keys).toHaveLength(5);
  });

  it("12 aydan eski mesajlar her gün silinir", async () => {
    expect(await post({ ...good, message: "eski" })).toBe(201);
    c.advance(10 * 86400_000);
    expect(await post({ ...good, message: "yeni" })).toBe(201);
    c.advance((MESSAGE_RETENTION_DAYS - 5) * 86400_000);
    await cleanupMessages(c.env.DB, c.deps);
    expect(rows().map((r) => r.message)).toEqual(["yeni"]);
  });

  it("günlük görev mesajları da temizler", async () => {
    c.db.raw.prepare("INSERT INTO messages (created_at, message, app, ios, form) VALUES (0, 'çok eski', '1.0', '26', 'phone')").run();
    await default_.scheduled(null, c.env);
    expect(rows()).toEqual([]);
  });
});

describe("Panel: Mesajlar", () => {
  async function panel() {
    const pair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const pub = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
    const enc = new TextEncoder();
    const sec = Math.floor(c.deps.now() / 1000);
    const h = b64url(enc.encode(JSON.stringify({ alg: "RS256", kid: "k1" })));
    const p = b64url(
      enc.encode(JSON.stringify({ iss: "https://solfado.cloudflareaccess.com", aud: ["aud-1"], exp: sec + 600, email: "solfado.destek@gmail.com" })),
    );
    const token = h + "." + p + "." + b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, enc.encode(h + "." + p)));
    const deps: Deps = {
      now: c.deps.now,
      fetch: (async () => new Response(JSON.stringify({ keys: [pub] }))) as typeof fetch,
    };
    const env: PanelEnv = { DB: c.env.DB, ACCESS_TEAM: "solfado", ACCESS_AUD: "aud-1", ADMIN_EMAIL: "solfado.destek@gmail.com" };
    return (method: string, path: string, o: { body?: unknown; panel?: boolean; auth?: boolean } = {}) =>
      handlePanel(
        new Request("https://panel.example.workers.dev" + path, {
          method,
          headers: {
            ...(o.auth === false ? {} : { "cf-access-jwt-assertion": token }),
            ...(o.panel === false ? {} : { "x-panel": "1" }),
            "content-type": "application/json",
          },
          body: o.body === undefined ? undefined : JSON.stringify(o.body),
        }),
        env,
        deps,
      );
  }
  const list = async (call: Awaited<ReturnType<typeof panel>>) =>
    ((await (await call("GET", "/api/messages")).json()) as { messages: Record<string, unknown>[] }).messages;

  it("liste en yeni önce; okundu işareti ve silme", async () => {
    const call = await panel();
    expect(await post({ ...good, message: "birinci" })).toBe(201);
    c.advance(60_000);
    expect(await post({ ...good, message: "ikinci", email: undefined })).toBe(201);
    let l = await list(call);
    expect(l.map((m) => [m.message, m.email, m.read])).toEqual([
      ["ikinci", null, 0],
      ["birinci", "veli@ornek.com", 0],
    ]);
    expect(Object.keys(l[0]).sort()).toEqual(["app", "created_at", "email", "form", "id", "ios", "message", "platform", "read"]);

    const first = l[1].id;
    expect((await call("POST", `/api/messages/${first}/read`, { body: { read: true } })).status).toBe(204);
    expect((await list(call)).find((m) => m.id === first)!.read).toBe(1);
    expect((await call("POST", `/api/messages/${first}/read`, { body: { read: false } })).status).toBe(204);
    expect((await list(call)).find((m) => m.id === first)!.read).toBe(0);

    expect((await call("DELETE", `/api/messages/${first}`)).status).toBe(204);
    l = await list(call);
    expect(l.map((m) => m.message)).toEqual(["ikinci"]);
    expect((await call("DELETE", `/api/messages/${first}`)).status).toBe(404);
    expect((await call("POST", "/api/messages/999/read", { body: { read: true } })).status).toBe(404);
  });

  it("yetkisiz ya da x-panel başlığı olmadan değiştirilemez", async () => {
    const call = await panel();
    expect(await post(good)).toBe(201);
    expect((await call("GET", "/api/messages", { auth: false })).status).toBe(403);
    expect((await call("DELETE", "/api/messages/1", { auth: false })).status).toBe(403);
    expect((await call("DELETE", "/api/messages/1", { panel: false })).status).toBe(403);
    expect((await call("POST", "/api/messages/1/read", { panel: false, body: { read: true } })).status).toBe(403);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].read).toBe(0);
  });

  it("panel sayfasında Mesajlar bölümü var", async () => {
    const call = await panel();
    const html = await (await call("GET", "/")).text();
    expect(html).toContain("<h2>Mesajlar");
    expect(html).toContain("Okundu");
    expect(html).toContain("Sil");
  });
});
