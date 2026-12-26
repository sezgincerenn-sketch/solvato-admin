# CLAUDE.md

Solvato Admin: kimliksiz kullanım sayımları, admin paneli ve meydan okuma bağlantı sayfaları. Ayrıntı `README.md`; ürün kararları `solvato-ios` reposunda
`docs/URUN.md` ve `docs/PLAN.md`.

- Proje sahibi **Ceren**, kod yazmıyor. **Ceren'le her zaman Türkçe** konuş; alt ajanlara görevleri İngilizce ver ve
  raporlarını İngilizce iste.
- Kod yazmadan önce özellik dokümanı onaylanmış olmalı (`solvato-ios` reposundaki `ozellik` becerisi).
- **Sunucu kişisel veri almaz** (`solvato-ios` `docs/ozellikler/veri-kullanici-hesabinda.md`): hesap, ilerleme, ad, e-posta,
  mesaj, cihaz numarası, IP saklanmaz ve günlüğe yazılmaz; kullanım yalnız günlük toplam sayıdır. Yeni bir alan eklemeden
  önce bunun gizlilik metnini (`solvato-ios` `hukuk.json`) ve mağaza beyanlarını değiştirip değiştirmediğini kontrol et;
  değiştiriyorsa önce Ceren'e sor.
- `worker/silme/` betikleri canlı veriyi **geri alınamaz** biçimde siler: yalnız Ceren'in o anki açık onayıyla çalıştır.
  Yayın sırası `README.md`'de; yeni uygulama sürümü yayınlanmadan `npm run deploy` yapma (eski sürümde giriş durur).
- Sırlar (Cloudflare API anahtarı vb.) repoya girmez.
- Commit mesajları Türkçe; `main`e push.
