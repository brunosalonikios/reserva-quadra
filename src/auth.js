// Cadastro e entrada com senha. A senha nunca é guardada: só um hash PBKDF2 com sal.

import { ADMIN_NAME, isAdminName, normalizeFloor, normalizeName } from '../public/rules.js';

const ITERATIONS = 100000; // máximo aceito pelo Cloudflare Workers
const MAX_FAILED = 5; // depois de 5 senhas erradas seguidas,
const LOCK_MINUTES = 10; // o cadastro fica travado por 10 minutos
export const MIN_PASSWORD = 4;
export const ADMIN_FLOOR = 'Administração';
const ADMIN_KEY = 'adm|damiao';

const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex) => new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));

export function personKey(name, floor) {
  return `${name.toLowerCase()}|${floor.toLowerCase()}`;
}

export async function hashPassword(password, saltHex) {
  const salt = saltHex ? fromHex(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256);
  return { salt: toHex(salt), hash: toHex(bits) };
}

function sameHex(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function readCredentials(body) {
  const name = normalizeName(body.name);
  const floor = normalizeFloor(body.floor);
  const password = String(body.password || '');
  return { name, floor, password };
}

async function newSession(env, userId) {
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)').bind(token, userId).run();
  return token;
}

// Devolve { status, body } para o servidor responder.
export async function register(env, { name, floor, password }) {
  if (!name || !floor) return { status: 400, body: { error: 'Preencha seu nome e o andar.' } };
  if (isAdminName(name)) return { status: 400, body: { error: 'Esse nome é do administrador. Toque em "Já tenho senha" e entre com a senha de administrador.' } };
  if (floor.toLowerCase() === ADMIN_FLOOR.toLowerCase()) return { status: 400, body: { error: 'Esse andar não vale. Use o número do seu andar.' } };
  if (password.length < MIN_PASSWORD) return { status: 400, body: { error: `A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.` } };
  const { salt, hash } = await hashPassword(password);
  const row = await env.DB.prepare(
    `INSERT INTO users (person_key, name, floor, salt, hash) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (person_key) DO NOTHING RETURNING id, name, floor`,
  ).bind(personKey(name, floor), name, floor, salt, hash).first();
  if (!row) {
    return { status: 409, body: { error: 'Já existe um cadastro com esse nome e andar. Toque em "Já tenho senha" para entrar.' } };
  }
  return { status: 201, body: { token: await newSession(env, row.id), name: row.name, floor: row.floor, admin: false } };
}

export async function login(env, { name, floor, password }) {
  if (isAdminName(name)) return adminLogin(env, password);
  const wrong = { status: 401, body: { error: 'Nome, andar ou senha não conferem.' } };
  if (!name || !floor || !password) return wrong;
  const user = await env.DB.prepare('SELECT * FROM users WHERE person_key = ?').bind(personKey(name, floor)).first();
  if (!user) {
    return { status: 404, body: { error: 'Não achamos esse cadastro. Se é sua primeira vez, crie sua senha em "Primeiro acesso".' } };
  }
  if (user.locked_until && user.locked_until > new Date().toISOString()) {
    return { status: 429, body: { error: `Muitas tentativas erradas. Espere ${LOCK_MINUTES} minutos e tente de novo.` } };
  }
  const { hash } = await hashPassword(password, user.salt);
  if (!sameHex(hash, user.hash)) {
    const failed = user.failed + 1;
    const lock = failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60000).toISOString() : null;
    await env.DB.prepare('UPDATE users SET failed = ?, locked_until = ? WHERE id = ?').bind(lock ? 0 : failed, lock, user.id).run();
    return wrong;
  }
  await env.DB.prepare('UPDATE users SET failed = 0, locked_until = NULL WHERE id = ?').bind(user.id).run();
  return { status: 200, body: { token: await newSession(env, user.id), name: user.name, floor: user.floor, admin: Boolean(user.is_admin) } };
}

export async function userFromToken(env, token) {
  if (!/^[0-9a-f]{64}$/.test(token || '')) return null;
  return env.DB.prepare(
    'SELECT users.id, users.name, users.floor, users.is_admin FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token = ?',
  ).bind(token).first();
}

export async function logout(env, token) {
  await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token || '').run();
}

// --- Administração ------------------------------------------------------------------

// O código de administrador fica guardado só como hash ("sal:hash" em ADMIN_CODE_HASH).
export function normalizeAdminCode(text) {
  // Maiúsculas, espaços e pontuação não importam: "La Rochelle" = "larochelle".
  return String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export async function checkAdminCode(env, code) {
  const [salt, expected] = String(env.ADMIN_CODE_HASH || '').split(':');
  if (!salt || !expected) return false;
  const { hash } = await hashPassword(normalizeAdminCode(code), salt);
  return sameHex(hash, expected);
}

// Login do administrador (Damião): é o mesmo formulário dos moradores, mas com o nome
// "Damião" a senha conferida é a de administrador, e o andar não importa.
// A conta dele não tem senha própria (salt/hash '-' nunca conferem).
async function adminLogin(env, code) {
  await env.DB.prepare(
    `INSERT INTO users (person_key, name, floor, salt, hash, is_admin) VALUES (?, ?, ?, '-', '-', 1)
     ON CONFLICT (person_key) DO NOTHING`,
  ).bind(ADMIN_KEY, ADMIN_NAME, ADMIN_FLOOR).run();
  const user = await env.DB.prepare('SELECT * FROM users WHERE person_key = ?').bind(ADMIN_KEY).first();
  if (user.locked_until && user.locked_until > new Date().toISOString()) {
    return { status: 429, body: { error: `Muitas tentativas erradas. Espere ${LOCK_MINUTES} minutos e tente de novo.` } };
  }
  if (!(await checkAdminCode(env, code))) {
    const failed = user.failed + 1;
    const lock = failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60000).toISOString() : null;
    await env.DB.prepare('UPDATE users SET failed = ?, locked_until = ? WHERE id = ?').bind(lock ? 0 : failed, lock, user.id).run();
    return { status: 401, body: { error: 'Senha de administrador errada.' } };
  }
  await env.DB.prepare('UPDATE users SET failed = 0, locked_until = NULL WHERE id = ?').bind(user.id).run();
  return { status: 200, body: { token: await newSession(env, user.id), name: user.name, floor: user.floor, admin: true } };
}
