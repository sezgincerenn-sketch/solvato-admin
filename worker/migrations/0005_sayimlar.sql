-- Kimliksiz kullanım sayımları (solvato-ios docs/ozellikler/veri-kullanici-hesabinda.md). Cihaz numarası, sıra numarası,
-- saat, IP yok; tek tek olaylar da saklanmaz: aynı gün, platform, cihaz türü, ölçü ve değer için tek satırda toplam.
-- 13 aydan eski günler her gün silinir (zamanlanmış görev).
CREATE TABLE counts (
  day TEXT NOT NULL,
  platform TEXT NOT NULL,
  form TEXT NOT NULL,
  metric TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '',
  n INTEGER NOT NULL,
  PRIMARY KEY (metric, day, platform, form, value)
) WITHOUT ROWID;
