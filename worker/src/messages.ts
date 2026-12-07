// Bize yaz mesajları (solvato-ios docs/ozellikler/kullanici-testi-revize-2.md "Sunucu sözleşmesi"): POST /v1/messages
// (yalnız sözleşmedeki alanlar; başka alan gelirse 400), 12 aydan eskilerin her gün silinmesi ve panelin listeleme,
// okundu işareti, silme sorguları. IP saklanmaz: dakikada 3 mesaj sınırı Cloudflare'in istek sınırıyla (anahtar
// saklanmaz, index.ts).
import type { DB, Deps, Env } from "./env";

/** Mesaj en çok 1000 karakter (uygulamadaki `SupportContent.maxLength`) */
export const MESSAGE_MAX = 1000;
export const EMAIL_MAX = 254;
/** Sürüm alanları kısa metin */
export const SHORT_MAX = 32;
/** Gövde en çok 16 KB */
const BODY_LIMIT = 16 * 1024;
/** Saklama: 12 ay */
export const MESSAGE_RETENTION_DAYS = 365;

const FIELDS = new Set(["message", "email", "app", "ios", "form", "platform"]);
// Kontrol karakteri yok (satır sonu ve sekme mesajda serbest)
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const CONTROL_ALL = /[\u0000-\u001F\u007F]/;

export interface NewMessage {
  message: string;
  email: string | null;
  app: string;
  ios: string;
  form: "phone" | "tablet";
  /** Yoksa iOS (iOS uygulaması alanı göndermez) */
  platform: "ios" | "android";
}

/** Karakter sayısı uygulamadaki gibi (Swift `count`: harf öbeği; emoji bir sayılır) */
function length(s: string): number {
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: object) => { segment(s: string): Iterable<unknown> } })
    .Segmenter;
  if (!Seg) return [...s].length;
  let n = 0;
  for (const _ of new Seg(undefined, { granularity: "grapheme" }).segment(s)) n++;
  return n;
}

const short = (v: unknown): string | null =>
  typeof v === "string" && v.trim().length > 0 && v.length <= SHORT_MAX && !CONTROL_ALL.test(v) ? v.trim() : null;

/** Gövdeyi doğrular; geçersizse null */
export function validate(b: unknown): NewMessage | null {
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const o = b as Record<string, unknown>;
  if (Object.keys(o).some((k) => !FIELDS.has(k))) return null;
  if (typeof o.message !== "string") return null;
  const message = o.message.trim();
  if (message.length === 0 || length(message) > MESSAGE_MAX || CONTROL.test(message)) return null;
  let email: string | null = null;
  if (o.email !== undefined && o.email !== null) {
    if (typeof o.email !== "string") return null;
    const e = o.email.trim();
    if (e.length > 0) {
      if (e.length > EMAIL_MAX || !e.includes("@") || /\s/.test(e) || CONTROL_ALL.test(e)) return null;
      email = e;
    }
  }
  const app = short(o.app);
  const ios = short(o.ios);
  if (!app || !ios) return null;
  if (o.form !== "phone" && o.form !== "tablet") return null;
  const platform = o.platform === undefined ? "ios" : o.platform;
  if (platform !== "ios" && platform !== "android") return null;
  return { message, email, app, ios, form: o.form, platform };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

export async function postMessage(req: Request, env: Env, deps: Deps): Promise<Response> {
  const text = await req.text();
  if (text.length > BODY_LIMIT) return json(400, { error: "bad_request" });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: "bad_request" });
  }
  const m = validate(body);
  if (!m) return json(400, { error: "bad_request" });
  await env.DB.prepare("INSERT INTO messages (created_at, message, email, app, ios, form, platform) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(deps.now(), m.message, m.email, m.app, m.ios, m.form, m.platform)
    .run();
  return json(201, {});
}

/** Her gün: 12 aydan eski mesajlar silinir */
export async function cleanupMessages(db: DB, deps: Deps): Promise<void> {
  await db
    .prepare("DELETE FROM messages WHERE created_at < ?")
    .bind(deps.now() - MESSAGE_RETENTION_DAYS * 86400_000)
    .run();
}

// MARK: Panel
export interface MessageRow extends NewMessage {
  id: number;
  created_at: number;
  read: number;
}

/** En yeni önce; en çok 500 */
export async function listMessages(db: DB): Promise<MessageRow[]> {
  const r = await db
    .prepare("SELECT id, created_at, message, email, app, ios, form, platform, read FROM messages ORDER BY created_at DESC, id DESC LIMIT 500")
    .all<MessageRow>();
  return r.results;
}

export async function setRead(db: DB, id: number, read: boolean): Promise<boolean> {
  const r = await db.prepare("UPDATE messages SET read = ? WHERE id = ?").bind(read ? 1 : 0, id).run();
  return r.meta.changes > 0;
}

export async function deleteMessage(db: DB, id: number): Promise<boolean> {
  const r = await db.prepare("DELETE FROM messages WHERE id = ?").bind(id).run();
  return r.meta.changes > 0;
}
