-- Reservas da quadra. Horários em minutos desde a meia-noite (ex.: 08:30 = 510).
CREATE TABLE bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  start_min INTEGER NOT NULL,
  end_min INTEGER NOT NULL,
  name TEXT NOT NULL,
  floor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (end_min > start_min)
);

CREATE INDEX bookings_day ON bookings (day, start_min);
