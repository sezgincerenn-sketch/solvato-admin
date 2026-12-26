# Solvato Admin

Solfado uygulamalarının sunucusu (`worker/`, Cloudflare Worker + D1): **kimliksiz kullanım sayımları**, **admin paneli**,
**meydan okuma bağlantı sayfaları** ve eski hesaplar için **60 günlük geçiş**. Sunucu **kişisel veri almaz**: ilerleme
kullanıcının kendi Google Drive'ında ya da iCloud'unda durur.

Özellik: `solvato-ios` reposunda `docs/ozellikler/veri-kullanici-hesabinda.md`.

```
worker/src/index.ts       yollar (aşağıda)
worker/src/analytics.ts   POST /v1/counts: doğrulama, günlük toplamlara ekleme, 13 aydan eskilerin silinmesi (cron 03:17 UTC)
worker/src/stats.ts       panel sayıları (yalnız toplamlar)
worker/src/panel.ts       admin paneli: ayrı Worker (wrangler.panel.toml), Cloudflare Access belgesi doğrulanır
worker/src/panel-html.ts  panel sayfası (tek dosya, dış kaynak yok)
worker/src/links.ts       GET /m/KOD, /g ve /.well-known/ dosyaları (hiçbir şey kaydedilmez)
worker/src/providers.ts   yalnız geçiş: Apple iznini kaldırma, Apple bildiriminin doğrulanması
worker/migrations/        D1 şeması
worker/silme/             geri alınamayan silmeler (kendiliğinden çalışmaz, aşağıda)
worker/test/              testler (D1 yerine node:sqlite)
```

```bash
cd worker && npm install && npm test && npm run typecheck
```

## Yollar

| Yol                                                                         | Ne yapar                                                                    |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `POST /v1/counts`                                                           | Kimliksiz sayımlar: `{ platform, form, counts: [{ name, day, props }] }`    |
| `GET /m/KOD`, `/g`, `/.well-known/*`                                        | Meydan okuma bağlantısı                                                     |
| `GET /health`                                                               | Kurulum kontrolü (değer göstermez)                                          |
| `GET /sync`                                                                 | Geçiş: eski hesabın belgesi                                                 |
| `DELETE /account/moved`                                                     | Geçiş: belge buluta taşındı, kayıtlar silinir; Apple iznine **dokunulmaz**  |
| `DELETE /account`                                                           | Hesabı sil: kayıtlar silinir, Apple izni de kaldırılır                      |
| `POST /apple/notifications`                                                 | Geçiş: Apple hesabı silinince / izin kaldırılınca                           |
| `POST /v1/events`                                                           | Eski sürüm: kaydedilmez, 204                                                |
| `PUT /sync`, `POST /auth/apple`, `/auth/google`, `/account`, `/v1/messages` | Eski sürüm: kaydedilmez, 503 (uygulama "bağlanamadı" / "gönderilemedi" der) |

## Kullanım sayımları

- Olaylar tek tek saklanmaz: `counts` tablosunda gün + platform + cihaz türü + ölçü + değer başına **bir satır, bir
  sayı**. Cihaz numarası, sıra numarası, saat, IP yok; kimlik taşıyan gövde 400 döner.
- Olay listesi uygulamada `SolvatoCore/App/Analytics.swift` (`AnalyticsEvent.schema`) ile aynı; değişirse ikisi (ve
  gizlilik metni) birlikte değişir.
- Haftalık bilgiler (`week_*`: ünvan, sürüm, tema…) ayrı ayrı sayılır. Panel yalnız **son tam haftayı** gösterir.
- Kimlik olmadığı için yarıda kopan bir gönderim yeniden denenince birkaç sayım iki kez sayılabilir.
- İstek sınırı IP başına dakikada 60 (yalnız Cloudflare'in sayacında; saklanmaz).

## Yayın sırası (yeni uygulama sürümü mağazada yayınlandığı gün)

Önce yapılırsa mağazadaki eski sürümde giriş ve eşitleme durur.

1. Ceren panelde son Bize yaz mesajlarını okur (yeni panelde bu bölüm yok).
2. `npm run db:migrate` (yalnız yeni `counts` tablosunu ekler, bir şey silmez).
3. `npm run deploy`, sonra `npm run deploy:panel`.
4. `solvato-ios`'ta `python3 scripts/aylik-durum-eski.py > eski.json` ve panoya yükleme (geçmiş ayların rakamları; tablolar
   silinince çıkarılamaz).
5. Ceren'in onayıyla `npm run sil:kullanim-ve-mesajlar` (**geri alınamaz**): cihaz numaralı eski kullanım tabloları ve
   mesajlar.

### 60 gün sonra

1. `index.ts` "Geçiş" bölümü, `providers.ts`, `/health`'in Apple satırı ve testleri silinir; `npm run deploy`.
2. Ceren'in onayıyla `npm run sil:hesaplar` (**geri alınamaz**): `users`, `identities`, `sessions`, `docs`.
3. `npx wrangler secret delete` ile `TICKET_KEY`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`; Apple Developer'daki
   sunucu bildirim adresi boşaltılır.

## İlk kurulum (yapıldı, 29 Kasım 2026)

1. `npx wrangler d1 create solvato` → `database_id` `wrangler.toml`'a; `npm run db:migrate`; `npm run deploy`
   (`https://solvato.solfado.workers.dev`; D1 Doğu Avrupa, `eeur`).
2. Panel: `npm run deploy:panel` → `https://panel.solfado.workers.dev`.
3. Cloudflare **Zero Trust** (ücretsiz): takım adı seçilir; Access › Applications › Add › Self-hosted, alan adı
   `panel.solfado.workers.dev`, kural: Allow, Emails = `solfado.destek@gmail.com`, giriş yöntemi "One-time PIN". Ya da
   Workers › panel › Settings › Domains & Routes › workers.dev › "Cloudflare Access"ı açmak aynı uygulamayı kurar.
4. Access uygulamasının **AUD** değeri ve takım adı `wrangler.panel.toml`'a (`ACCESS_AUD`, `ACCESS_TEAM`), sonra yeniden
   `npm run deploy:panel`. Bu ikisi boşken panel herkese "Yetkisiz" der (veri gösterilmez).

## Alınmış kararlar

- **Kişisel veri yok** (Ceren, 21–22 Aralık 2026): hesap, ad, e-posta, mesaj, cihaz numarası sunucuya gelmez.
- **Kendi sunucumuz**: üçüncü taraf analitik aracı yok (kullanıcıların çoğu çocuk).
- **Altyapı (ücretsiz katman)**: Cloudflare Workers + D1. Panel Cloudflare Access ile yalnızca Ceren'e açık.
- Solvato Plus ve öğretmen paneli sunucuda kişisel veri gerektirir; o gün yeniden hukuki değerlendirme yapılır.
