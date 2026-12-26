// Admin panelinin sayıları (solvato-ios docs/ozellikler/veri-kullanici-hesabinda.md): hepsi kimliksiz günlük toplamlardan
// (`counts`, analytics.ts). Tarih aralığı, cihaz türü ve platform süzgeci. Haftalık bilgiler (ünvan, cihaz ve sürüm)
// yalnız son tam haftadan: aynı cihaz her hafta yeniden sayıldığı için haftalar toplanmaz. Günler telefonun günü.
import { mondayOf } from "./analytics";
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
const NAMES = ["Do", "Re", "Mi", "Fa", "Sol", "La", "Si"];

/** Porte konumunu nota adına çevirir: "treble:70" → "Sol4" (Sol anahtarında y=90 Do4, Fa anahtarında y=30 Do4; adım 5) */
export function noteName(pos: string): string {
  const m = /^(treble|bass):(-?\d+)$/.exec(pos);
  if (!m) return pos;
  const y = Number(m[2]);
  const idx = 28 + Math.round(((m[1] === "treble" ? 90 : 30) - y) / 5);
  return NAMES[((idx % 7) + 7) % 7] + Math.floor(idx / 7) + (m[1] === "treble" ? " (Sol)" : " (Fa)");
}

const addDays = (day: string, n: number) => new Date(Date.parse(day + "T00:00:00Z") + n * 86400_000).toISOString().slice(0, 10);

/** Son tam haftanın pazartesisi: içinde bulunulan hafta sürdüğü için sayılmaz */
export const lastFullWeek = (to: string) => addDays(mondayOf(to), -7);

