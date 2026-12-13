// Admin panelinin sayfası (tek dosya, dış kaynak yok). En üstte Bize yaz mesajları (/api/messages: tarih, mesaj,
// e-posta, sürüm, cihaz türü; Okundu ve Sil). Altında kullanım: tarih aralığı (7 / 30 / 90 gün, 1 yıl) ve cihaz türü süzgeci;
// beş bölüm: günlük kullanım, huni, konu ve seviye, ünvanlar (panel-unvan.md), cihaz ve sürüm. Veriyi /api/summary'den alır. Türkçe, koyu/açık
// tema sistemden. Grafikler SVG; üstüne gelince değer görünür, her grafiğin altında sayılar tablo olarak da var.
export const PANEL_HTML = `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Solfado Panel</title>
<style>
:root {
  --bg: #f6f5fb; --card: #ffffff; --text: #1d1b2a; --muted: #5f5b73; --line: #e4e1ee; --grid: #eeecf5;
  --s1: #6d3fd6; --s2: #0f8a7e; --bar: #7c4ddf; --bar-bg: #ece7fb;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #12111a; --card: #1c1a27; --text: #f1eff8; --muted: #aaa5bf; --line: #2e2b3d; --grid: #26233a;
    --s1: #a98bf5; --s2: #3cc7b6; --bar: #9f7ff2; --bar-bg: #2b2640;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.45 -apple-system, system-ui, sans-serif; }
main { max-width: 1100px; margin: 0 auto; padding: 16px; }
h1 { font-size: 22px; margin: 4px 0 12px; }
h2 { font-size: 18px; margin: 0 0 12px; }
h3 { font-size: 14px; margin: 16px 0 8px; color: var(--muted); font-weight: 600; }
.filters { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
.seg { display: inline-flex; background: var(--card); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
.seg button { border: 0; background: none; color: var(--text); padding: 8px 14px; font: inherit; cursor: pointer; }
.seg button[aria-pressed="true"] { background: var(--s1); color: #fff; }
section { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 16px; margin-bottom: 16px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.tile { border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; }
.tile b { display: block; font-size: 24px; }
.tile span { color: var(--muted); font-size: 13px; }
.grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 16px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); }
th { color: var(--muted); font-weight: 600; }
td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; }
.bars { display: grid; gap: 6px; }
.bar { display: grid; grid-template-columns: minmax(90px, 32%) 1fr auto; gap: 8px; align-items: center; font-size: 14px; }
.bar .track { background: var(--bar-bg); border-radius: 4px; height: 14px; overflow: hidden; }
.bar .fill { background: var(--bar); height: 100%; border-radius: 0 4px 4px 0; }
.bar .v { font-variant-numeric: tabular-nums; min-width: 72px; text-align: right; }
.legend { display: flex; gap: 14px; font-size: 13px; color: var(--muted); margin: 6px 0; }
.legend i { display: inline-block; width: 14px; height: 2px; vertical-align: middle; margin-right: 6px; }
svg text { fill: var(--muted); font-size: 11px; }
.note { color: var(--muted); font-size: 13px; }
details summary { cursor: pointer; color: var(--muted); font-size: 13px; margin-top: 8px; }
.msgs { display: grid; gap: 10px; }
.msg { border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; }
.msg.new { border-color: var(--s1); border-left-width: 4px; }
.msg .meta { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--muted); font-size: 13px; }
.msg .meta b { color: var(--text); font-weight: 600; }
.msg .meta a { color: var(--s1); overflow-wrap: anywhere; }
.msg p { margin: 8px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.msg .actions { display: flex; gap: 8px; }
.msg .actions button { border: 1px solid var(--line); background: var(--card); color: var(--text); border-radius: 8px; padding: 6px 12px; font: inherit; font-size: 14px; cursor: pointer; }
.msg .actions button.del { color: #c0392b; }
.badge { display: inline-block; background: var(--s1); color: #fff; border-radius: 999px; padding: 0 8px; font-size: 13px; margin-left: 6px; vertical-align: middle; }
</style>
</head>
<body>
<main>
<h1>Solfado · Panel</h1>
<section><h2>Mesajlar<span id="unread"></span></h2><div id="msgs"><p class="note">Yükleniyor…</p></div>
<p class="note">Uygulamadaki Bize yaz formundan. 12 aydan eskiler kendiliğinden silinir.</p></section>
<h2>Kullanım</h2>
<div class="filters">
  <div class="seg" id="days" role="group" aria-label="Tarih aralığı">
    <button data-v="7">7 gün</button><button data-v="30">30 gün</button><button data-v="90">90 gün</button><button data-v="365">1 yıl</button>
  </div>
  <div class="seg" id="form" role="group" aria-label="Cihaz">
    <button data-v="all">Hepsi</button><button data-v="phone">Telefon</button><button data-v="tablet">Tablet</button>
  </div>
  <div class="seg" id="platform" role="group" aria-label="Platform">
    <button data-v="all">Hepsi</button><button data-v="ios">iOS</button><button data-v="android">Android</button>
  </div>
</div>
<div id="out"><p class="note">Yükleniyor…</p></div>
</main>
<script>
const state = { days: "30", form: "all", platform: "all" };
const esc = (s) => String(s ?? "—").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (a, b) => (b ? "%" + Math.round((100 * a) / b) : "—");
const dur = (s) => (s >= 60 ? Math.round(s / 60) + " dk" : Math.round(s) + " sn");
const dm = (d) => d.slice(8, 10) + "." + d.slice(5, 7);

const LABELS = {
  step: { intro: "Giriş", do: "Do denemesi", sol: "Sol denemesi", teacher: "Öğretmen sorusu", setup: "Ayarların", account: "Hesap", done: "Hazırsın" },
  kind: { topic: "Konu turu", chord: "Akor turu", rhythm: "Ritmi Tut", daily: "Günün meydan okuması", challenge: "Meydan okuma (kod)", duel: "Akor düellosu" },
  topic: { all: "Karışık", treble: "Sol Anahtarı", bass: "Fa Anahtarı", rhythm: "Ritim", terms: "Müzik Terimleri", accidentals: "Diyez & Bemol", writing: "Nota Yazımı", ear: "Kulak", weak: "Zayıf notalar", retry: "Hataların tekrarı", chords: "Akor" },
  level: { 1: "Başlangıç", 2: "Orta", 3: "İleri", 4: "Uzman" },
  theme: { system: "Sistem", dark: "Koyu", light: "Açık" },
  bool: { true: "Açık", false: "Kapalı", 1: "Açık", 0: "Kapalı" },
  lang: { tr: "Türkçe", other: "Diğer" },
  form: { phone: "Telefon", tablet: "Tablet" },
  platform: { ios: "iOS", android: "Android" },
};
const lab = (group, v) => LABELS[group]?.[v] ?? v;

function bars(rows, total) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return '<div class="bars">' + rows.map((r) =>
    '<div class="bar"><span>' + esc(r.label) + '</span><div class="track" title="' + esc(r.label) + ': ' + r.n + '"><div class="fill" style="width:' +
    ((100 * r.n) / max).toFixed(1) + '%"></div></div><span class="v">' + r.n + (total ? " · " + pct(r.n, total) : "") + "</span></div>").join("") + "</div>";
}

/** Günlük ve haftalık aktif cihaz: iki çizgi, tek eksen */
function lineChart(daily) {
  const W = 720, H = 220, L = 36, R = 10, T = 10, B = 26;
  const max = Math.max(4, Math.ceil(Math.max(...daily.map((d) => Math.max(d.dau, d.wau))) / 4) * 4);
  const x = (i) => L + (daily.length < 2 ? 0 : (i * (W - L - R)) / (daily.length - 1));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const path = (k) => daily.map((d, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(d[k]).toFixed(1)).join(" ");
  let g = "";
  for (let k = 0; k <= 4; k++) {
    const v = Math.round((max * k) / 4);
    g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="var(--grid)"/><text x="' + (L - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + v + "</text>";
  }
  const step = Math.ceil(daily.length / 8);
  daily.forEach((d, i) => { if (i % step === 0) g += '<text x="' + x(i) + '" y="' + (H - 8) + '" text-anchor="middle">' + dm(d.day) + "</text>"; });
  let hit = "";
  daily.forEach((d, i) => {
    const w = (W - L - R) / Math.max(1, daily.length - 1);
    hit += '<rect x="' + (x(i) - w / 2) + '" y="' + T + '" width="' + w + '" height="' + (H - T - B) + '" fill="transparent"><title>' + dm(d.day) + " · günlük " + d.dau + " · haftalık " + d.wau + " · yeni " + d.installs + "</title></rect>";
  });
  return '<div class="legend"><span><i style="background:var(--s1)"></i>Günlük aktif</span><span><i style="background:var(--s2)"></i>Haftalık aktif (son 7 gün)</span></div>' +
    '<svg viewBox="0 0 ' + W + " " + H + '" width="100%" role="img" aria-label="Günlük ve haftalık aktif cihaz">' + g +
    '<path d="' + path("wau") + '" fill="none" stroke="var(--s2)" stroke-width="2"/>' +
    '<path d="' + path("dau") + '" fill="none" stroke="var(--s1)" stroke-width="2"/>' + hit + "</svg>";
}

/** Haftalık aktif cihaz: her hafta bir sütun (pazartesi tarihi) */
function weeklyChart(weeks) {
  if (!weeks.length) return '<p class="note">Bu aralıkta veri yok.</p>';
  const W = 720, H = 180, L = 36, R = 10, T = 10, B = 26;
  const max = Math.max(4, Math.ceil(Math.max(...weeks.map((w) => w.active)) / 4) * 4);
  const bw = (W - L - R) / weeks.length;
  const y = (v) => T + (H - T - B) * (1 - v / max);
  let g = "";
  for (let k = 0; k <= 4; k++) {
    const v = Math.round((max * k) / 4);
    g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="var(--grid)"/><text x="' + (L - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + v + "</text>";
  }
  const step = Math.ceil(weeks.length / 8);
  weeks.forEach((w, i) => {
    const x = L + i * bw;
    g += '<rect x="' + (x + bw * 0.15).toFixed(1) + '" y="' + y(w.active).toFixed(1) + '" width="' + (bw * 0.7).toFixed(1) + '" height="' + (y(0) - y(w.active)).toFixed(1) + '" fill="var(--s2)"><title>' + dm(w.week) + " haftası · aktif " + w.active + " · yeni " + w.installs + "</title></rect>";
    if (i % step === 0) g += '<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + dm(w.week) + "</text>";
  });
  return '<svg viewBox="0 0 ' + W + " " + H + '" width="100%" role="img" aria-label="Haftalık aktif cihaz">' + g + "</svg>";
}

function table(head, rows) {
  return "<table><thead><tr>" + head.map((h, i) => '<th class="' + (i ? "n" : "") + '">' + esc(h) + "</th>").join("") + "</tr></thead><tbody>" +
    rows.map((r) => "<tr>" + r.map((c, i) => '<td class="' + (i ? "n" : "") + '">' + esc(c) + "</td>").join("") + "</tr>").join("") + "</tbody></table>";
}

/** Ünvanlar: her ünvanda kaç cihaz (son açılış), Efsane'de ve yaklaşan sayıları */
function ranksSection(k) {
  const known = k.rows.reduce((a, r) => a + r.n, 0);
  const tr = (n) => n.toLocaleString("tr-TR");
  return '<section><h2>Ünvanlar</h2>' + (known === 0
    ? '<p class="note">Henüz ünvan bilgisi yok. 1.0.1 ve sonrasıyla gelir.</p>'
    : '<div class="tiles"><div class="tile"><b>' + k.legend + "</b><span>" + esc(k.last.label) + "'de (cihaz)</span></div>" +
      '<div class="tile"><b>' + k.near + "</b><span>" + esc(k.last.label) + "'ye yaklaşan (2.000 XP'den az kalan)</span></div></div>" +
      "<h3>Ünvana göre cihaz (aralıktaki son açılış)</h3>" + bars(k.rows.map((r) => ({ label: r.rank + ". " + r.label, n: r.n })), known)) +
    '<p class="note">Son ünvan ' + esc(k.last.label) + " (" + tr(k.last.min) + " XP). Yaklaşan ya da ulaşan çoğalırsa yeni ünvanlar eklenmeli." +
    (k.unknown ? " Bilgisi olmayan: " + k.unknown + " cihaz." : "") + "</p></section>";
}

function render(s) {
  const last = s.daily[s.daily.length - 1] || { dau: 0, wau: 0 };
  const installs = s.daily.reduce((a, d) => a + d.installs, 0);
  const f = s.funnel;
  const ends = f.ends;
  const endTotal = (ends.done || 0) + (ends.skipped || 0) + (ends.teacher || 0);
  const kinds = {};
  s.topics.forEach((t) => { kinds[t.kind] = (kinds[t.kind] || 0) + t.rounds; });
  const dist = (rows, group) => rows.map((r) => ({ label: lab(group, String(r.value)), n: r.n }));
  const devTotal = Object.values(s.device.forms).reduce((a, b) => a + b, 0);
  document.getElementById("out").innerHTML =
    '<section><h2>Günlük kullanım</h2><div class="tiles">' +
      '<div class="tile"><b>' + last.dau + '</b><span>Bugün aktif cihaz</span></div>' +
      '<div class="tile"><b>' + last.wau + '</b><span>Haftalık aktif (son 7 gün)</span></div>' +
      '<div class="tile"><b>' + installs + '</b><span>Yeni kurulum</span></div>' +
      '<div class="tile"><b>' + dur(s.studyAvg) + '</b><span>Ortalama çalışma (cihaz, gün başına)</span></div></div>' +
      lineChart(s.daily) +
      "<details><summary>Günlük sayılar</summary>" + table(["Gün", "Günlük", "Haftalık", "Yeni", "Çalışma"], s.daily.map((d) => [d.day, d.dau, d.wau, d.installs, dur(d.study)])) + "</details>" +
      "<h3>Haftalık aktif cihaz</h3>" + weeklyChart(s.weekly) +
      "<details><summary>Haftalık sayılar</summary>" + table(["Hafta (pazartesi)", "Aktif cihaz", "Yeni kurulum"], s.weekly.map((w) => [w.week, w.active, w.installs])) + "</details>" +
      '<p class="note">Haftada en az bir gün uygulamayı açan cihaz. İlk ve son hafta seçilen aralıkla kesildiği için eksik olabilir. Kullanım verisi 13 ay saklanır.</p>' +
      "<h3>Geri gelme (kurulum haftasına göre)</h3>" +
      table(["Hafta", "Kurulum", "1. gün", "7. gün", "30. gün"], s.retention.map((r) => [r.week, r.n, pct(r.d1, r.n), pct(r.d7, r.n), pct(r.d30, r.n)])) +
    "</section>" +
    '<section><h2>Huni</h2><p class="note">Bu aralıkta ilk kez görülen ' + f.installs + " cihaz.</p>" +
      '<div class="grid2"><div><h3>Tanıtım</h3>' + bars(f.steps.filter((x) => x.step !== "account" || x.n > 0).map((x) => ({ label: lab("step", x.step), n: x.n })), f.installs) +
      '<p class="note">Bitti ' + (ends.done || 0) + " · Atla " + (ends.skipped || 0) + " (" + pct(ends.skipped || 0, endTotal) + ") · Öğretmen " + (ends.teacher || 0) + "</p></div>" +
      "<div><h3>Sonrası</h3>" + bars([
        { label: "İlk tur başladı", n: f.roundStarted }, { label: "İlk tur bitti", n: f.roundFinished },
        { label: "İkinci gün geldi", n: f.secondDay }, { label: "Hesap açıldı / giriş", n: f.account },
        { label: "Öğretmen kodu uygulandı", n: f.teacherCode }, { label: "Hatırlatma açıldı", n: f.reminder },
      ], f.installs) + "</div></div></section>" +
    '<section><h2>Konu ve seviye</h2>' +
      table(["Konu", "Tur", "Cihaz", "Doğruluk"], s.topics.map((t) => [lab("kind", t.kind) + (t.kind === "topic" || t.kind === "daily" || t.kind === "challenge" ? " · " + lab("topic", t.topic) : ""), t.rounds, t.devices, t.accuracy == null ? "—" : "%" + t.accuracy])) +
      '<div class="grid2"><div><h3>Seviye (cihazın son konu turu)</h3>' + bars(s.levels.map((l) => ({ label: lab("level", l.level), n: l.n })), s.levels.reduce((a, b) => a + b.n, 0)) +
      "<h3>Turdan yarıda çıkma</h3>" + bars(Object.keys(LABELS.kind).filter((k) => kinds[k] || s.exits[k]).map((k) => ({ label: lab("kind", k), n: s.exits[k] || 0 }))) +
      '<p class="note">' + Object.keys(LABELS.kind).filter((k) => kinds[k] || s.exits[k]).map((k) => lab("kind", k) + " " + pct(s.exits[k] || 0, (s.exits[k] || 0) + (kinds[k] || 0))).join(" · ") + "</p></div>" +
      "<div><h3>En çok yanlış yapılan notalar</h3>" + bars(s.wrong.map((w) => ({ label: w.note, n: w.n }))) +
      "<h3>En çok açılan dersler</h3>" + bars(s.lessons.map((l) => ({ label: l.lesson, n: l.n }))) + "</div></div></section>" +
    ranksSection(s.ranks) +
    '<section><h2>Cihaz ve sürüm</h2><div class="grid2">' +
      "<div><h3>iOS / Android</h3>" + bars(Object.entries(s.device.platforms || {}).map(([k, n]) => ({ label: lab("platform", k), n })), devTotal) +
      "<h3>Telefon / Tablet</h3>" + bars(Object.entries(s.device.forms).map(([k, n]) => ({ label: lab("form", k), n })), devTotal) +
      "<h3>Uygulama sürümü</h3>" + bars(dist(s.device.versions, "x")) + "<h3>İşletim sistemi sürümü</h3>" + bars(dist(s.device.os, "x")) + "</div>" +
      "<div><h3>Tema</h3>" + bars(dist(s.device.theme, "theme")) + "<h3>Büyük yazı</h3>" + bars(dist(s.device.largeText, "bool")) +
      "<h3>VoiceOver</h3>" + bars(dist(s.device.voiceOver, "bool")) + "<h3>Dil</h3>" + bars(dist(s.device.lang, "lang")) + "</div></div>" +
      '<p class="note">Ayrıntılar her cihazın aralıktaki son açılışından. Tek cihazın olayları gösterilmez.</p></section>';
}

async function load() {
  for (const id of ["days", "form", "platform"]) document.querySelectorAll("#" + id + " button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === state[id])));
  try {
    const r = await fetch("api/summary?days=" + state.days + "&form=" + state.form + "&platform=" + state.platform, { credentials: "same-origin" });
    if (!r.ok) throw new Error(r.status);
    render(await r.json());
  } catch (e) {
    document.getElementById("out").innerHTML = '<p class="note">Veri alınamadı (' + esc(e.message) + ").</p>";
  }
}
// Bize yaz mesajları
const FORM = { phone: "Telefon", tablet: "Tablet" };
const OS = { ios: "iOS", android: "Android" };
const when = (ms) => new Date(ms).toLocaleString("tr-TR", { timeZone: "Europe/Istanbul", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
function renderMessages(list) {
  const unread = list.filter((m) => !m.read).length;
  document.getElementById("unread").innerHTML = unread ? '<span class="badge">' + unread + " yeni</span>" : "";
  document.getElementById("msgs").innerHTML = list.length === 0 ? '<p class="note">Henüz mesaj yok.</p>' :
    '<div class="msgs">' + list.map((m) =>
      '<article class="msg' + (m.read ? "" : " new") + '" data-id="' + m.id + '"><div class="meta"><b>' + esc(when(m.created_at)) + "</b>" +
      "<span>" + (m.email ? '<a href="mailto:' + esc(m.email) + '">' + esc(m.email) + "</a>" : "E-posta yok") + "</span>" +
      "<span>Sürüm " + esc(m.app) + " · " + (OS[m.platform] || "iOS") + " " + esc(m.ios) + "</span><span>" + esc(FORM[m.form] || m.form) + "</span></div>" +
      "<p>" + esc(m.message) + "</p>" +
      '<div class="actions"><button data-act="read" data-read="' + (m.read ? "0" : "1") + '">' + (m.read ? "Okunmadı yap" : "Okundu") + "</button>" +
      '<button class="del" data-act="del">Sil</button></div></article>').join("") + "</div>";
}
async function loadMessages() {
  try {
    const r = await fetch("api/messages", { credentials: "same-origin" });
    if (!r.ok) throw new Error(r.status);
    renderMessages((await r.json()).messages);
  } catch (e) {
    document.getElementById("msgs").innerHTML = '<p class="note">Mesajlar alınamadı (' + esc(e.message) + ").</p>";
  }
}
document.getElementById("msgs").addEventListener("click", async (e) => {
  const b = e.target.closest && e.target.closest("button[data-act]");
  if (!b) return;
  const id = b.closest("[data-id]").dataset.id;
  if (b.dataset.act === "del" && !confirm("Bu mesaj silinsin mi? Geri alınamaz.")) return;
  b.disabled = true;
  const r = b.dataset.act === "del"
    ? await fetch("api/messages/" + id, { method: "DELETE", headers: { "x-panel": "1" }, credentials: "same-origin" })
    : await fetch("api/messages/" + id + "/read", { method: "POST", headers: { "x-panel": "1", "content-type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ read: b.dataset.read === "1" }) });
  if (!r.ok) alert("Olmadı (" + r.status + ").");
  loadMessages();
});
loadMessages();

for (const id of ["days", "form", "platform"]) {
  document.getElementById(id).addEventListener("click", (e) => {
    const v = e.target.dataset && e.target.dataset.v;
    if (v) { state[id] = v; load(); }
  });
}
load();
</script>
</body>
</html>
`;
