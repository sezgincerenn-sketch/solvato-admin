// Hesap sunucusu (hesap-api.md): Apple ve Google ile giriş, yeni kimlikte bilet (hiçbir şey saklanmadan), hesap açma,
// eşitleme (sürüm, çakışma, sınır), silme (Apple iptali dahil), Apple bildirimleri, kişisel veri saklanmaması.
import { beforeEach, describe, expect, it } from "vitest";
import { DOC_LIMIT, TICKET_TTL, handle } from "../src/index";
import { APPLE_WEB_ID, type Ctx, GOOGLE_ID, GOOGLE_REDIRECT, SITE, setup } from "./helpers";

let c: Ctx;
beforeEach(async () => {
  c = await setup();
});

const BASE = "https://solvato.example.workers.dev";

async function call(method: string, path: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = "Bearer " + token;
  const res = await handle(
    new Request(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    c.env,
    c.deps,
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const count = (table: string) => (c.db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

async function appleSignIn(sub = "001234.apple", nonce = "nonce-1") {
  return call("POST", "/auth/apple", {
    identityToken: await c.appleToken(sub, nonce),
    authorizationCode: "code-1",
    nonce,
  });
}

/** Apple ile yeni hesap aç, oturumu döndür */
async function appleAccount(sub = "001234.apple") {
  const r = await appleSignIn(sub);
  const created = await call("POST", "/account", { ticket: r.body.ticket });
  expect(created.status).toBe(201);
  return created.body.session as string;
}

describe("Apple ile giriş", () => {
  it("yeni kimlik: bilet döner, hiçbir şey saklanmaz", async () => {
    const r = await appleSignIn();
    expect(r.status).toBe(200);
    expect(typeof r.body.ticket).toBe("string");
    expect(r.body.session).toBeUndefined();
    expect(count("users") + count("identities") + count("sessions") + count("docs")).toBe(0);
  });

  it("bilet → hesap açılır; sonraki girişte oturum döner (bilet değil)", async () => {
    const s1 = await appleAccount();
    expect(s1.length).toBeGreaterThan(30);
    expect(count("users")).toBe(1);
    const again = await appleSignIn("001234.apple", "nonce-2");
    expect(again.body.session).toBeTruthy();
    expect(again.body.ticket).toBeUndefined();
    expect(count("users")).toBe(1);
  });

  it("aynı bilet iki kez kullanılırsa ikinci hesap açılmaz", async () => {
    const r = await appleSignIn();
    await call("POST", "/account", { ticket: r.body.ticket });
    const second = await call("POST", "/account", { ticket: r.body.ticket });
    expect(second.status).toBe(201);
    expect(count("users")).toBe(1);
  });

  it("yanlış nonce, yanlış alıcı, süresi geçmiş, başka anahtarla imzalı belge reddedilir", async () => {
    const bad = async (identityToken: string, nonce = "n") =>
      (await call("POST", "/auth/apple", { identityToken, authorizationCode: "x", nonce })).status;
    expect(await bad(await c.appleToken("s", "baska"), "n")).toBe(401);
    expect(await bad(await c.appleToken("s", "n", { aud: "com.baska.app" }))).toBe(401);
    expect(await bad(await c.appleToken("s", "n", { exp: 1 }))).toBe(401);
    expect(await bad(await c.appleToken("s", "n", { iss: "https://kotu.example" }))).toBe(401);
    expect(await bad(await c.signWithAppleKey({ sub: "s" }, "bilinmeyen")) ).toBe(401);
    expect(await bad("bozuk.belge")).toBe(401);
    expect(count("users")).toBe(0);
  });

  it("biletin süresi 10 dakika; bozulmuş bilet geçmez", async () => {
    const r = await appleSignIn();
    c.advance(TICKET_TTL + 1000);
    expect((await call("POST", "/account", { ticket: r.body.ticket })).status).toBe(400);
    const r2 = await appleSignIn("001234.apple", "n2");
    const t: string = r2.body.ticket;
    const tampered = t.slice(0, -2) + (t.endsWith("A") ? "BB" : "AA");
    expect((await call("POST", "/account", { ticket: tampered })).status).toBe(400);
    expect(count("users")).toBe(0);
  });

  it("Apple yenileme anahtarı şifreli saklanır; e-posta saklanmaz", async () => {
    await appleAccount();
    const row = c.db.raw.prepare("SELECT * FROM identities").get() as Record<string, string>;
    expect(row.apple_refresh).toBeTruthy();
    expect(row.apple_refresh).not.toContain("apple-refresh-1");
    const dump = JSON.stringify(c.db.raw.prepare("SELECT * FROM identities, users, sessions").all());
    expect(dump).not.toContain("privaterelay");
    expect(dump).not.toContain("@");
  });
});

describe("Google ile giriş", () => {
  it("kod (PKCE) kimlik belgesiyle değiştirilir; yeni hesap, sonra var olan hesap", async () => {
    await c.googleCode("g-code-1", "google-sub-1");
    const r = await call("POST", "/auth/google", { code: "g-code-1", codeVerifier: "v", redirectUri: GOOGLE_REDIRECT });
    expect(r.body.ticket).toBeTruthy();
    const tokenCall = c.calls.find((x) => x.url.includes("oauth2.googleapis.com/token"))!;
    const form = new URLSearchParams(tokenCall.body);
    expect(form.get("code_verifier")).toBe("v");
    expect(form.get("client_secret")).toBeNull();
    expect((await call("POST", "/account", { ticket: r.body.ticket })).status).toBe(201);
    await c.googleCode("g-code-2", "google-sub-1");
    const again = await call("POST", "/auth/google", { code: "g-code-2", codeVerifier: "v", redirectUri: GOOGLE_REDIRECT });
    expect(again.body.session).toBeTruthy();
  });

  it("başka istemciye verilmiş belge ve yanlış dönüş adresi reddedilir", async () => {
    await c.googleCode("g", "s", { aud: "baska.apps.googleusercontent.com" });
    expect((await call("POST", "/auth/google", { code: "g", codeVerifier: "v", redirectUri: GOOGLE_REDIRECT })).status).toBe(401);
    await c.googleCode("g2", "s");
    expect((await call("POST", "/auth/google", { code: "g2", codeVerifier: "v", redirectUri: "evil:/cb" })).status).toBe(401);
  });

  it("Google'ın ilk adı yalnız yeni kimliğin yanıtında; bilette, veritabanında ve var olan hesap yanıtında yok", async () => {
    await c.googleCode("g-ad", "sub-ad", { given_name: "Ada", family_name: "Lovelace", name: "Ada Lovelace" });
    const r = await call("POST", "/auth/google", { code: "g-ad", codeVerifier: "v", redirectUri: GOOGLE_REDIRECT });
    expect(r.body.name).toBe("Ada");
    expect(JSON.stringify(r.body)).not.toContain("Lovelace");
    expect(r.body.ticket).not.toContain("Ada");
    await call("POST", "/account", { ticket: r.body.ticket });
    const dump = JSON.stringify(
      ["users", "identities", "sessions", "docs"].map((t) => c.db.raw.prepare(`SELECT * FROM ${t}`).all()),
    );
    expect(dump).not.toContain("Ada");
    await c.googleCode("g-ad2", "sub-ad", { given_name: "Ada" });
    const again = await call("POST", "/auth/google", { code: "g-ad2", codeVerifier: "v", redirectUri: GOOGLE_REDIRECT });
    expect(again.body.session).toBeTruthy();
    expect(again.body.name).toBeUndefined();
    // Adsız belge: alan hiç yok
    await c.googleCode("g-adsiz", "sub-adsiz");
    const noName = await call("POST", "/auth/google", { code: "g-adsiz", codeVerifier: "v", redirectUri: GOOGLE_REDIRECT });
    expect(noName.body.name).toBeUndefined();
  });

  it("Apple ve Google kimlikleri ayrı hesaplar", async () => {
    await appleAccount("ortak");
    await c.googleCode("g", "ortak");
    const r = await call("POST", "/auth/google", { code: "g", codeVerifier: "v", redirectUri: GOOGLE_REDIRECT });
    expect(r.body.ticket).toBeTruthy();
  });
});

describe("Google ile giriş (Android)", () => {
  it("kimlik belgesi doğrudan doğrulanır, kod değişimi yok; yeni hesap, sonra var olan hesap", async () => {
    const r = await call("POST", "/auth/google", { idToken: await c.googleIdToken("android-sub-1") });
    expect(r.body.ticket).toBeTruthy();
    expect(c.calls.some((x) => x.url.includes("oauth2.googleapis.com/token"))).toBe(false);
    expect((await call("POST", "/account", { ticket: r.body.ticket })).status).toBe(201);
    const again = await call("POST", "/auth/google", { idToken: await c.googleIdToken("android-sub-1") });
    expect(again.body.session).toBeTruthy();
  });

  it("aynı Google hesabı iPhone ve Android'de aynı hesaba girer", async () => {
    await c.googleCode("g-ios", "ortak-google");
    const r = await call("POST", "/auth/google", { code: "g-ios", codeVerifier: "v", redirectUri: GOOGLE_REDIRECT });
    await call("POST", "/account", { ticket: r.body.ticket });
    const a = await call("POST", "/auth/google", { idToken: await c.googleIdToken("ortak-google") });
    expect(a.body.session).toBeTruthy();
  });

  it("başka alıcı, süresi geçmiş, imzasız ya da boş belge reddedilir; web istemcisi ayarlı değilse kapalı", async () => {
    expect((await call("POST", "/auth/google", { idToken: await c.googleIdToken("s", { aud: GOOGLE_ID }) })).status).toBe(401);
    expect((await call("POST", "/auth/google", { idToken: await c.googleIdToken("s", { exp: 1 }) })).status).toBe(401);
    expect((await call("POST", "/auth/google", { idToken: "a.b.c" })).status).toBe(401);
    expect((await call("POST", "/auth/google", { idToken: "" })).status).toBe(401);
    c.env.GOOGLE_WEB_CLIENT_ID = undefined;
    expect((await call("POST", "/auth/google", { idToken: await c.googleIdToken("s") })).status).toBe(401);
  });

  it("ilk ad yalnız yeni kimliğin yanıtında", async () => {
    const r = await call("POST", "/auth/google", { idToken: await c.googleIdToken("ad-a", { given_name: "Ada", family_name: "Lovelace" }) });
    expect(r.body.name).toBe("Ada");
    expect(JSON.stringify(r.body)).not.toContain("Lovelace");
  });
});

describe("Eşitleme", () => {
  const doc = (n: number) => ({ format: 1, epoch: 0, devices: { a: { totalPoints: n } }, settings: {}, daily: {} });

  it("oturumsuz istek 401", async () => {
    expect((await call("GET", "/sync")).status).toBe(401);
    expect((await call("GET", "/sync", undefined, "uydurma")).status).toBe(401);
    expect((await call("PUT", "/sync", { version: 0, doc: doc(1) })).status).toBe(401);
  });

  it("boş hesap sürüm 0; yazınca sürüm artar; eski sürümle yazmak 409 ve güncel belge", async () => {
    const s = await appleAccount();
    expect((await call("GET", "/sync", undefined, s)).body).toEqual({ version: 0, doc: null });
    expect((await call("PUT", "/sync", { version: 0, doc: doc(10) }, s)).body).toEqual({ version: 1 });
    expect((await call("PUT", "/sync", { version: 1, doc: doc(20) }, s)).body).toEqual({ version: 2 });
    const stale = await call("PUT", "/sync", { version: 1, doc: doc(99) }, s);
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ version: 2, doc: doc(20) });
    // İki cihaz aynı anda ilk kez yazarsa biri 409 alır
    const s2 = await appleAccount("ikinci");
    expect((await call("PUT", "/sync", { version: 0, doc: doc(1) }, s2)).status).toBe(200);
    expect((await call("PUT", "/sync", { version: 0, doc: doc(2) }, s2)).status).toBe(409);
  });

  it("her kullanıcı yalnız kendi belgesini görür", async () => {
    const a = await appleAccount("a");
    const b = await appleAccount("b");
    await call("PUT", "/sync", { version: 0, doc: doc(5) }, a);
    expect((await call("GET", "/sync", undefined, b)).body.doc).toBeNull();
  });

  it("belge sınırı 512 KB; bozuk gövde 400", async () => {
    const s = await appleAccount();
    const big = { format: 1, pad: "x".repeat(DOC_LIMIT) };
    expect((await call("PUT", "/sync", { version: 0, doc: big }, s)).status).toBe(413);
    expect((await call("PUT", "/sync", { version: "1", doc: doc(1) }, s)).status).toBe(400);
    expect((await call("PUT", "/sync", { version: 0, doc: [1] }, s)).status).toBe(400);
  });
});

describe("Hesabı silme", () => {
  it("bütün kayıtlar silinir, Apple'da bağlantı kaldırılır, oturum geçersiz olur, aynı kimlikle temiz hesap", async () => {
    const s = await appleAccount();
    await call("PUT", "/sync", { version: 0, doc: { format: 1 } }, s);
    expect((await call("DELETE", "/account", undefined, s)).status).toBe(204);
    expect(count("users") + count("identities") + count("sessions") + count("docs")).toBe(0);
    const revoke = c.calls.find((x) => x.url.includes("/auth/revoke"))!;
    expect(new URLSearchParams(revoke.body).get("token")).toBe("apple-refresh-1");
    expect((await call("GET", "/sync", undefined, s)).status).toBe(401);
    const again = await appleSignIn("001234.apple", "n3");
    expect(again.body.ticket).toBeTruthy();
  });

  it("başka kullanıcının kayıtlarına dokunmaz", async () => {
    const a = await appleAccount("a");
    const b = await appleAccount("b");
    await call("PUT", "/sync", { version: 0, doc: { format: 1 } }, b);
    await call("DELETE", "/account", undefined, a);
    expect((await call("GET", "/sync", undefined, b)).body.version).toBe(1);
  });
});

describe("Sitedeki hesap silme sayfası", () => {
  const webDelete = async (body: unknown, origin = SITE) => {
    const res = await handle(
      new Request(BASE + "/web/delete", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify(body),
      }),
      c.env,
      c.deps,
    );
    return { status: res.status, cors: res.headers.get("access-control-allow-origin"), body: await res.json() };
  };

  it("Google: belge doğrulanır, hesap ve bütün kayıtları silinir; ikinci kez 'hesap yok'", async () => {
    await c.googleCode("g1", "web-google");
    const r = await call("POST", "/auth/google", { code: "g1", codeVerifier: "v", redirectUri: GOOGLE_REDIRECT });
    const s = (await call("POST", "/account", { ticket: r.body.ticket })).body.session;
    await call("PUT", "/sync", { version: 0, doc: { format: 1 } }, s);
    const d = await webDelete({ provider: "google", idToken: await c.googleIdToken("web-google") });
    expect(d).toEqual({ status: 200, cors: SITE, body: { deleted: true } });
    expect(count("users") + count("identities") + count("sessions") + count("docs")).toBe(0);
    expect((await webDelete({ provider: "google", idToken: await c.googleIdToken("web-google") })).body).toEqual({ deleted: false });
  });

  it("Apple: Services ID alıcılı belge ve nonce; Apple'daki bağlantı da kaldırılır", async () => {
    await appleAccount("web-apple");
    const tok = await c.appleToken("web-apple", "n-web", { aud: APPLE_WEB_ID });
    expect((await webDelete({ provider: "apple", idToken: tok, nonce: "baska" })).status).toBe(401);
    expect(count("users")).toBe(1);
    expect((await webDelete({ provider: "apple", idToken: tok, nonce: "n-web" })).body).toEqual({ deleted: true });
    expect(count("users")).toBe(0);
    expect(c.calls.some((x) => x.url.includes("/auth/revoke"))).toBe(true);
  });

  it("uygulamanın alıcısıyla (bundle) verilmiş Apple belgesi, başka alıcı ve bozuk belge reddedilir; kimse silinmez", async () => {
    await appleAccount("u1");
    expect((await webDelete({ provider: "apple", idToken: await c.appleToken("u1", "n"), nonce: "n" })).status).toBe(401);
    expect((await webDelete({ provider: "google", idToken: await c.googleIdToken("u1", { aud: GOOGLE_ID }) })).status).toBe(401);
    expect((await webDelete({ provider: "google", idToken: "a.b.c" })).status).toBe(401);
    expect((await webDelete({ provider: "facebook", idToken: "x" })).status).toBe(400);
    c.env.APPLE_WEB_SERVICES_ID = undefined;
    const tok = await c.appleToken("u1", "n", { aud: APPLE_WEB_ID });
    expect((await webDelete({ provider: "apple", idToken: tok, nonce: "n" })).status).toBe(401);
    expect(count("users")).toBe(1);
  });

  it("CORS yalnız sitenin adresine; ön istek 204; diğer yollar CORS başlığı almaz", async () => {
    const pre = await handle(
      new Request(BASE + "/web/delete", { method: "OPTIONS", headers: { origin: SITE } }),
      c.env,
      c.deps,
    );
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-methods")).toBe("POST");
    const other = await webDelete({ provider: "google", idToken: "a.b.c" }, "https://kotu.example");
    expect(other.cors).toBeNull();
    const health = await handle(new Request(BASE + "/health", { headers: { origin: SITE } }), c.env, c.deps);
    expect(health.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("Apple bildirimleri", () => {
  it("izin kaldırılınca oturumlar silinir, hesap kalır; Apple hesabı silinince her şey silinir", async () => {
    const s = await appleAccount("u1");
    const p1 = await c.appleNotification("consent-revoked", "u1");
    expect((await call("POST", "/apple/notifications", { payload: p1 })).status).toBe(200);
    expect((await call("GET", "/sync", undefined, s)).status).toBe(401);
    expect(count("users")).toBe(1);
    const p2 = await c.appleNotification("account-delete", "u1");
    await call("POST", "/apple/notifications", { payload: p2 });
    expect(count("users")).toBe(0);
  });

  it("imzasız bildirim reddedilir", async () => {
    await appleAccount("u1");
    expect((await call("POST", "/apple/notifications", { payload: "a.b.c" })).status).toBe(400);
    expect(count("users")).toBe(1);
  });
});

describe("Genel", () => {
  it("kurulum kontrolü: Apple anahtarı geçerli, değerler gösterilmez", async () => {
    const r = await call("GET", "/health");
    expect(r.body).toEqual({ ticketKey: true, google: true, googleAndroid: true, appleWeb: true, apple: "ok" });
    c.env.APPLE_PRIVATE_KEY = undefined;
    expect((await call("GET", "/health")).body.apple).toBe("missing");
    c.env.APPLE_PRIVATE_KEY = "bozuk";
    expect((await call("GET", "/health")).body.apple).toBe("invalid_key");
  });

  it("bilinmeyen yol 404; istek sınırı aşılınca 429", async () => {
    expect((await call("GET", "/yok")).status).toBe(404);
    c.env.RATE = { limit: async () => ({ success: false }) };
    expect((await call("POST", "/auth/apple", {})).status).toBe(429);
  });

  it("şemada kişisel veri alanı yok", () => {
    const cols = ["users", "identities", "sessions", "docs"].flatMap((t) =>
      (c.db.raw.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((x) => x.name),
    );
    for (const w of ["email", "name", "ip", "birth", "year", "device"]) {
      expect(cols.filter((x) => x.toLowerCase().includes(w))).toEqual([]);
    }
  });
});
