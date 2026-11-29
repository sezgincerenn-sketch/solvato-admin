-- Bize yaz mesajları (solvato-ios docs/ozellikler/kullanici-testi-revize-2.md "Sunucu sözleşmesi"). Kullanıcının
-- yazdığı metin, isteğe bağlı e-posta (yalnız cevap için), uygulama ve iOS sürümü, cihaz türü. IP ve cihaz kimliği
-- saklanmaz. 12 aydan eskiler her gün silinir (zamanlanmış görev).
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  message TEXT NOT NULL,
  email TEXT,
  app TEXT NOT NULL,
  ios TEXT NOT NULL,
  form TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX messages_created ON messages(created_at);
