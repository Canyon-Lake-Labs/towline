// SPDX-License-Identifier: LicenseRef-CLL-RCP-NET-A3C-1.0
// Copyright (c) 2026 Canyon Lake Labs.
// Moves the mouse and presses keys, in a process of its own. One small driver per system; macOS will be one more.
// Whatever is held down is let go when the session ends, when nothing is heard for a while, and when this process ends.
'use strict';
const koffi = require('koffi'), KEYS = require('./keys');
const port = process.parentPort, say = o => port.postMessage(o);
const heldK = new Set(), heldB = new Set(); let drv = null, rect = { x: 0, y: 0, w: 1, h: 1 };

function windows() {
  const u = koffi.load('user32.dll');
  koffi.struct('MI', { dx: 'int32', dy: 'int32', data: 'uint32', flags: 'uint32', time: 'uint32', extra: 'uintptr_t' });
  koffi.struct('KI', { vk: 'uint16', scan: 'uint16', flags: 'uint32', time: 'uint32', extra: 'uintptr_t' });
  koffi.struct('INPUT', { type: 'uint32', u: koffi.union({ mi: 'MI', ki: 'KI' }) });
  const SendInput = u.func('uint32 __stdcall SendInput(uint32 n, const INPUT *p, int size)'), metric = u.func('int __stdcall GetSystemMetrics(int i)'), size = koffi.sizeof('INPUT');
  let refused = false; const put = i => { const ok = SendInput(1, [i], size) === 1; if (ok === refused) { refused = !ok; say({ t: 'refused', on: refused }); } };
  const mouse = (flags, dx = 0, dy = 0, data = 0) => put({ type: 0, u: { mi: { dx, dy, data: data >>> 0, flags, time: 0, extra: 0 } } });
  const key = (vk, scan, flags) => put({ type: 1, u: { ki: { vk, scan, flags, time: 0, extra: 0 } } });
  const B = [[2, 4, 0], [32, 64, 0], [8, 16, 0], [128, 256, 1], [128, 256, 2]];
  return {
    move(x, y) { const vx = metric(76), vy = metric(77), vw = metric(78), vh = metric(79); mouse(0xC001, Math.round((x - vx + .5) * 65536 / vw), Math.round((y - vy + .5) * 65536 / vh)); },
    button(b, d) { mouse(B[b][d ? 0 : 1], 0, 0, B[b][2]); },
    wheel(dx, dy) { if (dy) mouse(0x800, 0, 0, Math.round(-dy)); if (dx) mouse(0x1000, 0, 0, Math.round(dx)); },
    key(c, d) { if (c === 'Pause') return key(0x13, 0, d ? 0 : 2); const [, s, e] = KEYS[c]; key(0, s, 8 | e | (d ? 0 : 2)); },
    text(s) { for (let i = 0; i < s.length; i++) { const u = s.charCodeAt(i); key(0, u, 4); key(0, u, 6); } },
  };
}

function x11() {
  const x = koffi.load('libX11.so.6'), t = koffi.load('libXtst.so.6'); koffi.opaque('Display');
  const d = x.func('Display *XOpenDisplay(const char *n)')(null); if (!d) throw new Error('no X display');
  const flush = x.func('int XFlush(Display *d)'), fk = t.func('int XTestFakeKeyEvent(Display *d, unsigned int k, int down, unsigned long wait)'), fb = t.func('int XTestFakeButtonEvent(Display *d, unsigned int b, int down, unsigned long wait)'), fm = t.func('int XTestFakeMotionEvent(Display *d, int screen, int x, int y, unsigned long wait)');
  const B = [1, 2, 3, 8, 9]; let ax = 0, ay = 0; const notch = (v, neg, pos) => { while (Math.abs(v) >= 120) { const b = v < 0 ? neg : pos; fb(d, b, 1, 0); fb(d, b, 0, 0); v -= Math.sign(v) * 120; } return v; };
  return { move(px, py) { fm(d, -1, Math.round(px), Math.round(py), 0); flush(d); }, button(b, n) { fb(d, B[b], n ? 1 : 0, 0); flush(d); }, wheel(dx, dy) { ay = notch(ay + dy, 4, 5); ax = notch(ax + dx, 6, 7); flush(d); }, key(c, n) { fk(d, KEYS[c][0] + 8, n ? 1 : 0, 0); flush(d); } };
}

