// Meydan okuma bağlantısı (solvato-ios docs/ozellikler/meydan-okuma-baglantisi.md): `/m/KOD` ve `/g` uygulama
// yüklüyse uygulamayı açar (iOS evrensel bağlantı, Android App Links); yüklü değilse telefon ve tablet doğrudan
// mağazaya yönlenir (iPhone/iPad/Mac App Store, Android Google Play; Ceren, 21 Aralık). Başka cihazlarda (bilgisayar,
// bağlantı önizlemesi yapan WhatsApp/Instagram) bu sayfa görünür: kod ve iki mağaza düğmesi. Uygulamaların bağlantıyı sahiplenmesi için `/.well-known/` dosyaları da burada.
// Sayfa betik çalıştırmaz, çerez koymaz, dış kaynak yüklemez; kodu, IP'yi, tarayıcı bilgisini ya da ziyareti hiçbir
// yere yazmaz (veritabanına dokunmaz). Mağaza düğmesinin sırası için yalnız o istekteki tarayıcı bilgisine bakılır.
import type { Env } from "./env";

export const APP_STORE_URL = "https://apps.apple.com/app/id6837820383";
export const PLAY_PACKAGE = "com.solvato.app";
export const PLAY_URL = `https://play.google.com/store/apps/details?id=${PLAY_PACKAGE}`;

/** Bağlantıdaki kod: büyük harf, harf/rakam dışı atılır, en çok 8 karakter, dördüncüden sonra tire (uygulamadaki gibi) */
export function displayCode(raw: string): string {
  let s = raw;
  try {
    s = decodeURIComponent(raw);
  } catch {
    // bozuk % dizisi: olduğu gibi süzülür
  }
  const c = s.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return c.length > 4 ? c.slice(0, 4) + "-" + c.slice(4) : c;
}

/** Tarayıcının cihazı: Android; iPhone, iPad (iPadOS Safari kendini Mac diye tanıtır) ya da Mac; başka (bilgisayar,
 *  önizleme botu). Yalnız bu istekteki tarayıcı bilgisine bakılır, saklanmaz. */
export function platform(userAgent: string): "google" | "apple" | "other" {
  if (/android/i.test(userAgent)) return "google";
  if (/iphone|ipad|ipod|macintosh/i.test(userAgent)) return "apple";
  return "other";
}

/** Sayfada önde duran mağaza düğmesi: Android'de Google Play, başka her yerde App Store */
export function storeFirst(userAgent: string): "apple" | "google" {
  return platform(userAgent) === "google" ? "google" : "apple";
}

const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function page(title: string, description: string, body: string): string {
  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title} · Solfado</title>
