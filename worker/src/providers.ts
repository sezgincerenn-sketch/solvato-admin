// Apple bağlantıları, yalnız 60 günlük geçiş için (veri-kullanici-hesabinda.md): eski hesap silinirken Apple'daki izni
// kaldırma ve Apple'ın sunucudan sunucuya bildiriminin doğrulanması. Giriş artık cihazda biter, sunucu kimlik almaz.
import { type Claims, type JWK, signES256, verifyRS256 } from "./crypto";
import type { Deps, Env } from "./env";

export const APPLE_ISS = "https://appleid.apple.com";
export const APPLE_KEYS = "https://appleid.apple.com/auth/keys";
export const APPLE_TOKEN = "https://appleid.apple.com/auth/token";
export const APPLE_REVOKE = "https://appleid.apple.com/auth/revoke";

/** Anahtar kümeleri bir saat önbellekte (adres → anahtarlar) */
const keyCache = new Map<string, { at: number; keys: JWK[] }>();

async function keys(deps: Deps, url: string, refresh = false): Promise<JWK[]> {
  const c = keyCache.get(url);
  if (c && !refresh && deps.now() - c.at < 3600_000) return c.keys;
  const res = await deps.fetch(url);
  if (!res.ok) throw new Error("anahtarlar alınamadı");
  const body = (await res.json()) as { keys: JWK[] };
  keyCache.set(url, { at: deps.now(), keys: body.keys });
  return body.keys;
}

export function clearKeyCache() {
  keyCache.clear();
}

/** İmza, yayımlayan, alıcı ve süre; anahtar dönmüşse küme bir kez yenilenir */
async function verify(deps: Deps, token: string, url: string, iss: string[], aud: string): Promise<Claims | null> {
  let claims = await verifyRS256(token, await keys(deps, url));
  if (!claims) claims = await verifyRS256(token, await keys(deps, url, true));
  if (!claims) return null;
  const audOk = Array.isArray(claims.aud) ? claims.aud.includes(aud) : claims.aud === aud;
  const now = deps.now() / 1000;
  if (!iss.includes(claims.iss ?? "") || !audOk || typeof claims.exp !== "number" || claims.exp < now - 60) return null;
  if (typeof claims.sub !== "string" || !claims.sub) return null;
  return claims;
}

const form = (o: Record<string, string>) =>
  new URLSearchParams(o).toString();

// MARK: Apple
/** Apple istemci sırrı: .p8 anahtarıyla imzalı kısa ömürlü JWT */
async function appleClientSecret(env: Env, deps: Deps): Promise<string | null> {
  if (!env.APPLE_TEAM_ID || !env.APPLE_KEY_ID || !env.APPLE_PRIVATE_KEY) return null;
  const iat = Math.floor(deps.now() / 1000);
  return signES256(
    { iss: env.APPLE_TEAM_ID, iat, exp: iat + 300, aud: APPLE_ISS, sub: env.APPLE_BUNDLE_ID },
    env.APPLE_KEY_ID,
    env.APPLE_PRIVATE_KEY,
  );
}

/** Apple anahtarı çalışıyor mu: geçersiz bir kodla istek; Apple "invalid_grant" derse istemci sırrı (anahtar) doğru */
export async function appleKeyStatus(env: Env, deps: Deps): Promise<"ok" | "missing" | "invalid_key" | "unreachable"> {
  let secret: string | null;
  try {
    secret = await appleClientSecret(env, deps);
  } catch {
    return "invalid_key";
  }
  if (!secret) return "missing";
  const res = await deps.fetch(APPLE_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form({ client_id: env.APPLE_BUNDLE_ID, client_secret: secret, code: "saglik-kontrolu", grant_type: "authorization_code" }),
  }).catch(() => null);
  if (!res) return "unreachable";
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error === "invalid_grant" ? "ok" : "invalid_key";
}

/** Hesap silinince Apple'daki bağlantıyı kaldırır (en iyi çaba) */
export async function appleRevoke(env: Env, deps: Deps, refreshToken: string): Promise<boolean> {
  const secret = await appleClientSecret(env, deps);
  if (!secret) return false;
  const res = await deps.fetch(APPLE_REVOKE, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form({
      client_id: env.APPLE_BUNDLE_ID,
      client_secret: secret,
      token: refreshToken,
      token_type_hint: "refresh_token",
    }),
  });
  return res.ok;
}

/** Apple'ın sunucudan sunucuya bildirimi: imzalı belge, içinde olay türü ve kullanıcı kimliği */
export async function verifyAppleNotification(
  env: Env,
  deps: Deps,
  payload: string,
): Promise<{ type: string; sub: string } | null> {
  const c = await verify(deps, payload, APPLE_KEYS, [APPLE_ISS], env.APPLE_BUNDLE_ID);
  if (!c) return null;
  try {
    const ev = (typeof c.events === "string" ? JSON.parse(c.events) : c.events) as { type?: string; sub?: string };
    return ev?.type && ev?.sub ? { type: ev.type, sub: ev.sub } : null;
  } catch {
    return null;
  }
}
