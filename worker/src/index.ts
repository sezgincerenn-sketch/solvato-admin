// Solfado hesap sunucusu (solvato-ios docs/ozellikler/hesap.md, sözleşme hesap-api.md): Apple / Google ile giriş,
// hesap açma (bilet) ve silme, ilerleme belgesinin eşitlenmesi. Belgenin içi yorumlanmaz, birleştirme uygulamada.
// Anonim kullanım analitiği (analitik.md): POST /v1/events ve her gün 13 aydan eski kayıtların silinmesi (analytics.ts).
// Sitedeki hesap silme sayfası (android.md "Hesap silme"): POST /web/delete, Google ya da Apple kimlik belgesiyle.
// Bize yaz (kullanici-testi-revize-2.md): POST /v1/messages, 12 aydan eski mesajlar her gün silinir (messages.ts).
// Meydan okuma bağlantısı (meydan-okuma-baglantisi.md): GET /m/KOD, /g sayfası ve /.well-known/ dosyaları (links.ts);
// hiçbir şey kaydedilmez.
// Kişisel veri yok: e-posta, ad, doğum yılı, IP saklanmaz ve günlüğe yazılmaz.
import { cleanup, postEvents } from "./analytics";
import { handleLink } from "./links";
import { cleanupMessages, postMessage } from "./messages";
import { randomToken, seal, sha256Hex, unseal } from "./crypto";
import { type Deps, type Env, defaultDeps } from "./env";
import {
  appleKeyStatus,
  appleRefreshToken,
  appleRevoke,
  verifyApple,
  verifyAppleNotification,
  verifyAppleWeb,
  verifyGoogle,
  verifyGoogleIdToken,
} from "./providers";

/** Belge en çok 512 KB */
export const DOC_LIMIT = 512 * 1024;
/** Hesap açma bileti 10 dakika geçerli */
export const TICKET_TTL = 10 * 60 * 1000;
/** Oturum son kullanım zamanı en sık günde bir yazılır */
const TOUCH_EVERY = 24 * 3600 * 1000;

type Provider = "apple" | "google";
interface Ticket {
  p: Provider;
  s: string;
  /** Apple yenileme anahtarı (varsa) */
  r?: string;
  e: number;
}

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? {} : { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const fail = (status: number, error: string) => json(status, { error });

async function readJSON(req: Request, limit: number): Promise<Record<string, unknown> | null> {
  const text = await req.text();
  if (text.length > limit) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

// MARK: Oturum
async function newSession(env: Env, deps: Deps, userId: string): Promise<string> {
  const token = randomToken();
  const now = deps.now();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, created_at, last_used_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256Hex(token), userId, now, now)
    .run();
  return token;
}

async function authUser(req: Request, env: Env, deps: Deps): Promise<string | null> {
  const m = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  const hash = await sha256Hex(m[1]);
  const row = await env.DB.prepare("SELECT user_id, last_used_at FROM sessions WHERE token_hash = ?")
    .bind(hash)
    .first<{ user_id: string; last_used_at: number }>();
  if (!row) return null;
  if (deps.now() - row.last_used_at > TOUCH_EVERY) {
    await env.DB.prepare("UPDATE sessions SET last_used_at = ? WHERE token_hash = ?").bind(deps.now(), hash).run();
  }
  return row.user_id;
}

async function findUser(env: Env, p: Provider, sub: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT user_id FROM identities WHERE provider = ? AND sub = ?")
    .bind(p, sub)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

/** Var olan hesap → oturum; yoksa hiçbir şey saklamadan bilet */
/** `name`: Google'ın verdiği ilk ad; yalnız yeni kimliğin yanıtına konur (bilete ve veritabanına girmez) */
async function signedIn(
  env: Env,
  deps: Deps,
  p: Provider,
  sub: string,
  refresh?: () => Promise<string | null>,
  name?: string,
) {
  const user = await findUser(env, p, sub);
  if (user) return json(200, { session: await newSession(env, deps, user) });
  const t: Ticket = { p, s: sub, e: deps.now() + TICKET_TTL };
  const r = refresh ? await refresh() : null;
  if (r) t.r = r;
  const ticket = await seal(env.TICKET_KEY, "ticket", JSON.stringify(t));
  return json(200, name ? { ticket, name } : { ticket });
}

// MARK: Yollar
async function authApple(req: Request, env: Env, deps: Deps) {
  const b = await readJSON(req, 16 * 1024);
  if (!b) return fail(400, "bad_request");
  const sub = await verifyApple(env, deps, str(b.identityToken), str(b.nonce));
  if (!sub) return fail(401, "invalid_token");
  return signedIn(env, deps, "apple", sub, () => appleRefreshToken(env, deps, str(b.authorizationCode)));
}

async function authGoogle(req: Request, env: Env, deps: Deps) {
  const b = await readJSON(req, 16 * 1024);
  if (!b) return fail(400, "bad_request");
  // Android kimlik belgesini doğrudan gönderir; iOS kod + PKCE
  const g = b.idToken !== undefined
    ? await verifyGoogleIdToken(env, deps, str(b.idToken))
    : await verifyGoogle(env, deps, str(b.code), str(b.codeVerifier), str(b.redirectUri));
  if (!g) return fail(401, "invalid_token");
  return signedIn(env, deps, "google", g.sub, undefined, g.name);
}

async function createAccount(req: Request, env: Env, deps: Deps) {
  const b = await readJSON(req, 16 * 1024);
  const raw = b ? await unseal(env.TICKET_KEY, "ticket", str(b.ticket)) : null;
  if (!raw) return fail(400, "bad_ticket");
  const t = JSON.parse(raw) as Ticket;
  if (t.e < deps.now()) return fail(400, "ticket_expired");
  // Bu arada açıldıysa var olan hesap
  const existing = await findUser(env, t.p, t.s);
  if (existing) return json(201, { session: await newSession(env, deps, existing) });
  const id = randomToken();
  const refresh = t.r ? await seal(env.TICKET_KEY, "apple_refresh", t.r) : null;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (id, created_at) VALUES (?, ?)").bind(id, deps.now()),
    env.DB.prepare("INSERT INTO identities (provider, sub, user_id, apple_refresh) VALUES (?, ?, ?, ?)").bind(
      t.p,
      t.s,
      id,
      refresh,
    ),
  ]);
  return json(201, { session: await newSession(env, deps, id) });
}

