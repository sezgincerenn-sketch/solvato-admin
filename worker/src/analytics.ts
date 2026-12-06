// Anonim kullanım analitiği: olay toplama (POST /v1/events) ve 13 aydan eski kayıtların silinmesi (solvato-ios
// docs/ozellikler/analitik.md). Yalnız tanınan olay adları ve alanlar kabul edilir; bilinmeyen alan atılır, bozuk olay
// atlanır. IP saklanmaz. Olay listesi uygulamadaki `AnalyticsEvent.schema` ile aynı (SolvatoCore App/Analytics.swift).
import type { Deps, Env } from "./env";

/** Bir istekte en çok olay */
export const BATCH_LIMIT = 200;
/** İstek gövdesi en çok 256 KB */
export const BODY_LIMIT = 256 * 1024;
/** Saklama: 13 ay */
export const RETENTION_DAYS = 395;
/** Türkiye saati (UTC+3, yaz saati yok): olayın günü buna göre */
const TZ_OFFSET = 3 * 3600;

type Kind = "str" | "int" | "bool" | "wrong";
/** Olay adı → alan → tür */
export const SCHEMA: Record<string, Record<string, Kind>> = {
  open: { ios: "str", theme: "str", largeText: "bool", voiceOver: "bool", lang: "str", rank: "int", xp: "int" },
  onboarding_step: { step: "str" },
  onboarding_end: { result: "str", level: "int", clef: "str", goal: "int" },
  round_end: { kind: "str", topic: "str", level: "int", questions: "int", correct: "int", seconds: "int", wrong: "wrong" },
  round_exit: { kind: "str", topic: "str", answered: "int" },
  lesson_open: { lesson: "str" },
  study_time: { seconds: "int" },
  teacher_code: { action: "str" },
  reminder: { action: "str" },
  account: { action: "str" },
  analytics_off: {},
};

const DEVICE = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
const WORD = /^[A-Za-z0-9_.:-]{0,40}$/;
const VERSION = /^[0-9.]{1,16}$/;
const NOTE = /^(treble|bass):-?\d{1,3}$/;

export interface Row {
  device: string;
  seq: number;
  name: string;
  at: number;
  day: string;
  version: string;
  platform: string;
  form: string;
  props: string;
}

/** Unix saniyesinden Türkiye saatiyle gün (YYYY-MM-DD) */
export function dayOf(sec: number): string {
  return new Date((sec + TZ_OFFSET) * 1000).toISOString().slice(0, 10);
}

