// Apple ve Google kimlik doğrulaması (hesap-api.md "Giriş"). Kimlik belgesi sağlayıcının yayımladığı anahtarlarla
// doğrulanır; Apple'da kod yenileme anahtarıyla değiştirilir (hesap silinince bağlantıyı kaldırmak için), Google'da
// iOS kodu kimlik belgesiyle değiştirir, Android belgeyi doğrudan gönderir. Yalnız kullanıcı kimliği (sub) alınır; e-posta ve ad okunmaz, saklanmaz.
import { type Claims, type JWK, sha256Hex, signES256, verifyRS256 } from "./crypto";
import type { Deps, Env } from "./env";

export const APPLE_ISS = "https://appleid.apple.com";
export const APPLE_KEYS = "https://appleid.apple.com/auth/keys";
export const APPLE_TOKEN = "https://appleid.apple.com/auth/token";
export const APPLE_REVOKE = "https://appleid.apple.com/auth/revoke";
export const GOOGLE_KEYS = "https://www.googleapis.com/oauth2/v3/certs";
export const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_ISS = ["accounts.google.com", "https://accounts.google.com"];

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

/** Kimlik belgesini doğrular; nonce uygulamanın gönderdiğiyle eşleşmeli (belgede SHA-256'sı) */
export async function verifyApple(env: Env, deps: Deps, identityToken: string, nonce: string): Promise<string | null> {
  const c = await verify(deps, identityToken, APPLE_KEYS, [APPLE_ISS], env.APPLE_BUNDLE_ID);
  if (!c || !nonce || c.nonce !== (await sha256Hex(nonce))) return null;
  return c.sub!;
}

/** Sitedeki hesap silme sayfası (Apple JS, açılır pencere): alıcı Services ID; nonce iOS'taki gibi SHA-256'sı belgede.
 *  Services ID uygulamanın App ID'siyle aynı gruptaysa Apple aynı kullanıcı kimliğini (sub) verir. */
export async function verifyAppleWeb(env: Env, deps: Deps, idToken: string, nonce: string): Promise<string | null> {
  if (!env.APPLE_WEB_SERVICES_ID) return null;
  const c = await verify(deps, idToken, APPLE_KEYS, [APPLE_ISS], env.APPLE_WEB_SERVICES_ID);
  if (!c || !nonce || c.nonce !== (await sha256Hex(nonce))) return null;
  return c.sub!;
}

/** Tek kullanımlık kodu yenileme anahtarıyla değiştirir (Apple sırları yoksa null; silmede iptal yapılamaz) */
export async function appleRefreshToken(env: Env, deps: Deps, code: string): Promise<string | null> {
  const secret = await appleClientSecret(env, deps);
  if (!secret || !code) return null;
  const res = await deps.fetch(APPLE_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form({ client_id: env.APPLE_BUNDLE_ID, client_secret: secret, code, grant_type: "authorization_code" }),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as { refresh_token?: string };
  return body.refresh_token ?? null;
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

// MARK: Google
/** Kodu (PKCE) kimlik belgesiyle değiştirir ve doğrular; iOS istemcisinin sırrı yok. Dönüş: kimlik ve (varsa) ilk ad.
 *  Ad yalnız yeni hesap yanıtında uygulamaya iletilir; saklanmaz, günlüğe yazılmaz (hesap-api.md, Revize 1). */
export async function verifyGoogle(
  env: Env,
  deps: Deps,
  code: string,
  codeVerifier: string,
  redirectUri: string,
): Promise<{ sub: string; name?: string } | null> {
  if (!env.GOOGLE_CLIENT_ID || !code || !codeVerifier) return null;
  const expected = env.GOOGLE_CLIENT_ID.split(".").reverse().join(".") + ":/oauth2redirect";
  if (redirectUri !== expected) return null;
  const res = await deps.fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form({
      client_id: env.GOOGLE_CLIENT_ID,
      code,
      code_verifier: codeVerifier,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as { id_token?: string };
  if (!body.id_token) return null;
  const c = await verify(deps, body.id_token, GOOGLE_KEYS, GOOGLE_ISS, env.GOOGLE_CLIENT_ID);
  if (!c?.sub) return null;
  const given = typeof c.given_name === "string" ? c.given_name.trim().slice(0, 40) : "";
  return given ? { sub: c.sub, name: given } : { sub: c.sub };
}

/** Android (Credential Manager): uygulama Google'dan doğrudan kimlik belgesi alır; alıcısı web istemcisinin kimliği
 *  (android.md "Hesap"). Belge Google'ın anahtarlarıyla doğrulanır; kod değişimi yok. Dönüş iOS'takiyle aynı. */
export async function verifyGoogleIdToken(
  env: Env,
  deps: Deps,
  idToken: string,
): Promise<{ sub: string; name?: string } | null> {
  if (!env.GOOGLE_WEB_CLIENT_ID || !idToken) return null;
  const c = await verify(deps, idToken, GOOGLE_KEYS, GOOGLE_ISS, env.GOOGLE_WEB_CLIENT_ID);
  if (!c?.sub) return null;
  const given = typeof c.given_name === "string" ? c.given_name.trim().slice(0, 40) : "";
  return given ? { sub: c.sub, name: given } : { sub: c.sub };
}
