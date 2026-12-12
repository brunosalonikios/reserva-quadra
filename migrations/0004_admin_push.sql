-- Administradores (ex.: síndico e zelador) podem cancelar qualquer reserva e bloquear horários.
ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;

-- Bloqueio da administração (manutenção, evento): kind = 'block'. note = motivo.
ALTER TABLE bookings ADD COLUMN kind TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE bookings ADD COLUMN note TEXT;

-- Configurações internas (chaves das notificações, geradas sozinhas na primeira vez).
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Celulares que aceitaram receber notificações, de cada pessoa.
CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX push_user ON push_subscriptions (user_id);

-- "Me avise se liberar": quem quer saber quando uma reserva for cancelada.
CREATE TABLE watches (
  booking_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (booking_id, user_id)
);

-- Lembretes já enviados, para não mandar o mesmo duas vezes.
CREATE TABLE notifications_sent (
  booking_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  sent_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (booking_id, kind)
);