export async function summary(db: DB, r: Range) {
  const platform = r.platform ?? "all";
  const filter =
    (r.form === "all" ? "" : ` AND form = '${r.form}'`) + (platform === "all" ? "" : ` AND platform = '${platform}'`);
  /** Ölçünün aralıktaki toplamları, `by` sütununa göre */
  const sums = async (metric: string, from: string, to: string, by: "day" | "value" | "platform" | "form" = "value") => {
    const { results } = await db
      .prepare(`SELECT ${by} AS k, SUM(n) AS n FROM counts WHERE metric = ?1 AND day BETWEEN ?2 AND ?3${filter} GROUP BY k ORDER BY n DESC, k`)
      .bind(metric, from, to)
      .all<{ k: string; n: number }>();
    return results;
  };
  const inRange = (metric: string, by?: "day" | "value") => sums(metric, r.from, r.to, by);
  const map = (rows: { k: string; n: number }[]) => new Map(rows.map((x) => [x.k, x.n]));
  const total = (rows: { n: number }[]) => rows.reduce((a, x) => a + x.n, 0);

  // 1. Günlük kullanım. Haftalar kesilmesin diye ilk haftanın pazartesisinden okunur.
  const firstWeek = mondayOf(r.from);
  const active = map(await inRange("active_day", "day"));
  const study = map(await inRange("study_seconds", "day"));
  const installRows = await sums("install", firstWeek, r.to, "day");
  const installs = map(installRows);
  const daily: { day: string; dau: number; installs: number; study: number }[] = [];
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) {
    daily.push({ day: d, dau: active.get(d) ?? 0, installs: installs.get(d) ?? 0, study: study.get(d) ?? 0 });
  }
  const byWeek = (rows: { k: string; n: number }[]) => {
    const m = new Map<string, number>();
    for (const x of rows) m.set(mondayOf(x.k), (m.get(mondayOf(x.k)) ?? 0) + x.n);
    return m;
  };
  const activeWeeks = byWeek(await sums("active_week", firstWeek, r.to, "day"));
  const installWeeks = byWeek(installRows);
  const weekly: { week: string; active: number; installs: number }[] = [];
  for (let w = firstWeek; w <= r.to; w = addDays(w, 7)) {
    weekly.push({ week: w, active: activeWeeks.get(w) ?? 0, installs: installWeeks.get(w) ?? 0 });
  }
  const dauTotal = daily.reduce((a, d) => a + d.dau, 0);
  const studyTotal = daily.reduce((a, d) => a + d.study, 0);

  // Geri gelme: kurulum haftasının (cohortWeek) dönüşleri / o haftanın kurulumları
  const until = addDays(r.to, 1); // telefonun günü bir gün ileride olabilir
  const back = async (n: number) => map(await sums("return" + n, firstWeek, until));
  const [d1, d7, d30] = [await back(1), await back(7), await back(30)];
  const retention = weekly
    .filter((w) => w.installs > 0)
    .map((w) => ({ week: w.week, n: w.installs, d1: d1.get(w.week) ?? 0, d7: d7.get(w.week) ?? 0, d30: d30.get(w.week) ?? 0 }));

  // 2. Huni: aralıktaki sayımlar (cihaz bağlanamadığı için "aynı kişiler" değil, aynı dönem)
  const steps = map(await inRange("onboarding_step"));
  const first = map(await inRange("first"));
  const funnel = {
    installs: daily.reduce((a, d) => a + d.installs, 0),
    steps: STEPS.map((s) => ({ step: s, n: steps.get(s) ?? 0 })),
    ends: Object.fromEntries(map(await inRange("onboarding_end"))),
    roundStarted: first.get("round_started") ?? 0,
    roundFinished: first.get("round_finished") ?? 0,
    secondDay: total(await inRange("return1")),
    account: first.get("account") ?? 0,
    teacherCode: first.get("teacher_code") ?? 0,
    reminder: first.get("reminder") ?? 0,
  };

  // 3. Konu ve seviye
  const questions = map(await inRange("round_questions"));
  const correct = map(await inRange("round_correct"));
  const topics = (await inRange("round_end")).map((x) => {
    const [kind, topic] = x.k.split("|");
    const q = questions.get(x.k) ?? 0;
    return { kind, topic, rounds: x.n, accuracy: q ? Math.round((100 * (correct.get(x.k) ?? 0)) / q) : null };
  });
  const levels = (await inRange("onboarding_level"))
    .map((x) => ({ level: Number(x.k), n: x.n }))
    .sort((a, b) => a.level - b.level);

  // 4. Haftalık bilgiler: son tam hafta
  const week = lastFullWeek(r.to);
  const inWeek = (metric: string, by?: "value" | "platform" | "form") => sums(metric, week, addDays(week, 6), by);
  const dist = async (field: string) => (await inWeek("week_" + field)).map((x) => ({ value: x.k, n: x.n }));
  const device = {
    week,
    forms: Object.fromEntries(map(await inWeek("active_week", "form"))),
    platforms: Object.fromEntries(map(await inWeek("active_week", "platform"))),
    versions: await dist("app"),
    os: await dist("os"),
    theme: await dist("theme"),
    largeText: await dist("largeText"),
    voiceOver: await dist("voiceOver"),
    lang: await dist("lang"),
  };

  // 5. Ünvanlar: bozuk değer grafiği şişirmesin, 1–100 arası sayılır
  const top = RANKS.length;
  const known = (await inWeek("week_rank")).map((x) => ({ rank: Number(x.k), n: x.n })).filter((x) => x.rank >= 1 && x.rank <= 100);
  const ranks = {
    week,
    rows: Array.from({ length: Math.max(top, ...known.map((x) => x.rank)) }, (_, i) => ({
      rank: i + 1,
      label: RANKS[i]?.label ?? i + 1 + ". ünvan",
      n: total(known.filter((x) => x.rank === i + 1)),
    })),
    legend: total(known.filter((x) => x.rank >= top)),
    near: map(await inWeek("week_nearLast")).get("true") ?? 0,
    last: { label: RANKS[top - 1].label, min: RANKS[top - 1].min },
  };

  return {
    range: r,
    daily,
    weekly,
    studyAvg: dauTotal ? Math.round(studyTotal / dauTotal) : 0,
    retention,
    funnel,
    topics,
    exits: Object.fromEntries(map(await inRange("round_exit"))),
    levels,
    wrong: (await inRange("wrong")).slice(0, 10).map((x) => ({ note: noteName(x.k), n: x.n })),
    lessons: (await inRange("lesson_open")).slice(0, 15).map((x) => ({ lesson: x.k, n: x.n })),
    ranks,
    device,
  };
}
