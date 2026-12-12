// Telas do app de reserva da quadra.

import {
  RULES, MONTHS, WEEKDAYS, WEEKDAYS_SHORT, addDays, seriesDays, checkBooking, fmtDuration, fmtFloor, fmtTime,
  isWeekend, maxMinutesFor, mondayOf, normalizeFloor, normalizeName, nowIn, samePerson, weekdayOf,
} from './rules.js';

const app = document.getElementById('app');
const tabs = document.getElementById('tabs');
const sheet = document.getElementById('sheet');
const toastEl = document.getElementById('toast');
const fx = document.getElementById('fx');

const STORE_KEY = 'quadra.pessoa';
const REFRESH_MS = 15000;
const wide = window.matchMedia('(min-width: 860px)');

const state = {
  me: loadMe(),
  tab: 'agenda',
  day: null, // dia escolhido na agenda
  now: nowIn(),
  bookings: [], // reservas do período carregado
  range: null,
  loading: false,
  draft: null, // reserva sendo montada na folha
};

// ---------- utilidades ----------

function esc(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function loadMe() {
  try {
    const me = JSON.parse(localStorage.getItem(STORE_KEY));
    return me && me.name && me.floor && me.token ? me : null;
  } catch { return null; }
}

function dayLabel(day, { weekday = true, year = false } = {}) {
  const [y, m, d] = day.split('-').map(Number);
  const base = `${d} de ${MONTHS[m - 1]}${year ? ` de ${y}` : ''}`;
  return weekday ? `${WEEKDAYS[weekdayOf(day)]}, ${base}` : base;
}

function relativeDay(day) {
  if (day === state.now.day) return 'hoje';
  if (day === addDays(state.now.day, 1)) return 'amanhã';
  return dayLabel(day).toLowerCase();
}

// "toda segunda", "todo sábado", "todo domingo"
function everyWeekday(day) {
  const w = weekdayOf(day);
  return `${w === 0 || w === 6 ? 'todo' : 'toda'} ${WEEKDAYS[w].toLowerCase()}`;
}

function cap(text) { return text[0].toUpperCase() + text.slice(1); }

function shortDate(day) {
  return `${Number(day.slice(8))}/${day.slice(5, 7)}`;
}

function initials(name) {
  return name.split(' ').filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
}

function isMine(b) { return Boolean(state.me) && b.kind !== 'block' && samePerson(b, state.me); }
function isAdmin() { return Boolean(state.me?.admin); }
function canManage(b) { return isMine(b) || isAdmin(); }
function isOver(b) { return b.day < state.now.day || (b.day === state.now.day && b.end <= state.now.min); }

let toastTimer;
function toast(html, { bad = false } = {}) {
  toastEl.innerHTML = html;
  toastEl.className = bad ? 'bad' : '';
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, bad ? 5200 : 3200);
}

function celebrate() {
  const b = document.createElement('span');
  b.className = 'ball';
  fx.appendChild(b);
  setTimeout(() => b.remove(), 1300);
  navigator.vibrate?.(30);
}

// ---------- servidor ----------

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.me) headers.Authorization = `Bearer ${state.me.token}`;
  let res;
  try {
    res = await fetch(path, { ...options, headers });
  } catch {
    throw Object.assign(new Error('Sem conexão. Confira a internet e tente de novo.'), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.me && !options.public) {
    // Sessão perdida (ex.: saiu em outro lugar): volta para a entrada.
    forgetMe();
    render();
  }
  if (!res.ok) throw Object.assign(new Error(data.error || 'Algo deu errado.'), { status: res.status });
  return data;
}

function neededRange() {
  if (state.tab === 'agenda') {
    const mon = mondayOf(state.day);
    return [mon, addDays(mon, 6)];
  }
  if (state.tab === 'minhas') return [state.now.day, addDays(state.now.day, 400)];
  return [state.now.day, state.now.day];
}

async function refresh({ quiet = false } = {}) {
  const [from, to] = neededRange();
  const key = `${from}|${to}`;
  if (!quiet && state.range !== key) { state.bookings = []; state.loading = true; render(); }
  try {
    const data = await api(`/api/bookings?from=${from}&to=${to}`);
    // Se a pessoa trocou de semana enquanto carregava, ignora esta resposta.
    if (neededRange().join('|') !== key) return;
    state.now = data.now || nowIn();
    state.bookings = data.bookings;
    state.watched = new Set(data.watched || []);
    state.range = key;
    state.loading = false;
    if (!sheet.hidden && state.draft) renderSheet();
    render();
  } catch (err) {
    state.loading = false;
    if (!quiet) { render(); toast(esc(err.message), { bad: true }); }
  }
}


// ---------- notificações no celular ----------

const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

let swRegistration = null;
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').then((reg) => {
    swRegistration = reg;
    syncSubscription();
  }).catch(() => {});
}

function urlBase64ToUint8Array(base64) {
  const s = atob(base64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((base64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function currentSubscription() {
  if (!pushSupported) return null;
  const reg = swRegistration || await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

// Mantém o servidor sabendo de quem é este celular (ex.: depois de trocar de pessoa).
async function syncSubscription() {
  if (!state.me || !pushSupported || Notification.permission !== 'granted') return;
  try {
    const sub = await currentSubscription();
    if (sub) await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) });
  } catch { /* tenta de novo na próxima abertura */ }
}

function pushStatus() {
  if (isIOS && !isStandalone) return 'install';
  if (!pushSupported) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return Notification.permission === 'granted' ? 'granted' : 'ask';
}

// Pede permissão e inscreve este celular. Devolve true se der certo.
async function ensurePush({ test = false } = {}) {
  const status = pushStatus();
  if (status === 'install') {
    toast('No iPhone, os avisos só funcionam com o app na Tela de Início: no Safari, toque em Compartilhar → Adicionar à Tela de Início e abra pelo ícone.', { bad: true });
    return false;
  }
  if (status === 'unsupported') { toast('Este navegador não aceita notificações.', { bad: true }); return false; }
  if (status === 'denied') { toast('As notificações estão bloqueadas. Libere nos ajustes do celular para o app.', { bad: true }); return false; }
  try {
    if (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') {
      toast('Notificações não permitidas.', { bad: true });
      return false;
    }
    const { publicKey } = await api('/api/push/key', { public: true });
    const reg = swRegistration || await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
    await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) });
    if (test) await api('/api/push/test', { method: 'POST' }).catch(() => {});
    return true;
  } catch (err) {
    toast(esc(err.message || 'Não foi possível ativar os avisos.'), { bad: true });
    return false;
  }
}

