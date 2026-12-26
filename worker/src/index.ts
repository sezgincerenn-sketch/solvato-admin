// Solfado sunucusu (solvato-ios docs/ozellikler/veri-kullanici-hesabinda.md): kişisel veri almaz.
// - Kimliksiz kullanım sayımları: POST /v1/counts, 13 aydan eskilerin her gün silinmesi (analytics.ts).
// - Meydan okuma bağlantısı (meydan-okuma-baglantisi.md): GET /m/KOD, /g sayfası, /.well-known/ dosyaları (links.ts).
// - 60 günlük geçiş: eski sürümle açılmış hesabın belgesi okunur (GET /sync) ve silinir (DELETE /account,
//   DELETE /account/moved). Yeni hesap açılmaz, belge yazılmaz; eski sürümün olay ve mesajları kaydedilmez.
// IP saklanmaz ve günlüğe yazılmaz (yalnız Cloudflare'in istek sınırı sayacında).
import { cleanup, postCounts } from "./analytics";
import { sha256Hex, unseal } from "./crypto";
import { type Deps, type Env, defaultDeps } from "./env";
import { handleLink } from "./links";
import { appleKeyStatus, appleRevoke, verifyAppleNotification } from "./providers";

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? {} : { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const fail = (status: number, error: string) => json(status, { error });

// MARK: Geçiş (60 gün sonra bu bölüm ve yolları kalkar; README "60 gün sonra")
async function authUser(req: Request, env: Env): Promise<string | null> {
  const m = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  const row = await env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash = ?")
    .bind(await sha256Hex(m[1]))
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

/** Kullanıcının bütün kayıtları silinir. `revoke`: Apple'daki bağlantı da kaldırılır (hesap gerçekten siliniyorsa).
 *  Geçişte kaldırılmaz: kaldırılsa uygulama açılışta "Apple izni iptal edilmiş" görüp oturumu kapatırdı. */
async function deleteUser(env: Env, deps: Deps, user: string, revoke: boolean) {
  if (revoke) {
    const ids = await env.DB.prepare("SELECT apple_refresh FROM identities WHERE user_id = ? AND apple_refresh IS NOT NULL")
      .bind(user)
      .first<{ apple_refresh: string }>();
    if (ids?.apple_refresh) {
      const r = await unseal(env.TICKET_KEY, "apple_refresh", ids.apple_refresh);
      if (r) await appleRevoke(env, deps, r).catch(() => false);
    }
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM docs WHERE user_id = ?").bind(user),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user),
    env.DB.prepare("DELETE FROM identities WHERE user_id = ?").bind(user),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user),
  ]);
}

async function getSync(env: Env, user: string) {
  const row = await env.DB.prepare("SELECT version, body FROM docs WHERE user_id = ?")
    .bind(user)
    .first<{ version: number; body: string }>();
  return { version: row?.version ?? 0, doc: row ? JSON.parse(row.body) : null };
}

async function appleNotification(req: Request, env: Env, deps: Deps) {
  const text = await req.text();
  let payload: unknown;
  try {
    payload = text.length <= 16 * 1024 ? (JSON.parse(text) as { payload?: unknown } | null)?.payload : undefined;
  } catch {
    payload = undefined;
  }
  const ev = typeof payload === "string" ? await verifyAppleNotification(env, deps, payload) : null;
  if (!ev) return fail(400, "bad_request");
  const row = await env.DB.prepare("SELECT user_id FROM identities WHERE provider = 'apple' AND sub = ?")
    .bind(ev.sub)
    .first<{ user_id: string }>();
  if (row) {
    if (ev.type === "account-delete") {
      await deleteUser(env, deps, row.user_id, true);
    } else if (ev.type === "consent-revoked") {
      await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(row.user_id).run();
    }
  }
  return json(200, {});
}

export async function handle(req: Request, env: Env, deps: Deps = defaultDeps): Promise<Response> {
  const { pathname } = new URL(req.url);
  const route = `${req.method} ${pathname}`;

  // İstek sınırı: IP ile (anahtar saklanmaz, günlüğe yazılmaz). Sayımların sayacı ayrı: ortak ağda (okul Wi-Fi'si)
  // geçişi tüketmesin
  if (env.RATE) {
    const ip = req.headers.get("cf-connecting-ip") ?? "";
    const { success } = await env.RATE.limit({ key: route === "POST /v1/counts" ? "c:" + ip : ip });
    if (!success) return fail(429, "rate_limited");
  }

  const link = handleLink(req, env);
  if (link) return link;

  try {
    switch (route) {
      case "POST /v1/counts":
        return await postCounts(req, env, deps);
      // Eski sürümün cihaz numaralı olayları: okunmaz, kaydedilmez. 204: eski sürüm sırasını boşaltır.
      case "POST /v1/events":
        return json(204);
      // Eski sürümün giriş, hesap açma ve Bize yaz istekleri: okunmaz, kaydedilmez. Hata döner; uygulama "bağlanamadı" /
      // "gönderilemedi" der (başarı dönse kullanıcı mesajının ulaştığını sanırdı).
      case "POST /auth/apple":
      case "POST /auth/google":
      case "POST /account":
      case "POST /v1/messages":
        return fail(503, "closed");
      case "POST /apple/notifications":
        return await appleNotification(req, env, deps);
      case "GET /health":
        // Kurulum kontrolü: sırlar var mı, Apple anahtarı geçerli mi (değerler gösterilmez)
        return json(200, { ticketKey: Boolean(env.TICKET_KEY), apple: await appleKeyStatus(env, deps) });
      case "DELETE /account":
      case "DELETE /account/moved":
      case "GET /sync":
      case "PUT /sync": {
        const user = await authUser(req, env);
        if (!user) return fail(401, "unauthorized");
        if (route === "GET /sync") return json(200, await getSync(env, user));
        // Kaydedilmez. Hata döner: başarı dönse eski sürüm değişikliği gönderilmiş sayar, ilerleme kaybolurdu.
        if (route === "PUT /sync") return fail(503, "closed");
        await deleteUser(env, deps, user, route === "DELETE /account");
        return json(204);
      }
    }
    return fail(404, "not_found");
  } catch {
    // Ayrıntı yazılmaz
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
  },
};
