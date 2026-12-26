// SPDX-License-Identifier: LicenseRef-CLL-RCP-NET-A3C-1.0
// Copyright (c) 2026 Canyon Lake Labs.
import test from 'node:test'; import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs';
import * as p from '../../src/shared/pake.mjs';
const v = JSON.parse(readFileSync(new URL('./cpace-ristretto255.json', import.meta.url))); const h = x => p.unhex(x.toLowerCase());
const eq = (a, b) => assert.equal(p.hex(a), b.toLowerCase());
test('official CPace vectors (draft 21, B.3)', () => {
  const g = p.generator(h(v.PRS), h(v.CI), h(v.sid)); eq(g.toBytes(), v.g);
  eq(p.scalarMult(h(v.ya), g), v.Ya); eq(p.scalarMult(h(v.yb), g), v.Yb);
  const K = p.scalarMultVfy(h(v.ya), h(v.Yb)); eq(K, v.K); eq(p.scalarMultVfy(h(v.yb), h(v.Ya)), v.K);
  eq(p.isk(h(v.sid), K, h(v.Ya), h(v.ADa), h(v.Yb), h(v.ADb)), v.ISK_IR);
});
test('official valid and invalid points (B.3.10, B.3.11)', () => {
  const s = h('7cd0e075fa7955ba52c02759a6c90dbbfc10e6d40aea8d283e407d88cf538a05');
  eq(p.scalarMultVfy(s, h('2c3c6b8c4f3800e7aef6864025b4ed79bd599117e427c41bd47d93d654b4a51c')), '7c13645fe790a468f62c39beb7388e541d8405d1ade69d1778c5fe3e7f6b600e');
  assert.throws(() => p.scalarMultVfy(s, h('2b3c6b8c4f3800e7aef6864025b4ed79bd599117e427c41bd47d93d654b4a51c')));
  assert.throws(() => p.scalarMultVfy(s, new Uint8Array(32)));
});
const run = (ca, cb, ida = '123456789', idb = ida) => {
  const sid = p.random(16), ad = p.utf8('x'), a = p.start('a', ca, ida, sid, ad), b = p.start('b', cb, idb, sid, ad);
  return [a.finish(b.pub, ad), b.finish(a.pub, ad)];
};
test('same code: tags match, messages pass both ways', () => {
  const [a, b] = run('abcd-efgh', 'ABCDEFGH'); assert(a.check(b.myTag) && b.check(a.myTag)); assert(!a.check(a.myTag));
  assert.deepEqual(b.box.open(a.box.seal({ sdp: 'é' })), { sdp: 'é' }); assert.deepEqual(a.box.open(b.box.seal([1])), [1]);
});
test('wrong code or wrong computer: refused', () => {
  for (const r of [run('ABCDEFGH', 'ABCDEFGJ'), run('ABCDEFGH', 'ABCDEFGH', '1', '2')]) { assert(!r[0].check(r[1].myTag) && !r[1].check(r[0].myTag)); assert.throws(() => r[1].box.open(r[0].box.seal(1))); }
});
test('replayed, reordered, reflected and changed messages are refused', () => {
  const [a, b] = run('ABCDEFGH', 'ABCDEFGH'); const m1 = a.box.seal(1), m2 = a.box.seal(2);
  assert.throws(() => b.box.open(m2)); assert.equal(b.box.open(m1), 1); assert.throws(() => b.box.open(m1)); assert.throws(() => a.box.open(m2));
  assert.throws(() => b.box.open(m2.slice(0, -1) + (m2.at(-1) === '0' ? '1' : '0'))); assert.equal(b.box.open(m2), 2);
});
test('codes: right signs, even spread', () => {
  const c = {}; for (let i = 0; i < 4000; i++) for (const x of p.newCode()) c[x] = (c[x] || 0) + 1;
  assert.equal(Object.keys(c).length, 31); for (const n of Object.values(c)) assert(n > 850 && n < 1220, String(n));
});