async function pushCard() {
  const status = pushStatus();
  const sub = status === 'granted' ? await currentSubscription().catch(() => null) : null;
  if (sub) {
    return `<div class="card notice-card"><b>🔔 Lembretes ligados</b>
      <p class="muted small" style="margin:4px 0 0">Você recebe um aviso 15 minutos antes de cada jogo e quando um horário que você pediu ficar livre.</p></div>`;
  }
  if (status === 'install') {
    return `<div class="card notice-card"><b>🔔 Receba lembretes no iPhone</b>
      <p class="muted small" style="margin:4px 0 0">No Safari, toque em <b>Compartilhar</b> e depois em <b>Adicionar à Tela de Início</b>. Abra o app pelo ícone novo e ative os lembretes aqui.</p></div>`;
  }
  if (status === 'denied') {
    return `<div class="card notice-card"><b>🔕 Notificações bloqueadas</b>
      <p class="muted small" style="margin:4px 0 0">Para receber os lembretes, libere as notificações do app nos ajustes do celular.</p></div>`;
  }
  if (status === 'unsupported') return '';
  return `<div class="card notice-card"><b>🔔 Ative os lembretes</b>
    <p class="muted small" style="margin:4px 0 10px">Aviso no celular 15 minutos antes de cada jogo.</p>
    <button class="btn small" type="button" data-enable-push>Ativar lembretes</button></div>`;
}

// ---------- telas ----------

function render() {
  tabs.hidden = Boolean(state.showLogin);
  document.body.classList.toggle('admin-mode', isAdmin());
  tabs.querySelector('[data-tab=minhas] .label').textContent = isAdmin() ? 'Administração' : 'Meus jogos';
  if (state.showLogin) return renderLogin();
  for (const b of tabs.querySelectorAll('button')) {
    if (b.dataset.tab === state.tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  if (state.tab === 'agenda') renderAgenda();
  else if (state.tab === 'minhas') renderMine();
  else renderRules();
}

function hero(title) {
  return `
    <header class="hero">
      <div class="net"></div>
      <div class="hero-row">
        <span class="ball logo"></span>
        <div>
          <h1>${title}</h1>
          ${isAdmin()
            ? `<div class="hello">🛠️ Modo administrador · ${esc(state.me.name.split(' ')[0])}</div>`
            : state.me
            ? `<div class="hello">Olá, ${esc(state.me.name.split(' ')[0])} · ${esc(fmtFloor(state.me.floor))}</div>`
            : '<div class="hello">Toque num horário livre para reservar</div>'}
        </div>
        ${state.me ? '' : '<button class="btn ball-btn small hero-login" type="button" data-go-login>Entrar</button>'}
      </div>
    </header>`;
}

function renderAdminLogin() {
  app.innerHTML = `
    <section class="login admin-login">
      <button class="btn ghost small" type="button" data-back style="margin-bottom:16px">← Voltar para a agenda</button>
      <h1>🛠️ Administração</h1>
      <p class="lead">Entrada só para a administração do condomínio. No modo administrador você bloqueia horários, cancela ou muda qualquer reserva e apaga a senha de quem esqueceu.</p>
      <form id="admin-login-form" autocomplete="on">
        <div class="field">
          <label for="adm-name">Seu nome</label>
          <input id="adm-name" name="name" required maxlength="40" autocomplete="username" placeholder="Ex.: Damião">
        </div>
        <div class="field">
          <label for="adm-code">Senha de administrador</label>
          <input id="adm-code" name="code" type="password" required autocomplete="current-password" autocapitalize="characters">
        </div>
        <button class="btn block" type="submit">Entrar no modo administrador</button>
      </form>
    </section>`;
  document.getElementById('admin-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const button = f.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const me = await api('/api/admin/login', {
        method: 'POST', public: true, body: JSON.stringify({ name: f.name.value, code: f.code.value }),
      });
      state.me = { name: me.name, floor: me.floor, token: me.token, admin: true };
      localStorage.setItem(STORE_KEY, JSON.stringify(state.me));
      history.replaceState(null, '', location.pathname);
      toast(`🛠️ Modo administrador. Olá, <b>${esc(me.name.split(' ')[0])}</b>!`);
      state.showLogin = false;
      state.loginMode = 'login';
      state.tab = 'agenda';
      await refresh();
    } catch (err) {
      button.disabled = false;
      toast(esc(err.message), { bad: true });
    }
  });
}

function renderLogin() {
  if (state.loginMode === 'admin') return renderAdminLogin();
  const last = loadLastTyped();
  const first = state.loginMode === 'first';
  app.innerHTML = `
    <section class="login">
      <div class="court-art"><div class="lines"></div><div class="net-line"></div><span class="ball"></span></div>
      <button class="btn ghost small" type="button" data-back style="margin-bottom:16px">← Voltar para a agenda</button>
      <h1>${state.pending ? 'Entre para reservar' : 'Quadra La Rochelle'}</h1>
      <p class="lead">A agenda é aberta para todos. Para reservar, alterar ou cancelar, entre com seu nome, andar e senha.</p>
      <div class="seg" role="tablist">
        <button type="button" role="tab" data-mode="login" aria-selected="${!first}">Já tenho senha</button>
        <button type="button" role="tab" data-mode="first" aria-selected="${first}">Primeiro acesso</button>
      </div>
      <form id="login-form" autocomplete="on">
        <div class="row2">
          <div class="field">
            <label for="name">Seu nome</label>
            <input id="name" name="name" required maxlength="40" autocomplete="username" placeholder="Ex.: Ana Souza" value="${esc(last.name)}">
          </div>
          <div class="field">
            <label for="floor">Andar</label>
            <input id="floor" name="floor" required maxlength="20" inputmode="text" placeholder="Ex.: 7" value="${esc(last.floor)}">
          </div>
        </div>
        <div class="field">
          <label for="password">${first ? 'Crie uma senha' : 'Senha'}</label>
          <input id="password" name="password" type="password" required minlength="4" maxlength="100"
            autocomplete="${first ? 'new-password' : 'current-password'}" placeholder="${first ? 'Pelo menos 4 caracteres' : ''}">
        </div>
        ${first ? `<div class="field">
          <label for="password2">Repita a senha</label>
          <input id="password2" name="password2" type="password" required minlength="4" maxlength="100" autocomplete="new-password">
        </div>` : ''}
        <button class="btn ball-btn block" type="submit">${first ? 'Criar meu acesso' : 'Entrar em quadra'}</button>
        <p class="muted small" style="margin-top:14px;text-align:center">${first
          ? 'Use seu nome e andar de sempre. A senha é só sua: com ela ninguém mexe nas suas reservas.'
          : 'Primeira vez aqui? Toque em <b>Primeiro acesso</b> para criar sua senha.'}</p>
      </form>
    </section>`;
  app.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    const f = document.getElementById('login-form');
    localStorage.setItem(`${STORE_KEY}.ultima`, JSON.stringify({ name: f.name.value, floor: f.floor.value }));
    state.loginMode = b.dataset.mode;
    renderLogin();
  }));
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const name = normalizeName(f.name.value);
    const floor = normalizeFloor(f.floor.value);
    const password = f.password.value;
    if (!name || !floor) return toast('Preencha seu nome e o andar.', { bad: true });
    if (first && password !== f.password2.value) return toast('As duas senhas não estão iguais.', { bad: true });
    const button = f.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const me = await api(first ? '/api/register' : '/api/login', {
        method: 'POST', public: true, body: JSON.stringify({ name, floor, password }),
      });
      state.me = { name: me.name, floor: me.floor, token: me.token, admin: Boolean(me.admin) };
      syncSubscription();
      localStorage.setItem(STORE_KEY, JSON.stringify(state.me));
      localStorage.setItem(`${STORE_KEY}.ultima`, JSON.stringify({ name: me.name, floor: me.floor }));
      toast(`<span class="ball"></span>Boas-vindas à quadra, <b>${esc(me.name.split(' ')[0])}</b>!`);
      state.showLogin = false;
      const pending = state.pending;
      state.pending = null;
      await refresh();
      if (pending) {
        state.tab = 'agenda';
        render();
        openNew(pending.day, pending.start, pending.end);
      }
    } catch (err) {
      button.disabled = false;
      toast(esc(err.message), { bad: true });
      localStorage.setItem(`${STORE_KEY}.ultima`, JSON.stringify({ name, floor }));
      if (err.status === 409) { state.loginMode = 'login'; renderLogin(); }
      if (err.status === 404) { state.loginMode = 'first'; renderLogin(); }
    }
  });
}

