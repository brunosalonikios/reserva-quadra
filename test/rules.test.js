import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBooking, isWeekend, mondayOf, nowIn, normalizeFloor, fmtDuration } from '../public/rules.js';

const ana = { name: 'Ana', floor: '7' };
const now = { day: '2026-12-14', min: 8 * 60 }; // segunda, 08:00
const h = (x) => x * 60;

test('fim de semana', () => {
  assert.equal(isWeekend('2026-12-19'), true); // sábado
  assert.equal(isWeekend('2026-12-20'), true); // domingo
  assert.equal(isWeekend('2026-12-21'), false);
  assert.equal(mondayOf('2026-12-20'), '2026-12-14');
  assert.equal(mondayOf('2026-12-14'), '2026-12-14');
});

test('reserva normal passa', () => {
  assert.equal(checkBooking({ day: '2026-12-15', start: h(9), end: h(11) }, [], ana, now), null);
});

test('no fim de semana, no máximo 1 hora', () => {
  assert.equal(checkBooking({ day: '2026-12-19', start: h(9), end: h(10) }, [], ana, now), null);
  assert.match(checkBooking({ day: '2026-12-19', start: h(9), end: h(10.5) }, [], ana, now), /fim de semana.*1h/);
});

test('no fim de semana, não dá para emendar duas reservas de 1 hora', () => {
  const existing = [{ day: '2026-12-19', start: h(9), end: h(10), name: 'ana', floor: '7' }];
  assert.match(checkBooking({ day: '2026-12-19', start: h(15), end: h(15.5) }, existing, ana, now), /já usou/);
  // outra pessoa pode
  assert.equal(checkBooking({ day: '2026-12-19', start: h(10), end: h(11) }, existing, { name: 'Bia', floor: '7' }, now), null);
});

test('não deixa horários sobrepostos', () => {
  const existing = [{ day: '2026-12-15', start: h(9), end: h(10), name: 'Bia', floor: '3' }];
  assert.match(checkBooking({ day: '2026-12-15', start: h(9.5), end: h(10.5) }, existing, ana, now), /Bia/);
  assert.match(checkBooking({ day: '2026-12-15', start: h(8.5), end: h(9.5) }, existing, ana, now), /Bia/);
  assert.equal(checkBooking({ day: '2026-12-15', start: h(10), end: h(11) }, existing, ana, now), null);
  assert.equal(checkBooking({ day: '2026-12-15', start: h(8), end: h(9) }, existing, ana, now), null);
});

test('horário de funcionamento, passado e antecedência', () => {
  assert.match(checkBooking({ day: '2026-12-15', start: h(6), end: h(7) }, [], ana, now), /funciona/);
  assert.match(checkBooking({ day: '2026-12-15', start: h(21.5), end: h(22.5) }, [], ana, now), /funciona/);
  assert.match(checkBooking({ day: '2026-12-14', start: h(7.5), end: h(8.5) }, [], ana, now), /passou/);
  assert.match(checkBooking({ day: '2026-12-13', start: h(9), end: h(10) }, [], ana, now), /passou/);
  assert.match(checkBooking({ day: '2026-12-29', start: h(9), end: h(10) }, [], ana, now), /antecedência/);
  assert.match(checkBooking({ day: '2026-12-15', start: h(9) + 10, end: h(10) }, [], ana, now), /blocos/);
  assert.match(checkBooking({ day: '2026-02-30', start: h(9), end: h(10) }, [], ana, now), /Data/);
});

test('andar e duração escritos de jeitos diferentes', () => {
  assert.equal(normalizeFloor('7º andar'), '7');
  assert.equal(normalizeFloor(' 07 '), '7');
  assert.equal(normalizeFloor('Térreo'), 'Térreo');
  assert.equal(fmtDuration(90), '1h30');
  assert.equal(fmtDuration(30), '30 min');
});

test('hora no fuso de São Paulo', () => {
  assert.deepEqual(nowIn('America/Sao_Paulo', new Date('2026-12-14T02:30:00Z')), { day: '2026-12-13', min: 23 * 60 + 30 });
});

test('reserva fixa semanal pode passar da antecedência nas semanas seguintes', () => {
  const far = { day: '2027-01-11', start: h(19), end: h(20) };
  assert.match(checkBooking(far, [], ana, now), /antecedência/);
  assert.equal(checkBooking(far, [], ana, now, { repeated: true }), null);
  // mas as outras regras continuam valendo
  assert.match(checkBooking({ day: '2027-01-16', start: h(9), end: h(11) }, [], ana, now, { repeated: true }), /1h/);
});
