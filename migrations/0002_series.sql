-- Reservas que se repetem toda semana compartilham o mesmo series_id.
ALTER TABLE bookings ADD COLUMN series_id TEXT;
CREATE INDEX bookings_series ON bookings (series_id);