// Quem ainda não entrou vai para a tela de entrada e, depois, volta para o que estava fazendo.
function needLogin(pending = null) {
  state.pending = pending;
  state.sel = null;
  state.showLogin = true;
  window.scrollTo({ top: 0 });
  render();
}

function forgetMe() {
  if (state.me && !state.me.admin) localStorage.setItem(`${STORE_KEY}.ultima`, JSON.stringify({ name: state.me.name, floor: state.me.floor }));
  localStorage.removeItem(STORE_KEY);
  state.me = null;
}

function loadLastTyped() {
  try { return JSON.parse(localStorage.getItem(`${STORE_KEY}.ultima`)) || { name: '', floor: '' }; } catch { return { name: '', floor: '' }; }
}

// ----- Agenda -----

function weekTitle(mon) {
  const sun = addDays(mon, 6);
  const [, m1, d1] = mon.split('-').map(Number);
  const [, m2, d2] = sun.split('-').map(Number);
  return m1 === m2 ? `${d1} a ${d2} de ${MONTHS[m1 - 1]}` : `${d1} de ${MONTHS[m1 - 1]} a ${d2} de ${MONTHS[m2 - 1]}`;
}

function renderAgenda() {
  const mon = mondayOf(state.day);
  const week = Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  const shown = wide.matches ? week : [state.day];
  const byDay = (d) => state.bookings.filter((b) => b.day === d);
  const rows = (RULES.closeMin - RULES.openMin) / RULES.slotMin;

  const chips = week.map((d) => {
    const cls = ['day-chip'];
    if (isWeekend(d)) cls.push('weekend');
    if (d === state.now.day) cls.push('today');
    if (d === state.day) cls.push('selected');
    if (d < state.now.day) cls.push('past');
    const dots = byDay(d).slice(0, 5).map(() => '<i></i>').join('');
    return `<button type="button" class="${cls.join(' ')}" data-day="${d}" aria-label="${esc(dayLabel(d))}">
      <span class="wd">${WEEKDAYS_SHORT[weekdayOf(d)]}</span><span class="num">${Number(d.slice(8))}</span><span class="dots">${dots}</span>
    </button>`;
  }).join('');

  let notice;
  if (wide.matches) {
    notice = `<div class="notice"><span class="ball"></span>Sábado e domingo: no máximo ${fmtDuration(RULES.weekendMaxMin)} por pessoa. De segunda a sexta: até ${fmtDuration(RULES.weekdayMaxMin)}. Toque num horário livre para reservar.</div>`;
  } else if (isWeekend(state.day)) {
    notice = `<div class="notice"><span class="ball"></span>Fim de semana é jogo rápido: no máximo ${fmtDuration(RULES.weekendMaxMin)} por pessoa no dia.</div>`;
  } else {
    notice = `<div class="notice calm">Toque num horário livre para reservar. Até ${fmtDuration(RULES.weekdayMaxMin)} por pessoa no dia.</div>`;
  }

  const gutter = Array.from({ length: rows / 2 + 1 }, (_, i) => {
    const min = RULES.openMin + i * 60;
    return `<span style="top:calc(var(--row) * ${i * 2})">${fmtTime(min)}</span>`;
  }).join('');

  const columns = shown.map((d) => {
    const slots = Array.from({ length: rows }, (_, i) => {
      const start = RULES.openMin + i * RULES.slotMin;
      const past = d < state.now.day || (d === state.now.day && start + RULES.slotMin <= state.now.min);
      const cls = start % 60 === 0 ? 'slot hour' : 'slot';
      return `<button type="button" class="${cls}" style="top:calc(var(--row) * ${i})" data-day="${d}" data-start="${start}"
        ${past ? 'disabled' : ''} aria-label="Reservar ${fmtTime(start)}"></button>`;
    }).join('');
    const blocks = byDay(d).map((b) => {
      const top = (b.start - RULES.openMin) / RULES.slotMin;
      const h = (b.end - b.start) / RULES.slotMin;
      const cls = ['booking'];
      if (b.kind === 'block') cls.push('blocked');
      if (isMine(b)) cls.push('mine');
      if (isOver(b)) cls.push('past');
      if (h < 2) cls.push('short');
      return `<button type="button" class="${cls.join(' ')}" data-id="${b.id}"
        style="top:calc(var(--row) * ${top} + 2px);height:calc(var(--row) * ${h} - 4px)">
        <span class="who">${b.kind === 'block' ? `⛔ ${esc(b.name)}` : `${esc(b.name.split(' ')[0])} <small>· ${esc(fmtFloor(b.floor))}</small>`}</span>
        <span class="when">${fmtTime(b.start)}–${fmtTime(b.end)}${b.series_id ? ' · ↻ toda semana' : ''}</span>
      </button>`;
    }).join('');
    let nowLine = '';
    if (d === state.now.day && state.now.min > RULES.openMin && state.now.min < RULES.closeMin) {
      nowLine = `<div class="now-line" style="top:calc(var(--row) * ${(state.now.min - RULES.openMin) / RULES.slotMin})"></div>`;
    }
    const head = wide.matches
      ? `<div class="col-head ${isWeekend(d) ? 'weekend' : ''} ${d === state.now.day ? 'today' : ''}">${WEEKDAYS_SHORT[weekdayOf(d)]} ${Number(d.slice(8))}</div>`
      : '';
    return `<div>${head}<div class="court ${isWeekend(d) ? 'weekend' : ''}" style="height:calc(var(--row) * ${rows})">${slots}${blocks}${nowLine}${selectionHtml(d)}</div></div>`;
  }).join('');

  const updated = state.loading ? 'carregando…' : 'ao vivo';

  app.innerHTML = `
    ${hero('Quadra La Rochelle')}
    <div class="week-nav">
      <button class="icon-btn" type="button" data-week="-1" aria-label="Semana anterior"><svg viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></svg></button>
      <div class="title">${weekTitle(mon)}<div class="live">${updated}</div></div>
      ${state.day !== state.now.day ? '<button class="btn ghost small" type="button" data-today>Hoje</button>' : ''}
      <button class="icon-btn" type="button" data-week="1" aria-label="Próxima semana"><svg viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg></button>
    </div>
    ${wide.matches ? '' : `<div class="days">${chips}</div>`}
    ${notice}
    <div class="agenda-scroll"><div class="grid">
      <div class="gutter" style="margin-top:${wide.matches ? '25px' : '0'}">${gutter}</div>
      <div class="cols ${wide.matches ? 'multi' : ''}" style="grid-template-columns:repeat(${shown.length}, 1fr)">${columns}</div>
    </div></div>`;

  const scroller = app.querySelector('.agenda-scroll');
  if (state.scrollTop != null) scroller.scrollTop = state.scrollTop;
  scroller.addEventListener('scroll', () => { state.scrollTop = scroller.scrollTop; }, { passive: true });

  // Na primeira vez, rola até perto da hora atual.
  if (!state.scrolled && !state.loading) {
    state.scrolled = true;
    const target = Math.max(RULES.openMin, Math.min(state.now.min - 60, RULES.closeMin - 240));
    const rowPx = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row')) || 44;
    scroller.scrollTop = ((target - RULES.openMin) / RULES.slotMin) * rowPx;
    state.scrollTop = scroller.scrollTop;
  }
}

