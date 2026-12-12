// Servidor do app: guarda as reservas no banco (D1) e entrega as telas (pasta public).

import {
  RULES, checkBooking, isDate, normalizeFloor, normalizeName, nowIn, samePerson,
} from '../public/rules.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    try {
      return await route(request, env, url);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Erro inesperado no servidor.' }, 500);
    }
  },
};

async function route(request, env, url) {
  const { method } = request;
  const path = url.pathname;
  const tz = env.TIMEZONE || RULES.timezone;

  if (path === '/api/bookings' && method === 'GET') {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to') || from;
    if (!isDate(from) || !isDate(to)) throw new HttpError(400, 'Período inválido.');
    const { results } = await env.DB.prepare(
      'SELECT * FROM bookings WHERE day BETWEEN ? AND ? ORDER BY day, start_min',
    ).bind(from, to).all();
    return json({ now: nowIn(tz), bookings: results.map(rowToBooking) });
  }

  if (path === '/api/bookings' && method === 'POST') {
    const person = personOf(request);
    const body = await readJson(request);
    const booking = { day: String(body.day || ''), start: Number(body.start), end: Number(body.end) };

    const existing = isDate(booking.day) ? await bookingsOn(env, booking.day) : [];
    const problem = checkBooking(booking, existing, person, nowIn(tz));
    if (problem) return json({ error: problem }, problem.includes('já é de') ? 409 : 400);

    // Só grava se ninguém tiver pego esse horário no meio do caminho (duas pessoas ao mesmo tempo).
    const row = await env.DB.prepare(
      `INSERT INTO bookings (day, start_min, end_min, name, floor)
       SELECT ?1, ?2, ?3, ?4, ?5
       WHERE NOT EXISTS (SELECT 1 FROM bookings WHERE day = ?1 AND start_min < ?3 AND end_min > ?2)
       RETURNING *`,
    ).bind(booking.day, booking.start, booking.end, person.name, person.floor).first();
    if (!row) {
      const again = await bookingsOn(env, booking.day);
      return json({ error: checkBooking(booking, again, person, nowIn(tz)) || 'Esse horário acabou de ser reservado.' }, 409);
    }
    return json(rowToBooking(row), 201);
  }

  const match = path.match(/^\/api\/bookings\/(\d+)$/);
  if (match && (method === 'DELETE' || method === 'PUT')) {
    // Cada pessoa só mexe nas próprias reservas.
    const person = personOf(request);
    const row = await env.DB.prepare('SELECT * FROM bookings WHERE id = ?').bind(Number(match[1])).first();
    if (!row) throw new HttpError(404, 'Essa reserva não existe mais.');
    const booking = rowToBooking(row);
    const verb = method === 'PUT' ? 'alterar' : 'cancelar';
    if (!samePerson(booking, person)) throw new HttpError(403, `Só ${booking.name} pode ${verb} essa reserva.`);
    const now = nowIn(tz);
    if (booking.day < now.day || (booking.day === now.day && booking.end <= now.min)) {
      throw new HttpError(400, 'Essa reserva já terminou.');
    }

    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM bookings WHERE id = ?').bind(booking.id).run();
      return json({ ok: true });
    }

    const body = await readJson(request);
    const changed = { day: String(body.day || ''), start: Number(body.start), end: Number(body.end) };
    const others = isDate(changed.day) ? (await bookingsOn(env, changed.day)).filter((b) => b.id !== booking.id) : [];
    const problem = checkBooking(changed, others, person, now);
    if (problem) return json({ error: problem }, problem.includes('já é de') ? 409 : 400);
    const updated = await env.DB.prepare(
      `UPDATE bookings SET day = ?1, start_min = ?2, end_min = ?3
       WHERE id = ?4 AND NOT EXISTS
         (SELECT 1 FROM bookings WHERE id != ?4 AND day = ?1 AND start_min < ?3 AND end_min > ?2)
       RETURNING *`,
    ).bind(changed.day, changed.start, changed.end, booking.id).first();
    if (!updated) return json({ error: 'Esse horário acabou de ser reservado.' }, 409);
    return json(rowToBooking(updated));
  }

  throw new HttpError(404, 'Não encontrado.');
}

async function bookingsOn(env, day) {
  const { results } = await env.DB.prepare('SELECT * FROM bookings WHERE day = ?').bind(day).all();
  return results.map(rowToBooking);
}

function rowToBooking(row) {
  return {
    id: row.id, day: row.day, start: row.start_min, end: row.end_min,
    name: row.name, floor: row.floor, created_at: row.created_at,
  };
}

// O app manda quem é a pessoa nos cabeçalhos (nome e andar digitados na entrada).
function personOf(request) {
  const decode = (v) => { try { return decodeURIComponent(v || ''); } catch { return ''; } };
  const name = normalizeName(decode(request.headers.get('X-Nome')));
  const floor = normalizeFloor(decode(request.headers.get('X-Andar')));
  if (!name || !floor) throw new HttpError(401, 'Entre com seu nome e andar.');
  return { name, floor };
}

async function readJson(request) {
  try { return await request.json(); } catch { throw new HttpError(400, 'Dados inválidos.'); }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
