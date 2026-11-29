// Şifreleme yardımcıları (WebCrypto; Cloudflare Workers ve Node 22'de aynı): base64url, SHA-256, rastgele anahtar,
// JWT (RS256 doğrulama, ES256 imzalama) ve AES-GCM ile mühürleme (hesap açma bileti, Apple yenileme anahtarı).

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

export async function sha256Hex(s: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
  return [...h].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** 32 rastgele bayt, base64url (oturum anahtarı, kimlikler) */
export function randomToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

// MARK: JWT
export type JWK = JsonWebKey & { kid?: string };
export type Claims = Record<string, unknown> & { iss?: string; aud?: string | string[]; exp?: number; sub?: string };

/** RS256 imzalı JWT'yi anahtar kümesiyle doğrular; imza ya da biçim bozuksa null */
export async function verifyRS256(token: string, keys: JWK[]): Promise<Claims | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header: { alg?: string; kid?: string };
  let claims: Claims;
  try {
    header = JSON.parse(dec.decode(fromB64url(parts[0])));
    claims = JSON.parse(dec.decode(fromB64url(parts[1])));
  } catch {
    return null;
  }
  if (header.alg !== "RS256") return null;
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    fromB64url(parts[2]),
    enc.encode(parts[0] + "." + parts[1]),
  );
  return ok ? claims : null;
}

/** ES256 JWT (Apple istemci sırrı); `pem` PKCS#8 (.p8 dosyası) */
export async function signES256(payload: object, kid: string, pem: string): Promise<string> {
  const der = fromB64url(
    pem
      .replace(/-----[^-]+-----/g, "")
      .replace(/\s+/g, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_"),
  );
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = b64url(enc.encode(JSON.stringify({ alg: "ES256", kid })));
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(head + "." + body));
  return head + "." + body + "." + b64url(sig);
}

// MARK: Mühürleme (AES-GCM)
async function aesKey(secret: string): Promise<CryptoKey> {
  const raw = fromB64url(secret);
  if (raw.length !== 32) throw new Error("TICKET_KEY 32 bayt olmalı (base64url)");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Metni şifreler; `purpose` farklı kullanımları ayırır (bilet bir yerde, yenileme anahtarı başka yerde açılamaz) */
export async function seal(secret: string, purpose: string, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(purpose) },
    await aesKey(secret),
    enc.encode(text),
  );
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv);
  out.set(new Uint8Array(ct), 12);
  return b64url(out);
}

export async function unseal(secret: string, purpose: string, sealed: string): Promise<string | null> {
  try {
    const b = fromB64url(sealed);
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: b.slice(0, 12), additionalData: enc.encode(purpose) },
      await aesKey(secret),
      b.slice(12),
    );
    return dec.decode(pt);
  } catch {
    return null;
  }
}