// ----- Arrastar para escolher a duração -----
// No computador: clique e arraste. No celular: toque no horário e arraste a alça de baixo.

function maxEnd(day, start) {
  let end = start;
  while (end < RULES.closeMin && !checkBooking({ day, start, end: end + RULES.slotMin }, state.bookings, state.me, state.now)) {
    end += RULES.slotMin;
  }
  return end;
}

function rowPx() {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row')) || 44;
}

function selectionHtml(day) {
  const sel = state.sel;
  if (!sel || sel.day !== day) return '';
  const top = (sel.start - RULES.openMin) / RULES.slotMin;
  const h = (sel.end - sel.start) / RULES.slotMin;
  return `<div class="selection" style="top:calc(var(--row) * ${top} + 2px);height:calc(var(--row) * ${h} - 4px)">
    <button type="button" class="sel-body" data-sel-open>
      <span class="sel-time">${fmtTime(sel.start)} – ${fmtTime(sel.end)}</span>
      <span class="sel-dur">${fmtDuration(sel.end - sel.start)} · toque para reservar</span>
    </button>
    <span class="sel-handle" data-sel-handle aria-label="Arraste para mudar a duração"><i></i></span>
  </div>`;
}

function paintSelection() {
  const el = app.querySelector('.selection');
  const sel = state.sel;
  if (!el || !sel) return render();
  const top = (sel.start - RULES.openMin) / RULES.slotMin;
  const h = (sel.end - sel.start) / RULES.slotMin;
  el.style.top = `calc(var(--row) * ${top} + 2px)`;
  el.style.height = `calc(var(--row) * ${h} - 4px)`;
  el.querySelector('.sel-time').textContent = `${fmtTime(sel.start)} – ${fmtTime(sel.end)}`;
  const tip = sel.atLimit ? 'limite atingido' : (state.drag?.mouse ? 'solte para reservar' : 'toque para reservar');
  el.querySelector('.sel-dur').textContent = `${fmtDuration(sel.end - sel.start)} · ${tip}`;
  el.classList.toggle('limit', Boolean(sel.atLimit));
}

function startSelection(day, start, end) {
  const problem = checkBooking({ day, start, end: start + RULES.slotMin }, state.bookings, state.me, state.now);
  if (problem) { toast(`<b>Out!</b> ${esc(problem)}`, { bad: true }); return false; }
  const limit = maxEnd(day, start);
  state.sel = { day, start, end: Math.min(end, limit), limit };
  render();
  return true;
}

function dragTo(clientY) {
  const sel = state.sel;
  const court = state.drag?.court;
  if (!sel || !court) return;
  const y = clientY - court.getBoundingClientRect().top;
  const slotEnd = RULES.openMin + Math.ceil(y / rowPx()) * RULES.slotMin;
  const end = Math.max(sel.start + RULES.slotMin, Math.min(slotEnd, sel.limit));
  const atLimit = slotEnd > sel.limit;
  if (end !== sel.end || atLimit !== Boolean(sel.atLimit)) {
    sel.atLimit = atLimit;
    sel.end = end;
    navigator.vibrate?.(5);
    paintSelection();
  }
}

let lastPointer = 'mouse';
app.addEventListener('pointerdown', (e) => {
  lastPointer = e.pointerType || 'mouse';
  const handle = e.target.closest('[data-sel-handle]');
  if (handle && state.sel) {
    e.preventDefault();
    state.drag = { court: handle.closest('.court'), mouse: false };
    handle.setPointerCapture?.(e.pointerId);
    return;
  }
  const slot = e.target.closest('.slot');
  if (slot && !slot.disabled && e.pointerType === 'mouse' && e.button === 0) {
    e.preventDefault();
    if (!state.me) { state.skipClick = true; setTimeout(() => { state.skipClick = false; }, 60); needLogin({ day: slot.dataset.day, start: Number(slot.dataset.start) }); return; }
    if (!startSelection(slot.dataset.day, Number(slot.dataset.start), Number(slot.dataset.start) + RULES.slotMin)) return;
    state.drag = { court: app.querySelector(`.slot[data-day="${slot.dataset.day}"]`).closest('.court'), mouse: true };
  }
});

window.addEventListener('pointermove', (e) => {
  if (!state.drag) return;
  e.preventDefault();
  dragTo(e.clientY);
});

window.addEventListener('pointerup', () => {
  if (!state.drag) return;
  const wasMouse = state.drag.mouse;
  state.drag = null;
  if (wasMouse && state.sel) {
    state.skipClick = true;
    setTimeout(() => { state.skipClick = false; }, 60);
    const { day, start, end } = state.sel;
    openNew(day, start, end);
  } else {
    paintSelection();
  }
});

