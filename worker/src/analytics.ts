// Kimliksiz kullanım sayımları: POST /v1/counts ve 13 aydan eski günlerin silinmesi (solvato-ios
// docs/ozellikler/veri-kullanici-hesabinda.md "Kullanım verisi"). Gelen olayda cihaz numarası, sıra numarası ya da saat
// yoktur; tanınmayan alan taşıyan olay hiç alınmaz. Olaylar tek tek saklanmaz, doğrudan günlük toplamlara eklenir
// (`counts`). Olay listesi uygulamadaki `AnalyticsEvent.schema` ile aynı (SolvatoCore App/Analytics.swift).
import type { Deps, Env } from "./env";

/** Bir istekte en çok olay */
export const BATCH_LIMIT = 200;
/** İstek gövdesi en çok 256 KB */
export const BODY_LIMIT = 256 * 1024;
/** Saklama: 13 ay */
export const RETENTION_DAYS = 395;
/** Türkiye saati (UTC+3, yaz saati yok): panelin "bugün"ü buna göre */
const TZ_OFFSET = 3 * 3600;

type Kind = "str" | "int" | "bool" | "day" | "wrong";
/** Olay adı → alan → tür */
export const SCHEMA: Record<string, Record<string, Kind>> = {
  active_day: {},
  active_week: {},
  install: {},
  return: { day: "int", cohortWeek: "day" },
  first: { what: "str" },
  week_profile: { field: "str", value: "str" },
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

/** `week_profile` alanları: her biri ayrı sayılır, birleşimleri hiçbir yerde görünmez */
export const PROFILE_FIELDS = ["rank", "nearLast", "app", "os", "theme", "largeText", "voiceOver", "lang"];
const FIRSTS = ["round_started", "round_finished", "account", "teacher_code", "reminder"];
const RETURN_DAYS = [1, 7, 30];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const WORD = /^[A-Za-z0-9_.:-]{1,40}$/;
const NOTE = /^(treble|bass):-?\d{1,3}$/;
const EVENT_FIELDS = new Set(["name", "day", "props"]);

/** Unix saniyesinden Türkiye saatiyle gün (YYYY-MM-DD) */
export function dayOf(sec: number): string {
  return new Date((sec + TZ_OFFSET) * 1000).toISOString().slice(0, 10);
}

/** Haftanın pazartesisi (YYYY-MM-DD) */
export function mondayOf(day: string): string {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

const validDay = (v: unknown): v is string =>
  typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(v + "T00:00:00Z")) &&
  new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;

/** Saklanan tek şey: o günün bir toplamına eklenecek sayı */
export interface Count {
  day: string;
  metric: string;
  value: string;
  n: number;
}

/** Olayı doğrular ve toplamlara çevirir; geçersizse boş */
export function toCounts(e: unknown, nowMs: number): Count[] {
  if (!e || typeof e !== "object" || Array.isArray(e)) return [];
  const o = e as Record<string, unknown>;
  // Fazladan alan (ör. cihaz numarası) taşıyan olay alınmaz
  if (Object.keys(o).some((k) => !EVENT_FIELDS.has(k))) return [];
  const schema = typeof o.name === "string" && Object.hasOwn(SCHEMA, o.name) ? SCHEMA[o.name] : undefined;
  if (!schema || !validDay(o.day)) return [];
  const now = Math.floor(nowMs / 1000);
  // Telefonun günü sunucununkinden bir gün ileride olabilir (saat dilimi)
  if (o.day > dayOf(now + 86400) || o.day < dayOf(now - RETENTION_DAYS * 86400)) return [];
  const raw = o.props && typeof o.props === "object" && !Array.isArray(o.props) ? (o.props as Record<string, unknown>) : {};
  const s: Record<string, string> = {};
  const num: Record<string, number> = {};
  let wrong: string[] = [];
  for (const [k, kind] of Object.entries(schema)) {
    const v = raw[k];
    if (kind === "str" && typeof v === "string" && WORD.test(v)) s[k] = v;
    else if (kind === "day" && validDay(v)) s[k] = v;
    else if (kind === "int" && Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1e6) num[k] = v as number;
    else if (kind === "wrong" && Array.isArray(v)) {
      wrong = v.filter((x): x is string => typeof x === "string" && NOTE.test(x)).slice(0, 10);
    }
  }
  const day = o.day;
  const out: Count[] = [];
  const add = (metric: string, value: string | number | undefined, n = 1) => {
    if (value !== undefined && n > 0) out.push({ day, metric, value: String(value), n });
  };
  switch (o.name) {
    case "return":
      if (RETURN_DAYS.includes(num.day) && s.cohortWeek === mondayOf(s.cohortWeek ?? day)) add("return" + num.day, s.cohortWeek);
      break;
    case "first":
      if (FIRSTS.includes(s.what)) add("first", s.what);
      break;
    case "week_profile":
      if (PROFILE_FIELDS.includes(s.field)) add("week_" + s.field, s.value);
      break;
    case "onboarding_step":
      add("onboarding_step", s.step);
      break;
    case "onboarding_end":
      add("onboarding_end", s.result);
      add("onboarding_level", num.level);
      add("onboarding_clef", s.clef);
      add("onboarding_goal", num.goal);
      break;
    case "round_end":
      if (s.kind) {
        const key = s.kind + "|" + (s.topic ?? "");
        add("round_end", key);
        add("round_questions", key, num.questions ?? 0);
        add("round_correct", key, num.correct ?? 0);
        add("round_seconds", key, num.seconds ?? 0);
        for (const w of wrong) add("wrong", w);
      }
      break;
    case "round_exit":
      add("round_exit", s.kind);
      break;
    case "lesson_open":
      add("lesson_open", s.lesson);
      break;
    case "study_time":
      add("study_seconds", "", Math.min(num.seconds ?? 0, 86400));
      break;
    case "teacher_code":
    case "reminder":
    case "account":
      add(o.name, s.action);
      break;
    default:
      add(o.name as string, "");
  }
  return out;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

/** Gövde: { platform, form, counts: [{ name, day, props }] }. Başka üst alan gelirse 400 (kimlik sızmasın). */
export async function postCounts(req: Request, env: Env, deps: Deps): Promise<Response> {
  const text = await req.text();
  if (text.length > BODY_LIMIT) return json(413, { error: "too_large" });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: "bad_request" });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json(400, { error: "bad_request" });
  if (Object.keys(body).some((k) => k !== "platform" && k !== "form" && k !== "counts")) return json(400, { error: "bad_request" });
  const { platform, form, counts: list } = body;
  if (platform !== "ios" && platform !== "android") return json(400, { error: "bad_request" });
  if (form !== "phone" && form !== "tablet") return json(400, { error: "bad_request" });
  if (!Array.isArray(list) || list.length === 0 || list.length > BATCH_LIMIT) return json(400, { error: "bad_request" });
  // Partideki aynı toplamlar birleşir; hepsi tek JSON parametresiyle tek sorguda yazılır (D1 parametre sınırı)
  const sums = new Map<string, Count>();
  let accepted = 0;
  for (const e of list) {
    const cs = toCounts(e, deps.now());
    if (cs.length > 0) accepted++;
    for (const c of cs) {
      const k = [c.day, c.metric, c.value].join("\n");
      const old = sums.get(k);
      if (old) old.n += c.n;
      else sums.set(k, c);
    }
  }
  if (sums.size > 0) {
    await env.DB.prepare(
      `INSERT INTO counts (day, platform, form, metric, value, n)
       SELECT json_extract(value, '$.day'), ?1, ?2, json_extract(value, '$.metric'), json_extract(value, '$.value'),
         json_extract(value, '$.n') FROM json_each(?3) WHERE 1
       ON CONFLICT(metric, day, platform, form, value) DO UPDATE SET n = n + excluded.n`,
    )
      .bind(platform, form, JSON.stringify([...sums.values()]))
      .run();
  }
  return json(200, { accepted });
}

/** Her gün: 13 aydan eski günler silinir */
export async function cleanup(env: Env, deps: Deps): Promise<void> {
  const cutoff = dayOf(Math.floor(deps.now() / 1000) - RETENTION_DAYS * 86400);
  await env.DB.prepare("DELETE FROM counts WHERE day < ?").bind(cutoff).run();
}
