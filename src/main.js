// SPDX-License-Identifier: LicenseRef-CLL-RCP-NET-A3C-1.0
// Copyright (c) 2026 Canyon Lake Labs.
'use strict';
const { app, BrowserWindow, BaseWindow, View, ipcMain, session, desktopCapturer, screen, clipboard, ClipboardItem, nativeImage, dialog, shell, safeStorage, globalShortcut, utilityProcess, powerSaveBlocker, Menu, Tray, net: enet } = require('electron');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), net = require('node:net'), crypto = require('node:crypto'), { spawn, execFile } = require('node:child_process');
const WebSocket = require('ws'), update = require('./update'), { Inbox, Outbox } = require('./files');
const WIN = process.platform === 'win32', LINUX = process.platform === 'linux', WAYLAND = LINUX && (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY), VERSION = app.getVersion();
if (LINUX) { if (process.env.DISPLAY) app.commandLine.appendSwitch('ozone-platform', 'x11'); app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer'); }   // X11 windows can stay on top at a fixed place, which the border and the bar need
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns'); app.commandLine.appendSwitch('disable-renderer-backgrounding'); app.commandLine.appendSwitch('disable-background-timer-throttling');
if (!app.isPackaged && process.env.TOWLINE_DATA) app.setPath('userData', process.env.TOWLINE_DATA);
if (process.env.TOWLINE_SMOKE !== '1' && !app.requestSingleInstanceLock()) app.exit(0);

// ---- settings
const FILE = path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = { device: os.hostname().slice(0, 40), height: 720, fps: 60, mbps: 0, codec: 'auto', look: 'motion', relayOnly: false, clipboard: true, sound: true, autoUpdate: true, atStart: false, tray: false, folder: '', server: 'https://towline.canyonlakelabs.com', recents: [], secret: '', token: '', email: '' };
let S = { ...DEFAULTS }; try { const o = JSON.parse(fs.readFileSync(FILE, 'utf8')); for (const k of Object.keys(DEFAULTS)) if (typeof o[k] === typeof DEFAULTS[k]) S[k] = o[k]; } catch {}
const save = () => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE + '.new', JSON.stringify(S, null, 1), { mode: 0o600 }); fs.renameSync(FILE + '.new', FILE); };
const PUBLIC = ['device', 'height', 'fps', 'mbps', 'codec', 'look', 'relayOnly', 'clipboard', 'sound', 'autoUpdate', 'atStart', 'tray', 'folder', 'server', 'recents', 'email'], shown = () => Object.fromEntries(PUBLIC.map(k => [k, S[k]]));
const secretOk = () => safeStorage.isAsyncEncryptionAvailable().catch(() => false); let token = '';
const keepToken = async t => { token = t; S.token = ''; save(); if (t && await secretOk()) { const e = await safeStorage.encryptStringAsync(t).catch(() => null); if (e && token === t) { S.token = e.toString('base64'); save(); } } };
const inFolder = () => { const d = S.folder && fs.existsSync(S.folder) ? S.folder : path.join(app.getPath('downloads'), 'Towline'); fs.mkdirSync(d, { recursive: true }); return d; };

