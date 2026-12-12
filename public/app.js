// Telas do app de reserva da quadra.

import {
  RULES, MONTHS, WEEKDAYS, WEEKDAYS_SHORT, addDays, checkBooking, fmtDuration, fmtFloor, fmtTime,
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
    return me && me.name && me.floor ? me : null;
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

function initials(name) {
  return name.split(' ').filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
}

function isMine(b) { return state.me && samePerson(b, state.me); }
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
  if (state.me) {
    headers['X-Nome'] = encodeURIComponent(state.me.name);
    headers['X-Andar'] = encodeURIComponent(state.me.floor);
  }
  let res;
  try {
    res = await fetch(path, { ...options, headers });
  } catch {
    throw Object.assign(new Error('Sem conexão. Confira a internet e tente de novo.'), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Algo deu errado.'), { status: res.status });
  return data;
}

function neededRange() {
  if (state.tab === 'agenda') {
    const mon = mondayOf(state.day);
    return [mon, addDays(mon, 6)];
  }
  if (state.tab === 'minhas') return [state.now.day, addDays(state.now.day, RULES.daysAhead)];
  const first = `${state.now.day.slice(0, 7)}-01`;
  return [first, addDays(first, 30)];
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
    state.range = key;
    state.loading = false;
    if (!sheet.hidden && state.draft) renderSheet();
    render();
  } catch (err) {
    state.loading = false;
    if (!quiet) { render(); toast(esc(err.message), { bad: true }); }
  }
}

// ---------- telas ----------

function render() {
  if (!state.me) { tabs.hidden = true; return renderLogin(); }
  tabs.hidden = false;
  for (const b of tabs.querySelectorAll('button')) {
    if (b.dataset.tab === state.tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  if (state.tab === 'agenda') renderAgenda();
  else if (state.tab === 'minhas') renderMine();
  else renderClub();
}

function hero(title) {
  return `
    <header class="hero">
      <div class="net"></div>
      <div class="hero-row">
        <span class="ball logo"></span>
        <div>
          <h1>${title}</h1>
          <div class="hello">Olá, ${esc(state.me.name.split(' ')[0])} · ${esc(fmtFloor(state.me.floor))}</div>
        </div>
      </div>
    </header>`;
}

function renderLogin() {
  const last = loadLastTyped();
  app.innerHTML = `
    <section class="login">
      <div class="court-art"><div class="lines"></div><div class="net-line"></div><span class="ball"></span></div>
      <h1>Reserva da Quadra de Tênis</h1>
      <p class="lead">A agenda da quadra, igual para todos os apartamentos. Quem reserva aqui aparece na hora para todo mundo.</p>
      <form id="login-form" autocomplete="on">
        <div class="row2">
          <div class="field">
            <label for="name">Seu nome</label>
            <input id="name" name="name" required maxlength="40" autocomplete="name" placeholder="Ex.: Ana Souza" value="${esc(last.name)}">
          </div>
          <div class="field">
            <label for="floor">Andar</label>
            <input id="floor" name="floor" required maxlength="20" inputmode="text" placeholder="Ex.: 7" value="${esc(last.floor)}">
          </div>
        </div>
        <button class="btn ball-btn block" type="submit">Entrar em quadra</button>
        <p class="muted small" style="margin-top:14px;text-align:center">Use sempre o mesmo nome e andar: é assim que o app sabe quais reservas são suas.</p>
      </form>
    </section>`;
  document.getElementById('login-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = normalizeName(e.target.name.value);
    const floor = normalizeFloor(e.target.floor.value);
    if (!name || !floor) return toast('Preencha seu nome e o andar.', { bad: true });
    state.me = { name, floor };
    localStorage.setItem(STORE_KEY, JSON.stringify(state.me));
    toast(`<span class="ball"></span>Boas-vindas à quadra, <b>${esc(name.split(' ')[0])}</b>!`);
    refresh();
  });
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
      const tooFar = d > addDays(state.now.day, RULES.daysAhead);
      const cls = start % 60 === 0 ? 'slot hour' : 'slot';
      return `<button type="button" class="${cls}" style="top:calc(var(--row) * ${i})" data-day="${d}" data-start="${start}"
        ${past || tooFar ? 'disabled' : ''} aria-label="Reservar ${fmtTime(start)}"></button>`;
    }).join('');
    const blocks = byDay(d).map((b) => {
      const top = (b.start - RULES.openMin) / RULES.slotMin;
      const h = (b.end - b.start) / RULES.slotMin;
      const cls = ['booking'];
      if (isMine(b)) cls.push('mine');
      if (isOver(b)) cls.push('past');
      if (h < 2) cls.push('short');
      return `<button type="button" class="${cls.join(' ')}" data-id="${b.id}"
        style="top:calc(var(--row) * ${top} + 2px);height:calc(var(--row) * ${h} - 4px)">
        <span class="who">${esc(b.name.split(' ')[0])} <small>· ${esc(fmtFloor(b.floor))}</small></span>
        <span class="when">${fmtTime(b.start)}–${fmtTime(b.end)}</span>
      </button>`;
    }).join('');
    let nowLine = '';
    if (d === state.now.day && state.now.min > RULES.openMin && state.now.min < RULES.closeMin) {
      nowLine = `<div class="now-line" style="top:calc(var(--row) * ${(state.now.min - RULES.openMin) / RULES.slotMin})"></div>`;
    }
    const head = wide.matches
      ? `<div class="col-head ${isWeekend(d) ? 'weekend' : ''} ${d === state.now.day ? 'today' : ''}">${WEEKDAYS_SHORT[weekdayOf(d)]} ${Number(d.slice(8))}</div>`
      : '';
    return `<div>${head}<div class="court ${isWeekend(d) ? 'weekend' : ''}" style="height:calc(var(--row) * ${rows})">${slots}${blocks}${nowLine}</div></div>`;
  }).join('');

  const updated = state.loading ? 'carregando…' : 'ao vivo';

  app.innerHTML = `
    ${hero('Quadra de Tênis')}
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

// ----- Folha de nova reserva -----

// Reservas que contam para a reserva sendo montada (numa alteração, a própria fica de fora).
function others() {
  const id = state.draft?.editId;
  return id ? state.bookings.filter((b) => b.id !== id) : state.bookings;
}

function openEdit(id) {
  const b = state.bookings.find((x) => x.id === id);
  if (!b) return;
  state.draft = { editId: id, day: b.day, start: b.start, end: b.end, error: null, saving: false };
  showSheet();
  renderSheet();
}

function openNew(day, start) {
  if (start != null) {
    const problem = checkBooking({ day, start, end: start + RULES.slotMin }, state.bookings, state.me, state.now);
    if (problem) { toast(`<b>Out!</b> ${esc(problem)}`, { bad: true }); return; }
  }
  const fixedStart = start ?? firstFreeStart(day);
  state.draft = { day, start: fixedStart, end: null, error: null, saving: false };
  const options = durationOptions(state.draft);
  state.draft.end = fixedStart + (options.find((o) => !o.disabled)?.min ?? RULES.slotMin);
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
  const max = maxMinutesFor(draft.day);
  const list = [];
  for (let min = RULES.slotMin; min <= Math.max(max, RULES.slotMin); min += RULES.slotMin) {
    const problem = checkBooking({ day: draft.day, start: draft.start, end: draft.start + min }, others(), state.me, state.now);
    list.push({ min, disabled: Boolean(problem), problem });
  }
  return list;
}

function startOptions(day) {
  const list = [];
  for (let m = RULES.openMin; m < RULES.closeMin; m += RULES.slotMin) {
    const free = !checkBooking({ day, start: m, end: m + RULES.slotMin }, others(), state.me, state.now);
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
    ? (checkBooking({ day: d.day, start: d.start, end: d.start + RULES.slotMin }, others(), state.me, state.now) || 'Não sobrou horário livre nesse dia.')
    : (!okOptions.length ? options[0]?.problem : null);

  box.innerHTML = `
    <div class="grab"></div>
    <h2>${d.editId ? 'Alterar reserva' : 'Nova reserva'}</h2>
    <div class="sub">${esc(dayLabel(d.day))}</div>
    ${d.error ? `<div class="error-box">${esc(d.error)}</div>` : ''}
    ${blocked ? `<div class="error-box">${esc(blocked)}</div>` : ''}
    <div class="field">
      <label for="start">Começa às</label>
      <select id="start" ${starts.length ? '' : 'disabled'}>
        ${starts.map((m) => `<option value="${m}" ${m === d.start ? 'selected' : ''}>${fmtTime(m)}</option>`).join('')}
      </select>
    </div>
    <div class="field"><label>Duração</label></div>
    <div class="choices">
      ${options.map((o) => `<button type="button" class="choice" data-min="${o.min}" aria-pressed="${d.end === d.start + o.min}" ${o.disabled ? 'disabled' : ''}>${fmtDuration(o.min)}</button>`).join('')}
    </div>
    <p class="hint">${isWeekend(d.day) ? 'Fim de semana' : 'De segunda a sexta'}: até ${fmtDuration(max)} por pessoa no dia.</p>
    ${d.end ? `<div class="summary"><span class="ball" style="font-size:32px"></span><div>
      <div class="big">${fmtTime(d.start)} – ${fmtTime(d.end)}</div>
      <div class="muted small">${esc(state.me.name)} · ${esc(fmtFloor(state.me.floor))}</div></div></div>` : ''}
    <div class="stack">
      <button class="btn ball-btn block" type="button" data-save ${d.end && !d.saving ? '' : 'disabled'}>${d.saving ? 'Salvando…' : (d.editId ? 'Salvar novo horário' : 'Reservar a quadra')}</button>
      <button class="btn ghost block" type="button" data-close>Cancelar</button>
    </div>`;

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
    const body = JSON.stringify({ day: d.day, start: d.start, end: d.end });
    if (d.editId) await api(`/api/bookings/${d.editId}`, { method: 'PUT', body });
    else await api('/api/bookings', { method: 'POST', body });
    closeSheet();
    celebrate();
    const what = d.editId ? 'Horário alterado' : 'Quadra reservada';
    toast(`<span class="ball"></span><span><b>Ace!</b> ${what}: ${esc(relativeDay(d.day))}, das ${fmtTime(d.start)} às ${fmtTime(d.end)}.</span>`);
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
  const over = isOver(b);
  box.innerHTML = `
    <div class="grab"></div>
    <h2>${mine ? 'Sua reserva' : 'Quadra reservada'}</h2>
    <div class="sub">${esc(dayLabel(b.day))}</div>
    <div class="summary">
      <div class="avatar">${esc(initials(b.name))}</div>
      <div>
        <div class="big">${fmtTime(b.start)} – ${fmtTime(b.end)}</div>
        <div>${esc(b.name)} · ${esc(fmtFloor(b.floor))}</div>
        <div class="muted small">${fmtDuration(b.end - b.start)} de jogo</div>
      </div>
    </div>
    <div class="stack">
      ${mine && !over ? `<button class="btn block" type="button" data-edit="${b.id}">Alterar horário</button>
        <button class="btn danger block" type="button" data-cancel="${b.id}">Cancelar reserva</button>` : ''}
      ${!mine && !over ? '<p class="muted small" style="text-align:center">Só quem fez a reserva pode alterar ou cancelar.</p>' : ''}
      <button class="btn ghost block" type="button" data-close>Fechar</button>
    </div>`;
  showSheet();
}

async function cancelBooking(id, button) {
  if (button.dataset.confirm !== '1') {
    button.dataset.confirm = '1';
    button.textContent = 'Toque de novo para confirmar';
    return;
  }
  button.disabled = true;
  button.textContent = 'Cancelando…';
  try {
    await api(`/api/bookings/${id}`, { method: 'DELETE' });
    closeSheet();
    toast('Reserva cancelada. O horário ficou livre para os vizinhos.');
    await refresh({ quiet: true });
  } catch (err) {
    button.disabled = false;
    button.dataset.confirm = '';
    button.textContent = 'Cancelar reserva';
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
      <div class="muted small">${esc(relativeDay(b.day))} · ${fmtDuration(b.end - b.start)}</div>
    </div>
    ${cancel && !isOver(b) ? `<div class="stack" style="gap:6px">
      <button class="btn ghost small" type="button" data-edit="${b.id}">Alterar</button>
      <button class="btn danger small" type="button" data-cancel="${b.id}">Cancelar</button></div>` : ''}
  </li>`;
}

