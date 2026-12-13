// Anonim kullanım analitiği (solvato-ios docs/ozellikler/analitik.md): olay kabulü ve doğrulama (bilinmeyen alan atılır,
// bozuk olay atlanır), aynı olayın iki kez sayılmaması, günlük özet ve çalışma süresi, 13 aydan eski kayıtların
// silinmesi, panelin yalnız yöneticiye açılması ve panel sayıları.
import { beforeEach, describe, expect, it } from "vitest";
import { BATCH_LIMIT, RETENTION_DAYS, cleanup, dayOf } from "../src/analytics";
import { b64url } from "../src/crypto";
import { handle } from "../src/index";
import { clearAccessCache, handlePanel } from "../src/panel";
import { RANKS, noteName, summary } from "../src/stats";
import type { Deps, PanelEnv } from "../src/env";
import { type Ctx, setup } from "./helpers";

let c: Ctx;
beforeEach(async () => {
  c = await setup();
  clearAccessCache();
});

const DEV = "8F4E2C1A-1B2C-4D5E-8F90-123456789ABC";
const DEV2 = "11111111-2222-4333-8444-555555555555";
const sec = () => Math.floor(c.deps.now() / 1000);

function event(over: Record<string, unknown> = {}) {
  return {
    device: DEV,
    seq: 1,
    name: "lesson_open",
    time: sec(),
    version: "1.1",
    platform: "ios",
    form: "phone",
    props: { lesson: "notes-treble" },
    ...over,
  };
}

async function post(events: unknown[] | unknown) {
  const res = await handle(
    new Request("https://solvato.example.workers.dev/v1/events", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
      body: JSON.stringify(Array.isArray(events) ? { events } : events),
    }),
    c.env,
    c.deps,
  );
  return { status: res.status, body: (await res.json()) as { accepted?: number; error?: string } };
}

const rows = (sql: string) => c.db.raw.prepare(sql).all() as Record<string, unknown>[];

describe("Olay toplama", () => {
  it("geçerli olaylar kaydedilir; cihaz ve günlük özet oluşur", async () => {
    const r = await post([event(), event({ seq: 2, name: "open", props: { ios: "18.2", theme: "dark", largeText: false, voiceOver: true, lang: "tr" } })]);
    expect(r).toEqual({ status: 200, body: { accepted: 2 } });
    expect(rows("SELECT device, seq, name FROM an_events ORDER BY seq")).toEqual([
      { device: DEV.toLowerCase(), seq: 1, name: "lesson_open" },
      { device: DEV.toLowerCase(), seq: 2, name: "open" },
    ]);
    expect(rows("SELECT id, first_day, last_day, form FROM an_devices")).toEqual([
      { id: DEV.toLowerCase(), first_day: dayOf(sec()), last_day: dayOf(sec()), form: "phone" },
    ]);
    expect(rows("SELECT COUNT(*) AS n FROM an_days")[0].n).toBe(1);
  });

  it("aynı olay iki kez sayılmaz (yeniden gönderim)", async () => {
    await post([event(), event({ seq: 2 })]);
    await post([event({ seq: 2 }), event({ seq: 3 })]);
    expect(rows("SELECT COUNT(*) AS n FROM an_events")[0].n).toBe(3);
  });

  it("bilinmeyen alan atılır, bozuk olay atlanır", async () => {
    const r = await post([
      event({ props: { lesson: "notes-treble", name: "Zeynep", email: "x@y.z" }, ip: "1.2.3.4", accountId: "abc" }),
      event({ seq: 2, name: "bilinmeyen" }),
      event({ seq: 3, device: "Zeynep" }),
      event({ seq: 4, platform: "web" }),
      event({ seq: 5, time: sec() + 3 * 86400 }),
      event({ seq: 6, props: { lesson: "<script>" } }),
      event({ seq: 7, name: "round_end", props: { kind: "topic", topic: "treble", level: 1, questions: 10, correct: 7, seconds: 30, wrong: ["treble:70", "x", "bass:30"] } }),
    ]);
    expect(r.body.accepted).toBe(3);
    const props = rows("SELECT seq, props FROM an_events ORDER BY seq").map((x) => [x.seq, JSON.parse(x.props as string)]);
    expect(props).toEqual([
      [1, { lesson: "notes-treble" }],
      [6, {}],
      [7, { kind: "topic", topic: "treble", level: 1, questions: 10, correct: 7, seconds: 30, wrong: ["treble:70", "bass:30"] }],
    ]);
    // Tablolarda IP, ad, e-posta sütunu yok
    const cols = ["an_events", "an_devices", "an_days"].flatMap((t) => rows(`PRAGMA table_info(${t})`).map((x) => x.name));
    expect(cols.some((n) => /ip|name_|email|account/.test(String(n)))).toBe(false);
  });

  it("açılışta ünvan ve XP kabul edilir; bozuk değer atılır", async () => {
    await post([
      event({ name: "open", props: { ios: "18.2", theme: "dark", largeText: false, voiceOver: false, lang: "tr", rank: 5, xp: 1200, extra: 1 } }),
      event({ seq: 2, name: "open", props: { ios: "18.2", rank: "Efsane", xp: -3 } }),
      event({ seq: 3, name: "round_end", props: { kind: "topic", rank: 5, xp: 10 } }),
    ]);
    const props = rows("SELECT props FROM an_events ORDER BY seq").map((x) => JSON.parse(x.props as string));
    expect(props).toEqual([
      { ios: "18.2", theme: "dark", largeText: false, voiceOver: false, lang: "tr", rank: 5, xp: 1200 },
      { ios: "18.2" },
      { kind: "topic" },
    ]);
  });

  it("parti sınırı ve bozuk gövde", async () => {
    expect((await post([])).status).toBe(400);
    expect((await post(Array.from({ length: BATCH_LIMIT + 1 }, (_, i) => event({ seq: i + 1 })))).status).toBe(400);
    expect((await post({ foo: 1 })).status).toBe(400);
    expect((await post(Array.from({ length: BATCH_LIMIT }, (_, i) => event({ seq: i + 1 })))).body.accepted).toBe(BATCH_LIMIT);
  });

  it("çalışma süresi o günün özetine yazılır (tekrar gelirse aynı değer)", async () => {
    const yesterday = sec() - 86400;
    await post([event({ name: "study_time", time: yesterday, props: { seconds: 900 } })]);
    await post([event({ name: "study_time", time: yesterday, props: { seconds: 900 } })]);
    expect(rows("SELECT day, study_sec FROM an_days")).toEqual([{ day: dayOf(yesterday), study_sec: 900 }]);
  });

  it("13 aydan eski kayıtlar silinir", async () => {
    const old = sec() - (RETENTION_DAYS - 1) * 86400;
    await post([event({ time: old }), event({ seq: 2, device: DEV2, time: old })]);
    await post([event({ seq: 3 })]);
    c.advance(5 * 86400 * 1000);
    await cleanup(c.env, c.deps);
    expect(rows("SELECT seq FROM an_events")).toEqual([{ seq: 3 }]);
    expect(rows("SELECT id FROM an_devices")).toEqual([{ id: DEV.toLowerCase() }]);
    expect(rows("SELECT COUNT(*) AS n FROM an_days")[0].n).toBe(1);
  });
});