let win, tray, ws = null, wantOnline = false, retry = 0, retryT, quitting = false; const inbox = new Inbox(inFolder), outbox = new Outbox();
const tell = (k, v) => { if (win && !win.isDestroyed()) win.webContents.send('ev', k, v); };
const HERE = path.join(__dirname, 'ui');
function lock(w) { w.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); w.webContents.on('will-navigate', e => e.preventDefault()); w.webContents.on('will-attach-webview', e => e.preventDefault()); }
function makeWindow() {
  win = new BrowserWindow({ width: 1160, height: 760, minWidth: 640, minHeight: 520, backgroundColor: '#14171c', title: 'Towline', icon: path.join(HERE, 'icon.png'), show: false, autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  lock(win); win.loadFile(path.join(HERE, 'index.html')); win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show(); });
  win.webContents.on('render-process-gone', () => { stopHost('The app had a problem'); stopView(); drop(); if (!quitting) win.reload(); });
  win.on('close', e => { if (!quitting && S.tray && tray) { e.preventDefault(); win.hide(); } }); win.on('closed', () => { win = null; quitting = true; app.quit(); });
  win.webContents.on('before-input-event', (e, i) => { if (view?.grab && i.type === 'keyDown') { if (['F11'].includes(i.key) || (i.control && ['w', 'r', 'q', 'n', 't'].includes(i.key.toLowerCase())) || i.alt && i.key === 'F4') e.preventDefault(), tell('key', { code: i.code }); } });
}
function setTray() { if (S.tray && !tray) { tray = new Tray(nativeImage.createFromPath(path.join(HERE, 'icon.png')).resize({ width: 20, height: 20 })); tray.setToolTip('Towline'); tray.on('click', () => win?.show()); tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Towline', click: () => win?.show() }, { label: 'Quit', click: () => { quitting = true; app.quit(); } }])); } else if (!S.tray && tray) { tray.destroy(); tray = null; } }

// ---- the server: sign-in and meeting point
const api = async (p, body) => { const r = await enet.fetch(S.server + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Towline': '1', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) } : { headers: token ? { Authorization: 'Bearer ' + token } : {}, signal: AbortSignal.timeout(15000) }).catch(() => { throw new Error('The Towline server can’t be reached. Check your internet connection.'); }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.text || 'The Towline server has a problem.'); return d; };
const send = o => { if (ws?.readyState === 1) ws.send(JSON.stringify(o)); };
function drop() { clearTimeout(retryT); const w = ws; ws = null; w?.removeAllListeners(); w?.on('error', () => {}); w?.terminate(); }
function connect() {
  drop(); if (!wantOnline || !token) return; tell('net', { state: 'connecting' }); const w = ws = new WebSocket(S.server.replace(/^http/, 'ws') + '/ws', { handshakeTimeout: 12000, maxPayload: 1 << 20, perMessageDeflate: false }); let alive = Date.now();
  const t = setInterval(() => { if (Date.now() - alive > 70000) w.terminate(); }, 10000);
  w.on('open', () => w.send(JSON.stringify({ t: 'hello', token, secret: S.secret, device: S.device, ver: VERSION, sys: WIN ? 'Windows ' + os.release() : LINUX ? 'Linux' + (WAYLAND ? ' (Wayland)' : ' (X11)') : process.platform })));
  w.on('ping', () => alive = Date.now()); w.on('error', () => {});
  w.on('message', b => { alive = Date.now(); let m; try { m = JSON.parse(b); } catch { return; } if (m.t === 'ready') { retry = 0; tell('net', { state: 'ready', id: m.id, user: m.user, notice: m.notice }); } else if (m.t === 'out') { keepToken(''); wantOnline = false; tell('net', { state: 'out', why: m.why }); } else if (m.t === 'old') { wantOnline = false; tell('net', { state: 'old', need: m.need }); checkUpdate(true); } else if (m.t === 'ice') iceFor(m).then(i => tell('sig', { t: 'ice', s: m.s, ice: i })); else tell('sig', m); });
  w.on('close', c => { clearInterval(t); if (ws !== w) return; ws = null; if (!wantOnline) return; tell('net', { state: 'offline', why: c === 4004 ? 'Towline was opened somewhere else with this ID.' : '' }); retryT = setTimeout(connect, Math.min(30000, 1000 * 2 ** retry++) + Math.random() * 500); });
}
// The relay speaks TURN over TCP. WebRTC talks to a door on this computer only, and the door goes on inside a WebSocket.
let door = null, doorTicket = ''; const doorConns = new Set();
function openDoor(ticket) {
  doorTicket = ticket; if (door) return door; return door = new Promise((ok, no) => { const s = net.createServer(c => {
    c.setNoDelay(true); doorConns.add(c); const w = new WebSocket(S.server.replace(/^http/, 'ws') + '/relay', { headers: { Authorization: 'Bearer ' + doorTicket }, handshakeTimeout: 12000, perMessageDeflate: false, maxPayload: 4 << 20 }); c.pause();
    w.on('open', () => c.resume()); c.on('data', b => { w.send(b); if (w.bufferedAmount > 1 << 20) { c.pause(); const t = setInterval(() => { if (w.bufferedAmount < 1 << 18) { clearInterval(t); c.resume(); } }, 5); } }); w.on('message', b => { if (!c.write(b)) { w.pause(); c.once('drain', () => w.resume()); } });
    const end = () => { doorConns.delete(c); c.destroy(); w.terminate(); }; c.on('close', end); c.on('error', end); w.on('close', end); w.on('error', end);
  }); s.on('error', no); s.listen(0, '127.0.0.1', () => ok(s.address().port)); });
}
async function iceFor(m) { const list = [{ urls: m.stun }]; if (m.ticket) { const port = await openDoor(m.ticket); list.push({ urls: `turn:127.0.0.1:${port}?transport=tcp`, username: m.user, credential: m.pass }); } return { iceServers: list, iceTransportPolicy: S.relayOnly && m.ticket ? 'relay' : 'all', noRelay: S.relayOnly && !m.ticket }; }

// ---- being helped: the border, the bar, the mouse and the keys. All of it lives and dies together.
let host = null, helper = null, bar = null, edges = [], shot = null, blocker = null, topT = null;
const GOLD = '#ffd21f', THICK = 5;
function drawEdges() {
  const old = edges; edges = []; for (const d of screen.getAllDisplays()) { const { x, y, width: w, height: h } = d.bounds; for (const r of [[x, y, w, THICK], [x, y + h - THICK, w, THICK], [x, y, THICK, h], [x + w - THICK, y, THICK, h]]) {
    const e = new BaseWindow({ x: r[0], y: r[1], width: r[2], height: r[3], frame: false, ...(WIN ? { transparent: true, backgroundColor: '#00000000' } : { backgroundColor: GOLD }), focusable: false, skipTaskbar: true, resizable: false, movable: false, minimizable: false, maximizable: false, closable: false, hasShadow: false, roundedCorners: false, thickFrame: false, alwaysOnTop: true, show: false, type: LINUX ? 'notification' : undefined });
    e.setBounds({ x: r[0], y: r[1], width: r[2], height: r[3] }); e.setAlwaysOnTop(true, 'screen-saver'); e.setIgnoreMouseEvents(true); if (WIN) { const v = new View(); v.setBackgroundColor(GOLD); v.setBounds({ x: 0, y: 0, width: r[2], height: r[3] }); e.contentView.addChildView(v); }   /* Windows makes no window thinner than about 35 pixels: the rest of it is clear, and clicks go through */ if (!LINUX) e.setVisibleOnAllWorkspaces(true); e.showInactive(); edges.push(e); } }
  for (const e of old) e.destroy();
}
// Nothing may cover the border or the bar for long, and nobody may drag the bar out of sight.
function stayOnTop(b) {
  if (b.isDestroyed()) return; for (const e of edges) { if (!e.isVisible()) e.showInactive(); e.moveTop(); } if (!b.isVisible()) return; b.moveTop();
  const r = b.getBounds(), a = screen.getDisplayMatching(r).bounds; if (r.x < a.x || r.y < a.y || r.x + r.width > a.x + a.width || r.y + r.height > a.y + a.height) b.setPosition(Math.max(a.x, Math.min(r.x, a.x + a.width - r.width)), Math.max(a.y, Math.min(r.y, a.y + a.height - r.height)));
}
function startHost(o) {
  stopHost(); const name = String(o.name).slice(0, 40), email = String(o.email).slice(0, 120);
  host = { sid: String(o.sid), name, email, perms: { control: !!o.perms?.control, clipboard: !!o.perms?.clipboard, files: !!o.perms?.files }, paused: false, display: 0 };
  drawEdges(); const a = screen.getPrimaryDisplay().workArea, w = Math.min(a.width - 20, Math.max(420, 250 + Math.round((name.length + email.length) * 8.2)));
  bar = new BrowserWindow({ x: a.x + a.width - w - 14, y: a.y + 14, width: w, height: 46, frame: false, resizable: false, minimizable: false, maximizable: false, closable: false, fullscreenable: false, skipTaskbar: true, focusable: !LINUX ? false : true, alwaysOnTop: true, hasShadow: false, roundedCorners: false, thickFrame: false, backgroundColor: GOLD, show: false, webPreferences: { preload: path.join(__dirname, 'bar-preload.js'), sandbox: true, contextIsolation: true } });
  lock(bar); bar.setAlwaysOnTop(true, 'screen-saver'); if (!LINUX) bar.setVisibleOnAllWorkspaces(true); const b = bar; bar.loadFile(path.join(HERE, 'bar.html')); bar.webContents.once('did-finish-load', () => { if (b.isDestroyed()) return; b.webContents.send('who', { name, email, control: host?.perms.control }); b.showInactive(); });
  bar.on('closed', () => { if (host && bar === b) hostEnded('The bar was closed'); }); bar.webContents.on('render-process-gone', () => { if (bar === b) hostEnded('The bar was closed'); });
  bar.on('hide', () => { if (host && bar === b) b.showInactive(); });
  topT = setInterval(() => stayOnTop(b), 800);
  globalShortcut.register('Control+Alt+Shift+Q', () => hostEnded('Disconnected by the other side')); blocker = powerSaveBlocker.start('prevent-display-sleep');
  if (host.perms.control) startHelper(); clip.begin(host.perms.clipboard && S.clipboard);
}
function startHelper() {
  const h = helper = utilityProcess.fork(path.join(__dirname, 'input', 'helper.js'), [], { serviceName: 'Towline input', stdio: 'ignore' }); h.postMessage({ t: 'init', kind: WIN ? 'windows' : WAYLAND ? 'wayland' : 'x11' }); setRect(); h.beat = setInterval(() => h.postMessage({ t: 'beat' }), 1000);
  h.on('message', m => { if (helper !== h) return; if (m.t !== 'ready') tell('input', m); else tell('input', { t: 'ready' }); }); h.on('exit', () => { clearInterval(h.beat); if (helper === h) { helper = null; if (host) tell('input', { t: 'error', why: 'The input helper stopped' }); } });
}
function setRect() { if (!helper || !host) return; const d = screen.getAllDisplays()[host.display] || screen.getPrimaryDisplay(); const r = WIN ? screen.dipToScreenRect(null, d.bounds) : { x: d.bounds.x * d.scaleFactor, y: d.bounds.y * d.scaleFactor, width: d.bounds.width * d.scaleFactor, height: d.bounds.height * d.scaleFactor }; helper.postMessage({ t: 'rect', x: r.x, y: r.y, w: r.width, h: r.height }); }
function hostEnded(why) { const h = host; stopHost(); if (h) { send({ t: 'bye', s: h.sid, why }); tell('hostend', { sid: h.sid, why }); } }
function stopHost() {
  if (!host && !bar && !edges.length) return; host = null; clip.end(); inbox.dropAll(); globalShortcut.unregister('Control+Alt+Shift+Q'); if (blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
  if (helper) { const h = helper; helper = null; clearInterval(h.beat); h.postMessage({ t: 'quit' }); setTimeout(() => h.kill(), 800); } clearInterval(topT); const b = bar; bar = null; b?.destroy(); for (const e of edges) e.destroy(); edges = []; closeDoor();
}
const closeDoor = () => { for (const c of doorConns) c.destroy(); };
let view = null; function stopView() { if (!view) return; view = null; clip.end(); inbox.dropAll(); closeDoor(); }

// ---- the clipboard: only what is copied while connected, never what was there before
const HIDDEN = ['x-kde-passwordManagerHint', 'ExcludeClipboardContentFromMonitorProcessing', 'Clipboard Viewer Ignore'].map(f => `electron application/osclipboard;format="${f}"`);   // how password managers mark what nobody should pass on
const clip = {
  on: 0, last: '', q: Promise.resolve(), run(f) { return this.q = this.q.then(f).catch(() => {}); }, key: (kind, d) => kind + crypto.createHash('sha256').update(d).digest('hex'),
  begin(on) { this.end(); if (!on) return; const me = this.on = ++clip.n; this.run(async () => { this.last = (await this.now()).k; const again = async () => { if (this.on !== me) return; await this.run(() => this.look(me)); setTimeout(again, 400); }; setTimeout(again, 400); }); }, n: 0, end() { this.on = 0; },
  async now() { const items = await clipboard.read(), types = items.flatMap(i => i.types); for (const h of HIDDEN) if (await clipboard.has(h).catch(() => false)) return { k: 'hidden' }; const img = types.includes('text/plain') ? null : items.find(i => i.types.includes('image/png')); if (img) { const b = Buffer.from(await (await img.getType('image/png')).arrayBuffer()); return { k: this.key('i', b), png: b }; } const s = await clipboard.readText(); return { k: s ? this.key('t', s) : '', text: s }; },
  async look(me) { const c = await this.now(); if (this.on !== me || !c.k || c.k === this.last) return; this.last = c.k; if (c.png) { if (c.png.length <= 12 << 20) tell('clip', { png: c.png }); } else if (c.text && c.text.length <= 2 << 20) tell('clip', { text: c.text }); },
  put(o) { const me = this.on; if (!me) return; return this.run(async () => { if (this.on !== me) return; if (typeof o.text === 'string' && o.text.length <= 2 << 20) await clipboard.writeText(o.text); else if (o.png) { const i = nativeImage.createFromBuffer(Buffer.from(o.png)), z = i.getSize(); if (i.isEmpty() || z.width * z.height > 50e6) return; await clipboard.write([new ClipboardItem({ 'image/png': new Blob([i.toPNG()], { type: 'image/png' }) })]); } this.last = (await this.now()).k; }); },
};

// ---- updates: looked for before anything else, so that a broken version still gets its repair
let upd = { state: 'idle' }; const setUpd = u => { upd = u; tell('update', u); };
const sysName = WIN ? 'windows' : 'linux', canUpdate = () => app.isPackaged && (WIN || !!process.env.APPIMAGE);
async function checkUpdate(byHand, early) {
  if (['downloading', 'installing'].includes(upd.state)) return upd; if (!canUpdate()) { setUpd({ state: 'cannot' }); return upd; } if (!byHand && !S.autoUpdate) return upd; setUpd({ state: 'checking' });
  try { const u = await update.look((a, b) => enet.fetch(a, b), VERSION, sysName); if (!u) { setUpd({ state: 'newest' }); return upd; } setUpd({ state: 'downloading', version: u.version, part: 0 }); let shownPart = 0; const f = await update.download((a, b) => enet.fetch(a, b), u.file, path.join(app.getPath('userData'), 'updates'), p => { if (p - shownPart > .01) { shownPart = p; setUpd({ state: 'downloading', version: u.version, part: p }); } });
    setUpd({ state: 'ready', version: u.version, file: f }); if (early && !host && !view) installUpdate(); } catch (e) { setUpd({ state: 'failed', why: e.message }); } return upd;
}
function installUpdate() { if (upd.state !== 'ready' || host || view) return; const f = upd.file; setUpd({ state: 'installing', version: upd.version }); quitting = true; setTimeout(() => { try { update.install(app, f); } catch (e) { quitting = false; setUpd({ state: 'failed', why: e.message }); } }, 700); }

// ---- what the window may ask for
const H = {
  state: () => ({ settings: shown(), signed: !!token, version: VERSION, update: upd, system: WIN ? 'windows' : LINUX ? 'linux' : 'other', wayland: WAYLAND, folder: inFolder(), test: !app.isPackaged && !!process.env.TOWLINE_TEST }),
  async signin(o) { const d = await api(o.make ? '/api/register' : '/api/login', { name: o.name, email: o.email, password: o.password, invite: o.invite, app: true, device: S.device }); S.email = d.user.email; keepToken(d.token); wantOnline = true; retry = 0; connect(); return d.user; },
  async signout() { wantOnline = false; stopHost(); drop(); try { await api('/api/logout', {}); } catch {} keepToken(''); return true; },
  online() { wantOnline = true; retry = 0; connect(); }, sig(m) { if (!['call', 'msg', 'ice', 'began', 'bye'].includes(m?.t)) return; send(m); },
  set(o) { const was = S.server; for (const k of PUBLIC) if (k in o && k !== 'email' && typeof o[k] === typeof DEFAULTS[k]) S[k] = o[k]; if (!/^https:\/\/[\w.-]+(:\d+)?$/.test(S.server) && !(!app.isPackaged && /^http:\/\/127\.0\.0\.1:\d+$/.test(S.server))) S.server = was; S.device = S.device.trim().slice(0, 40) || DEFAULTS.device; S.recents = S.recents.slice(0, 12); if (S.server !== was) { keepToken(''); wantOnline = false; drop(); tell('net', { state: 'out', why: 'The server was changed. Please sign in.' }); } save(); setTray(); if (app.isPackaged && WIN) app.setLoginItemSettings({ openAtLogin: S.atStart, args: ['--hidden'] }); if (LINUX) linuxStart(); return shown(); },
  screens: async () => { if (WAYLAND) return [{ n: 0, name: 'Chosen in the system’s window' }]; return screen.getAllDisplays().map((d, i) => ({ n: i, name: `Screen ${i + 1}`, size: `${Math.round(d.bounds.width * d.scaleFactor)} × ${Math.round(d.bounds.height * d.scaleFactor)}` })); },
  pick(n) { shot = { n: +n || 0 }; if (host) { host.display = shot.n; setRect(); } },
  async source() { if (!host || !shot) throw new Error('Not connected.'); const src = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }), d = screen.getAllDisplays()[shot.n]; const s = WAYLAND ? src[0] : src.find(x => d && x.display_id === String(d.id)) || src[shot.n] || src[0]; if (!s) throw new Error('No screen was chosen.'); return s.id; },
  hostStart(o) { startHost(o); return { wayland: WAYLAND }; }, hostStop() { stopHost(); }, viewStart(o) { view = { grab: false }; clip.begin(!!o.clipboard && S.clipboard); }, viewStop() { stopView(); }, grab(on) { if (view) view.grab = !!on; },
  clip(o) { if (view || host?.perms.clipboard) clip.put(o); }, full(on) { win.setFullScreen(!!on); }, front(quiet) { if (quiet) { win.showInactive(); win.moveTop(); win.flashFrame(true); return; } win.show(); win.focus(); win.flashFrame(true); if (LINUX) { win.setAlwaysOnTop(true); setTimeout(() => win?.setAlwaysOnTop(false), 1500); } },
  copy(s) { return clipboard.writeText(String(s).slice(0, 2000)); }, paste: async () => (await clipboard.readText()).slice(0, 2000),
  async pickFiles() { const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] }); const l = []; for (const p of r.filePaths) l.push(...await outbox.add(p)); return l; }, async addFiles(ps) { const l = []; for (const p of ps.slice(0, 500)) l.push(...await outbox.add(String(p))); return l; },
  readFile: (id, at, n) => outbox.read(id, at, n), sumFile: id => outbox.sum(id), dropOut: id => outbox.drop(id), mayTake() { if (!(view || host?.perms.files)) throw new Error('Files are not allowed.'); },
  async inBegin(id, name, size) { H.mayTake(); await inbox.begin(id, name, size); }, async inChunk(id, b) { return inbox.chunk(id, b); }, async inEnd(id, sum) { return path.basename(await inbox.end(id, sum)); }, inDrop: id => inbox.drop(id), openFolder() { shell.openPath(inFolder()); }, async chooseFolder() { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] }); if (r.filePaths[0]) { S.folder = r.filePaths[0]; save(); } return inFolder(); },
  async savePicture(b) { const p = path.join(inFolder(), `Screenshot ${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.png`); await fs.promises.writeFile(p, Buffer.from(b)); return path.basename(p); }, checkUpdate: () => checkUpdate(true), installUpdate, web(p) { if (/^\/[a-z]*$/.test(p)) shell.openExternal('https://towline.canyonlakelabs.com' + p); else if (p === 'source') shell.openExternal('https://github.com/Canyon-Lake-Labs/towline'); },
  admin: () => new Promise(ok => { if (!WIN) return ok(true); execFile('net', ['session'], { windowsHide: true }, e => ok(!e)); }), asAdmin() { if (!WIN || !app.isPackaged || host || view) return; spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Sleep 1; Start-Process -Verb RunAs -FilePath '${process.execPath.replace(/'/g, "''")}'`], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); quitting = true; app.quit(); },
};
function linuxStart() { const f = path.join(app.getPath('appData'), 'autostart', 'com.canyonlakelabs.Towline.desktop'); try { if (S.atStart && process.env.APPIMAGE) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `[Desktop Entry]\nType=Application\nName=Towline\nExec="${process.env.APPIMAGE}" --hidden\n`); } else fs.rmSync(f, { force: true }); } catch {} }
const fromWin = e => win && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame;
ipcMain.handle('do', async (e, k, ...a) => { if (!fromWin(e) || !Object.hasOwn(H, k)) throw new Error('no'); try { return { ok: await H[k](...a) }; } catch (x) { return { no: x.message }; } });
ipcMain.on('input', (e, m) => { if (fromWin(e) && helper && host?.perms.control && !host.paused && bar?.isVisible() && ['m', 'b', 'w', 'k', 'text', 'up'].includes(m?.t)) helper.postMessage(m); });   // no bar on the screen, no control
ipcMain.on('bar', (e, k, v) => { if (!bar || e.sender !== bar.webContents || !host) return; if (k === 'width' && v > 0) { const a = screen.getPrimaryDisplay().workArea, w = Math.min(a.width - 28, Math.max(320, v | 0)); bar.setBounds({ x: a.x + a.width - w - 14, y: a.y + 14, width: w, height: 46 }); } if (k === 'end') hostEnded('Disconnected by the other side'); if (k === 'pause') { host.paused = !host.paused; if (host.paused) helper?.postMessage({ t: 'up' }); bar.webContents.send('paused', host.paused); tell('paused', host.paused); } });

