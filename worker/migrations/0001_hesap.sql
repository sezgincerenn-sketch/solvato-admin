-- Hesap ve eşitleme (solvato-ios docs/ozellikler/hesap.md, hesap-api.md).
-- Kişisel veri yok: e-posta, ad, doğum yılı, IP, cihaz bilgisi saklanmaz. Kimlik yalnız Apple/Google'ın verdiği
-- rastgele kullanıcı kimliği (sub). Apple yenileme anahtarı şifreli (hesap silinince Apple bağlantısını kaldırmak için).

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE identities (
  provider TEXT NOT NULL CHECK (provider IN ('apple', 'google')),
  sub TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  apple_refresh TEXT,
  PRIMARY KEY (provider, sub)
);
CREATE INDEX identities_user ON identities(user_id);

-- Oturum anahtarının yalnız SHA-256 özeti
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- İlerleme belgesi: sunucu içini yorumlamaz, yalnız saklar (birleştirme uygulamada)
CREATE TABLE docs (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
