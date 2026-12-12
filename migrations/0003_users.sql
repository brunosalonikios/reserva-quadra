-- Cada pessoa tem um cadastro (nome + andar) com senha. A senha é guardada só como hash.
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_key TEXT NOT NULL UNIQUE, -- nome e andar em minúsculas, para não repetir cadastro
  name TEXT NOT NULL,
  floor TEXT NOT NULL,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  failed INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
