// Admin panelinin sayıları (solvato-ios docs/ozellikler/analitik.md "Admin paneli"): günlük kullanım, huni, konu ve
// seviye, cihaz ve sürüm. Tarih aralığı ve cihaz türü süzgeci; tek cihazın olay listesi hiçbir sorguda yok (yalnız
// toplamlar). Günler Türkiye saatiyle (analytics.ts dayOf).
import type { DB } from "./env";

export interface Range {
  /** İlk ve son gün (dahil), YYYY-MM-DD */
  from: string;
  to: string;
  /** Cihaz türü süzgeci */
  form: "all" | "phone" | "tablet";
}

/** Tanıtım adımları panelde bu sırayla */
export const STEPS = ["intro", "do", "sol", "teacher", "setup", "account", "done"];
const NAMES = ["Do", "Re", "Mi", "Fa", "Sol", "La", "Si"];

/** Porte konumunu nota adına çevirir: "treble:70" → "Sol4" (Sol anahtarında y=90 Do4, Fa anahtarında y=30 Do4; adım 5) */
export function noteName(pos: string): string {
  const m = /^(treble|bass):(-?\d+)$/.exec(pos);
  if (!m) return pos;
  const y = Number(m[2]);
  const idx = 28 + Math.round(((m[1] === "treble" ? 90 : 30) - y) / 5);
  return NAMES[((idx % 7) + 7) % 7] + Math.floor(idx / 7) + (m[1] === "treble" ? " (Sol)" : " (Fa)");
}

async function all<T>(db: DB, sql: string, ...args: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...args).all<T>()).results;
}