// Wayland: the desktop's own portal asks the person at the computer, then takes the events (org.freedesktop.portal.RemoteDesktop).
function wayland() {
  const g = koffi.load('libgio-2.0.so.0'), l = koffi.load('libglib-2.0.so.0'), N = 'org.freedesktop.portal.Desktop', P = '/org/freedesktop/portal/desktop', RD = 'org.freedesktop.portal.RemoteDesktop';
  const bus = g.func('void *g_bus_get_sync(int t, void *c, void **e)')(2, null, null); if (!bus) throw new Error('no session bus');
  const parse = l.func('void *g_variant_parse(const void *t, const char *s, const void *a, const void *b, void **e)'), print = l.func('char *g_variant_print(void *v, int types)'), iter = l.func('int g_main_context_iteration(void *c, int block)');
  const callS = g.func('void *g_dbus_connection_call_sync(void *c, const char *n, const char *p, const char *i, const char *m, void *v, const void *rt, int f, int ms, void *x, void **e)'), callA = g.func('void g_dbus_connection_call(void *c, const char *n, const char *p, const char *i, const char *m, void *v, const void *rt, int f, int ms, void *x, void *cb, void *u)');
  const me = g.func('const char *g_dbus_connection_get_unique_name(void *c)')(bus).slice(1).replace(/\./g, '_'), wait = new Map(); let n = 0, session = '', stream = 0, W = 1, H = 1, ready = false;
  const V = s => { const v = parse(null, s, null, null, null); if (!v) throw new Error('variant ' + s); return v; };
  const proto = koffi.proto('void OnSignal(void *c, const char *s, const char *path, const char *i, const char *sig, void *v, void *u)');
  const cb = koffi.register((c, s, path, i, sig, v) => { const f = wait.get(path); if (f) { wait.delete(path); f(print(v, 0)); } else if (sig === 'Closed') { ready = false; say({ t: 'portal', ok: false }); } }, koffi.pointer(proto));
  const sub = g.func('unsigned int g_dbus_connection_signal_subscribe(void *c, const char *sender, const char *i, const char *m, const char *p, const char *a, int f, OnSignal *cb, void *u, void *d)');
  sub(bus, N, 'org.freedesktop.portal.Request', 'Response', null, null, 0, cb, null, null); sub(bus, N, 'org.freedesktop.portal.Session', 'Closed', null, null, 0, cb, null, null);
  setInterval(() => { for (let i = 0; i < 20 && iter(null, 0); i++); }, 15);
  const ask = (iface, m, args, opts = '') => new Promise((ok, no) => { const tk = 'towline' + ++n; wait.set(`${P}/request/${me}/${tk}`, r => /^\((uint32 )?0,/.test(r) ? ok(r) : no(new Error('refused'))); if (!callS(bus, N, P, iface, m, V(`(${args}{'handle_token': <'${tk}'>${opts}},)`.replace(',)', ')')), null, 0, 10000, null, null)) no(new Error(m)); });
  const S = () => `objectpath '${session}', `, tell = (m, a) => { if (ready) callA(bus, N, P, RD, m, V(`(${S()}@a{sv} {}, ${a})`), null, 0, -1, null, null, null); };
  (async () => {
    let r = await ask(RD, 'CreateSession', '', ", 'session_handle_token': <'towline'>"); session = /'session_handle': <'([^']+)'>/.exec(r)[1];
    await ask(RD, 'SelectDevices', S(), ", 'types': <uint32 3>"); await ask('org.freedesktop.portal.ScreenCast', 'SelectSources', S(), ", 'types': <uint32 1>");
    r = await ask(RD, 'Start', S() + "'', "); const m = /'streams': <\[\((?:uint32 )?(\d+),/.exec(r), z = /'size': <\((\d+), (\d+)\)>/.exec(r); if (m) { stream = +m[1]; if (z) { W = +z[1]; H = +z[2]; } ready = true; say({ t: 'portal', ok: true }); } else throw new Error('no stream');
  })().catch(e => say({ t: 'portal', ok: false, why: e.message }));
  const B = [0x110, 0x112, 0x111, 0x113, 0x114]; const f = v => v.toFixed(3);
  return { norm: true, move(x, y) { tell('NotifyPointerMotionAbsolute', `uint32 ${stream}, ${f(x * W)}, ${f(y * H)}`); }, button(b, d) { tell('NotifyPointerButton', `${B[b]}, uint32 ${d ? 1 : 0}`); }, wheel(dx, dy) { tell('NotifyPointerAxis', `${f(dx / 8)}, ${f(dy / 8)}`); }, key(c, d) { tell('NotifyKeyboardKeycode', `${KEYS[c][0]}, uint32 ${d ? 1 : 0}`); } };
}

function up() { for (const c of heldK) try { drv?.key(c, false); } catch {} for (const b of heldB) try { drv?.button(b, false); } catch {} heldK.clear(); heldB.clear(); }
const ok = v => Number.isFinite(v), clamp = (v, a, b) => Math.min(b, Math.max(a, v)); let last = Date.now();
port.on('message', ({ data: m }) => {
  last = Date.now(); try {
    switch (m.t) {
      case 'init': drv = m.kind === 'windows' ? windows() : m.kind === 'wayland' ? wayland() : x11(); say({ t: 'ready' }); break;
      case 'rect': rect = m; break;
      case 'm': if (!ok(m.x) || !ok(m.y)) break; { const x = clamp(m.x, 0, 1), y = clamp(m.y, 0, 1); drv.norm ? drv.move(x, y) : drv.move(rect.x + Math.min(rect.w - 1, x * rect.w), rect.y + Math.min(rect.h - 1, y * rect.h)); } break;
      case 'b': if (![0, 1, 2, 3, 4].includes(m.b)) break; if (m.d) heldB.add(m.b); else if (!heldB.delete(m.b)) break; drv.button(m.b, !!m.d); break;
      case 'w': if (ok(m.x) && ok(m.y)) drv.wheel(clamp(m.x, -1200, 1200), clamp(m.y, -1200, 1200)); break;
      case 'k': if (!Object.hasOwn(KEYS, m.c)) break; if (m.d) heldK.add(m.c); else if (!heldK.delete(m.c)) break; drv.key(m.c, !!m.d); break;
      case 'text': if (drv.text && typeof m.s === 'string') drv.text(m.s.slice(0, 2000)); break;
      case 'up': up(); break;
      case 'beat': break;
      case 'quit': up(); setTimeout(() => process.exit(0), 50); break;
    }
  } catch (e) { say({ t: 'error', why: e.message }); }
});
setInterval(() => { if (Date.now() - last > 4000) up(); }, 1000);      // the other side is gone: no key stays down