/** Kullanıcının bütün kayıtları silinir; Apple'da bağlantı kaldırılır */
async function deleteUser(env: Env, deps: Deps, user: string) {
  const ids = await env.DB.prepare("SELECT apple_refresh FROM identities WHERE user_id = ? AND apple_refresh IS NOT NULL")
    .bind(user)
    .first<{ apple_refresh: string }>();
  if (ids?.apple_refresh) {
    const r = await unseal(env.TICKET_KEY, "apple_refresh", ids.apple_refresh);
    if (r) await appleRevoke(env, deps, r).catch(() => false);
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM docs WHERE user_id = ?").bind(user),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user),
    env.DB.prepare("DELETE FROM identities WHERE user_id = ?").bind(user),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user),
  ]);
}

/** Sitedeki hesap silme sayfası: tarayıcıda Google ya da Apple ile alınan kimlik belgesi doğrulanır, o kimliğin hesabı
 *  varsa silinir. Yanıt yalnız silinip silinmediği; hesap yoksa `deleted: false` (sayfa "hesap bulunamadı" der). */
async function webDelete(req: Request, env: Env, deps: Deps) {
  const b = await readJSON(req, 16 * 1024);
  if (!b) return fail(400, "bad_request");
  let p: Provider;
  let sub: string | null;
  if (b.provider === "google") {
    p = "google";
    sub = (await verifyGoogleIdToken(env, deps, str(b.idToken)))?.sub ?? null;
  } else if (b.provider === "apple") {
    p = "apple";
    sub = await verifyAppleWeb(env, deps, str(b.idToken), str(b.nonce));
  } else {
    return fail(400, "bad_request");
  }
  if (!sub) return fail(401, "invalid_token");
  const user = await findUser(env, p, sub);
  if (user) await deleteUser(env, deps, user);
  return json(200, { deleted: Boolean(user) });
}

/** Yalnız sitenin adresinden gelen tarayıcı isteğine izin (hesap silme sayfası); başka yollar CORS başlığı almaz */
function cors(env: Env, req: Request, res: Response): Response {
  const origin = req.headers.get("origin");
  if (!env.SITE_ORIGIN || origin !== env.SITE_ORIGIN) return res;
  const h = new Headers(res.headers);
  h.set("access-control-allow-origin", origin);
  h.set("access-control-allow-methods", "POST");
  h.set("access-control-allow-headers", "content-type");
  h.set("access-control-max-age", "86400");
  h.set("vary", "origin");
  return new Response(res.body, { status: res.status, headers: h });
}

async function getSync(env: Env, user: string) {
  const row = await env.DB.prepare("SELECT version, body FROM docs WHERE user_id = ?")
    .bind(user)
    .first<{ version: number; body: string }>();
  return { version: row?.version ?? 0, doc: row ? JSON.parse(row.body) : null };
}

