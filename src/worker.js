// Servidor do app: guarda as reservas no banco (D1) e entrega as telas (pasta public).

import {
  RULES, checkBooking, seriesDays, isDate, nowIn, samePerson,
} from '../public/rules.js';
import { login, logout, readCredentials, register, userFromToken } from './auth.js';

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

  if (path === '/api/register' && method === 'POST') {
    const r = await register(env, readCredentials(await readJson(request)));
    return json(r.body, r.status);
  }
  if (path === '/api/login' && method === 'POST') {
    const r = await login(env, readCredentials(await readJson(request)));
    return json(r.body, r.status);
  }
  if (path === '/api/logout' && method === 'POST') {
    await logout(env, tokenOf(request));
    return json({ ok: true });
  }

  // A agenda é aberta: qualquer pessoa vê as reservas.
  if (path === '/api/bookings' && method === 'GET') {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to') || from;
    if (!isDate(from) || !isDate(to)) throw new HttpError(400, 'Período inválido.');
    const { results } = await env.DB.prepare(
      'SELECT * FROM bookings WHERE day BETWEEN ? AND ? ORDER BY day, start_min',
    ).bind(from, to).all();
    return json({ now: nowIn(tz), bookings: results.map(rowToBooking) });
  }

  // Daqui para baixo (reservar, alterar, cancelar), só quem entrou com senha.
  const person = await personOf(request, env);

  if (path === '/api/bookings' && method === 'POST') {
    const body = await readJson(request);
    const first = { day: String(body.day || ''), start: Number(body.start), end: Number(body.end) };
    const now = nowIn(tz);
    const days = body.repeat && isDate(first.day) ? seriesDays(first.day) : [first.day];
    const seriesId = days.length > 1 ? crypto.randomUUID() : null;

    // Uma consulta para ler o que já existe e uma para gravar (o plano gratuito limita consultas por pedido).
    const { results } = isDate(first.day)
      ? await env.DB.prepare('SELECT * FROM bookings WHERE day BETWEEN ? AND ?').bind(days[0], days[days.length - 1]).all()
      : { results: [] };
    const existing = results.map(rowToBooking);

    const valid = [];
    const skipped = [];
    for (const day of days) {
      const problem = checkBooking({ ...first, day }, existing.filter((b) => b.day === day), person, now);
      if (!problem) valid.push(day);
      else if (day === first.day) return json({ error: problem }, problem.includes('já é de') ? 409 : 400);
      else skipped.push({ day, reason: problem });
    }

    // Só grava os dias que continuam livres (se duas pessoas reservarem ao mesmo tempo, vale a primeira).
    const values = valid.map((_, i) => `(?${i + 6})`).join(', ');
    const { results: rows } = await env.DB.prepare(
      `WITH v(day) AS (VALUES ${values})
       INSERT INTO bookings (day, start_min, end_min, name, floor, series_id)
       SELECT v.day, ?1, ?2, ?3, ?4, ?5 FROM v
       WHERE NOT EXISTS (SELECT 1 FROM bookings b WHERE b.day = v.day AND b.start_min < ?2 AND b.end_min > ?1)
       RETURNING *`,
    ).bind(first.start, first.end, person.name, person.floor, seriesId, ...valid).all();
    const created = rows.map(rowToBooking);
    for (const day of valid) {
      if (created.some((b) => b.day === day)) continue;
      if (day === first.day) return json({ error: 'Esse horário acabou de ser reservado.' }, 409);
      skipped.push({ day, reason: 'Esse horário acabou de ser reservado.' });
    }
    skipped.sort((x, y) => x.day.localeCompare(y.day));
    return json({ created, skipped }, 201);
  }

  const match = path.match(/^\/api\/bookings\/(\d+)$/);
  if (match && (method === 'DELETE' || method === 'PUT')) {
    // Cada pessoa só mexe nas próprias reservas.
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
      if (url.searchParams.get('serie') === '1' && booking.series_id) {
        // Cancela esta e as próximas da série (as que já aconteceram ficam).
        const { meta } = await env.DB.prepare(
          'DELETE FROM bookings WHERE series_id = ? AND (day > ? OR (day = ? AND end_min > ?)) AND day >= ?',
        ).bind(booking.series_id, now.day, now.day, now.min, booking.day).run();
        return json({ ok: true, removed: meta.changes });
      }
      await env.DB.prepare('DELETE FROM bookings WHERE id = ?').bind(booking.id).run();
      return json({ ok: true, removed: 1 });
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
    name: row.name, floor: row.floor, created_at: row.created_at, series_id: row.series_id || null,
  };
}

function tokenOf(request) {
  return (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
}

// Quem é a pessoa: vem da sessão criada ao entrar com a senha.
async function personOf(request, env) {
  const user = await userFromToken(env, tokenOf(request));
  if (!user) throw new HttpError(401, 'Entre com seu nome, andar e senha.');
  return { name: user.name, floor: user.floor };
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
