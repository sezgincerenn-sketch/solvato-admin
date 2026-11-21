# Solvato Admin

Solvato uygulamalarının (iOS, sonra Android) **anonim** kullanım analitiği: sunucu, veritabanı ve admin paneli.
Durum: **planlandı, kod yok.** Uygulamaya 1.1 sürümüyle girecek; 1.0 veri toplamadan çıkıyor.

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