async function putSync(req: Request, env: Env, deps: Deps, user: string) {
  const text = await req.text();
  if (text.length > DOC_LIMIT + 1024) return fail(413, "too_large");
  let b: { version?: unknown; doc?: unknown };
  try {
    b = JSON.parse(text);
  } catch {
    return fail(400, "bad_request");
  }
  if (typeof b.version !== "number" || !b.doc || typeof b.doc !== "object" || Array.isArray(b.doc)) {
    return fail(400, "bad_request");
  }
  const body = JSON.stringify(b.doc);
  if (body.length > DOC_LIMIT) return fail(413, "too_large");
  const now = deps.now();
  const res =
    b.version === 0
      ? await env.DB.prepare("INSERT OR IGNORE INTO docs (user_id, version, body, updated_at) VALUES (?, 1, ?, ?)")
          .bind(user, body, now)
          .run()
      : await env.DB.prepare("UPDATE docs SET version = version + 1, body = ?, updated_at = ? WHERE user_id = ? AND version = ?")
          .bind(body, now, user, b.version)
          .run();
  if (res.meta.changes === 0) return json(409, await getSync(env, user));
  return json(200, { version: b.version + 1 });
}

async function appleNotification(req: Request, env: Env, deps: Deps) {
  const b = await readJSON(req, 16 * 1024);
  const ev = b ? await verifyAppleNotification(env, deps, str(b.payload)) : null;
  if (!ev) return fail(400, "bad_request");
  const user = await findUser(env, "apple", ev.sub);
  if (user) {
    if (ev.type === "account-delete") {
      await deleteUser(env, deps, user);
    } else if (ev.type === "consent-revoked") {
      await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user).run();
    }
  }
  return json(200, {});
}

export async function handle(req: Request, env: Env, deps: Deps = defaultDeps): Promise<Response> {
  const { pathname } = new URL(req.url);
  if (pathname === "/web/delete") {
    if (req.method === "OPTIONS") return cors(env, req, new Response(null, { status: 204 }));
    return cors(env, req, await dispatch(req, env, deps));
  }
  return dispatch(req, env, deps);
}

async function dispatch(req: Request, env: Env, deps: Deps): Promise<Response> {
  const { pathname } = new URL(req.url);
  const route = `${req.method} ${pathname}`;

  // İstek sınırı: IP ile (anahtar saklanmaz, günlüğe yazılmaz). Kullanım verisi bu sınıra sayılmaz (okul Wi-Fi'si gibi
  // ortak ağda hesap eşitlemesini tüketmesin); onun sınırı cihaz başına (analytics.ts)
  if (env.RATE && route !== "POST /v1/events") {
    const ip = req.headers.get("cf-connecting-ip") ?? "";
    const { success } = await env.RATE.limit({ key: ip });
    if (!success) return fail(429, "rate_limited");
  }
  // Bize yaz: aynı IP'den dakikada en çok 3 mesaj (IP yalnız Cloudflare'in sayacında; saklanmaz, günlüğe yazılmaz)
  if (env.MSG_RATE && route === "POST /v1/messages") {
    const ip = req.headers.get("cf-connecting-ip") ?? "";
    const { success } = await env.MSG_RATE.limit({ key: "m:" + ip });
    if (!success) return fail(429, "rate_limited");
  }

  // Meydan okuma bağlantısı: sayfa ve /.well-known/ dosyaları (veritabanına dokunmaz)
  const link = handleLink(req, env);
  if (link) return link;

  try {
    switch (route) {
      case "POST /auth/apple":
        return await authApple(req, env, deps);
      case "POST /auth/google":
        return await authGoogle(req, env, deps);
      case "POST /account":
        return await createAccount(req, env, deps);
      case "POST /apple/notifications":
        return await appleNotification(req, env, deps);
      case "POST /v1/events":
        return await postEvents(req, env, deps);
      case "POST /v1/messages":
        return await postMessage(req, env, deps);
      case "POST /web/delete":
        return await webDelete(req, env, deps);
      case "GET /health":
        // Kurulum kontrolü: sırlar var mı, Apple anahtarı geçerli mi (değerler gösterilmez)
        return json(200, {
          ticketKey: Boolean(env.TICKET_KEY),
          google: Boolean(env.GOOGLE_CLIENT_ID),
          googleAndroid: Boolean(env.GOOGLE_WEB_CLIENT_ID),
          appleWeb: Boolean(env.APPLE_WEB_SERVICES_ID),
          apple: await appleKeyStatus(env, deps),
        });
    }
    const user = await authUser(req, env, deps);
    switch (route) {
      case "DELETE /account":
      case "GET /sync":
      case "PUT /sync":
        if (!user) return fail(401, "unauthorized");
    }
    switch (route) {
      case "DELETE /account":
        await deleteUser(env, deps, user!);
        return json(204);
      case "GET /sync":
        return json(200, await getSync(env, user!));
      case "PUT /sync":
        return await putSync(req, env, deps, user!);
    }
    return fail(404, "not_found");
  } catch {
    // Ayrıntı yazılmaz (istekte kimlik belgeleri olabilir)
    return fail(500, "server_error");
  }
}

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handle(req, env);
  },
  /** Günlük temizlik (wrangler.toml [triggers]) */
  async scheduled(_ev: unknown, env: Env): Promise<void> {
    await cleanup(env, defaultDeps);
    await cleanupMessages(env.DB, defaultDeps);
  },
};
