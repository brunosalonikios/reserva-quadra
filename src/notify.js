// Notificações no celular: lembrete 15 minutos antes e aviso quando um horário fica livre.

import { RULES, fmtTime, nowIn, WEEKDAYS } from '../public/rules.js';
import { personKey } from './auth.js';
import { generateVapidKeys, sendPush } from './webpush.js';

export const REMINDER_MINUTES = 15;

export async function getVapid(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'vapid'").first();
  if (row) return JSON.parse(row.value);
  const keys = await generateVapidKeys();
  await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('vapid', ?)").bind(JSON.stringify(keys)).run();
  const saved = await env.DB.prepare("SELECT value FROM settings WHERE key = 'vapid'").first();
  return JSON.parse(saved.value);
}

export async function rememberOrigin(env, origin) {
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('origin', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .bind(origin).run();
}

async function subject(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'origin'").first();
  return row?.value || 'mailto:reserva-quadra@users.noreply.github.com';
}

/** Envia para os celulares das pessoas (ids de usuário). */
export async function sendToUsers(env, userIds, data) {
  const ids = [...new Set(userIds)].filter(Boolean);
  if (!ids.length) return 0;
  const { results } = await env.DB.prepare(
    `SELECT * FROM push_subscriptions WHERE user_id IN (${ids.map(() => '?').join(',')})`,
  ).bind(...ids).all();
  if (!results.length) return 0;
  const vapid = await getVapid(env);
  const sub = await subject(env);
  let sent = 0;
  await Promise.all(results.map(async (s) => {
    try {
      const status = await sendPush(s, data, vapid, sub);
      if (status === 404 || status === 410) {
        await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(s.endpoint).run();
      } else if (status >= 200 && status < 300) sent++;
      else console.warn('push recusado', status, new URL(s.endpoint).host);
    } catch (err) {
      console.error('falha no push', err);
    }
  }));
  return sent;
}

export function describe(b) {
  const [, m, d] = b.day.split('-');
  return `${WEEKDAYS[new Date(`${b.day}T00:00:00Z`).getUTCDay()].toLowerCase()}, ${Number(d)}/${m}, das ${fmtTime(b.start)} às ${fmtTime(b.end)}`;
}

async function userIdOf(env, b) {
  const row = await env.DB.prepare('SELECT id FROM users WHERE person_key = ?').bind(personKey(b.name, b.floor)).first();
  return row?.id || null;
}

/** Depois de cancelar reservas: avisa quem pediu e, se foi a administração, o dono. */
export async function notifyFreed(env, bookings, { byAdmin = null } = {}) {
  for (const b of bookings) {
    const { results } = await env.DB.prepare('SELECT user_id FROM watches WHERE booking_id = ?').bind(b.id).all();
    await env.DB.prepare('DELETE FROM watches WHERE booking_id = ?').bind(b.id).run();
    if (results.length) {
      await sendToUsers(env, results.map((r) => r.user_id), {
        title: '🎾 Horário liberado!',
        body: `A quadra ficou livre ${describe(b)}. Corra para reservar.`,
        tag: `livre-${b.day}-${b.start}`,
        url: `/#${b.day}`,
      });
    }
    if (byAdmin && b.kind !== 'block') {
      await sendToUsers(env, [await userIdOf(env, b)], {
        title: 'Reserva cancelada pela administração',
        body: `Sua reserva de ${describe(b)} foi cancelada por ${byAdmin}.`,
        tag: `cancelada-${b.id}`,
        url: '/',
      });
    }
  }
}

/** A cada minuto: lembrete para quem tem reserva começando em até 15 minutos. */
export async function runScheduled(env, nowDate = new Date()) {
  const now = nowIn(env.TIMEZONE || RULES.timezone, nowDate);
  const { results } = await env.DB.prepare(
    `SELECT * FROM bookings WHERE day = ? AND kind = 'normal' AND start_min > ? AND start_min <= ?
     AND id NOT IN (SELECT booking_id FROM notifications_sent WHERE kind = 'reminder')`,
  ).bind(now.day, now.min, now.min + REMINDER_MINUTES).all();

  let sent = 0;
  for (const row of results) {
    // Grava antes de enviar: se o cron rodar duas vezes, só um envia.
    const { meta } = await env.DB.prepare(
      "INSERT OR IGNORE INTO notifications_sent (booking_id, kind) VALUES (?, 'reminder')",
    ).bind(row.id).run();
    if (!meta.changes) continue;
    const b = { name: row.name, floor: row.floor, day: row.day, start: row.start_min, end: row.end_min };
    const mins = b.start - now.min;
    sent += await sendToUsers(env, [await userIdOf(env, b)], {
      title: `🎾 Seu jogo começa em ${mins} min`,
      body: `Quadra reservada das ${fmtTime(b.start)} às ${fmtTime(b.end)}. Bom jogo, ${b.name.split(' ')[0]}!`,
      tag: `lembrete-${row.id}`,
      url: '/',
    });
  }

  // Limpeza de registros antigos
  await env.DB.prepare("DELETE FROM notifications_sent WHERE sent_at < datetime('now', '-30 days')").run();
  return sent;
}