// ----- Folha de nova reserva -----

// Reservas que contam para a reserva sendo montada (numa alteração, a própria fica de fora).
function draftOpts() {
  return { admin: freeLength(state.draft) };
}

// Bloqueio da administração, ou a administração mexendo na reserva de outra pessoa: sem limite de horas.
function freeLength(d) {
  return Boolean(d && (d.block || d.adminEdit));
}

function others() {
  const id = state.draft?.editId;
  return id ? state.bookings.filter((b) => b.id !== id) : state.bookings;
}

function openEdit(id) {
  const b = state.bookings.find((x) => x.id === id);
  if (!b) return;
  state.draft = {
    editId: id, series: b.series_id, day: b.day, start: b.start, end: b.end, error: null, saving: false,
    adminEdit: !isMine(b) && isAdmin(), owner: b,
  };
  showSheet();
  renderSheet();
}

function openNew(day, start, end = null) {
  if (start != null) {
    const problem = checkBooking({ day, start, end: start + RULES.slotMin }, state.bookings, state.me, state.now, { admin: isAdmin() });
    if (problem) { toast(`<b>Out!</b> ${esc(problem)}`, { bad: true }); return; }
  }
  const fixedStart = start ?? firstFreeStart(day);
  state.draft = { day, start: fixedStart, end: null, repeat: false, block: isAdmin(), note: '', error: null, saving: false };
  const options = durationOptions(state.draft);
  state.draft.end = end && end > fixedStart ? end : fixedStart + (options.find((o) => !o.disabled)?.min ?? RULES.slotMin);
  state.sel = null;
  showSheet();
  renderSheet();
}

function firstFreeStart(day) {
  for (let m = RULES.openMin; m < RULES.closeMin; m += RULES.slotMin) {
    const b = { day, start: m, end: m + RULES.slotMin };
    if (!checkBooking(b, others(), state.me, state.now)) return m;
  }
  return RULES.openMin;
}

function durationOptions(draft) {
  const max = freeLength(draft) ? RULES.closeMin - draft.start : maxMinutesFor(draft.day);
  const list = [];
  for (let min = RULES.slotMin; min <= Math.max(max, RULES.slotMin); min += RULES.slotMin) {
    const problem = checkBooking({ day: draft.day, start: draft.start, end: draft.start + min }, others(), state.me, state.now, draftOpts());
    list.push({ min, disabled: Boolean(problem), problem });
  }
  return list;
}

function startOptions(day) {
  const list = [];
  for (let m = RULES.openMin; m < RULES.closeMin; m += RULES.slotMin) {
    const free = !checkBooking({ day, start: m, end: m + RULES.slotMin }, others(), state.me, state.now, draftOpts());
    if (free) list.push(m);
  }
  return list;
}

function renderSheet() {
  const d = state.draft;
  if (!d) return;
  const box = sheet.querySelector('.sheet');
  const starts = startOptions(d.day);
  if (!starts.includes(d.start) && starts.length) d.start = starts[0];
  const options = durationOptions(d);
  const okOptions = options.filter((o) => !o.disabled);
  if (!okOptions.some((o) => d.start + o.min === d.end)) d.end = okOptions.length ? d.start + okOptions[0].min : null;
  const max = maxMinutesFor(d.day);
  const blocked = !starts.length
    ? (checkBooking({ day: d.day, start: d.start, end: d.start + RULES.slotMin }, others(), state.me, state.now, draftOpts()) || 'Não sobrou horário livre nesse dia.')
    : (!okOptions.length ? options[0]?.problem : null);

  box.innerHTML = `
    <div class="grab"></div>
    <h2>${d.editId ? 'Alterar reserva' : (d.block ? 'Bloquear horário' : 'Nova reserva')}</h2>
    <div class="sub">${esc(dayLabel(d.day))}</div>
    ${d.error ? `<div class="error-box">${esc(d.error)}</div>` : ''}
    ${blocked ? `<div class="error-box">${esc(blocked)}</div>` : ''}
    <div class="field">
      <label for="start">Começa às</label>
      <select id="start" ${starts.length ? '' : 'disabled'}>
        ${starts.map((m) => `<option value="${m}" ${m === d.start ? 'selected' : ''}>${fmtTime(m)}</option>`).join('')}
      </select>
    </div>
    ${freeLength(d) ? `<div class="field">
      <label for="end">Termina às</label>
      <select id="end">${okOptions.map((o) => `<option value="${d.start + o.min}" ${d.end === d.start + o.min ? 'selected' : ''}>${fmtTime(d.start + o.min)} (${fmtDuration(o.min)})</option>`).join('')}</select>
    </div>` : `<div class="field"><label>Duração</label></div>
    <div class="choices">
      ${options.map((o) => `<button type="button" class="choice" data-min="${o.min}" aria-pressed="${d.end === d.start + o.min}" ${o.disabled ? 'disabled' : ''}>${fmtDuration(o.min)}</button>`).join('')}
    </div>
    ${d.block ? '' : `<p class="hint">${isWeekend(d.day) ? 'Fim de semana' : 'De segunda a sexta'}: até ${fmtDuration(max)} por pessoa no dia.</p>`}`}
    ${d.block && !d.editId ? `
    <div class="field"><label for="note">Motivo do bloqueio</label>
      <input id="note" maxlength="40" placeholder="Ex.: Manutenção da quadra" value="${esc(d.note)}"></div>
    <p class="hint">O horário fica fechado para todos e aparece na agenda com esse motivo.</p>` : ''}
    ${d.adminEdit ? `<p class="hint">Você está alterando a reserva de ${esc(d.owner.name)} como administração. A pessoa não é avisada da mudança de horário.</p>` : ''}
    ${d.editId ? (d.series ? '<p class="hint">Essa reserva faz parte de uma série semanal. A mudança vale só para este dia.</p>' : '') : `
    <label class="repeat">
      <input type="checkbox" id="repeat" ${d.repeat ? 'checked' : ''}>
      <span><b>Repetir ${everyWeekday(d.day)} até 31 de dezembro</b><small>${d.block ? 'Bloqueio fixo, por exemplo para limpeza semanal.' : 'Reserva fixa, por exemplo para aula ou jogo da turma.'} Todo 1º de janeiro as reservas fixas recomeçam do zero.</small></span>
    </label>`}
    ${d.end ? `<div class="summary"><span class="ball" style="font-size:32px"></span><div>
      <div class="big">${fmtTime(d.start)} – ${fmtTime(d.end)}</div>
      ${d.repeat ? `<div class="small"><b>${cap(everyWeekday(d.day))} até 31/12 (${seriesDays(d.day).length} ${seriesDays(d.day).length === 1 ? 'semana' : 'semanas'})</b></div>` : ''}
      <div class="muted small">${d.block ? `⛔ ${esc(d.note || 'Bloqueado')} · Administração` : d.adminEdit ? `${esc(d.owner.name)} · ${esc(fmtFloor(d.owner.floor))}` : `${esc(state.me.name)} · ${esc(fmtFloor(state.me.floor))}`}</div></div></div>` : ''}
    <div class="stack">
      <button class="btn ball-btn block" type="button" data-save ${d.end && !d.saving ? '' : 'disabled'}>${d.saving ? 'Salvando…' : (d.editId ? 'Salvar novo horário' : (d.block ? 'Bloquear horário' : 'Reservar a quadra'))}</button>
      <button class="btn ghost block" type="button" data-close>Cancelar</button>
    </div>`;

  box.querySelector('#block')?.addEventListener('change', (e) => {
    d.block = e.target.checked;
    if (!d.block) d.end = null;
    renderSheet();
  });
  box.querySelector('#note')?.addEventListener('input', (e) => { d.note = e.target.value; });
  box.querySelector('#end')?.addEventListener('change', (e) => { d.end = Number(e.target.value); renderSheet(); });
  box.querySelector('#repeat')?.addEventListener('change', (e) => {
    d.repeat = e.target.checked;
    renderSheet();
  });
  box.querySelector('#start')?.addEventListener('change', (e) => {
    const duration = d.end ? d.end - d.start : RULES.slotMin;
    d.start = Number(e.target.value);
    d.end = d.start + duration; // mantém a duração; se não couber, renderSheet escolhe outra
    d.error = null;
    renderSheet();
  });
}

