// Regulamento da quadra. Usado pelo app (para mostrar e avisar) e pelo servidor (para garantir).
// Para mudar uma regra, mude o número aqui.

export const RULES = {
  timezone: 'America/Sao_Paulo',
  openMin: 7 * 60, // a quadra abre às 07:00
  closeMin: 22 * 60, // e fecha às 22:00
  slotMin: 30, // reservas em blocos de 30 minutos
  weekdayMaxMin: 120, // segunda a sexta: até 2 horas por pessoa por dia
  weekendMaxMin: 60, // sábado e domingo: até 1 hora por pessoa por dia
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
export const WEEKDAYS_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
export const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

export function isDate(day) {
  if (!DATE_RE.test(day || '')) return false;
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

export function weekdayOf(day) {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

export function isWeekend(day) {
  const w = weekdayOf(day);
  return w === 0 || w === 6;
}

export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  return Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
}

// Segunda-feira da semana do dia informado.
export function mondayOf(day) {
  const w = weekdayOf(day);
  return addDays(day, w === 0 ? -6 : 1 - w);
}

// Reserva fixa: toda semana no mesmo dia, até 31 de dezembro do ano da primeira data.
// Todo 1º de janeiro as reservas fixas recomeçam do zero.
export function seriesDays(day) {
  const last = `${day.slice(0, 4)}-12-31`;
  const days = [];
  for (let d = day; d <= last; d = addDays(d, 7)) days.push(d);
  return days;
}

export function maxMinutesFor(day) {
  return isWeekend(day) ? RULES.weekendMaxMin : RULES.weekdayMaxMin;
}

// Data e minuto de agora no fuso do condomínio.
export function nowIn(timezone = RULES.timezone, date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, min: Number(parts.hour) * 60 + Number(parts.minute) };
}

export function fmtTime(min) {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

export function parseTime(text) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function fmtDuration(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m} min`;
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
}

export function fmtFloor(floor) {
  return /^\d+$/.test(floor) ? `${floor}º andar` : floor;
}

export function normalizeName(text) {
  return String(text || '').trim().replace(/\s+/g, ' ').slice(0, 40);
}

export function normalizeFloor(text) {
  const f = String(text || '').trim().replace(/\s+/g, ' ').replace(/º|°|ª/g, '').replace(/\s*andar$/i, '').slice(0, 20);
  return /^0+\d/.test(f) ? String(Number(f)) : f;
}

// O administrador do app (zelador). Entra pelo login normal com a senha de administrador.
export const ADMIN_NAME = 'Damião';
export function isAdminName(name) {
  return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase() === 'damiao';
}

export function samePerson(a, b) {
  return a.name.toLowerCase() === b.name.toLowerCase() && a.floor.toLowerCase() === b.floor.toLowerCase();
}

export function overlaps(a, b) {
  return a.day === b.day && a.start < b.end && b.start < a.end;
}

// Confere uma reserva nova contra o regulamento e as reservas que já existem.
// Devolve null se estiver tudo certo, ou a mensagem explicando o problema.
// admin: true (bloqueio feito pela administração) não tem limite de horas por dia.
export function checkBooking(booking, existing, person, now, { admin = false } = {}) {
  const { day, start, end } = booking;
  if (!isDate(day)) return 'Data inválida.';
  if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) return 'Horário inválido.';
  if (start % RULES.slotMin || end % RULES.slotMin) return `As reservas são em blocos de ${RULES.slotMin} minutos.`;
  if (start < RULES.openMin || end > RULES.closeMin) {
    return `A quadra funciona das ${fmtTime(RULES.openMin)} às ${fmtTime(RULES.closeMin)}.`;
  }
  if (day < now.day || (day === now.day && start < now.min)) return 'Esse horário já passou.';

  const clash = existing.find((b) => overlaps(b, booking));
  if (clash) {
    return `Esse horário já é de ${clash.name} (${fmtFloor(clash.floor)}), das ${fmtTime(clash.start)} às ${fmtTime(clash.end)}.`;
  }
  if (admin) return null;

  const max = maxMinutesFor(day);
  const label = isWeekend(day) ? 'No fim de semana' : 'De segunda a sexta';
  if (end - start > max) return `${label}, cada pessoa pode reservar no máximo ${fmtDuration(max)} por dia.`;

  const used = existing
    .filter((b) => b.day === day && samePerson(b, person))
    .reduce((sum, b) => sum + (b.end - b.start), 0);
  if (used + (end - start) > max) {
    const left = max - used;
    return `${label}, cada pessoa pode reservar no máximo ${fmtDuration(max)} por dia. `
      + (left > 0 ? `Você ainda pode reservar ${fmtDuration(left)} nesse dia.` : 'Você já usou esse tempo nesse dia.');
  }
  return null;
}