function renderMine() {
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
    <h2 class="section">Próximas reservas</h2>
    ${list}
    <h2 class="section">Quem está jogando</h2>
    <div class="card profile">
      <div class="avatar">${esc(initials(state.me.name))}</div>
      <div style="flex:1;min-width:0"><b>${esc(state.me.name)}</b><div class="muted small">${esc(fmtFloor(state.me.floor))}</div></div>
      <button class="btn ghost small" type="button" data-logout>Trocar</button>
    </div>
    <p class="muted small" style="margin-top:10px">Se outra pessoa da casa for usar este celular, toque em Trocar e entre com o nome dela.</p>`;
}

// ----- Clube: placar e regulamento -----

function renderClub() {
  const month = state.now.day.slice(0, 7);
  const played = state.bookings.filter((b) => b.day.startsWith(month));
  const totals = new Map();
  for (const b of played) {
    const key = `${b.name.toLowerCase()}|${b.floor.toLowerCase()}`;
    const t = totals.get(key) || { name: b.name, floor: b.floor, min: 0, games: 0 };
    t.min += b.end - b.start;
    t.games += 1;
    totals.set(key, t);
  }
  const ranking = [...totals.values()].sort((a, b) => b.min - a.min || b.games - a.games).slice(0, 10);
  const medal = ['🥇', '🥈', '🥉'];
  const board = ranking.length
    ? ranking.map((t, i) => `<div class="score-row ${samePerson(t, state.me) ? 'me' : ''}">
        <span class="pos">${medal[i] || i + 1}</span>
        <span class="nm">${esc(t.name)} <small>· ${esc(fmtFloor(t.floor))}</small></span>
        <span class="hrs">${fmtDuration(t.min)}</span>
      </div>`).join('')
    : '<div class="score-row"><span class="nm">Ninguém jogou ainda este mês. O primeiro saque é seu!</span></div>';

  const monthName = MONTHS[Number(month.slice(5)) - 1];
  app.innerHTML = `
    ${hero('Clube da quadra')}
    <h2 class="section">Placar de ${monthName}</h2>
    <div class="scoreboard">
      <div class="head"><span>Jogador</span><span>Tempo de quadra</span></div>
      ${state.loading ? '<div class="score-row"><span class="nm">Carregando…</span></div>' : board}
    </div>

    <h2 class="section">Regulamento</h2>
    <div class="card">
      <ul class="rules">
        <li>A quadra funciona das <b>${fmtTime(RULES.openMin)} às ${fmtTime(RULES.closeMin)}</b>, em blocos de ${RULES.slotMin} minutos.</li>
        <li><b>Sábado e domingo:</b> no máximo <b>${fmtDuration(RULES.weekendMaxMin)}</b> por pessoa no dia.</li>
        <li><b>Segunda a sexta:</b> até <b>${fmtDuration(RULES.weekdayMaxMin)}</b> por pessoa no dia.</li>
        <li>Dá para reservar com até <b>${RULES.daysAhead} dias</b> de antecedência.</li>
        <li>Um horário só pode ter uma reserva. Se alguém reservar primeiro, o app avisa.</li>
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
  const text = 'Reserve a quadra de tênis do condomínio por aqui:';
  if (navigator.share) {
    try { await navigator.share({ title: 'Quadra de Tênis', text, url }); } catch { /* cancelou */ }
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
  if (t.dataset.day && t.classList.contains('day-chip')) { state.day = t.dataset.day; refresh({ quiet: true }); render(); return; }
  if (t.dataset.week) {
    state.day = addDays(state.day, Number(t.dataset.week) * 7);
    refresh();
    return;
  }
  if ('today' in t.dataset) { state.day = state.now.day; state.scrolled = false; refresh(); return; }
  if (t.classList.contains('slot')) { openNew(t.dataset.day, Number(t.dataset.start)); return; }
  if (t.dataset.id) { openDetails(Number(t.dataset.id)); return; }
  if (t.dataset.cancel) { cancelBooking(Number(t.dataset.cancel), t); return; }
  if (t.dataset.edit) { openEdit(Number(t.dataset.edit)); return; }
  if ('bookToday' in t.dataset) { state.tab = 'agenda'; state.day = state.now.day; refresh(); return; }
  if ('logout' in t.dataset) {
    localStorage.setItem(`${STORE_KEY}.ultima`, JSON.stringify(state.me));
    localStorage.removeItem(STORE_KEY);
    state.me = null;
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
  if (document.visibilityState === 'visible' && state.me && sheet.hidden) refresh({ quiet: true });
}, REFRESH_MS);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.me) refresh({ quiet: true });
});

// ---------- início ----------

state.day = state.now.day;
if (state.me) refresh(); else render();
