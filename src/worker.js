// Servidor do app: guarda as reservas no banco (D1) e entrega as telas (pasta public).

import {
  RULES, addDays, checkBooking, isDate, nowIn, samePerson,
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
    const weeks = Math.min(Math.max(Math.trunc(Number(body.repeat_weeks)) || 1, 1), RULES.maxRepeatWeeks);
    const seriesId = weeks > 1 ? crypto.randomUUID() : null;
    const now = nowIn(tz);

    const created = [];
    const skipped = [];
    for (let i = 0; i < weeks; i++) {
      const booking = { ...first, day: i ? addDays(first.day, 7 * i) : first.day };
      const existing = isDate(booking.day) ? await bookingsOn(env, booking.day) : [];
      let problem = checkBooking(booking, existing, person, now, { repeated: i > 0 });
      if (!problem) {
        // Só grava se ninguém tiver pego esse horário no meio do caminho (duas pessoas ao mesmo tempo).
        const row = await env.DB.prepare(
          `INSERT INTO bookings (day, start_min, end_min, name, floor, series_id)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6
           WHERE NOT EXISTS (SELECT 1 FROM bookings WHERE day = ?1 AND start_min < ?3 AND end_min > ?2)
           RETURNING *`,
        ).bind(booking.day, booking.start, booking.end, person.name, person.floor, seriesId).first();
        if (row) created.push(rowToBooking(row));
        else problem = 'Esse horário acabou de ser reservado.';
      }
      if (problem) {
        // A primeira data precisa dar certo; nas seguintes, pula a semana que não der.
        if (i === 0) return json({ error: problem }, /já é de|acabou de ser/.test(problem) ? 409 : 400);
        skipped.push({ day: booking.day, reason: problem });
      }
    }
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
    const problem = checkBooking(changed, others, person, now, { repeated: Boolean(booking.series_id) && changed.day === booking.day });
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