async function saveDraft() {
  const d = state.draft;
  if (!d || !d.end || d.saving) return;
  d.saving = true;
  d.error = null;
  renderSheet();
  try {
    const body = JSON.stringify({
      day: d.day, start: d.start, end: d.end, repeat: !d.editId && d.repeat, block: !d.editId && d.block, note: d.note,
    });
    let result = null;
    if (d.editId) await api(`/api/bookings/${d.editId}`, { method: 'PUT', body });
    else result = await api('/api/bookings', { method: 'POST', body });
    closeSheet();
    celebrate();
    const hours = `das ${fmtTime(d.start)} às ${fmtTime(d.end)}`;
    if (d.block) {
      toast(`⛔ Horário bloqueado ${esc(relativeDay(d.day))}, ${hours}${d.repeat ? `, ${everyWeekday(d.day)} até 31/12` : ''}.`);
    } else if (d.editId) {
      toast(`<span class="ball"></span><b>Ace!</b> Horário alterado: ${esc(relativeDay(d.day))}, ${hours}.`);
    } else if (d.repeat) {
      const skipped = result?.skipped || [];
      let msg = `<span class="ball"></span><b>Ace!</b> Reservado ${everyWeekday(d.day)}, ${hours}, até 31/12 (${result?.created?.length || 0} ${result?.created?.length === 1 ? 'semana' : 'semanas'}).`;
      if (skipped.length) {
        msg += ` Ficaram de fora: ${skipped.map((x) => `${esc(shortDate(x.day))} (${esc(x.reason.replace(/\.$/, '').replace(/^Esse horário já é de /, 'já é de '))})`).join('; ')}.`;
      }
      toast(msg, { bad: skipped.length > 0 });
    } else {
      toast(`<span class="ball"></span><b>Ace!</b> Quadra reservada ${esc(relativeDay(d.day))}, ${hours}.`);
    }
    await refresh({ quiet: true });
  } catch (err) {
    d.saving = false;
    d.error = (err.status === 409 ? 'Let! ' : '') + err.message;
    renderSheet();
    if (err.status === 409) refresh({ quiet: true });
  }
}

// ----- Folha de detalhes -----

function openDetails(id) {
  const b = state.bookings.find((x) => x.id === id);
  if (!b) return;
  state.draft = null;
  const box = sheet.querySelector('.sheet');
  const mine = isMine(b);
  const manage = canManage(b) && !isOver(b);
  const over = isOver(b);
  const block = b.kind === 'block';
  const watching = state.watched?.has(b.id);
  box.innerHTML = `
    <div class="grab"></div>
    <h2>${block ? 'Horário bloqueado' : mine ? 'Sua reserva' : 'Quadra reservada'}</h2>
    <div class="sub">${esc(dayLabel(b.day))}</div>
    <div class="summary">
      <div class="avatar">${block ? '⛔' : esc(initials(b.name))}</div>
      <div>
        <div class="big">${fmtTime(b.start)} – ${fmtTime(b.end)}</div>
        <div>${esc(b.name)} · ${esc(fmtFloor(b.floor))}</div>
        <div class="muted small">${block ? 'Bloqueio da administração' : `${fmtDuration(b.end - b.start)} de jogo`}</div>
      </div>
    </div>
    <div class="stack">
      ${b.series_id ? `<p class="muted small" style="text-align:center;margin:0">↻ ${block ? 'Bloqueio fixo' : 'Reserva fixa'}: ${everyWeekday(b.day)}, ${fmtTime(b.start)} – ${fmtTime(b.end)}</p>` : ''}
      ${manage && !mine ? '<p class="muted small" style="text-align:center;margin:0">Você pode mexer aqui porque é da administração.</p>' : ''}
      ${manage ? `<button class="btn block" type="button" data-edit="${b.id}">Alterar horário${b.series_id ? ' deste dia' : ''}</button>
        <button class="btn danger block" type="button" data-cancel="${b.id}">${b.series_id ? 'Cancelar só este dia' : (block ? 'Desbloquear' : 'Cancelar reserva')}</button>
        ${b.series_id ? `<button class="btn danger block" type="button" data-cancel="${b.id}" data-serie="1">Cancelar este e os próximos</button>` : ''}` : ''}
      ${!manage && !over ? `
        ${state.me
          ? `<button class="btn ${watching ? 'ghost' : ''} block" type="button" data-watch="${b.id}">${watching ? '🔔 Vou te avisar se liberar (toque para parar)' : '🔔 Me avise se esse horário liberar'}</button>`
          : ''}
        <p class="muted small" style="text-align:center">Só quem fez a reserva pode alterar ou cancelar.${state.me ? '' : ' Se a reserva é sua, ou se quer ser avisado quando liberar, entre no app.'}</p>
        ${state.me ? '' : '<button class="btn block" type="button" data-go-login>Entrar</button>'}` : ''}
      <button class="btn ghost block" type="button" data-close>Fechar</button>
    </div>`;
  showSheet();
}

