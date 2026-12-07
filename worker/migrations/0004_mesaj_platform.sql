-- Bize yaz mesajı hangi uygulamadan: iOS ya da Android (android.md A5). Eski mesajlar iOS'tan. `ios` sütunu Android'de
-- Android sürümünü taşır (alan adı uygulamalarla sözleşme gereği aynı kaldı).
ALTER TABLE messages ADD COLUMN platform TEXT NOT NULL DEFAULT 'ios';
