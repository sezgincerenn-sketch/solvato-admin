// Meydan okuma bağlantısı (solvato-ios docs/ozellikler/meydan-okuma-baglantisi.md): /m/KOD ve /g telefon ve tablette
// doğrudan mağazaya yönlenir; başka cihazda sayfa (HTML, betik yok, dış kaynak yok, mağaza düğmeleri), /.well-known/ dosyaları (doğru içerik türü ve
// içerik) ve sunucunun hiçbir tabloya yazmaması.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { APP_STORE_URL, PLAY_URL, displayCode, platform, storeFirst } from "../src/links";
import { type Ctx, setup } from "./helpers";

let c: Ctx;
beforeEach(async () => {
  c = await setup();
});

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
const WHATSAPP = "WhatsApp/2.24.1 A";

async function get(path: string, ua = WINDOWS, method = "GET") {
  return handle(
    new Request("https://solvato.solfado.workers.dev" + path, {
      method,
      headers: { "user-agent": ua, "cf-connecting-ip": "203.0.113.9" },
    }),
    c.env,
    c.deps,
  );
}

/** Bütün tabloların satır sayısı */
function counts() {
  const tables = c.db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
  return Object.fromEntries(
    tables.map((t) => [t.name, (c.db.raw.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get() as { n: number }).n]),
  );
}

describe("telefon ve tablet: doğrudan mağaza", () => {
  it("iPhone, iPad ve Mac App Store'a; Android Google Play'e (302, sayfa yok)", async () => {
    for (const [ua, store] of [
      [IPHONE, APP_STORE_URL],
      [IPAD, APP_STORE_URL],
      [ANDROID, PLAY_URL],
    ]) {
      for (const path of ["/m/ABCD-EFGH", "/m/abcd-efgh/", "/m", "/g", "/g/"]) {
        const res = await get(path, ua);
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe(store);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(await res.text()).toBe("");
      }
    }
    expect((await get("/m/ABCD-EFGH", IPHONE, "HEAD")).status).toBe(302);
  });

  it("cihaz ayrımı", () => {
    expect(platform(IPHONE)).toBe("apple");
    expect(platform(IPAD)).toBe("apple");
    expect(platform(ANDROID)).toBe("google");
    expect(platform(WINDOWS)).toBe("other");
    expect(platform(WHATSAPP)).toBe("other");
    expect(platform("")).toBe("other");
  });
});

