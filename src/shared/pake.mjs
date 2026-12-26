// SPDX-License-Identifier: LicenseRef-CLL-RCP-NET-A3C-1.0
// Copyright (c) 2026 Canyon Lake Labs.
// The connection code becomes a strong shared key without ever being sent.
// CPace (draft-irtf-cfrg-cpace-21), suite CPACE-RISTR255-SHA512, initiator/responder, with key confirmation.
// The server in the middle sees only random-looking points: it cannot test guesses of the code offline.
import { ristretto255, ristretto255_hasher } from '@noble/curves/ed25519.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { concatBytes, utf8ToBytes, bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

const P = ristretto255.Point, DSI = utf8ToBytes('CPaceRistretto255'), S_IN = 128;
export const utf8 = utf8ToBytes, hex = bytesToHex, unhex = hexToBytes, random = randomBytes;

export function prependLen(b) {
  const l = []; let n = b.length;
  do { let x = n & 127; n >>>= 7; if (n) x |= 128; l.push(x); } while (n);
  return concatBytes(Uint8Array.from(l), b);
}
export const lvCat = (...a) => concatBytes(...a.map(prependLen));
export function generator(prs, ci, sid) {
  const pad = Math.max(0, S_IN - prependLen(prs).length - prependLen(DSI).length - 1);
  return ristretto255_hasher.deriveToCurve(sha512(lvCat(DSI, prs, new Uint8Array(pad), ci, sid)));
}
const toScalar = b => { let n = 0n; for (let i = 31; i >= 0; i--) n = (n << 8n) | BigInt(b[i]); return n; };
export function scalarMult(yBytes, point) { return point.multiply(toScalar(yBytes)).toBytes(); }
export function scalarMultVfy(yBytes, pub) {          // throws on a bad or neutral point
  const X = P.fromBytes(pub); if (X.equals(P.ZERO)) throw new Error('bad point');
  const K = X.multiply(toScalar(yBytes)); if (K.equals(P.ZERO)) throw new Error('bad point');
  return K.toBytes();
}
export const isk = (sid, K, Ya, ADa, Yb, ADb) =>
  sha512(concatBytes(lvCat(concatBytes(DSI, utf8ToBytes('_ISK')), sid, K), lvCat(Ya, ADa), lvCat(Yb, ADb)));

function sampleScalar() {
  for (;;) { const b = randomBytes(32); b[31] &= 0x0f; if (b.some(x => x)) return b; }
}
export function equal(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }

// Codes: 31 signs without 0/O, 1/I/L. Eight of them are about 39.6 bits, tried online only, a handful of times.
const ABC = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export function newCode(n = 8) {
  let s = ''; while (s.length < n) for (const x of randomBytes(16)) if (x < 248 && s.length < n) s += ABC[x % 31];
  return s;
}
export const cleanCode = s => String(s).toUpperCase().replace(/[^0-9A-Z]/g, '');

// One side of a run. role 'a' starts (the helper), 'b' answers (the computer being helped).
export function start(role, code, hostId, sid, ad) {
  const g = generator(utf8ToBytes(cleanCode(code)), utf8ToBytes('towline-1|' + hostId), sid);
  const y = sampleScalar(), mine = scalarMult(y, g);
  return {
    pub: mine,
    finish(peerPub, peerAd) {
      const K = scalarMultVfy(y, peerPub); y.fill(0);
      const [Ya, A, Yb, B] = role === 'a' ? [mine, ad, peerPub, peerAd] : [peerPub, peerAd, mine, ad];
      const key = isk(sid, K, Ya, A, Yb, B);
      const mac = sha512(concatBytes(utf8ToBytes('CPaceMac'), sid, key));
      const tag = (Y, D) => hmac(sha512, mac, lvCat(Y, D));
      const k = l => hkdf(sha512, key, sid, utf8ToBytes('towline ' + l), 32);
      const a2b = k('a to b'), b2a = k('b to a');
      return {
        myTag: tag(mine, ad), check: t => equal(t, tag(peerPub, peerAd)),
        box: box(role === 'a' ? a2b : b2a, role === 'a' ? b2a : a2b),
      };
    },
  };
}
// Sealed messages for the set-up (this is what ties the video's own keys to the code). Order and replay are checked.
function box(out, inn) {
  let o = 0, i = 0; const n = c => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(c)); return b; };
  return {
    seal(obj) { const nonce = randomBytes(24); return hex(concatBytes(nonce, xchacha20poly1305(out, nonce, n(o++)).encrypt(utf8ToBytes(JSON.stringify(obj))))); },
    open(h) { const b = unhex(h); const p = xchacha20poly1305(inn, b.subarray(0, 24), n(i)).decrypt(b.subarray(24)); i++; return JSON.parse(new TextDecoder().decode(p)); },
  };
}
