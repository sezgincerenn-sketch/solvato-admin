-- Anonim kullanım analitiği (solvato-ios docs/ozellikler/analitik.md). Hesap tablolarıyla bağ yok: cihaz kimliği
-- uygulamanın kurulumda ürettiği rastgele numara; ad, e-posta, hesap kimliği, IP saklanmaz. 13 aydan eski kayıtlar her
-- gün silinir (zamanlanmış görev).

-- Cihazlar: ilk ve son görüldüğü gün (Türkiye saatiyle), platform ve cihaz türü
CREATE TABLE an_devices (
  id TEXT PRIMARY KEY,
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL,
  platform TEXT NOT NULL,
  form TEXT NOT NULL
);
CREATE INDEX an_devices_first ON an_devices(first_day);

-- Olaylar: cihaz + sıra numarası tekil (aynı olay iki kez sayılmaz); alanlar JSON (yalnız tanınan alanlar)
CREATE TABLE an_events (
  device TEXT NOT NULL,
  seq INTEGER NOT NULL,
  name TEXT NOT NULL,
  at INTEGER NOT NULL,
  day TEXT NOT NULL,
  version TEXT NOT NULL,
  platform TEXT NOT NULL,
  form TEXT NOT NULL,
  props TEXT NOT NULL,
  PRIMARY KEY (device, seq)
);
CREATE INDEX an_events_day ON an_events(day, name);

-- Günlük özet: cihaz o gün aktifti; o günün çalışma süresi (sn)
CREATE TABLE an_days (
  day TEXT NOT NULL,
  device TEXT NOT NULL,
  platform TEXT NOT NULL,
  form TEXT NOT NULL,
  study_sec INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, device)
);
CREATE INDEX an_days_device ON an_days(device, day);
