import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, personKey } from '../src/auth.js';

test('senha vira hash com sal, e a mesma senha confere', async () => {
  const a = await hashPassword('raquete123');
  assert.notEqual(a.hash, 'raquete123');
  assert.equal((await hashPassword('raquete123', a.salt)).hash, a.hash);
  assert.notEqual((await hashPassword('raquete124', a.salt)).hash, a.hash);
  assert.notEqual((await hashPassword('raquete123')).hash, a.hash); // outro sal
});

test('nome e andar não diferenciam maiúsculas', () => {
  assert.equal(personKey('Ana Souza', '7'), personKey('ana souza', '7'));
});