async function toggleWatch(id, button) {
  const on = !state.watched?.has(id);
  button.disabled = true;
  try {
    if (on && !(await ensurePush())) {
      button.disabled = false;
      return;
    }
    await api(`/api/bookings/${id}/watch`, { method: on ? 'POST' : 'DELETE' });
    if (on) state.watched.add(id); else state.watched.delete(id);
    toast(on ? '🔔 Combinado! Se esse horário liberar, você recebe um aviso no celular.' : 'Tudo bem, não vou mais avisar sobre esse horário.');
    openDetails(id);
  } catch (err) {
    button.disabled = false;
    toast(esc(err.message), { bad: true });
  }
}

async function cancelBooking(id, button) {
  const serie = button.dataset.serie === '1';
  const label = button.textContent;
  if (button.dataset.confirm !== '1') {
    button.dataset.confirm = '1';
    button.textContent = 'Toque de novo para confirmar';
    return;
  }
  button.disabled = true;
  button.textContent = 'Cancelando…';
  try {
    const res = await api(`/api/bookings/${id}${serie ? '?serie=1' : ''}`, { method: 'DELETE' });
    closeSheet();
    toast(res.removed > 1
      ? `${res.removed} reservas canceladas. Os horários ficaram livres para os vizinhos.`
      : 'Reserva cancelada. O horário ficou livre para os vizinhos.');
    await refresh({ quiet: true });
  } catch (err) {
    button.disabled = false;
    button.dataset.confirm = '';
    button.textContent = label;
    toast(esc(err.message), { bad: true });
  }
}

function showSheet() { sheet.hidden = false; document.body.style.overflow = 'hidden'; }
function closeSheet() { sheet.hidden = true; state.draft = null; document.body.style.overflow = ''; }

// ----- Meus jogos -----

function gameItem(b, { cancel = true } = {}) {
  const [, , dd] = b.day.split('-');
  return `<li class="card game">
    <div class="date-box ${isWeekend(b.day) ? 'weekend' : ''}"><div class="wd">${WEEKDAYS_SHORT[weekdayOf(b.day)]}</div><div class="num">${Number(dd)}</div></div>
    <div class="info">
      <div class="t">${fmtTime(b.start)} – ${fmtTime(b.end)}</div>
      <div class="muted small">${esc(relativeDay(b.day))} · ${fmtDuration(b.end - b.start)}${b.series_id ? ' · ↻ toda semana' : ''}</div>
    </div>
    ${cancel && !isOver(b) ? `<button class="btn ghost small" type="button" data-id="${b.id}">Gerenciar</button>` : ''}
  </li>`;
}

function renderAdmin() {
  app.innerHTML = `
    ${hero('Administração')}
    <div class="card" style="margin-top:16px">
      <p class="small"><b>Bloquear um horário:</b> na agenda, toque num horário livre (ou arraste para escolher a duração) e escreva o motivo.</p>
      <p class="small"><b>Cancelar ou mudar uma reserva:</b> toque nela na agenda. O morador recebe um aviso no celular se cancelar.</p>
      <p class="small" style="margin:0"><b>Morador esqueceu a senha?</b> Apague a senha dele aqui. Ele faz o "Primeiro acesso" de novo com o mesmo nome e andar, e as reservas continuam dele.</p>
    </div>
    <h2 class="section">Moradores cadastrados</h2>
    <div id="admin-users" class="stack"><div class="muted small">Carregando moradores…</div></div>
    <h2 class="section">Sair do modo administrador</h2>
    <div class="card profile">
      <div class="avatar">🛠️</div>
      <div style="flex:1;min-width:0"><b>${esc(state.me.name)}</b><div class="muted small">Administração</div></div>
      <button class="btn ghost small" type="button" data-logout>Sair</button>
    </div>`;
  loadAdminUsers();
}

function renderMine() {
  if (isAdmin()) return renderAdmin();
  if (!state.me) {
    app.innerHTML = `
      ${hero('Meus jogos')}
      <div class="card empty" style="margin-top:20px"><span class="ball bounce"></span>
        <p><b>Entre para ver suas reservas.</b></p>
        <p class="muted">Com seu nome, andar e senha você reserva, altera e cancela os seus horários.</p>
        <button class="btn" type="button" data-go-login>Entrar</button></div>`;
    return;
  }
  const mine = state.bookings.filter((b) => isMine(b) && !isOver(b));
  const list = state.loading
    ? '<div class="loading" style="min-height:30vh"><span class="ball bounce"></span></div>'
    : mine.length
      ? `<ul class="stack" style="list-style:none;padding:0;margin:0">${mine.map((b) => gameItem(b)).join('')}</ul>`
      : `<div class="card empty"><span class="ball bounce"></span><p><b>Nenhum jogo marcado.</b></p>
           <p class="muted">Que tal reservar a quadra? A raquete está esperando.</p>
           <button class="btn" type="button" data-book-today>Reservar um horário</button></div>`;

  app.innerHTML = `
    ${hero('Meus jogos')}
    <div id="push-card" style="margin-top:16px"></div>
    <h2 class="section">Próximas reservas</h2>
    ${list}
    <h2 class="section">Quem está jogando</h2>
    <div class="card profile">
      <div class="avatar">${esc(initials(state.me.name))}</div>
      <div style="flex:1;min-width:0"><b>${esc(state.me.name)}</b><div class="muted small">${esc(fmtFloor(state.me.floor))}</div></div>
      <button class="btn ghost small" type="button" data-logout>Sair</button>
    </div>
    <p class="muted small" style="margin-top:10px">Se outra pessoa da casa for usar este celular, toque em Sair e ela entra com o nome e a senha dela.</p>
`;

  pushCard().then((html) => { const box = document.getElementById('push-card'); if (box) box.innerHTML = html; });
}

async function loadAdminUsers() {
  const box = document.getElementById('admin-users');
  try {
    const users = await api('/api/admin/users');
    if (!box.isConnected) return;
    box.innerHTML = users.map((u) => `<div class="card profile small-card">
      <div class="avatar small">${esc(initials(u.name))}</div>
      <div style="flex:1;min-width:0"><b>${esc(u.name)}</b><div class="muted small">${esc(fmtFloor(u.floor))}</div></div>
      ${`<button class="btn danger small" type="button" data-reset-user="${u.id}" data-name="${esc(u.name)}">Apagar senha</button>`}
    </div>`).join('') || '<div class="muted small">Ninguém cadastrado ainda.</div>';
  } catch (err) {
    box.innerHTML = `<div class="muted small">${esc(err.message)}</div>`;
  }
}

async function resetUser(button) {
  if (button.dataset.confirm !== '1') {
    button.dataset.confirm = '1';
    button.textContent = 'Toque de novo';
    return;
  }
  button.disabled = true;
  try {
    await api(`/api/admin/users/${button.dataset.resetUser}`, { method: 'DELETE' });
    toast(`Senha de ${esc(button.dataset.name)} apagada. Ela já pode fazer o primeiro acesso de novo.`);
    loadAdminUsers();
  } catch (err) {
    button.disabled = false;
    toast(esc(err.message), { bad: true });
  }
}