describe("Panel sayıları", () => {
  it("nota adları", () => {
    expect(noteName("treble:90")).toBe("Do4 (Sol)");
    expect(noteName("treble:70")).toBe("Sol4 (Sol)");
    expect(noteName("bass:65")).toBe("Do3 (Fa)");
    expect(noteName("bass:10")).toBe("Sol4 (Fa)");
  });

  it("dört bölüm dolu", async () => {
    const t = sec();
    const steps = ["intro", "do", "sol", "teacher", "setup", "done"];
    await post([
      ...steps.map((s, i) => event({ seq: i + 1, name: "onboarding_step", props: { step: s } })),
      event({ seq: 10, name: "onboarding_end", props: { result: "done", level: 1, clef: "treble", goal: 10 } }),
      event({ seq: 11, name: "open", props: { ios: "18.2", theme: "dark", largeText: true, voiceOver: false, lang: "tr" } }),
      event({ seq: 12, name: "round_end", props: { kind: "topic", topic: "treble", level: 1, questions: 10, correct: 7, seconds: 40, wrong: ["treble:70"] } }),
      event({ seq: 13, name: "round_exit", props: { kind: "chord", topic: "chords", answered: 2 } }),
      event({ seq: 14, name: "reminder", props: { action: "on" } }),
    ]);
    await post([
      event({ device: DEV2, form: "tablet", name: "onboarding_step", props: { step: "intro" } }),
      event({ device: DEV2, form: "tablet", seq: 2, name: "onboarding_end", props: { result: "skipped", level: 1, clef: "both", goal: 10 } }),
      event({ device: DEV2, form: "tablet", seq: 3, name: "round_end", props: { kind: "topic", topic: "treble", level: 2, questions: 10, correct: 5, seconds: 40, wrong: ["treble:70", "bass:30"] } }),
    ]);
    const today = dayOf(t);
    const s = await summary(c.env.DB, { from: dayOf(t - 6 * 86400), to: today, form: "all" });
    expect(s.daily).toHaveLength(7);
    expect(s.daily[6]).toMatchObject({ day: today, dau: 2, wau: 2, installs: 2 });
    expect(s.weekly.at(-1)).toMatchObject({ active: 2, installs: 2 });
    expect(s.weekly.reduce((n, w) => n + w.installs, 0)).toBe(2);
    expect(s.funnel.installs).toBe(2);
    expect(s.funnel.steps.find((x) => x.step === "intro")?.n).toBe(2);
    expect(s.funnel.steps.find((x) => x.step === "done")?.n).toBe(1);
    expect(s.funnel.ends).toEqual({ done: 1, skipped: 1 });
    expect(s.funnel).toMatchObject({ roundStarted: 2, roundFinished: 2, reminder: 1, account: 0 });
    expect(s.topics).toEqual([{ kind: "topic", topic: "treble", rounds: 2, questions: 20, correct: 12, devices: 2, accuracy: 60 }]);
    expect(s.exits).toEqual({ chord: 1 });
    expect(s.levels).toEqual([{ level: 1, n: 1 }, { level: 2, n: 1 }]);
    expect(s.wrong[0]).toEqual({ note: "Sol4 (Sol)", n: 2 });
    expect(s.device.forms).toEqual({ phone: 1, tablet: 1 });
    expect(s.device.theme).toEqual([{ value: "dark", n: 1 }]);
    // iPad süzgeci
    const ipad = await summary(c.env.DB, { from: dayOf(t - 6 * 86400), to: today, form: "tablet" });
    expect(ipad.funnel.installs).toBe(1);
    expect(ipad.topics[0].rounds).toBe(1);
  });

  it("platform süzgeci ve işletim sistemi sürümü (iOS / Android)", async () => {
    const t = sec();
    await post([event({ name: "open", props: { ios: "18.2", theme: "dark" } })]);
    await post([event({ device: DEV2, platform: "android", name: "open", props: { ios: "15", theme: "light" } })]);
    const range = { from: dayOf(t - 6 * 86400), to: dayOf(t), form: "all" as const };
    const s = await summary(c.env.DB, range);
    expect(s.device.platforms).toEqual({ ios: 1, android: 1 });
    expect(s.device.os).toEqual(expect.arrayContaining([{ value: "iOS 18.2", n: 1 }, { value: "Android 15", n: 1 }]));
    const android = await summary(c.env.DB, { ...range, platform: "android" });
    expect(android.device.platforms).toEqual({ android: 1 });
    expect(android.device.os).toEqual([{ value: "Android 15", n: 1 }]);
    expect(android.device.theme).toEqual([{ value: "light", n: 1 }]);
    const ios = await summary(c.env.DB, { ...range, platform: "ios" });
    expect(ios.daily[6].dau).toBe(1);
  });
});

