# Solvato Admin

Solvato uygulamalarının sunucusu: **hesap ve cihazlar arası ilerleme** (1.0, `worker/`), **anonim kullanım
analitiği** ve **admin paneli** (1.1).

## Hesap sunucusu (`worker/`)

Özellik: `solvato-ios` reposunda `docs/ozellikler/hesap.md`; sözleşme (yollar, belge biçimi) `hesap-api.md`.
Cloudflare Worker + D1. Apple / Google ile giriş, hesap açma (13 yaş kontrolü uygulamada; sunucu yeni kimlikte hiçbir
şey saklamadan imzalı bilet döner), silme (Apple bağlantısı da kaldırılır), ilerleme belgesinin eşitlenmesi (sunucu
belgeyi yorumlamaz; birleştirme uygulamada). Kişisel veri yok: e-posta, ad, doğum yılı, IP saklanmaz; oturum anahtarının
yalnız özeti, Apple yenileme anahtarı şifreli.

```
worker/src/index.ts      yollar: POST /auth/apple, /auth/google, /account, /apple/notifications; DELETE /account; GET/PUT /sync;
                         POST /web/delete (sitedeki hesap silme sayfası; CORS yalnız SITE_ORIGIN'e)
worker/src/providers.ts  Apple ve Google kimlik belgesi doğrulaması (iOS: Google kodu + PKCE; Android: Google kimlik
                         belgesi doğrudan, alıcısı web istemcisi), Apple kod değişimi ve iptal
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
   `APPLE_PRIVATE_KEY` (.p8 dosyasının içi). `GOOGLE_CLIENT_ID` (iOS istemcisi) ve `GOOGLE_WEB_CLIENT_ID` (Android
   girişinin alıcısı, Google Cloud'daki web istemcisi) `wrangler.toml`'da (gizli değil). Web istemcisi boşken Android
   girişi 401 döner; `GET /health` `googleAndroid` ile gösterir.
4. `npm run deploy` → adres `https://solvato.solfado.workers.dev` (29 Kasım 2026 kuruldu; D1 Doğu Avrupa, `eeur`); uygulamada `AccountConfig.serverBase`.
5. Apple Developer › Sign in with Apple › sunucu bildirimleri adresi: `…/apple/notifications`.
6. Sitedeki hesap silme sayfası (`solvato-ios` `site/`, Google Play'in istediği uygulama dışı silme yolu): tarayıcıda
   Google ya da Apple ile giriş yapılır, kimlik belgesi `POST /web/delete`'e gider, o kimliğin hesabı varsa silinir.
   - Google: sayfa `GOOGLE_WEB_CLIENT_ID`'yi kullanır; Google Cloud'da bu web istemcisinin "Yetkili JavaScript
     kaynakları"na sitenin adresi (`SITE_ORIGIN`) eklenir.
   - Apple: Apple Developer'da App ID'ye bağlı (aynı grupta, böylece kullanıcı kimliği uygulamadakiyle aynı) bir Services ID
     açılır, Sign in with Apple'da alan adı ve dönüş adresi olarak silme sayfası girilir; kimliği `APPLE_WEB_SERVICES_ID`.
     Boşken sayfada Apple düğmesi görünmez, sunucu 401 döner. `GET /health` `appleWeb` ile gösterir.

## Analitik ve admin paneli (1.1)

Özellik: `solvato-ios` reposunda `docs/ozellikler/analitik.md`. Hesapla aynı Worker ve D1; hesapla **birleştirilmez**
(tablolar ayrı, ortak kimlik yok).

```
worker/src/analytics.ts   POST /v1/events (en çok 200 olay; yalnız tanınan olay ve alanlar, bilinmeyen alan atılır),
                          günlük temizlik: 13 aydan eski olaylar, günlük özetler ve cihazlar silinir (cron 03:17 UTC)
worker/src/stats.ts       panel sayıları: günlük kullanım, huni, konu ve seviye, ünvanlar, cihaz ve sürüm (yalnız toplamlar)
worker/src/panel.ts       admin paneli: ayrı Worker (wrangler.panel.toml), Cloudflare Access belgesi doğrulanır
worker/src/panel-html.ts  panel sayfası (tek dosya, dış kaynak yok)
worker/migrations/0002_analitik.sql   an_devices, an_events (cihaz + sıra numarası tekil), an_days (günlük özet)
```

Olay listesi uygulamada `SolvatoCore/App/Analytics.swift` (`AnalyticsEvent.schema`) ile aynı; bir olay ya da alan
eklenirse ikisi birlikte değişir (ve gizlilik metni). IP saklanmaz; istek sınırı IP ve cihaz başına (anahtar saklanmaz).
Günler Türkiye saatiyle.

### Kurulum (bir kez)

1. `npm run db:migrate` (0002 tabloları), `npm run deploy` (olay yolu ve günlük temizlik).
2. Panel: `npm run deploy:panel` → `https://panel.solfado.workers.dev`.
3. Cloudflare **Zero Trust** (ücretsiz): takım adı seçilir; Access › Applications › Add › Self-hosted, alan adı
   `panel.solfado.workers.dev`, kural: Allow, Emails = `solfado.destek@gmail.com`, giriş yöntemi "One-time PIN". Ya da
   Workers › panel › Settings › Domains & Routes › workers.dev › "Cloudflare Access"ı açmak aynı uygulamayı kurar.
4. Access uygulamasının **AUD** değeri ve takım adı `wrangler.panel.toml`'a (`ACCESS_AUD`, `ACCESS_TEAM`), sonra yeniden
   `npm run deploy:panel`. Bu ikisi boşken panel herkese "Yetkisiz" der (veri gösterilmez).

## Bize yaz mesajları

Özellik: `solvato-ios` reposunda `docs/ozellikler/kullanici-testi-revize-2.md` ("Sunucu sözleşmesi"). Uygulamadaki
Bize yaz formu aynı Worker'a yazar; panelin en üstünde "Mesajlar" bölümü.

```
worker/src/messages.ts    POST /v1/messages: message (1–1000 karakter), email (isteğe bağlı), app, ios, form
                          (phone | tablet); başka alan gelirse 400. 201 kaydedildi, 429 aynı IP'den dakikada 3'ten
                          fazla (Cloudflare istek sınırı MSG_RATE; IP saklanmaz). 12 aydan eskiler günlük görevle silinir.
worker/src/panel.ts       GET /api/messages, POST /api/messages/:id/read ({read}), DELETE /api/messages/:id
                          (değiştirenler `x-panel: 1` başlığı ister)
worker/migrations/0003_mesajlar.sql   messages (id, created_at, message, email, app, ios, form, read)
worker/migrations/0004_mesaj_platform.sql   messages.platform (ios / android; eskiler ios). Android `ios` alanında Android sürümünü gönderir
```

Kurulum: `npm run db:migrate`, `npm run deploy`, `npm run deploy:panel` (29 Kasım 2026 yapıldı).

## Alınmış kararlar

- **Anonim**: isim, e-posta, hesap yok. Her cihaz rastgele bir kimlikle görünür. Uygulamada Ayarlar'dan kapatılabilir.
- **Kendi sunucumuz**: üçüncü taraf analitik aracı yok (kullanıcıların çoğu çocuk).
- **Altyapı (ücretsiz katman)**: Cloudflare Workers (API) + D1 (veritabanı) + Pages (panel), `*.workers.dev` /
  `*.pages.dev` adresleri. Panel Cloudflare Access ile yalnızca Ceren'e açık.
- **İki uygulama**: her kayıtta `platform` (`ios` / `android`) ve cihaz türü (telefon / tablet).
- **İleriye dönük**: veritabanı, sonra eklenecek hesap sistemine (Solvato Plus, öğretmen paneli) bağlanabilecek şekilde.