// ----- Regulamento -----

function renderRules() {
  app.innerHTML = `
    ${hero('Regulamento')}
    <h2 class="section">Regulamento da quadra</h2>
    <div class="card">
      <ul class="rules">
        <li>A quadra funciona das <b>${fmtTime(RULES.openMin)} às ${fmtTime(RULES.closeMin)}</b>, em blocos de ${RULES.slotMin} minutos.</li>
        <li><b>Sábado e domingo:</b> no máximo <b>${fmtDuration(RULES.weekendMaxMin)}</b> por pessoa no dia.</li>
        <li><b>Segunda a sexta:</b> até <b>${fmtDuration(RULES.weekdayMaxMin)}</b> por pessoa no dia.</li>
        <li>Reserva fixa (toda semana no mesmo horário) vale até <b>31 de dezembro</b>. Todo <b>1º de janeiro</b> as reservas fixas recomeçam do zero e cada pessoa marca de novo.</li>
        <li><b>Tolerância de 10 minutos:</b> se quem reservou não chegar até 10 minutos depois do início, o horário fica livre para outro morador usar.</li>
        <li>Só quem fez a reserva pode alterar ou cancelar.</li>
        <li>Não vai jogar? Cancele pelo app para liberar o horário aos vizinhos.</li>
      </ul>
    </div>

    <h2 class="section">Chame os vizinhos</h2>
    <div class="card">
      <p>Mande o link do app no grupo do condomínio. Todo mundo vê a mesma agenda, na hora.</p>
      <button class="btn block" type="button" data-share>Compartilhar o link</button>
      <p class="muted small" style="margin:14px 0 0">No iPhone, abra no Safari e toque em Compartilhar → <b>Adicionar à Tela de Início</b> para ter o ícone da bolinha. No Android, use o menu do Chrome → <b>Adicionar à tela inicial</b>.</p>
    </div>`;
}

async function share() {
  const url = location.origin;
  const text = 'Reserve a quadra de tênis do La Rochelle por aqui:';
  if (navigator.share) {
    try { await navigator.share({ title: 'Quadra La Rochelle', text, url }); } catch { /* cancelou */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(`${text} ${url}`);
    toast('Link copiado! Cole no grupo do condomínio.');
  } catch {
    toast(esc(url));
  }
}

// ---------- eventos ----------

app.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (state.skipClick && !t.classList.contains('slot')) state.skipClick = false;
  if (t.dataset.day && t.classList.contains('day-chip')) { state.sel = null; state.day = t.dataset.day; refresh({ quiet: true }); render(); return; }
  if (t.dataset.week) {
    state.sel = null;
    // Ao trocar de semana, abre sempre na segunda-feira (ou em hoje, se for a semana atual).
    const monday = addDays(mondayOf(state.day), Number(t.dataset.week) * 7);
    state.day = monday === mondayOf(state.now.day) ? state.now.day : monday;
    refresh();
    return;
  }
  if ('today' in t.dataset) { state.day = state.now.day; state.scrolled = false; refresh(); return; }
  if (t.classList.contains('slot')) {
    if (state.skipClick) { state.skipClick = false; return; }
    const day = t.dataset.day;
    const start = Number(t.dataset.start);
    if (!state.me) { needLogin({ day, start }); return; }
    if (lastPointer === 'mouse') { openNew(day, start); return; } // teclado
    // Celular: mostra a seleção com a alça para arrastar (começa com 1h ou o que couber).
    startSelection(day, start, start + 60);
    return;
  }
  if ('selOpen' in t.dataset && state.sel) { const { day, start, end } = state.sel; openNew(day, start, end); return; }
  if (t.dataset.id) { openDetails(Number(t.dataset.id)); return; }
  if (t.dataset.cancel) { cancelBooking(Number(t.dataset.cancel), t); return; }
  if (t.dataset.edit) { openEdit(Number(t.dataset.edit)); return; }
  if ('bookToday' in t.dataset) { state.tab = 'agenda'; state.day = state.now.day; refresh(); return; }
  if ('goLogin' in t.dataset) { needLogin(); return; }
  if ('enablePush' in t.dataset) {
    t.disabled = true;
    ensurePush({ test: true }).then((ok) => { if (ok) toast('🔔 Lembretes ativados!'); render(); });
    return;
  }
  if (t.dataset.resetUser) { resetUser(t); return; }
  if ('back' in t.dataset) {
    state.showLogin = false; state.pending = null;
    if (state.loginMode === 'admin') { state.loginMode = 'login'; history.replaceState(null, '', location.pathname); }
    render();
    return;
  }
  if ('logout' in t.dataset) {
    api('/api/logout', { method: 'POST', public: true }).catch(() => {});
    forgetMe();
    state.loginMode = 'login';
    toast('Você saiu. A agenda continua aberta para ver.');
    render();
    return;
  }
  if ('share' in t.dataset) share();
});

sheet.addEventListener('click', (e) => {
  if (e.target === sheet) { closeSheet(); return; }
  const t = e.target.closest('button');
  if (!t) return;
  if ('close' in t.dataset) closeSheet();
  else if ('save' in t.dataset) saveDraft();
  else if (t.dataset.min && state.draft) { state.draft.end = state.draft.start + Number(t.dataset.min); state.draft.error = null; renderSheet(); }
  else if (t.dataset.cancel) cancelBooking(Number(t.dataset.cancel), t);
  else if (t.dataset.edit) openEdit(Number(t.dataset.edit));
  else if (t.dataset.watch) toggleWatch(Number(t.dataset.watch), t);
  else if ('goLogin' in t.dataset) { closeSheet(); needLogin(); }
});

document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });

tabs.addEventListener('click', (e) => {
  const t = e.target.closest('button[data-tab]');
  if (!t || t.dataset.tab === state.tab) return;
  state.tab = t.dataset.tab;
  window.scrollTo({ top: 0 });
  refresh();
});

wide.addEventListener('change', () => render());

// Atualiza sozinho: todo mundo vê as reservas novas sem precisar recarregar.
setInterval(() => {
  if (document.visibilityState === 'visible' && !state.showLogin && sheet.hidden && !state.drag) refresh({ quiet: true });
}, REFRESH_MS);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !state.showLogin) refresh({ quiet: true });
});

// ---------- início ----------

state.day = state.now.day;
refresh();
// Entrada escondida da administração: ...workers.dev/#admin
function checkAdminLink() {
  if (location.hash === '#admin' && !isAdmin()) {
    state.loginMode = 'admin';
    state.showLogin = true;
    render();
  }
}
window.addEventListener('hashchange', checkAdminLink);
checkAdminLink();