export async function summary(db: DB, r: Range) {
  // Süzgeç: form sütunu (tablo takma adı ile)
  const f = (t: string) => (r.form === "all" ? "1" : `${t}.form = '${r.form}'`);
  const ev = (name: string) => `e.name = '${name}' AND e.day BETWEEN ?1 AND ?2 AND ${f("e")}`;
  const p = (k: string) => `json_extract(e.props, '$.${k}')`;
  const range = [r.from, r.to];

  // 1. Günlük kullanım
  const daily = await all<{ day: string; dau: number; wau: number; installs: number; study: number }>(
    db,
    `WITH RECURSIVE d(day) AS (SELECT ?1 UNION ALL SELECT date(day, '+1 day') FROM d WHERE day < ?2)
     SELECT d.day,
       (SELECT COUNT(*) FROM an_days a WHERE a.day = d.day AND ${f("a")}) AS dau,
       (SELECT COUNT(DISTINCT a.device) FROM an_days a WHERE a.day BETWEEN date(d.day, '-6 day') AND d.day AND ${f("a")}) AS wau,
       (SELECT COUNT(*) FROM an_devices a WHERE a.first_day = d.day AND ${f("a")}) AS installs,
       (SELECT COALESCE(SUM(a.study_sec), 0) FROM an_days a WHERE a.day = d.day AND ${f("a")}) AS study
     FROM d ORDER BY d.day`,
    ...range,
  );
  const studyAvg = await all<{ avg: number | null }>(
    db,
    `SELECT AVG(a.study_sec) AS avg FROM an_days a WHERE a.day BETWEEN ?1 AND ?2 AND ${f("a")}`,
    ...range,
  );
  const returns = (n: number) =>
    `SUM(EXISTS (SELECT 1 FROM an_days x WHERE x.device = v.id AND x.day = date(v.first_day, '+${n} day')))`;
  const retention = await all<{ week: string; n: number; d1: number; d7: number; d30: number }>(
    db,
    `SELECT date(v.first_day, '-' || ((CAST(strftime('%w', v.first_day) AS INTEGER) + 6) % 7) || ' day') AS week,
       COUNT(*) AS n, ${returns(1)} AS d1, ${returns(7)} AS d7, ${returns(30)} AS d30
     FROM an_devices v WHERE v.first_day BETWEEN ?1 AND ?2 AND ${f("v")} GROUP BY week ORDER BY week`,
    ...range,
  );

  // 2. Huni: bu aralıkta ilk kez görünen cihazlar
  const cohort = `e.device IN (SELECT v.id FROM an_devices v WHERE v.first_day BETWEEN ?1 AND ?2 AND ${f("v")})`;
  const count = async (where: string) =>
    (await all<{ n: number }>(db, `SELECT COUNT(DISTINCT e.device) AS n FROM an_events e WHERE ${cohort} AND ${where}`, ...range))[0]
      .n;
  const installs = (
    await all<{ n: number }>(db, `SELECT COUNT(*) AS n FROM an_devices v WHERE v.first_day BETWEEN ?1 AND ?2 AND ${f("v")}`, ...range)
  )[0].n;
  const stepRows = await all<{ step: string; n: number }>(
    db,
    `SELECT ${p("step")} AS step, COUNT(DISTINCT e.device) AS n FROM an_events e
     WHERE ${cohort} AND e.name = 'onboarding_step' GROUP BY step`,
    ...range,
  );
  const ends = await all<{ result: string; n: number }>(
    db,
    `SELECT ${p("result")} AS result, COUNT(DISTINCT e.device) AS n FROM an_events e
     WHERE ${cohort} AND e.name = 'onboarding_end' GROUP BY result`,
    ...range,
  );
  const funnel = {
    installs,
    steps: STEPS.map((s) => ({ step: s, n: stepRows.find((x) => x.step === s)?.n ?? 0 })),
    ends: Object.fromEntries(ends.map((x) => [x.result, x.n])),
    roundStarted: await count(`e.name IN ('round_end', 'round_exit')`),
    roundFinished: await count(`e.name = 'round_end'`),
    secondDay: (
      await all<{ n: number }>(
        db,
        `SELECT ${returns(1)} AS n FROM an_devices v WHERE v.first_day BETWEEN ?1 AND ?2 AND ${f("v")}`,
        ...range,
      )
    )[0].n ?? 0,
    account: await count(`e.name = 'account' AND ${p("action")} IN ('created', 'signin')`),
    teacherCode: await count(`e.name = 'teacher_code' AND ${p("action")} = 'applied'`),
    reminder: await count(`e.name = 'reminder' AND ${p("action")} = 'on'`),
  };

  // 3. Konu ve seviye
  const topics = await all<{ kind: string; topic: string; rounds: number; questions: number; correct: number; devices: number }>(
    db,
    `SELECT ${p("kind")} AS kind, ${p("topic")} AS topic, COUNT(*) AS rounds, SUM(${p("questions")}) AS questions,
       SUM(${p("correct")}) AS correct, COUNT(DISTINCT e.device) AS devices
     FROM an_events e WHERE ${ev("round_end")} GROUP BY kind, topic ORDER BY rounds DESC`,
    ...range,
  );
  const exits = await all<{ kind: string; n: number }>(
    db,
    `SELECT ${p("kind")} AS kind, COUNT(*) AS n FROM an_events e WHERE ${ev("round_exit")} GROUP BY kind`,
    ...range,
  );
  // Her cihazın aralıktaki son konu turunun seviyesi
  const levels = await all<{ level: number; n: number }>(
    db,
    `SELECT level, COUNT(*) AS n FROM (
       SELECT e.device, ${p("level")} AS level, MAX(e.at) FROM an_events e
       WHERE ${ev("round_end")} AND ${p("kind")} = 'topic' GROUP BY e.device)
     GROUP BY level ORDER BY level`,
    ...range,
  );
  const wrong = await all<{ pos: string; n: number }>(
    db,
    `SELECT j.value AS pos, COUNT(*) AS n FROM an_events e, json_each(e.props, '$.wrong') j
     WHERE ${ev("round_end")} GROUP BY pos ORDER BY n DESC, pos LIMIT 10`,
    ...range,
  );
  const lessons = await all<{ lesson: string; n: number }>(
    db,
    `SELECT ${p("lesson")} AS lesson, COUNT(*) AS n FROM an_events e WHERE ${ev("lesson_open")} GROUP BY lesson ORDER BY n DESC LIMIT 15`,
    ...range,
  );

  // 4. Cihaz ve sürüm: aralıkta görünen cihazlar; ayrıntılar her cihazın son açılışından
  const forms = await all<{ form: string; n: number }>(
    db,
    `SELECT a.form, COUNT(DISTINCT a.device) AS n FROM an_days a WHERE a.day BETWEEN ?1 AND ?2 AND ${f("a")} GROUP BY a.form`,
    ...range,
  );
  const lastOpen = `SELECT e.device, e.version, e.props, MAX(e.at) FROM an_events e WHERE ${ev("open")} GROUP BY e.device`;
  const dist = (expr: string) =>
    all<{ value: string | number | null; n: number }>(
      db,
      `SELECT ${expr} AS value, COUNT(*) AS n FROM (${lastOpen}) e GROUP BY value ORDER BY n DESC`,
      ...range,
    );
  const device = {
    forms: Object.fromEntries(forms.map((x) => [x.form, x.n])),
    versions: await dist("e.version"),
    ios: await dist(`${p("ios")}`),
    theme: await dist(`${p("theme")}`),
    largeText: await dist(`${p("largeText")}`),
    voiceOver: await dist(`${p("voiceOver")}`),
    lang: await dist(`${p("lang")}`),
  };

  return {
    range: r,
    daily,
    studyAvg: Math.round(studyAvg[0]?.avg ?? 0),
    retention,
    funnel,
    topics: topics.map((t) => ({ ...t, accuracy: t.questions ? Math.round((100 * t.correct) / t.questions) : null })),
    exits: Object.fromEntries(exits.map((x) => [x.kind, x.n])),
    levels,
    wrong: wrong.map((w) => ({ note: noteName(w.pos), n: w.n })),
    lessons,
    device,
  };
}
