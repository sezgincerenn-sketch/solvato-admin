// Admin panelinin sayıları (solvato-ios docs/ozellikler/analitik.md "Admin paneli"): günlük kullanım, huni, konu ve
// seviye, ünvanlar (panel-unvan.md), cihaz ve sürüm. Tarih aralığı, cihaz türü ve platform (iOS / Android) süzgeci; tek cihazın olay listesi hiçbir sorguda yok (yalnız
// toplamlar). Günler Türkiye saatiyle (analytics.ts dayOf).
import type { DB } from "./env";

export interface Range {
  /** İlk ve son gün (dahil), YYYY-MM-DD */
  from: string;
  to: string;
  /** Cihaz türü süzgeci */
  form: "all" | "phone" | "tablet";
  /** Platform süzgeci (yoksa hepsi) */
  platform?: "all" | "ios" | "android";
}

/** Tanıtım adımları panelde bu sırayla */
export const STEPS = ["intro", "do", "sol", "teacher", "setup", "account", "done"];
/** Ünvanlar: uygulamadaki `Ranks` ile aynı (SolvatoCore Logic/Rank.swift); yeni ünvan eklenirse ikisi birlikte değişir */
export const RANKS: { min: number; label: string }[] = [
  { min: 0, label: "Yeni Başlayan" }, { min: 100, label: "Meraklı" }, { min: 300, label: "Nota Avcısı" },
  { min: 600, label: "Çırak" }, { min: 1000, label: "Porte Gezgini" }, { min: 1500, label: "Ritim Tutan" },
  { min: 2200, label: "Kulağı Açık" }, { min: 3000, label: "Kendinden Emin" }, { min: 4000, label: "Hızlı Okuyucu" },
  { min: 5500, label: "Deşifreci" }, { min: 7500, label: "Solist" }, { min: 10000, label: "Maestro Adayı" },
  { min: 13000, label: "Maestro" }, { min: 17000, label: "Virtüöz" }, { min: 22000, label: "Efsane" },
];
/** Son ünvana bu kadar XP'den az kalan "yaklaşan" sayılır */
export const NEAR_XP = 2000;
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
  const pl = r.platform ?? "all";
  const f = (t: string) =>
    [r.form === "all" ? "1" : `${t}.form = '${r.form}'`, pl === "all" ? "1" : `${t}.platform = '${pl}'`].join(" AND ");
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
  // Haftalık aktif: her takvim haftasında (pazartesi–pazar) en az bir gün açan cihaz; ilk ve son hafta aralıkla kesilir
  const weekOf = (col: string) => `date(${col}, '-' || ((CAST(strftime('%w', ${col}) AS INTEGER) + 6) % 7) || ' day')`;
  const weeklyRows = await all<{ week: string; active: number; installs: number }>(
    db,
    `SELECT ${weekOf("a.day")} AS week, COUNT(DISTINCT a.device) AS active,
       (SELECT COUNT(*) FROM an_devices v WHERE ${weekOf("v.first_day")} = ${weekOf("a.day")}
          AND v.first_day BETWEEN ?1 AND ?2 AND ${f("v")}) AS installs
     FROM an_days a WHERE a.day BETWEEN ?1 AND ?2 AND ${f("a")} GROUP BY week ORDER BY week`,
    ...range,
  );
  // Verisi olmayan haftalar da 0 ile görünsün (grafikte boşluklar gerçek boşluk)
  const weekly: { week: string; active: number; installs: number }[] = [];
  const start = new Date(r.from + "T00:00:00Z");
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  for (const d = start; d.toISOString().slice(0, 10) <= r.to; d.setUTCDate(d.getUTCDate() + 7)) {
    const week = d.toISOString().slice(0, 10);
    weekly.push(weeklyRows.find((x) => x.week === week) ?? { week, active: 0, installs: 0 });
  }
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
  const platforms = await all<{ platform: string; n: number }>(
    db,
    `SELECT a.platform, COUNT(DISTINCT a.device) AS n FROM an_days a WHERE a.day BETWEEN ?1 AND ?2 AND ${f("a")} GROUP BY a.platform`,
    ...range,
  );
  const lastOpen = `SELECT e.device, e.version, e.platform, e.props, MAX(e.at) FROM an_events e WHERE ${ev("open")} GROUP BY e.device`;
  const dist = (expr: string) =>
    all<{ value: string | number | null; n: number }>(
      db,
      `SELECT ${expr} AS value, COUNT(*) AS n FROM (${lastOpen}) e GROUP BY value ORDER BY n DESC`,
      ...range,
    );
  const device = {
    forms: Object.fromEntries(forms.map((x) => [x.form, x.n])),
    platforms: Object.fromEntries(platforms.map((x) => [x.platform, x.n])),
    versions: await dist("e.version"),
    // İşletim sistemi sürümü: "iOS 18.2" / "Android 15" (Android de sürümü `ios` alanında gönderir)
    os: await dist(`(CASE e.platform WHEN 'android' THEN 'Android ' ELSE 'iOS ' END) || ${p("ios")}`),
    theme: await dist(`${p("theme")}`),
    largeText: await dist(`${p("largeText")}`),
    voiceOver: await dist(`${p("voiceOver")}`),
    lang: await dist(`${p("lang")}`),
  };

  // 5. Ünvanlar (panelde Konu ve seviye'nin altında): aralıkta açılan cihazların son açılışındaki ünvan (1.0 sürümü göndermez: "bilgisi olmayan")
  const top = RANKS.length;
  const rankRows = await all<{ rank: number | null; n: number; legend: number; near: number }>(
    db,
    `SELECT ${p("rank")} AS rank, COUNT(*) AS n,
       SUM(${p("rank")} >= ?3) AS legend,
       SUM(${p("rank")} < ?3 AND ${p("xp")} >= ?4) AS near
     FROM (${lastOpen}) e GROUP BY rank ORDER BY rank`,
    ...range,
    top,
    RANKS[top - 1].min - NEAR_XP,
  );
  // Bozuk değer (0 ya da çok büyük) grafiği şişirmesin: 1–100 arası sayılır, gerisi "bilgisi olmayan"
  const known = rankRows.filter((x) => x.rank != null && x.rank >= 1 && x.rank <= 100);
  const shown = Math.max(top, ...known.map((x) => x.rank as number));
  const ranks = {
    rows: Array.from({ length: shown }, (_, i) => ({
      rank: i + 1,
      label: RANKS[i]?.label ?? i + 1 + ". ünvan",
      n: known.filter((x) => x.rank === i + 1).reduce((a, x) => a + x.n, 0),
    })),
    legend: known.reduce((a, x) => a + (x.legend ?? 0), 0),
    near: known.reduce((a, x) => a + (x.near ?? 0), 0),
    unknown: rankRows.filter((x) => !known.includes(x)).reduce((a, x) => a + x.n, 0),
    last: { label: RANKS[top - 1].label, min: RANKS[top - 1].min },
  };

  return {
    range: r,
    daily,
    weekly,
    studyAvg: Math.round(studyAvg[0]?.avg ?? 0),
    retention,
    funnel,
    topics: topics.map((t) => ({ ...t, accuracy: t.questions ? Math.round((100 * t.correct) / t.questions) : null })),
    exits: Object.fromEntries(exits.map((x) => [x.kind, x.n])),
    levels,
    wrong: wrong.map((w) => ({ note: noteName(w.pos), n: w.n })),
    lessons,
    ranks,
    device,
  };
}