<meta name="description" content="${description}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:site_name" content="Solfado">
<meta property="og:type" content="website">
<meta name="theme-color" content="#2e1065">
<style>
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{background:linear-gradient(160deg,#2e1065 0%,#3b0764 100%);background-attachment:fixed;color:#f5f3ff;
font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.5;display:flex;justify-content:center;
padding:48px 20px}
main{width:100%;max-width:420px;text-align:center}
.logo{font-size:34px;font-weight:800;letter-spacing:-.02em;margin:0 0 36px}
.logo span{color:#a78bfa}
h1{font-size:26px;font-weight:800;line-height:1.25;margin:0 0 12px}
.lead{color:#ddd6fe;font-size:16px;margin:0 0 24px}
.code{display:inline-block;font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;font-size:34px;font-weight:700;
letter-spacing:.12em;background:rgba(255,255,255,.08);border:1.5px solid rgba(196,181,253,.35);border-radius:16px;
padding:14px 22px;margin:0 0 28px}
.stores{display:flex;flex-direction:column;gap:12px;margin:0 0 24px}
.btn{display:block;padding:15px 20px;border-radius:14px;font-size:17px;font-weight:700;text-decoration:none}
.primary{background:#8b5cf6;color:#fff}
.secondary{background:rgba(255,255,255,.1);color:#f5f3ff;border:1px solid rgba(255,255,255,.18)}
.hint{color:#c4b5fd;font-size:14px;margin:0}
</style>
</head>
<body><main>
<p class="logo">Solf<span>ado</span></p>
${body}
</main></body>
</html>
`;
}

function storeButtons(userAgent: string): string {
  const apple = (cls: string) => `<a class="btn ${cls}" href="${APP_STORE_URL}">App Store'dan indir</a>`;
  const google = (cls: string) => `<a class="btn ${cls}" href="${PLAY_URL}">Google Play'den indir</a>`;
  return storeFirst(userAgent) === "google"
    ? google("primary") + "\n" + apple("secondary")
    : apple("primary") + "\n" + google("secondary");
}

/** `/m/KOD`: arkadaşın meydan okuması */
export function challengePage(rawCode: string, userAgent: string): string {
  const code = displayCode(rawCode);
  // Kodsuz `/m/`: "Sonucu gönder" mesajının bağlantısı; davet değil, sonuç
  const title = code ? "Sana bir meydan okuma geldi!" : "Solfado'da meydan okuma";
  const lead = code ? "Arkadaşın Solfado'da aynı soruları çözmeni istiyor." : "Aynı soruları çözün, sonuçları karşılaştırın.";
  return page(
    title,
    code ? "Arkadaşın Solfado'da sana meydan okuyor. Aynı soruları çöz, sonuçları karşılaştırın." : lead,
    `<h1>${title}</h1>
<p class="lead">${lead}</p>
${code ? `<p class="code">${code}</p>` : ""}
<div class="stores">
${storeButtons(userAgent)}
</div>
<p class="hint">Uygulamayı yükledikten sonra bu bağlantıya tekrar dokun ya da ${code ? "kodu Oyunlar &gt; Arkadaşına meydan oku'ya yaz" : "Oyunlar &gt; Arkadaşına meydan oku'yu aç"}.</p>`,
  );
}

/** `/g`: günün meydan okuması */
export function dailyPage(userAgent: string): string {
  const title = "Günün meydan okuması";
  return page(
    title,
    "Bugün herkes Solfado'da aynı soruları çözüyor. Sen de dene, sonucunu karşılaştır.",
    `<h1>${title}</h1>
<p class="lead">Bugün herkes aynı soruları çözüyor. Sen de dene, sonucunu karşılaştır.</p>
<div class="stores">
${storeButtons(userAgent)}
</div>
<p class="hint">Uygulamayı yükledikten sonra bu bağlantıya tekrar dokun ya da Oyunlar &gt; Günün meydan okuması'nı aç.</p>`,
  );
}

/** iOS evrensel bağlantı: uygulama yalnız `/m/*` ve `/g` adreslerini sahiplenir */
export function appleAppSiteAssociation(env: Env) {
  return {
    applinks: {
      details: [
        {
          appIDs: env.APPLE_TEAM_ID ? [`${env.APPLE_TEAM_ID}.${env.APPLE_BUNDLE_ID}`] : [],
          components: [{ "/": "/m/*" }, { "/": "/g" }, { "/": "/g/" }],
        },
      ],
    },
  };
}

/** Android App Links: Play imza anahtarının SHA-256 parmak izleri (`ANDROID_CERT_SHA256`, virgülle ayrılmış) */
export function assetLinks(env: Env) {
  const prints = (env.ANDROID_CERT_SHA256 ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(s));
  if (prints.length === 0) return [];
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: PLAY_PACKAGE, sha256_cert_fingerprints: prints },
    },
  ];
}

const html = (body: string) =>
  new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Tarayıcı bilgisine göre değişir; ara bellekte tutulmaz
      "cache-control": "no-store",
      "content-security-policy": PAGE_CSP,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });

const wellKnown = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": "public, max-age=3600" },
  });

/** Uygulaması olmayan telefon/tablet: doğrudan mağaza (ara sayfa yok) */
const toStore = (where: "apple" | "google") =>
  new Response(null, {
    status: 302,
    headers: { location: where === "google" ? PLAY_URL : APP_STORE_URL, "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });

/** Bağlantı yolları; bu yollardan biri değilse null (index.ts diğer yollara bakar). Yalnız GET ve HEAD. */
export function handleLink(req: Request, env: Env): Response | null {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  const { pathname } = new URL(req.url);
  const ua = req.headers.get("user-agent") ?? "";
  if (pathname === "/.well-known/apple-app-site-association") return wellKnown(appleAppSiteAssociation(env));
  if (pathname === "/.well-known/assetlinks.json") return wellKnown(assetLinks(env));
  const m = /^\/m(?:\/([^/]*))?\/?$/.exec(pathname);
  const daily = pathname === "/g" || pathname === "/g/";
  if (!m && !daily) return null;
  const where = platform(ua);
  if (where !== "other") return toStore(where);
  return html(daily ? dailyPage(ua) : challengePage(m![1] ?? "", ua));
}
