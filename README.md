# Solvato Admin

Solvato uygulamalarının sunucusu: **hesap ve cihazlar arası ilerleme** (1.0, `worker/`) ve ileride **anonim**
kullanım analitiği ile admin paneli (1.1, planlandı).

## Hesap sunucusu (`worker/`)

Özellik: `solvato-ios` reposunda `docs/ozellikler/hesap.md`; sözleşme (yollar, belge biçimi) `hesap-api.md`.
Cloudflare Worker + D1. Apple / Google ile giriş, hesap açma (13 yaş kontrolü uygulamada; sunucu yeni kimlikte hiçbir
şey saklamadan imzalı bilet döner), silme (Apple bağlantısı da kaldırılır), ilerleme belgesinin eşitlenmesi (sunucu
belgeyi yorumlamaz; birleştirme uygulamada). Kişisel veri yok: e-posta, ad, doğum yılı, IP saklanmaz; oturum anahtarının
yalnız özeti, Apple yenileme anahtarı şifreli.

```
worker/src/index.ts      yollar: POST /auth/apple, /auth/google, /account, /apple/notifications; DELETE /account; GET/PUT /sync
worker/src/providers.ts  Apple ve Google kimlik belgesi doğrulaması, Apple kod değişimi ve iptal
worker/src/crypto.ts     JWT (RS256/ES256), AES-GCM mühür, SHA-256
worker/migrations/       D1 şeması
worker/test/             testler (D1 yerine node:sqlite, sahte Apple/Google)
```

```bash
cd worker && npm install && npm test && npm run typecheck
```

### İlk kurulum (Cloudflare hesabıyla, bir kez)

1. `npx wrangler d1 create solvato` → çıkan `database_id` `wrangler.toml`'a.
2. `npm run db:migrate`
3. Sırlar (`npx wrangler secret put AD`): `TICKET_KEY` (32 rastgele bayt, base64url), `APPLE_TEAM_ID`, `APPLE_KEY_ID`,
   `APPLE_PRIVATE_KEY` (.p8 dosyasının içi). `GOOGLE_CLIENT_ID` `wrangler.toml`'da (gizli değil).
4. `npm run deploy` → adres `https://solvato.solfado.workers.dev` (29 Kasım 2026 kuruldu; D1 Doğu Avrupa, `eeur`); uygulamada `AccountConfig.serverBase`.
5. Apple Developer › Sign in with Apple › sunucu bildirimleri adresi: `…/apple/notifications`.

## Analitik (1.1, planlandı)

Durum: **planlandı, kod yok.**

Plan ve kararlar: `solvato-ios` reposunda `docs/PLAN.md` (Paket 4). Kodlamadan önce `docs/ozellikler/analitik.md`
özellik dokümanı yazılıp Ceren'in onayı alınacak.

## Alınmış kararlar

- **Anonim**: isim, e-posta, hesap yok. Her cihaz rastgele bir kimlikle görünür. Uygulamada Ayarlar'dan kapatılabilir.
- **Kendi sunucumuz**: üçüncü taraf analitik aracı yok (kullanıcıların çoğu çocuk).
- **Altyapı (ücretsiz katman)**: Cloudflare Workers (API) + D1 (veritabanı) + Pages (panel), `*.workers.dev` /
  `*.pages.dev` adresleri. Panel Cloudflare Access ile yalnızca Ceren'e açık.
- **İki uygulama**: her kayıtta `platform` (`ios` / `android`) ve cihaz türü (telefon / tablet).
- **İleriye dönük**: veritabanı, sonra eklenecek hesap sistemine (Solvato Plus, öğretmen paneli) bağlanabilecek şekilde.

## Planlanan yapı

```
worker/      API: olay toplama (POST /v1/events), panel sorguları
migrations/  D1 şeması (installs, sessions, events, funnel_steps; sonra accounts)
panel/       Admin paneli: aktif cihaz, süre, huni (hangi adımda bırakıldı), konu/seviye, platform ve sürüm dağılımı
```
