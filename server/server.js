// SPDX-License-Identifier: LicenseRef-CLL-PD0-A3C-1.0
// Copyright (c) 2026 Canyon Lake Labs.
// Towline's server: accounts, the meeting point, the relay's door, the website and the admin panel.
// It never sees a connection code, a screen, a key press, the clipboard or a file: those are encrypted between the two apps.
//   node server.js                     serve
//   node server.js invite [admin]      an invite code, shown once
'use strict';
const http = require('node:http'), net = require('node:net'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite'); const { WebSocketServer } = require('ws');
const E = process.env, PORT = +(E.TOWLINE_PORT || 10290), DIR = E.TOWLINE_DATA || path.join(__dirname, 'data');
const HOSTS = (E.TOWLINE_HOSTS || 'localhost,127.0.0.1').split(','), ADMIN = (E.TOWLINE_ADMIN_HOSTS || 'admin.localhost').split(','), HTTPS = E.TOWLINE_HTTPS === '1';
const TURN = E.TOWLINE_TURN || '', TURN_KEY = E.TOWLINE_TURN_KEY || '', REPO = 'Canyon-Lake-Labs/towline', DAY = 86400;
fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(path.join(DIR, 'towline.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, pw TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', checked INTEGER NOT NULL DEFAULT 0, banned INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', made INTEGER NOT NULL, last INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS tokens(id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, user INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, kind TEXT NOT NULL, label TEXT NOT NULL, made INTEGER NOT NULL, used INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY, hint TEXT NOT NULL, role TEXT NOT NULL, made INTEGER NOT NULL, by TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS calls(id INTEGER PRIMARY KEY, helper INTEGER REFERENCES users ON DELETE CASCADE, host INTEGER REFERENCES users ON DELETE CASCADE, made INTEGER NOT NULL, began INTEGER NOT NULL DEFAULT 0, ended INTEGER NOT NULL DEFAULT 0, why TEXT NOT NULL DEFAULT '', relayed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, made INTEGER NOT NULL, by TEXT NOT NULL, what TEXT NOT NULL, about TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
const Q = new Map(), q = s => { let x = Q.get(s); if (!x) Q.set(s, x = db.prepare(s)); return x; };
const get = (s, ...a) => q(s).get(...a), all = (s, ...a) => q(s).all(...a), run = (s, ...a) => q(s).run(...a), num = (s, ...a) => Object.values(get(s, ...a))[0];
const now = () => Math.floor(Date.now() / 1000), sha = s => crypto.createHash('sha256').update(s).digest('hex');
const DEFAULTS = { signup: 'invite', relay: '1', relays: '8', notice: '', minver: '0.1.0' };
const setting = k => get('SELECT v FROM settings WHERE k=?', k)?.v ?? DEFAULTS[k];
const setSetting = (k, v) => run('INSERT INTO settings VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(v));
if (!get("SELECT v FROM settings WHERE k='idkey'")) setSetting('idkey', crypto.randomBytes(32).toString('hex'));
run("UPDATE calls SET ended=?, why='The server restarted' WHERE ended=0", now());
class No extends Error { constructor(status, code, text) { super(text); this.status = status; this.code = code; } }
const log = (by, what, about = '') => run('INSERT INTO audit(made,by,what,about) VALUES(?,?,?,?)', now(), by, what, String(about).slice(0, 300));

// ---- small tools
const line = (s, n) => String(s ?? '').normalize('NFC').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, n);
const ABC = '23456789ABCDEFGHJKMNPQRSTUVWXYZ', clean = s => String(s ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
const newInvite = (role, by) => { const c = Array.from({ length: 12 }, () => ABC[crypto.randomInt(31)]).join(''); run('INSERT INTO invites VALUES(?,?,?,?,?)', sha(c), c.slice(0, 4), role, now(), by); return c.match(/.{4}/g).join('-'); };
const tries = new Map();
function limit(key, most, secs) {
  const t = Date.now(); if (tries.size > 20000) for (const [k, v] of tries) if (t - v.at(-1) > 3.6e6) tries.delete(k);
  const v = (tries.get(key) || []).filter(x => t - x < secs * 1000); if (v.length >= most) throw new No(429, 'slow', 'Too many tries. Please wait a few minutes.'); v.push(t); tries.set(key, v);
}
const SC = { N: 1 << 15, r: 8, p: 1, maxmem: 64 << 20 }; let hashing = 0;
async function scrypt(pw, salt) {
  if (hashing > 6) throw new No(503, 'busy', 'The server is busy. Please try again.'); hashing++;
  try { return await new Promise((ok, no) => crypto.scrypt(pw.normalize('NFKC'), salt, 32, SC, (e, k) => e ? no(e) : ok(k))); } finally { hashing--; }
}
const hashPw = async pw => { const s = crypto.randomBytes(16); return s.toString('hex') + '$' + (await scrypt(pw, s)).toString('hex'); };
const NOBODY = '00'.repeat(16) + '$' + '00'.repeat(32);
const rightPw = async (pw, stored) => { const [s, h] = (stored || NOBODY).split('$'), k = await scrypt(String(pw), Buffer.from(s, 'hex')); return crypto.timingSafeEqual(k, Buffer.from(h, 'hex')) && !!stored; };
function goodPw(pw, email) {
  if (typeof pw !== 'string' || pw.length < 10 || pw.length > 200) throw new No(400, 'password', 'The password needs at least 10 characters.');
  if (new Set(pw).size < 5 || pw.toLowerCase().includes(email.split('@')[0].toLowerCase()) && pw.length < 16) throw new No(400, 'password', 'That password is too easy to guess.'); return pw;
}
function newToken(user, kind, label) { const t = 'tl_' + crypto.randomBytes(32).toString('base64url'); run('INSERT INTO tokens(hash,user,kind,label,made,used) VALUES(?,?,?,?,?,?)', sha(t), user, kind, line(label, 60) || kind, now(), now()); return t; }
function whose(token, kinds) {
  if (typeof token !== 'string' || !token.startsWith('tl_') || token.length > 80) return null;
  const r = get('SELECT u.*, t.id AS tid, t.kind, t.used FROM tokens t JOIN users u ON u.id=t.user WHERE t.hash=?', sha(token)); if (!r || !kinds.includes(r.kind)) return null;
  if (r.used < now() - (r.kind === 'admin' ? DAY / 2 : 60 * DAY)) { run('DELETE FROM tokens WHERE id=?', r.tid); return null; }
  if (r.used < now() - 60) { run('UPDATE tokens SET used=? WHERE id=?', now(), r.tid); run('UPDATE users SET last=? WHERE id=?', now(), r.id); }
  return r.banned ? null : r;
}
const mine = u => ({ id: u.id, name: u.name, email: u.email, checked: !!u.checked, role: u.role, made: u.made });

// ---- the newest release, asked of GitHub at most every ten minutes
let rel = { at: 0, d: null };
async function release() {
  if (Date.now() - rel.at < 6e5) return rel.d; rel.at = Date.now();
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=10`, { headers: { 'User-Agent': 'towline-server', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
    if (r.ok) { const x = (await r.json()).find(x => !x.draft && x.assets.some(a => a.name === 'towline-update.json')); if (x) { const f = e => x.assets.find(a => a.name.endsWith(e)); const w = f('.exe'), l = f('.AppImage'); rel.d = { version: x.tag_name.replace(/^v/, ''), date: x.published_at, notes: x.html_url, windows: w && { url: w.browser_download_url, size: w.size }, linux: l && { url: l.browser_download_url, size: l.size } }; } }
  } catch {} return rel.d;
}

// ---- what can be asked. who: 'any', 'user', 'admin'
const R = {}; const on = (m, p, who, fn) => R[m + ' ' + p] = { who, fn };
on('GET', '/api/release', 'any', async () => ({ release: await release(), signup: setting('signup') }));
on('POST', '/api/register', 'any', async (b, _, rq) => {
  limit('reg ' + rq.ip, 20, 3600); const name = line(b.name, 40), email = line(b.email, 120).toLowerCase(), how = setting('signup'), inv = sha(clean(b.invite));
  if (how === 'closed') throw new No(403, 'closed', 'New accounts are closed at the moment.');
  if (name.length < 2) throw new No(400, 'name', 'Please enter your name.'); if (!/^[^\s@"<>]+@[^\s@"<>]+\.[^\s@"<>]{2,}$/.test(email)) throw new No(400, 'email', 'Please enter a full email address.');
  goodPw(b.password, email); const i = get('SELECT * FROM invites WHERE hash=?', inv);
  if (how === 'invite' && !i || b.invite && !i) throw new No(403, 'invite', 'That invite code does not work. Ask the person who invited you for a new one.');
  if (get('SELECT 1 FROM users WHERE email=?', email)) throw new No(409, 'email', 'There is already an account with this email. Sign in instead.');
  const h = await hashPw(b.password); if (i && !run('DELETE FROM invites WHERE hash=?', inv).changes) throw new No(403, 'invite', 'That invite code was just used.');
  let id; try { id = Number(run('INSERT INTO users(name,email,pw,role,made,last) VALUES(?,?,?,?,?,?)', name, email, h, i?.role || 'user', now(), now()).lastInsertRowid); } catch { throw new No(409, 'email', 'There is already an account with this email. Sign in instead.'); }
  log(name, 'made an account', i ? 'with an invite from ' + i.by : ''); return signedIn(get('SELECT * FROM users WHERE id=?', id), b, rq);
});
function signedIn(u, b, rq) {
  const kind = rq.admin ? 'admin' : b.app ? 'app' : 'web', t = newToken(u.id, kind, b.app ? b.device || 'App' : 'Web browser'); run('UPDATE users SET last=? WHERE id=?', now(), u.id);
  if (kind === 'app') return { user: mine(u), token: t }; rq.cookie = t; return { user: mine(u) };
}
on('POST', '/api/login', 'any', async (b, _, rq) => {
  const email = line(b.email, 120).toLowerCase(); limit('in ' + rq.ip, 30, 900); limit('in@' + email, 10, 900);
  const u = get('SELECT * FROM users WHERE email=?', email), ok = await rightPw(String(b.password ?? '').slice(0, 200), u?.pw); if (!ok) throw new No(403, 'wrong', 'The email or the password is wrong.');
  if (u.banned) throw new No(403, 'banned', 'This account is blocked.' + (u.note ? ' ' + u.note : '')); if (rq.admin && u.role !== 'admin') throw new No(403, 'role', 'This account is not an admin.');
  tries.delete('in@' + email); if (rq.admin) log(u.name, 'signed in to the admin panel'); return signedIn(u, b, rq);
});
on('POST', '/api/logout', 'user', (b, u, rq) => { run('DELETE FROM tokens WHERE id=?', u.tid); rq.cookie = ''; dropToken(u.tid); return {}; });
on('GET', '/api/me', 'user', (b, u) => ({ user: mine(u), notice: setting('notice'), devices: all('SELECT id,kind,label,made,used FROM tokens WHERE user=? ORDER BY used DESC', u.id).map(t => ({ ...t, current: t.id === u.tid })),
  calls: all('SELECT c.made,c.began,c.ended,c.why,c.relayed,c.helper=? AS helped,h.name AS helper,o.name AS host FROM calls c LEFT JOIN users h ON h.id=c.helper LEFT JOIN users o ON o.id=c.host WHERE ? IN (c.helper,c.host) ORDER BY c.id DESC LIMIT 30', u.id, u.id) }));
on('POST', '/api/name', 'user', (b, u) => { const n = line(b.name, 40); if (n.length < 2) throw new No(400, 'name', 'Please enter your name.'); run('UPDATE users SET name=? WHERE id=?', n, u.id); return {}; });
on('POST', '/api/password', 'user', async (b, u) => { limit('pw ' + u.id, 8, 900); if (!await rightPw(String(b.old ?? '').slice(0, 200), u.pw)) throw new No(403, 'wrong', 'The old password is wrong.'); run('UPDATE users SET pw=? WHERE id=?', await hashPw(goodPw(b.password, u.email)), u.id); for (const t of all('SELECT id FROM tokens WHERE user=? AND id<>?', u.id, u.tid)) { run('DELETE FROM tokens WHERE id=?', t.id); dropToken(t.id); } return {}; });
on('POST', '/api/device', 'user', (b, u) => { if (run('DELETE FROM tokens WHERE id=? AND user=?', +b.id || 0, u.id).changes) dropToken(+b.id); return {}; });
on('POST', '/api/delete', 'user', async (b, u, rq) => { limit('pw ' + u.id, 8, 900); if (!await rightPw(String(b.password ?? '').slice(0, 200), u.pw)) throw new No(403, 'wrong', 'The password is wrong.'); lastAdmin(u); dropUser(u.id, 'The account was deleted'); run('DELETE FROM users WHERE id=?', u.id); log('someone', 'deleted their account'); rq.cookie = ''; return {}; });
const lastAdmin = u => { if (u.role === 'admin' && num("SELECT count(*) FROM users WHERE role='admin' AND NOT banned") < 2) throw new No(400, 'last', 'This is the last admin. Make someone else an admin first.'); };

on('GET', '/admin/overview', 'admin', () => { const t = now(); return { users: num('SELECT count(*) FROM users'), online: online.size, live: [...calls.values()].filter(c => c.began).length, today: num('SELECT count(*) FROM calls WHERE began>?', t - DAY), week: num('SELECT count(*) FROM calls WHERE began>?', t - 7 * DAY), invites: num('SELECT count(*) FROM invites'), blocked: num('SELECT count(*) FROM users WHERE banned'), relays: relays.size, relayed: relayBytes, since: started,
  days: Array.from({ length: 14 }, (_, i) => num('SELECT count(*) FROM calls WHERE began>? AND began<=?', t - (14 - i) * DAY, t - (13 - i) * DAY)), recent: all('SELECT * FROM audit ORDER BY id DESC LIMIT 8'), release: rel.d }; });
on('GET', '/admin/users', 'admin', (b, u, rq) => { const s = '%' + line(rq.query.get('q'), 60).replace(/[\\%_]/g, '\\$&') + '%'; const on_ = new Set([...online.values()].map(d => d.user.id)); return { users: all("SELECT id,name,email,role,checked,banned,note,made,last,(SELECT count(*) FROM calls WHERE began AND (helper=users.id OR host=users.id)) AS calls FROM users WHERE name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' ORDER BY last DESC LIMIT 200", s, s).map(x => ({ ...x, online: on_.has(x.id) })) }; });
on('POST', '/admin/user', 'admin', async (b, me) => {
  const u = get('SELECT * FROM users WHERE id=?', +b.id || 0); if (!u) throw new No(404, 'gone', 'This account is gone.');
  if (['block', 'delete', 'demote'].includes(b.do)) { if (u.id === me.id) throw new No(400, 'self', 'You can’t do this to your own account.'); lastAdmin(u); }
  const A = { block() { run('UPDATE users SET banned=1, note=? WHERE id=?', line(b.note, 200), u.id); run('DELETE FROM tokens WHERE user=?', u.id); dropUser(u.id, 'The account was blocked'); }, unblock() { run("UPDATE users SET banned=0, note='' WHERE id=?", u.id); }, check() { run('UPDATE users SET checked=1 WHERE id=?', u.id); }, uncheck() { run('UPDATE users SET checked=0 WHERE id=?', u.id); },
    promote() { run("UPDATE users SET role='admin' WHERE id=?", u.id); }, demote() { run("UPDATE users SET role='user' WHERE id=?", u.id); run("DELETE FROM tokens WHERE user=? AND kind='admin'", u.id); }, signout() { run('DELETE FROM tokens WHERE user=?', u.id); dropUser(u.id, 'Signed out by an admin'); }, delete() { dropUser(u.id, 'The account was deleted'); run('DELETE FROM users WHERE id=?', u.id); } };
  if (b.do === 'reset') { const p = Array.from({ length: 14 }, () => ABC[crypto.randomInt(31)]).join('').toLowerCase(); run('UPDATE users SET pw=? WHERE id=?', await hashPw(p), u.id); run('DELETE FROM tokens WHERE user=?', u.id); dropUser(u.id, 'The password was reset'); log(me.name, 'reset the password', u.email); return { password: p }; }
  if (!Object.hasOwn(A, b.do)) throw new No(400, 'what', 'Unknown.'); A[b.do](); log(me.name, b.do, u.email); return {};
});
on('GET', '/admin/live', 'admin', () => ({ calls: [...calls.values()].map(c => ({ id: c.sid, helper: c.a.user.name, helperMail: c.a.user.email, host: c.b.user.name, hostMail: c.b.user.email, made: c.made, began: c.began, relayed: c.relayed })), online: [...online.values()].map(d => ({ name: d.user.name, email: d.user.email, device: d.device, version: d.ver, system: d.sys, since: d.since })), past: all('SELECT c.*,h.name AS helper,o.name AS host FROM calls c LEFT JOIN users h ON h.id=c.helper LEFT JOIN users o ON o.id=c.host WHERE c.ended ORDER BY c.id DESC LIMIT 60') }));
on('POST', '/admin/end', 'admin', (b, me) => { const c = calls.get(String(b.id)); if (c) { log(me.name, 'ended a session', c.a.user.email + ' and ' + c.b.user.email); endCall(c, 'Ended by an admin'); } return {}; });
on('GET', '/admin/invites', 'admin', () => ({ invites: all('SELECT hint,role,made,by FROM invites ORDER BY made DESC') }));
on('POST', '/admin/invite', 'admin', (b, me) => { const n = Math.min(20, Math.max(1, +b.count || 1)), role = b.role === 'admin' ? 'admin' : 'user'; log(me.name, 'made invites', `${n} ${role}`); return { codes: Array.from({ length: n }, () => newInvite(role, me.name)) }; });
on('POST', '/admin/uninvite', 'admin', (b, me) => { run('DELETE FROM invites WHERE hint=? AND made=?', String(b.hint), +b.made || 0); log(me.name, 'removed an invite', b.hint); return {}; });
on('GET', '/admin/audit', 'admin', () => ({ audit: all('SELECT * FROM audit ORDER BY id DESC LIMIT 200') }));
on('GET', '/admin/settings', 'admin', () => Object.fromEntries(Object.keys(DEFAULTS).map(k => [k, setting(k)])));
on('POST', '/admin/settings', 'admin', (b, me) => {
  if (!['invite', 'open', 'closed'].includes(b.signup)) throw new No(400, 'x', 'Unknown.'); if (!/^\d+\.\d+\.\d+$/.test(b.minver)) throw new No(400, 'x', 'The version looks like 0.1.0.');
  setSetting('signup', b.signup); setSetting('relay', b.relay ? 1 : 0); setSetting('relays', Math.min(100, Math.max(1, +b.relays || 8))); setSetting('notice', line(b.notice, 200)); setSetting('minver', b.minver); log(me.name, 'changed the settings'); return {};
});

// ---- the meeting point
const online = new Map(), calls = new Map(), relays = new Set(), tickets = new Map(), started = now(); let relayBytes = 0;
const send = (d, o) => { if (d.ws.readyState === 1) d.ws.send(JSON.stringify(o)); };
const older = (a, b) => { const x = String(a).split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== y[i]) return (x[i] || 0) < y[i]; return false; };
function idFor(secret, uid) {                                  // the same nine digits for the same computer and account, without storing anything
  const k = setting('idkey'); for (let i = 0; ; i++) { const n = crypto.createHmac('sha256', k).update(`${uid} ${secret} ${i}`).digest().readUInt32BE(0) % 900000000 + 100000000, id = String(n); if (!online.has(id) || online.get(id).secret === secret && online.get(id).user.id === uid) return id; }
}
function endCall(c, why, by) { if (!calls.delete(c.sid)) return; run('UPDATE calls SET ended=?, why=?, relayed=? WHERE id=?', now(), line(why, 80), c.relayed ? 1 : 0, c.row); for (const d of [c.a, c.b]) { d.calls.delete(c.sid); if (d !== by) send(d, { t: 'bye', s: c.sid, why }); } for (const r of c.pipes) r.terminate(); for (const [k, v] of tickets) if (v.c === c) tickets.delete(k); }
const dropUser = (uid, why) => { for (const d of [...online.values()]) if (d.user.id === uid) { send(d, { t: 'out', why }); d.ws.close(4001, 'out'); } };
const dropToken = tid => { for (const d of [...online.values()]) if (d.user.tid === tid) { send(d, { t: 'out', why: 'Signed out' }); d.ws.close(4001, 'out'); } };
function ice(c, d) {
  if (!TURN || setting('relay') !== '1' || relays.size >= 2 * +setting('relays')) return { stun: ['stun:stun.cloudflare.com:3478'] };
  const user = `${now() + DAY}:${d.user.id}`, ticket = crypto.randomBytes(24).toString('base64url'); tickets.set(ticket, { c, until: Date.now() + DAY * 1000 });
  return { stun: ['stun:stun.cloudflare.com:3478'], user, pass: crypto.createHmac('sha1', TURN_KEY).update(user).digest('base64'), ticket };
}
const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 }), wsr = new WebSocketServer({ noServer: true, maxPayload: 1 << 20, perMessageDeflate: false });
wss.on('connection', (ws, rq) => {
  let d = null, n = 0; const t = setTimeout(() => ws.close(4000, 'hello'), 10000); const beat = setInterval(() => { n = 0; if (ws.dead) return ws.terminate(); ws.dead = true; ws.ping(); }, 25000); ws.on('pong', () => ws.dead = false); ws.on('error', () => {});
  ws.on('message', (raw, bin) => {
    if (bin || ++n > 1500) return ws.close(4002, 'too much'); let m; try { m = JSON.parse(raw); } catch { return ws.close(4002, 'bad'); }
    try {
      if (!d) {
        if (m.t !== 'hello') return ws.close(4000, 'hello'); const u = whose(m.token, ['app']); if (!u) { ws.send(JSON.stringify({ t: 'out', why: 'Please sign in again.' })); return ws.close(4001, 'out'); }
        if (older(m.ver, setting('minver'))) { ws.send(JSON.stringify({ t: 'old', need: setting('minver') })); return ws.close(4003, 'old'); }
        if (!/^[0-9a-f]{64}$/.test(m.secret)) return ws.close(4002, 'bad'); const secret = sha(m.secret), id = idFor(secret, u.id); online.get(id)?.ws.close(4004, 'elsewhere');
        d = { ws, user: u, id, secret, device: line(m.device, 40) || 'Computer', ver: line(m.ver, 20), sys: line(m.sys, 40), since: now(), calls: new Set(), ip: rq.ip }; clearTimeout(t); online.set(id, d); return send(d, { t: 'ready', id, user: mine(u), notice: setting('notice') });
      }
      if (m.t === 'call') {
        limit('call ' + d.user.id, 20, 300); limit('call ' + d.ip, 40, 300); const to = String(m.to).replace(/\D/g, ''), b = online.get(to); limit('to ' + to, 20, 300);
        if (!b) return send(d, { t: 'nobody', to, why: 'That computer is not online. Check the ID, and that Towline is open and signed in there.' }); if (b === d) return send(d, { t: 'nobody', to, why: 'That is this computer’s own ID.' });
        if (b.calls.size) return send(d, { t: 'nobody', to, why: 'That computer is busy with another connection.' }); if (d.calls.size) return send(d, { t: 'nobody', to, why: 'Finish the open connection first.' });
        const sid = crypto.randomBytes(16).toString('hex'), c = { sid, a: d, b, made: now(), began: 0, relayed: false, pipes: new Set() }; c.row = Number(run('INSERT INTO calls(helper,host,made) VALUES(?,?,?)', d.user.id, b.user.id, now()).lastInsertRowid); calls.set(sid, c); d.calls.add(sid); b.calls.add(sid);
        setTimeout(() => { if (calls.has(sid) && !c.began) endCall(c, 'No answer'); }, 120000).unref();
        send(d, { t: 'called', s: sid, to, name: b.user.name, email: b.user.email, checked: !!b.user.checked, device: b.device }); return send(b, { t: 'call', s: sid, m: m.m, name: d.user.name, email: d.user.email, checked: !!d.user.checked, device: d.device });
      }
      const c = calls.get(m.s); if (!c || c.a !== d && c.b !== d) return; const other = c.a === d ? c.b : c.a;
      if (m.t === 'msg') return send(other, { t: 'msg', s: c.sid, m: m.m });
      if (m.t === 'ice') { limit('ice ' + c.sid, 6, 600); return send(d, { t: 'ice', s: c.sid, ...ice(c, d) }); }
      if (m.t === 'began' && d === c.b && !c.began) { c.began = now(); run('UPDATE calls SET began=? WHERE id=?', c.began, c.row); return; }
      if (m.t === 'bye') return endCall(c, line(m.why, 80) || (c.a === d ? 'The helper left' : 'Disconnected by the other side'), d);
    } catch (e) { if (e instanceof No) { if (d) send(d, { t: 'nobody', why: e.message }); } else { console.error(e); ws.close(1011); } }
  });
  ws.on('close', () => { clearTimeout(t); clearInterval(beat); if (!d) return; for (const s of [...d.calls]) { const c = calls.get(s); if (c) endCall(c, 'The connection to the server was lost', d); } if (online.get(d.id) === d) online.delete(d.id); });
});
// The relay's door: TURN over TCP inside a WebSocket, so that it passes any firewall that lets web pages through. What goes through is encrypted by the two apps.
wsr.on('connection', (ws, c) => {
  const [h, p] = TURN.split(':'), s = net.connect(+p, h); relays.add(ws); c.pipes.add(ws); c.relayed = true; let alive = true; const beat = setInterval(() => { if (!alive) return ws.terminate(); alive = false; ws.ping(); }, 25000); ws.on('pong', () => alive = true);
  s.setNoDelay(true); s.on('data', b => { relayBytes += b.length; ws.send(b, () => { if (s.isPaused() && ws.bufferedAmount < 262144) s.resume(); }); if (ws.bufferedAmount > 1 << 20) s.pause(); });
  ws.on('message', b => { relayBytes += b.length; if (!s.write(b)) { ws.pause(); s.once('drain', () => ws.resume()); } }); const end = () => { clearInterval(beat); relays.delete(ws); c.pipes.delete(ws); s.destroy(); ws.terminate(); }; ws.on('close', end); ws.on('error', end); s.on('close', end); s.on('error', end);
});

// ---- http
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
const files = dir => { const m = new Map(); for (const f of fs.readdirSync(path.join(__dirname, dir))) if (TYPES[path.extname(f)]) m.set('/' + f, { type: TYPES[path.extname(f)], body: fs.readFileSync(path.join(__dirname, dir, f)) }); return m; };
const WEB = files('web'), PANEL = files('admin'); const PAGES = { '/': '/index.html', '/download': '/index.html', '/account': '/account.html', '/join': '/account.html', '/help': '/help.html', '/security': '/security.html', '/sunset': '/sunset.html' };
const HEAD = { 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Cross-Origin-Opener-Policy': 'same-origin', ...(HTTPS ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}) };
const NAME = HTTPS ? '__Host-towline' : 'towline', cookieOf = rq => (rq.headers.cookie || '').split(/; */).map(x => x.split('=')).find(x => x[0] === NAME)?.[1];
const hostOf = rq => (rq.headers.host || '').replace(/:\d+$/, '').toLowerCase(), ipOf = rq => HTTPS ? line(rq.headers['cf-connecting-ip'], 60) || 'none' : rq.socket.remoteAddress;
const answer = (rs, status, o, more = {}) => { const b = Buffer.from(JSON.stringify(o)); rs.writeHead(status, { ...HEAD, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': b.length, ...more }); rs.end(b); };
const server = http.createServer({ requestTimeout: 20000, headersTimeout: 10000 }, async (rq, rs) => {
  try {
    const host = hostOf(rq), admin = ADMIN.includes(host); if (!admin && !HOSTS.includes(host)) { rs.writeHead(404); return rs.end(); }
    const u = new URL(rq.url, 'http://x'), p = u.pathname; rq.ip = ipOf(rq); rq.admin = admin; rq.query = u.searchParams;
    if (!p.startsWith('/api/') && !p.startsWith('/admin/')) {
      if (!['GET', 'HEAD'].includes(rq.method)) { rs.writeHead(405, HEAD); return rs.end(); }
      if (!admin && p === '/') { rs.writeHead(302, { ...HEAD, Location: '/sunset', 'Cache-Control': 'no-store', 'Content-Length': 0 }); return rs.end(); }
      const f = (admin ? PANEL : WEB).get(admin && p === '/' ? '/index.html' : !admin && PAGES[p] || p), g = f || (admin ? null : WEB.get('/404.html')); if (!g) { rs.writeHead(404, HEAD); return rs.end('Not found'); }
      rs.writeHead(f ? 200 : 404, { ...HEAD, 'Content-Type': g.type, 'Content-Length': g.body.length, 'Cache-Control': /\.(woff2|png)$/.test(p) ? 'public, max-age=86400' : 'no-cache' }); return rs.end(rq.method === 'HEAD' ? '' : g.body);
    }
    const r = R[rq.method + ' ' + p]; if (!r || p.startsWith('/admin/') && !admin) throw new No(404, 'none', 'Not found.');
    let b = {}; const bearer = /^Bearer (\S+)$/.exec(rq.headers.authorization || '')?.[1];
    if (rq.method === 'POST') { if (rq.headers['x-towline'] !== '1' || !/^application\/json/.test(rq.headers['content-type'] || '')) throw new No(400, 'kind', 'Not a request from Towline.'); const parts = []; let n = 0; for await (const x of rq) { n += x.length; if (n > 16384) throw new No(413, 'big', 'Too much.'); parts.push(x); } try { b = JSON.parse(Buffer.concat(parts)); } catch {} if (!b || typeof b !== 'object' || Array.isArray(b)) throw new No(400, 'bad', 'Not understood.'); }
    let who = null; if (r.who !== 'any') { who = bearer ? (admin ? null : whose(bearer, ['app'])) : whose(cookieOf(rq), [admin ? 'admin' : 'web']); if (!who || r.who === 'admin' && who.role !== 'admin') throw new No(401, 'signin', 'Please sign in.'); }
    const o = await r.fn(b, who, rq) || {}; answer(rs, 200, o, rq.cookie === undefined ? {} : { 'Set-Cookie': `${NAME}=${rq.cookie}; Path=/; HttpOnly; SameSite=Strict${HTTPS ? '; Secure' : ''}; Max-Age=${rq.cookie ? (admin ? DAY / 2 : 60 * DAY) : 0}` });
  } catch (e) { if (!(e instanceof No)) console.error(e); if (!rs.headersSent) answer(rs, e.status || 500, { error: e.code || 'server', text: e instanceof No ? e.message : 'Something went wrong on the server.' }); else rs.destroy(); }
});
server.on('upgrade', (rq, s, head) => {
  s.on('error', () => {}); const no = () => { s.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); }; try {
    if (!HOSTS.includes(hostOf(rq)) || rq.headers.origin) return no();                      // apps send no Origin; web pages always do
    const u = new URL(rq.url, 'http://x'); rq.ip = ipOf(rq);
    if (u.pathname === '/ws') { limit('ws ' + rq.ip, 60, 300); return wss.handleUpgrade(rq, s, head, ws => wss.emit('connection', ws, rq)); }
    if (u.pathname === '/relay' && TURN) { const t = tickets.get((rq.headers.authorization || '').replace(/^Bearer /, '')); if (!t || t.until < Date.now() || !calls.has(t.c.sid) || t.c.pipes.size >= 16) return no(); return wsr.handleUpgrade(rq, s, head, ws => wsr.emit('connection', ws, t.c)); } no();
  } catch { no(); }
});
setInterval(() => { const t = now(); run('DELETE FROM calls WHERE made<?', t - 180 * DAY); run('DELETE FROM audit WHERE made<?', t - 365 * DAY); run("DELETE FROM tokens WHERE used<?", t - 60 * DAY); run('DELETE FROM invites WHERE made<?', t - 30 * DAY); }, 3.6e6).unref();

if (process.argv[2] === 'invite') { const role = process.argv[3] === 'admin' ? 'admin' : 'user'; console.log(newInvite(role, 'the server')); process.exit(0); }
if (TURN && !TURN_KEY) throw new Error('TOWLINE_TURN_KEY is missing');
server.listen(PORT, E.TOWLINE_BIND || '127.0.0.1', () => console.log('Towline server on port ' + server.address().port));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { for (const c of [...calls.values()]) endCall(c, 'The server restarted'); server.close(); db.close(); process.exit(0); });
