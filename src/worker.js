// Servidor do app: guarda as reservas no banco (D1) e entrega as telas (pasta public).

import {
  RULES, checkBooking, seriesDays, isDate, nowIn, samePerson,
} from '../public/rules.js';
import { adminLogin, login, logout, readCredentials, register, userFromToken } from './auth.js';
import { getVapid, notifyFreed, rememberOrigin, runScheduled, sendToUsers } from './notify.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    try {
      return await route(request, env, url, ctx);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Erro inesperado no servidor.' }, 500);
    }
  },

  // Roda a cada minuto (ver "triggers" no wrangler.jsonc) e manda os lembretes.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env, new Date(event.scheduledTime)));
  },
};

async function route(request, env, url, ctx) {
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
  if (path === '/api/admin/login' && method === 'POST') {
    const r = await adminLogin(env, await readJson(request));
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
    // Para quem entrou: quais reservas a pessoa pediu para ser avisada se liberarem.
    const user = await userFromToken(env, tokenOf(request));
    let watched = [];
    if (user) {
      const w = await env.DB.prepare('SELECT booking_id FROM watches WHERE user_id = ?').bind(user.id).all();
      watched = w.results.map((r) => r.booking_id);
    }
    return json({ now: nowIn(tz), bookings: results.map(rowToBooking), watched });
  }

  if (path === '/api/push/key' && method === 'GET') {
    const [vapid] = await Promise.all([getVapid(env), rememberOrigin(env, url.origin)]);
    return json({ publicKey: vapid.publicKey });
  }

  // Daqui para baixo (reservar, alterar, cancelar), só quem entrou com senha.
  const person = await personOf(request, env);

  if (path === '/api/me' && method === 'GET') {
    return json({ name: person.name, floor: person.floor, admin: person.admin });
  }

  if (path === '/api/admin/users' && method === 'GET') {
    requireAdmin(person);
    const { results } = await env.DB.prepare(
      "SELECT id, name, floor, is_admin, created_at FROM users WHERE person_key NOT LIKE 'adm|%' ORDER BY CAST(floor AS INTEGER), floor, name COLLATE NOCASE",
    ).all();
    return json(results.map((u) => ({ ...u, is_admin: Boolean(u.is_admin) })));
  }

  const userMatch = path.match(/^\/api\/admin\/users\/(\d+)$/);
  if (userMatch && method === 'DELETE') {
    // "Apagar senha": a pessoa faz o primeiro acesso de novo. As reservas dela continuam.
    requireAdmin(person);
    const id = Number(userMatch[1]);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
      env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(id),
      env.DB.prepare('DELETE FROM watches WHERE user_id = ?').bind(id),
      env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id),
    ]);
    return json({ ok: true });
  }

  if (path === '/api/push/subscribe' && method === 'POST') {
    const { subscription } = await readJson(request);
    const { endpoint, keys } = subscription || {};
    if (!endpoint || !keys?.p256dh || !keys?.auth) throw new HttpError(400, 'Inscrição inválida.');
    await env.DB.prepare(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_id) VALUES (?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, user_id = excluded.user_id`,
    ).bind(endpoint, keys.p256dh, keys.auth, person.id).run();
    return json({ ok: true });
  }

  if (path === '/api/push/unsubscribe' && method === 'POST') {
    const { endpoint } = await readJson(request);
    await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').bind(String(endpoint || ''), person.id).run();
    return json({ ok: true });
  }

  if (path === '/api/push/test' && method === 'POST') {
    const sent = await sendToUsers(env, [person.id], {
      title: '🎾 Lembretes ativados',
      body: 'Você vai receber um aviso 15 minutos antes de cada jogo.',
      tag: 'teste',
      url: '/',
    });
    return json({ sent });
  }

  const watchMatch = path.match(/^\/api\/bookings\/(\d+)\/watch$/);
  if (watchMatch && (method === 'POST' || method === 'DELETE')) {
    const id = Number(watchMatch[1]);
    if (method === 'POST') {
      await env.DB.prepare('INSERT OR IGNORE INTO watches (booking_id, user_id) VALUES (?, ?)').bind(id, person.id).run();
    } else {
      await env.DB.prepare('DELETE FROM watches WHERE booking_id = ? AND user_id = ?').bind(id, person.id).run();
    }
    return json({ ok: true, watching: method === 'POST' });
  }

  if (path === '/api/bookings' && method === 'POST') {
    const body = await readJson(request);
    const first = { day: String(body.day || ''), start: Number(body.start), end: Number(body.end) };
    const now = nowIn(tz);
    // Bloqueio da administração (manutenção, evento): sem limite de horas, aparece com o motivo.
    // No modo administrador, toda reserva é um bloqueio (não é jogo de ninguém).
    const block = Boolean(body.block) || person.admin;
    if (block) requireAdmin(person);
    const owner = block
      ? { name: String(body.note || '').trim().replace(/\s+/g, ' ').slice(0, 40) || 'Bloqueado', floor: 'Administração' }
      : person;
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
      const problem = checkBooking({ ...first, day }, existing.filter((b) => b.day === day), person, now, { admin: block });
      if (!problem) valid.push(day);
      else if (day === first.day) return json({ error: problem }, problem.includes('já é de') ? 409 : 400);
      else skipped.push({ day, reason: problem });
    }

    // Só grava os dias que continuam livres (se duas pessoas reservarem ao mesmo tempo, vale a primeira).
    const values = valid.map((_, i) => `(?${i + 7})`).join(', ');
    const { results: rows } = await env.DB.prepare(
      `WITH v(day) AS (VALUES ${values})
       INSERT INTO bookings (day, start_min, end_min, name, floor, series_id, kind)
       SELECT v.day, ?1, ?2, ?3, ?4, ?5, ?6 FROM v
       WHERE NOT EXISTS (SELECT 1 FROM bookings b WHERE b.day = v.day AND b.start_min < ?2 AND b.end_min > ?1)
       RETURNING *`,
    ).bind(first.start, first.end, owner.name, owner.floor, seriesId, block ? 'block' : 'normal', ...valid).all();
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
    // Cada pessoa só mexe nas próprias reservas (a administração mexe em todas).
    const row = await env.DB.prepare('SELECT * FROM bookings WHERE id = ?').bind(Number(match[1])).first();
    if (!row) throw new HttpError(404, 'Essa reserva não existe mais.');
    const booking = rowToBooking(row);
    const verb = method === 'PUT' ? 'alterar' : 'cancelar';
    const mine = samePerson(booking, person);
    if (!mine && !person.admin) throw new HttpError(403, `Só ${booking.name} pode ${verb} essa reserva.`);
    const byAdmin = mine ? null : `${person.name} (administração)`;
    const now = nowIn(tz);
    if (booking.day < now.day || (booking.day === now.day && booking.end <= now.min)) {
      throw new HttpError(400, 'Essa reserva já terminou.');
    }

    if (method === 'DELETE') {
      if (url.searchParams.get('serie') === '1' && booking.series_id) {
        // Cancela esta e as próximas da série (as que já aconteceram ficam).
        const { results: gone } = await env.DB.prepare(
          'DELETE FROM bookings WHERE series_id = ? AND (day > ? OR (day = ? AND end_min > ?)) AND day >= ? RETURNING *',
        ).bind(booking.series_id, now.day, now.day, now.min, booking.day).all();
        ctx.waitUntil(notifyFreed(env, gone.map(rowToBooking), { byAdmin }));
        return json({ ok: true, removed: gone.length });
      }
      await env.DB.prepare('DELETE FROM bookings WHERE id = ?').bind(booking.id).run();
      ctx.waitUntil(notifyFreed(env, [booking], { byAdmin }));
      return json({ ok: true, removed: 1 });
    }

    const body = await readJson(request);
    const changed = { day: String(body.day || ''), start: Number(body.start), end: Number(body.end) };
    const others = isDate(changed.day) ? (await bookingsOn(env, changed.day)).filter((b) => b.id !== booking.id) : [];
    const problem = checkBooking(changed, others, mine ? person : booking, now, { admin: !mine || booking.kind === 'block' });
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
    kind: row.kind || 'normal', note: row.note || null,
  };
}

function tokenOf(request) {
  return (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
}

// Quem é a pessoa: vem da sessão criada ao entrar com a senha.
async function personOf(request, env) {
  const user = await userFromToken(env, tokenOf(request));
  if (!user) throw new HttpError(401, 'Entre com seu nome, andar e senha.');
  return { id: user.id, name: user.name, floor: user.floor, admin: Boolean(user.is_admin) };
}

function requireAdmin(person) {
  if (!person.admin) throw new HttpError(403, 'Só a administração pode fazer isso.');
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
