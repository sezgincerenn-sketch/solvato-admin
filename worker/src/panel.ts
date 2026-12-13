// Admin paneli (ayrı Worker: wrangler.panel.toml; solvato-ios docs/ozellikler/analitik.md "Admin paneli"). Yalnız Ceren:
// Cloudflare Access önce e-postaya gelen kodla girişi ister; Worker ayrıca Access'in imzalı belgesini doğrular (takım,
// AUD, e-posta ADMIN_EMAIL). Ayar eksikse ya da belge geçersizse hiçbir veri gösterilmez. Sayfa panel-html.ts.
// Bize yaz mesajları: liste, okundu işareti, silme (messages.ts). Değiştiren istekler `x-panel: 1` başlığı ister (başka
// siteden gönderilen form bu başlığı koyamaz).
import { type JWK, verifyRS256 } from "./crypto";
import { type Deps, type PanelEnv, defaultDeps } from "./env";
import { PANEL_HTML } from "./panel-html";
import { type Range, summary } from "./stats";
import { dayOf } from "./analytics";
import { deleteMessage, listMessages, setRead } from "./messages";

const certCache = new Map<string, { at: number; keys: JWK[] }>();

async function accessKeys(deps: Deps, url: string, refresh: boolean): Promise<JWK[]> {
  const c = certCache.get(url);
  if (c && !refresh && deps.now() - c.at < 3600_000) return c.keys;
  const res = await deps.fetch(url);
  if (!res.ok) throw new Error("Access anahtarları alınamadı");
  const keys = ((await res.json()) as { keys: JWK[] }).keys;
  certCache.set(url, { at: deps.now(), keys });
  return keys;
}

export function clearAccessCache() {
  certCache.clear();
}

/** Access belgesi geçerli ve e-posta yönetici mi */
export async function authorized(req: Request, env: PanelEnv, deps: Deps): Promise<boolean> {
  if (!env.ACCESS_TEAM || !env.ACCESS_AUD || !env.ADMIN_EMAIL) return false;
  const token = req.headers.get("cf-access-jwt-assertion");
  if (!token) return false;
  const iss = `https://${env.ACCESS_TEAM}.cloudflareaccess.com`;
  const url = iss + "/cdn-cgi/access/certs";
  let claims = await verifyRS256(token, await accessKeys(deps, url, false));
  if (!claims) claims = await verifyRS256(token, await accessKeys(deps, url, true));
  if (!claims) return false;
  const audOk = Array.isArray(claims.aud) ? claims.aud.includes(env.ACCESS_AUD) : claims.aud === env.ACCESS_AUD;
  const now = deps.now() / 1000;
  return (
    claims.iss === iss &&
    audOk &&
    typeof claims.exp === "number" &&
    claims.exp > now &&
    typeof claims.email === "string" &&
    claims.email.toLowerCase() === env.ADMIN_EMAIL.toLowerCase()
  );
}

const headers = {
  "cache-control": "no-store",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
};

export async function handlePanel(req: Request, env: PanelEnv, deps: Deps = defaultDeps): Promise<Response> {
  let ok = false;
  try {
    ok = await authorized(req, env, deps);
  } catch {
    ok = false;
  }
  if (!ok) return new Response("Yetkisiz", { status: 403, headers });
  const url = new URL(req.url);
  if (req.method === "GET" && url.pathname === "/") {
    return new Response(PANEL_HTML, {
      headers: {
        ...headers,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
      },
    });
  }
  if (req.method === "GET" && url.pathname === "/api/summary") {
    const days = [7, 30, 90, 365].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 30;
    const formParam = url.searchParams.get("form");
    const form: Range["form"] = formParam === "phone" || formParam === "tablet" ? formParam : "all";
    const today = dayOf(Math.floor(deps.now() / 1000));
    const from = dayOf(Math.floor(deps.now() / 1000) - (days - 1) * 86400);
    const platformParam = url.searchParams.get("platform");
    const platform: NonNullable<Range["platform"]> = platformParam === "ios" || platformParam === "android" ? platformParam : "all";
    const body = await summary(env.DB, { from, to: today, form, platform });
    return new Response(JSON.stringify(body), { headers: { ...headers, "content-type": "application/json; charset=utf-8" } });
  }
  if (url.pathname === "/api/messages" && req.method === "GET") {
    return new Response(JSON.stringify({ messages: await listMessages(env.DB) }), {
      headers: { ...headers, "content-type": "application/json; charset=utf-8" },
    });
  }
  const m = /^\/api\/messages\/(\d{1,15})(\/read)?$/.exec(url.pathname);
  if (m) {
    if (req.headers.get("x-panel") !== "1") return new Response("Yetkisiz", { status: 403, headers });
    const id = Number(m[1]);
    let done: boolean | null = null;
    if (m[2] && req.method === "POST") {
      let read = true;
      try {
        read = ((await req.json()) as { read?: unknown }).read !== false;
      } catch {
        read = true;
      }
      done = await setRead(env.DB, id, read);
    } else if (!m[2] && req.method === "DELETE") {
      done = await deleteMessage(env.DB, id);
    }
    if (done !== null) return new Response(null, { status: done ? 204 : 404, headers });
  }
  return new Response("Bulunamadı", { status: 404, headers });
}

export default {
  fetch(req: Request, env: PanelEnv): Promise<Response> {
    return handlePanel(req, env);
  },
};