describe("Panel: ünvanlar", () => {
  const D = ["aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd", "eeeeeeee"].map((x) => x + "-1111-4222-8333-444444444444");
  const open = (device: string, seq: number, props: object, over: object = {}) =>
    event({ device, seq, name: "open", props: { ios: "18.2", ...props }, ...over });

  it("ünvan listesi uygulamadaki gibi 15 basamak, son Efsane 22.000 XP", () => {
    expect(RANKS).toHaveLength(15);
    expect(RANKS[0]).toEqual({ min: 0, label: "Yeni Başlayan" });
    expect(RANKS[14]).toEqual({ min: 22000, label: "Efsane" });
  });

  it("son açılıştaki ünvan sayılır; Efsane, yaklaşan ve bilgisi olmayan", async () => {
    const t = sec();
    await post([open(D[0], 1, { rank: 1, xp: 40 }, { time: t - 3600 }), open(D[0], 2, { rank: 2, xp: 150 })]);
    await post([open(D[1], 1, { rank: 15, xp: 23000 })]);
    await post([open(D[2], 1, { rank: 14, xp: 20500 })]);
    await post([open(D[3], 1, { rank: 14, xp: 18000 }, { form: "tablet" })]);
    await post([open(D[4], 1, {}, { version: "1.0" })]);
    const range = { from: dayOf(t - 6 * 86400), to: dayOf(t) };
    const s = await summary(c.env.DB, { ...range, form: "all" });
    expect(s.ranks.rows).toHaveLength(15);
    expect(s.ranks.rows[0]).toEqual({ rank: 1, label: "Yeni Başlayan", n: 0 });
    expect(s.ranks.rows[1].n).toBe(1);
    expect(s.ranks.rows[13].n).toBe(2);
    expect(s.ranks.rows[14]).toEqual({ rank: 15, label: "Efsane", n: 1 });
    expect(s.ranks).toMatchObject({ legend: 1, near: 1, unknown: 1, last: { label: "Efsane", min: 22000 } });
    // iPad süzgeci
    const ipad = await summary(c.env.DB, { ...range, form: "tablet" });
    expect(ipad.ranks).toMatchObject({ legend: 0, near: 0, unknown: 0 });
    expect(ipad.ranks.rows[13].n).toBe(1);
    // Aralık dışı: hiçbir şey
    const old = await summary(c.env.DB, { from: dayOf(t - 30 * 86400), to: dayOf(t - 20 * 86400), form: "all" });
    expect(old.ranks.rows.every((x) => x.n === 0)).toBe(true);
    expect(old.ranks).toMatchObject({ legend: 0, near: 0, unknown: 0 });
  });

  it("listede olmayan ünvan (16) da çizilir; bozuk değer bilgisi olmayan sayılır", async () => {
    await post([open(D[0], 1, { rank: 16, xp: 30000 })]);
    await post([open(D[1], 1, { rank: 5000, xp: 1 })]);
    const t = sec();
    const s = await summary(c.env.DB, { from: dayOf(t), to: dayOf(t), form: "all" });
    expect(s.ranks.rows).toHaveLength(16);
    expect(s.ranks.rows[15]).toEqual({ rank: 16, label: "16. ünvan", n: 1 });
    expect(s.ranks).toMatchObject({ legend: 1, near: 0, unknown: 1 });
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
