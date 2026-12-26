// Kimliksiz kullanım sayımları (solvato-ios docs/ozellikler/veri-kullanici-hesabinda.md): kimlik taşıyan istek alınmaz,
// yalnız günlük toplamlar saklanır, 13 aydan eskiler silinir; panel sayıları ve panelin yalnız yöneticiye açılması.
import { beforeEach, describe, expect, it } from "vitest";
import { BATCH_LIMIT, RETENTION_DAYS, cleanup, dayOf, mondayOf } from "../src/analytics";
import { b64url } from "../src/crypto";
import { handle } from "../src/index";
import { clearAccessCache, handlePanel } from "../src/panel";
import { RANKS, lastFullWeek, noteName, summary } from "../src/stats";
import type { Deps, PanelEnv } from "../src/env";
import { type Ctx, setup } from "./helpers";

let c: Ctx;
beforeEach(async () => {
  c = await setup();
  clearAccessCache();
});

const today = () => dayOf(sec());
const sec = () => Math.floor(c.deps.now() / 1000);
const shift = (day: string, n: number) => new Date(Date.parse(day) + n * 86400_000).toISOString().slice(0, 10);
const ev = (name: string, props: Record<string, unknown> = {}, day = today()) => ({ name, day, props });

async function raw(body: unknown, path = "/v1/counts") {
  const res = await handle(
    new Request("https://solvato.example.workers.dev" + path, {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    c.env,
    c.deps,
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const post = (counts: unknown[], over: Record<string, unknown> = {}) => raw({ platform: "ios", form: "phone", counts, ...over });
const rows = (sql: string) => c.db.raw.prepare(sql).all() as Record<string, unknown>[];
const counts = () =>
  Object.fromEntries(rows("SELECT metric, value, n FROM counts").map((r) => [r.metric + (r.value ? ":" + r.value : ""), r.n]));

describe("Sayım toplama", () => {
  it("aynı sayımlar tek satırda toplanır; olay tek tek saklanmaz", async () => {
    const r = await post([ev("active_day"), ev("install"), ev("lesson_open", { lesson: "notes-treble" }), ev("lesson_open", { lesson: "notes-treble" })]);
    expect(r).toEqual({ status: 200, body: { accepted: 4 } });
    await post([ev("active_day")]);
    expect(counts()).toEqual({ active_day: 2, install: 1, "lesson_open:notes-treble": 2 });
    expect(rows("SELECT COUNT(*) AS n FROM counts")[0].n).toBe(3);
  });

  it("tabloda cihaz, sıra, saat ya da IP sütunu yok", () => {
    const cols = rows("PRAGMA table_info(counts)").map((x) => x.name);
    expect(cols).toEqual(["day", "platform", "form", "metric", "value", "n"]);
  });

  it("kimlik taşıyan gövde ya da olay alınmaz", async () => {
    expect((await post([ev("active_day")], { device: "8F4E2C1A-1B2C-4D5E-8F90-123456789ABC" })).status).toBe(400);
    for (const extra of [{ device: "x" }, { seq: 4 }, { time: 1 }, { version: "1.1" }]) {
      expect((await post([{ ...ev("active_day"), ...extra }])).body).toEqual({ accepted: 0 });
    }
    expect(counts()).toEqual({});
  });

  it("bilinmeyen alan atılır; bozuk olay atlanır", async () => {
    const r = await post([
      ev("round_end", { kind: "topic", topic: "treble", questions: 10, correct: 8, seconds: 40, wrong: ["treble:70", "bozuk", 3], ad: "Ada" }),
      ev("yok"), ev("toString"), ev("active_day", {}, "2026-13-40"), ev("active_day", {}, "2020-01-01"), ev("active_day", {}, shift(today(), 3)),
      ev("lesson_open", { lesson: "boşluklu ad <b>" }), ev("return", { day: 3, cohortWeek: mondayOf(today()) }),
      ev("return", { day: 1, cohortWeek: shift(mondayOf(today()), 1) }), ev("return", { day: 1 }),
      ev("first", { what: "x" }), ev("week_profile", { field: "email", value: "a" }), null, 5, [],
    ]);
    expect(r.body).toEqual({ accepted: 1 });
    expect(counts()).toEqual({
      "round_end:topic|treble": 1, "round_questions:topic|treble": 10, "round_correct:topic|treble": 8, "round_seconds:topic|treble": 40, "wrong:treble:70": 1,
    });
  });

  it("haftalık bilgiler ayrı ayrı sayılır, birleşimleri saklanmaz", async () => {
    await post([ev("week_profile", { field: "rank", value: "5" }), ev("week_profile", { field: "os", value: "18.2" })]);
    expect(rows("SELECT metric, value FROM counts ORDER BY metric")).toEqual([
      { metric: "week_os", value: "18.2" }, { metric: "week_rank", value: "5" },
    ]);
  });

  it("parti sınırı ve bozuk gövde", async () => {
    expect((await post(Array.from({ length: BATCH_LIMIT + 1 }, () => ev("active_day")))).status).toBe(400);
    expect((await post([])).status).toBe(400);
    expect((await raw("bozuk")).status).toBe(400);
    expect((await raw("null")).status).toBe(400);
    expect((await post([ev("active_day")], { platform: "web" })).status).toBe(400);
    expect((await raw("x".repeat(300 * 1024))).status).toBe(413);
    expect((await post(Array.from({ length: BATCH_LIMIT }, () => ev("active_day")))).body).toEqual({ accepted: BATCH_LIMIT });
  });

  it("istek sınırı IP başına, geçiş isteklerinden ayrı sayaçla", async () => {
    const keys: string[] = [];
    c.env.RATE = { limit: async ({ key }) => (keys.push(key), { success: keys.length < 2 }) };
    expect((await post([ev("active_day")])).status).toBe(200);
    expect((await post([ev("active_day")])).status).toBe(429);
    expect(keys[0]).toBe("c:203.0.113.9");
    expect(JSON.stringify(rows("SELECT * FROM counts"))).not.toContain("203.0.113");
  });

  it("13 aydan eski günler silinir", async () => {
    await post([ev("active_day"), ev("active_day", {}, shift(today(), -RETENTION_DAYS))]);
    expect(rows("SELECT day FROM counts")).toHaveLength(2);
    c.advance(2 * 86400_000);
    await cleanup(c.env, c.deps);
    expect(rows("SELECT day FROM counts")).toHaveLength(1);
  });
});

describe("Eski sürüm (2045)", () => {
  it("cihaz numaralı olaylar ve mesajlar kaydedilmez", async () => {
    const old = { device: "8F4E2C1A-1B2C-4D5E-8F90-123456789ABC", seq: 1, name: "lesson_open", time: 1796000000, version: "1.0", platform: "ios", form: "phone", props: {} };
    expect(await raw({ events: [old] }, "/v1/events")).toEqual({ status: 204, body: null });
    expect((await raw({ message: "Merhaba", email: "ada@ornek.com", app: "1.0", ios: "18.2", form: "phone" }, "/v1/messages")).status).toBe(503);
    for (const t of ["an_devices", "an_events", "an_days", "messages", "counts"]) expect(rows(`SELECT * FROM ${t}`)).toEqual([]);
  });

  it("silme betikleri yalnız kendi tablolarını siler; sayım sonra da çalışır", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = (f: string) => readFileSync(new URL("../silme/" + f, import.meta.url), "utf8");
    const names = () => rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((x) => x.name);
    c.db.raw.exec(sql("1-kullanim-ve-mesajlar.sql"));
    expect(names()).toEqual(["counts", "docs", "identities", "sessions", "users"]);
    c.db.raw.exec(sql("2-hesaplar.sql"));
    expect(names()).toEqual(["counts"]);
    expect((await post([ev("active_day")])).status).toBe(200);
    await cleanup(c.env, c.deps);
  });
});

describe("Panel sayıları", () => {
  // Sahte saat: 29 Kasım 2026 Pazar
  const sum = (over: Record<string, unknown> = {}) => summary(c.db, { from: shift(today(), -29), to: today(), form: "all", ...over });

  it("nota adları ve son tam hafta", () => {
    expect(noteName("treble:90")).toBe("Do4 (Sol)");
    expect(noteName("bass:30")).toBe("Do4 (Fa)");
    expect(noteName("treble:70")).toBe("Sol4 (Sol)");
    expect(lastFullWeek("2026-11-29")).toBe("2026-11-16"); // pazar: hafta sürüyor
    expect(lastFullWeek("2026-11-30")).toBe("2026-11-23");
  });

  it("günlük, haftalık, ortalama çalışma ve geri gelme", async () => {
    const week = mondayOf(today());
    const lastWeek = shift(week, -7);
    await post([
      ev("install", {}, lastWeek), ev("install", {}, lastWeek), ev("install"),
      ev("active_day"), ev("active_day"), ev("active_day", {}, lastWeek), ev("active_week", {}, lastWeek), ev("active_week", {}, week), ev("active_week"),
      ev("study_time", { seconds: 90 }), ev("study_time", { seconds: 210 }, lastWeek),
      ev("return", { day: 1, cohortWeek: lastWeek }, shift(lastWeek, 1)), ev("return", { day: 7, cohortWeek: lastWeek }), ev("return", { day: 7, cohortWeek: lastWeek }),
    ]);
    const s = await sum();
    expect(s.daily).toHaveLength(30);
    expect(s.daily.at(-1)).toEqual({ day: today(), dau: 2, installs: 1, study: 90 });
    expect(s.studyAvg).toBe(100); // 300 sn / 3 günlük aktif
    expect(s.weekly.at(-1)).toEqual({ week, active: 2, installs: 1 });
    expect(s.weekly.at(-2)).toEqual({ week: lastWeek, active: 1, installs: 2 });
    expect(s.retention).toEqual([{ week: lastWeek, n: 2, d1: 1, d7: 2, d30: 0 }, { week, n: 1, d1: 0, d7: 0, d30: 0 }]);
  });

  it("haftalar aralık başında kesilmez", async () => {
    await post([ev("active_week", {}, "2026-11-16"), ev("install", {}, "2026-11-16")]);
    const s = await sum({ from: "2026-11-19" });
    expect(s.weekly[0]).toEqual({ week: "2026-11-16", active: 1, installs: 1 });
    expect(s.funnel.installs).toBe(0); // huni ve günlük tablo seçilen aralık
  });

  it("huni, konu, seviye, yanlış nota ve dersler", async () => {
    await post([
      ev("install"), ev("onboarding_step", { step: "intro" }), ev("onboarding_step", { step: "do" }),
      ev("onboarding_end", { result: "done", level: 2, clef: "treble", goal: 10 }),
      ev("first", { what: "round_started" }), ev("first", { what: "round_finished" }), ev("first", { what: "account" }), ev("return", { day: 1, cohortWeek: mondayOf(today()) }),
      ev("round_end", { kind: "topic", topic: "treble", level: 1, questions: 10, correct: 5, seconds: 30, wrong: ["treble:70", "treble:70"] }),
      ev("round_end", { kind: "topic", topic: "treble", level: 1, questions: 10, correct: 10, seconds: 30, wrong: [] }),
      ev("round_exit", { kind: "topic", topic: "treble", answered: 3 }), ev("lesson_open", { lesson: "ritim" }),
    ]);
    const s = await sum();
    expect(s.funnel).toMatchObject({ installs: 1, ends: { done: 1 }, roundStarted: 1, roundFinished: 1, secondDay: 1, account: 1, teacherCode: 0, reminder: 0 });
    expect(s.funnel.steps.slice(0, 3)).toEqual([{ step: "intro", n: 1 }, { step: "do", n: 1 }, { step: "sol", n: 0 }]);
    expect(s.topics).toEqual([{ kind: "topic", topic: "treble", rounds: 2, accuracy: 75 }]);
    expect(s.exits).toEqual({ topic: 1 });
    expect(s.levels).toEqual([{ level: 2, n: 1 }]);
    expect(s.wrong).toEqual([{ note: "Sol4 (Sol)", n: 2 }]);
    expect(s.lessons).toEqual([{ lesson: "ritim", n: 1 }]);
  });

  it("ünvan ve cihaz dağılımı yalnız son tam haftadan (haftalar toplanmaz); platform süzgeci", async () => {
    const week = lastFullWeek(today());
    const profile = (rank: string, os: string, near: string) => [
      ev("active_week", {}, week), ev("week_profile", { field: "rank", value: rank }, week), ev("week_profile", { field: "os", value: os }, week),
      ev("week_profile", { field: "nearLast", value: near }, week),
    ];
    await post([...profile("5", "ios-18.2", "false"), ...profile("14", "ios-18.2", "true"), ...profile("99999", "ios-17.0", "false")]);
    await post(profile("15", "android-15", "false"), { platform: "android", form: "tablet" });
    await post([ev("week_profile", { field: "rank", value: "5" }), ev("week_profile", { field: "rank", value: "5" }, shift(week, -1))]);
    const s = await sum();
    expect(s.ranks.week).toBe(week);
    expect(s.ranks.rows).toHaveLength(15);
    expect(s.ranks.rows[4]).toEqual({ rank: 5, label: "Porte Gezgini", n: 1 });
    expect([s.ranks.legend, s.ranks.near]).toEqual([1, 1]);
    expect(s.device.platforms).toEqual({ ios: 3, android: 1 });
    expect(s.device.forms).toEqual({ phone: 3, tablet: 1 });
    expect(s.device.os[0]).toEqual({ value: "ios-18.2", n: 2 });
    const android = await sum({ platform: "android" });
    expect(android.device.os).toEqual([{ value: "android-15", n: 1 }]);
    expect(android.ranks.legend).toBe(1);
  });

  it("ünvan listesi uygulamadaki gibi 15 basamak, son Efsane 22.000 XP", () => {
    expect(RANKS).toHaveLength(15);
    expect(RANKS.at(-1)).toEqual({ min: 22000, label: "Efsane" });
  });
});

describe("Panel girişi (Cloudflare Access)", () => {
  async function access() {
    const pair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const pub = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
    const enc = new TextEncoder();
    const sign = async (claims: object) => {
      const h = b64url(enc.encode(JSON.stringify({ alg: "RS256", kid: "k1" })));
      const p = b64url(enc.encode(JSON.stringify(claims)));
      return h + "." + p + "." + b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, enc.encode(h + "." + p)));
    };
    const deps: Deps = {
      now: c.deps.now,
      fetch: (async (u: RequestInfo | URL) =>
        String(u) === "https://solfado.cloudflareaccess.com/cdn-cgi/access/certs"
          ? new Response(JSON.stringify({ keys: [pub] }))
          : new Response("", { status: 404 })) as typeof fetch,
    };
    const env: PanelEnv = { DB: c.env.DB, ACCESS_TEAM: "solfado", ACCESS_AUD: "aud-1", ADMIN_EMAIL: "solfado.destek@gmail.com" };
    const claims = (over: object = {}) => ({
      iss: "https://solfado.cloudflareaccess.com",
      aud: ["aud-1"],
      exp: sec() + 600,
      email: "solfado.destek@gmail.com",
      ...over,
    });
    const get = async (path: string, token?: string, e = env) =>
      handlePanel(new Request("https://panel.example.workers.dev" + path, { headers: token ? { "cf-access-jwt-assertion": token } : {} }), e, deps);
    return { sign, claims, get, env };
  }

  it("yalnız yönetici e-postası girer", async () => {
    const a = await access();
    expect((await a.get("/")).status).toBe(403);
    expect((await a.get("/", await a.sign(a.claims({ email: "baska@gmail.com" })))).status).toBe(403);
    expect((await a.get("/", await a.sign(a.claims({ aud: ["baska"] })))).status).toBe(403);
    expect((await a.get("/", await a.sign(a.claims({ exp: sec() - 10 })))).status).toBe(403);
    expect((await a.get("/", (await a.sign(a.claims())).slice(0, -4) + "AAAA")).status).toBe(403);
    const ok = await a.get("/", await a.sign(a.claims()));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("Solfado · Panel");
    const api = await a.get("/api/summary?days=7&form=tablet", await a.sign(a.claims()));
    expect(api.status).toBe(200);
    expect(((await api.json()) as { range: { form: string } }).range.form).toBe("tablet");
    const year = (await (await a.get("/api/summary?days=365", await a.sign(a.claims()))).json()) as { daily: unknown[]; weekly: unknown[] };
    expect(year.daily).toHaveLength(365);
    expect(year.weekly.length).toBeGreaterThanOrEqual(53);
  });

  it("Access ayarı yoksa kimse giremez", async () => {
    const a = await access();
    const token = await a.sign(a.claims());
    expect((await a.get("/", token, { ...a.env, ACCESS_AUD: "" })).status).toBe(403);
  });
});