app.on('second-instance', () => { win?.show(); win?.focus(); });
app.whenReady().then(async () => {
  Menu.setApplicationMenu(null); if (!/^[0-9a-f]{64}$/.test(S.secret)) { S.secret = crypto.randomBytes(32).toString('hex'); save(); } if (S.token && await secretOk()) try { token = (await safeStorage.decryptStringAsync(Buffer.from(S.token, 'base64'))).result; } catch { S.token = ''; }
  session.defaultSession.setPermissionRequestHandler((wc, p, cb) => cb(wc === win?.webContents && ['media', 'display-capture', 'fullscreen', 'pointerLock'].includes(p))); session.defaultSession.setPermissionCheckHandler((wc, p) => wc === win?.webContents && ['media', 'display-capture', 'fullscreen', 'pointerLock'].includes(p));
  for (const k of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(k, () => { if (host) { drawEdges(); setRect(); tell('displays'); } });
  makeWindow(); setTray(); const first = checkUpdate(false, true); setInterval(() => checkUpdate(false), 4 * 3.6e6);
  win.webContents.on('did-finish-load', async () => { await Promise.race([first, new Promise(r => setTimeout(r, 6000))]); if (upd.state === 'installing') return; tell('go'); if (token) { wantOnline = true; connect(); } });
  if (process.env.TOWLINE_SMOKE === '1') setTimeout(() => { console.log('SMOKE ' + JSON.stringify({ version: VERSION, title: win?.getTitle(), update: upd.state })); quitting = true; app.exit(win ? 0 : 1); }, 9000);
  if (!app.isPackaged && process.env.TOWLINE_TEST) require('../test/hook.js')({ app, win: () => win, bar: () => bar, edges: () => edges, host: () => host, end: hostEnded, H });
});
app.on('before-quit', () => { quitting = true; if (host) hostEnded('Towline was closed'); if (view) stopView(); drop(); });
app.on('window-all-closed', () => app.quit());