describe("başka cihaz: GET /m/KOD sayfası", () => {
  it("200, HTML; kod büyük harflerle, iki mağaza düğmesi, açıklama", async () => {
    const res = await get("/m/abcd-efgh");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const body = await res.text();
    expect(body).toContain("Sana bir meydan okuma geldi!");
    expect(body).toContain('<p class="code">ABCD-EFGH</p>');
    expect(body).toContain(`href="${APP_STORE_URL}"`);
    expect(body).toContain(`href="${PLAY_URL}"`);
    expect(body).toContain("App Store'dan indir");
    expect(body).toContain("Google Play'den indir");
    expect(body).toContain("Uygulamayı yükledikten sonra bu bağlantıya tekrar dokun ya da kodu Oyunlar &gt; Arkadaşına meydan oku'ya yaz.");
    // Önizleme için başlık ve açıklama etiketi; resim yok
    expect(body).toContain('<meta property="og:title" content="Sana bir meydan okuma geldi!">');
    expect(body).toContain('<meta property="og:description"');
    expect(body).not.toContain("og:image");
  });

  it("betik yok, dış kaynak yok, çerez yok; tarayıcı betik çalıştırmasın diye CSP", async () => {
    const res = await get("/m/ABCD-EFGH");
    const body = await res.text();
    expect(body).not.toMatch(/<script|<link|<img|<iframe|src=|@import|url\(/i);
    // Sayfadaki adresler yalnız iki mağaza
    expect(body.match(/https?:\/\/[^"'\s<)]+/g)?.sort()).toEqual([APP_STORE_URL, PLAY_URL].sort());
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("content-security-policy")).not.toContain("script-src");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("bağlantı önizlemesi (WhatsApp) sayfayı alır; App Store önde", async () => {
    const b = await (await get("/m/ABCD-EFGH", WHATSAPP)).text();
    expect(b).toContain('<meta property="og:title" content="Sana bir meydan okuma geldi!">');
    expect(b.indexOf(APP_STORE_URL)).toBeLessThan(b.indexOf(PLAY_URL));
    expect(storeFirst(ANDROID)).toBe("google");
    expect(storeFirst(WINDOWS)).toBe("apple");
  });

  it("kod süzülür: tiresiz, küçük harf, fazladan /, zararlı karakter", async () => {
    expect(displayCode("abcdefgh")).toBe("ABCD-EFGH");
    expect(displayCode("ab")).toBe("AB");
    expect(displayCode("ABCD-EFGH-XYZ")).toBe("ABCD-EFGH");
    expect(displayCode("%3Cscript%3E")).toBe("SCRI-PT");
    expect(displayCode("%E0%A4%A")).toBe("E0A4-A");
    const b = await (await get("/m/%3Cb%3Ex%22onload%3D1/")).text();
    expect(b).toContain('<p class="code">BXON-LOAD</p>');
    expect(b).not.toContain("<b>");
    expect((await get("/m/abcd-efgh/")).status).toBe(200);
    // Kodsuz: kutu yok, sayfa yine açılır
    const empty = await (await get("/m/")).text();
    expect(empty).toMatch(/og:title" content="Solfado(&#39;|')da meydan okuma"/);
    expect(empty).toContain("Aynı soruları çözün, sonuçları karşılaştırın.");
    expect(empty).not.toContain("Sana bir meydan okuma geldi!");
    expect(empty).not.toContain("kodu Oyunlar");
    expect((await get("/m")).status).toBe(200);
    expect(empty).not.toContain('class="code"');
    // Başka yol bağlantı sayılmaz
    expect((await get("/m/ABCD/EFGH")).status).toBe(404);
    expect((await get("/mx/ABCD")).status).toBe(404);
  });

  it("yalnız GET ve HEAD", async () => {
    expect((await get("/m/ABCD-EFGH", WINDOWS, "HEAD")).status).toBe(200);
    expect((await get("/m/ABCD-EFGH", WINDOWS, "POST")).status).toBe(404);
  });
});

describe("başka cihaz: GET /g sayfası", () => {
  it("günün meydan okuması sayfası", async () => {
    const res = await get("/g");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const body = await res.text();
    expect(body).toContain("<h1>Günün meydan okuması</h1>");
    expect(body).toContain("<title>Günün meydan okuması · Solfado</title>");
    expect(body).not.toContain('class="code"');
    expect((await get("/g/")).status).toBe(200);
  });
});

describe("/.well-known/", () => {
  it("apple-app-site-association: JSON, yalnız /m/* ve /g", async () => {
    const res = await get("/.well-known/apple-app-site-association");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({
      applinks: {
        details: [{ appIDs: ["TEAM123.com.solvato.app"], components: [{ "/": "/m/*" }, { "/": "/g" }, { "/": "/g/" }] }],
      },
    });
  });

  it("assetlinks.json: parmak izi yoksa boş liste; varsa paket ve parmak izi", async () => {
    let res = await get("/.well-known/assetlinks.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual([]);
    const fp = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, "0")).join(":");
    c.env.ANDROID_CERT_SHA256 = ` ${fp} , bozuk`;
    res = await get("/.well-known/assetlinks.json");
    expect(await res.json()).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: { namespace: "android_app", package_name: "com.solvato.app", sha256_cert_fingerprints: [fp.toUpperCase()] },
      },
    ]);
  });
});

describe("kayıt yok", () => {
  it("sayfalar ve dosyalar hiçbir tabloya yazmaz, dışarıya istek atmaz", async () => {
    const before = counts();
    for (const p of ["/m/ABCD-EFGH", "/m/x", "/g", "/.well-known/apple-app-site-association", "/.well-known/assetlinks.json"]) {
      await get(p);
      await get(p, ANDROID);
    }
    expect(counts()).toEqual(before);
    expect(c.calls).toEqual([]);
  });

  it("istek sınırı bu yollara da uygulanır", async () => {
    c.env.RATE = { limit: async () => ({ success: false }) };
    expect((await get("/m/ABCD-EFGH")).status).toBe(429);
    expect((await get("/g")).status).toBe(429);
  });
});