/** Olayı doğrular ve saklanacak hâline getirir; geçersizse null */
export function normalize(e: unknown, nowMs: number): Row | null {
  if (!e || typeof e !== "object" || Array.isArray(e)) return null;
  const o = e as Record<string, unknown>;
  const schema = typeof o.name === "string" ? SCHEMA[o.name] : undefined;
  if (!schema) return null;
  if (typeof o.device !== "string" || !DEVICE.test(o.device)) return null;
  if (!Number.isInteger(o.seq) || (o.seq as number) < 1 || (o.seq as number) > 1e9) return null;
  if (!Number.isInteger(o.time)) return null;
  const at = Math.floor((o.time as number) / 60) * 60;
  const now = Math.floor(nowMs / 1000);
  if (at > now + 86400 || at < now - RETENTION_DAYS * 86400) return null;
  if (typeof o.version !== "string" || !VERSION.test(o.version)) return null;
  if (o.platform !== "ios" && o.platform !== "android") return null;
  if (o.form !== "phone" && o.form !== "tablet") return null;
  const raw = o.props && typeof o.props === "object" && !Array.isArray(o.props) ? (o.props as Record<string, unknown>) : {};
  const props: Record<string, unknown> = {};
  for (const [k, kind] of Object.entries(schema)) {
    const v = raw[k];
    switch (kind) {
      case "str":
        if (typeof v === "string" && WORD.test(v)) props[k] = v;
        break;
      case "int":
        if (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1e6) props[k] = v;
        break;
      case "bool":
        if (typeof v === "boolean") props[k] = v;
        break;
      case "wrong":
        if (Array.isArray(v)) props[k] = v.filter((x) => typeof x === "string" && NOTE.test(x)).slice(0, 10);
        break;
    }
  }
  return {
    device: o.device.toLowerCase(),
    seq: o.seq as number,
    name: o.name as string,
    at,
    day: dayOf(at),
    version: o.version,
    platform: o.platform,
    form: o.form,
    props: JSON.stringify(props),
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

/** Olayları kaydeder: olaylar (tekrar gelen atlanır), cihaz, günlük özet ve çalışma süresi. Bütün parti tek JSON
 * parametresiyle dört sorguda yazılır (D1'in parametre ve sorgu sınırlarına takılmaz). */
export async function postEvents(req: Request, env: Env, deps: Deps): Promise<Response> {
  const text = await req.text();
  if (text.length > BODY_LIMIT) return json(413, { error: "too_large" });
  let body: { events?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: "bad_request" });
  }
  const list = body && Array.isArray(body.events) ? body.events : null;
  if (!list || list.length === 0 || list.length > BATCH_LIMIT) return json(400, { error: "bad_request" });
  const rows = list.map((e) => normalize(e, deps.now())).filter((r): r is Row => r !== null);
  // Cihaz başına istek sınırı (kimlik saklanmaz)
  if (env.RATE && rows.length > 0) {
    const { success } = await env.RATE.limit({ key: "d:" + rows[0].device });
    if (!success) return json(429, { error: "rate_limited" });
  }
  if (rows.length === 0) return json(200, { accepted: 0 });
  const data = JSON.stringify(rows);
  const col = (k: keyof Row) => `json_extract(value, '$.${k}')`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO an_events (device, seq, name, at, day, version, platform, form, props)
       SELECT ${(["device", "seq", "name", "at", "day", "version", "platform", "form", "props"] as const).map(col).join(", ")}
       FROM json_each(?)`,
    ).bind(data),
    env.DB.prepare(
      `INSERT INTO an_devices (id, first_day, last_day, platform, form)
       SELECT ${col("device")}, MIN(${col("day")}), MAX(${col("day")}), ${col("platform")}, ${col("form")}
       FROM json_each(?) WHERE 1 GROUP BY ${col("device")}
       ON CONFLICT(id) DO UPDATE SET first_day = min(first_day, excluded.first_day),
         last_day = max(last_day, excluded.last_day), form = excluded.form`,
    ).bind(data),
    env.DB.prepare(
      `INSERT OR IGNORE INTO an_days (day, device, platform, form)
       SELECT DISTINCT ${col("day")}, ${col("device")}, ${col("platform")}, ${col("form")} FROM json_each(?)`,
    ).bind(data),
    // Çalışma süresi günde bir kez gelir; tekrar gelirse aynı değer yazılır
    env.DB.prepare(
      `INSERT INTO an_days (day, device, platform, form, study_sec)
       SELECT ${col("day")}, ${col("device")}, ${col("platform")}, ${col("form")},
         CAST(json_extract(${col("props")}, '$.seconds') AS INTEGER)
       FROM json_each(?) WHERE ${col("name")} = 'study_time' AND json_extract(${col("props")}, '$.seconds') IS NOT NULL
       ON CONFLICT(day, device) DO UPDATE SET study_sec = excluded.study_sec`,
    ).bind(data),
  ]);
  return json(200, { accepted: rows.length });
}

/** Her gün: 13 aydan eski olaylar, günlük özetler ve o zamandan beri görünmeyen cihazlar silinir */
export async function cleanup(env: Env, deps: Deps): Promise<void> {
  const cutoff = dayOf(Math.floor(deps.now() / 1000) - RETENTION_DAYS * 86400);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM an_events WHERE day < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM an_days WHERE day < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM an_devices WHERE last_day < ?").bind(cutoff),
  ]);
}
