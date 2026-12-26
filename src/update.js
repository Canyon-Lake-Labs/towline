// SPDX-License-Identifier: LicenseRef-CLL-RCP-NET-A3C-1.0
// Copyright (c) 2026 Canyon Lake Labs.
// Updates: the newest version is looked up, downloaded, checked and installed.
// The list of files is signed with Canyon Lake Labs' own key. Someone who takes over the GitHub account still can't push an update.
'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { spawn } = require('node:child_process');
const PUB = fs.readFileSync(path.join(__dirname, 'update.pub'), 'utf8'), REPO = 'Canyon-Lake-Labs/towline';
const parts = v => { const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v); if (!m) throw new Error('version'); return m.slice(1).map(Number); };
function newer(a, b) { const x = parts(a), y = parts(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; }
function checkManifest(text, sig, pub = PUB) {
  if (!crypto.verify(null, Buffer.from(text), pub, Buffer.from(String(sig).trim(), 'base64'))) throw new Error('The update’s signature is wrong.');
  const m = JSON.parse(text); if (m.app !== 'towline') throw new Error('Not an update for Towline.'); parts(m.version); return m;
}
async function look(fetch, current, system) {                         // -> { version, file } or null
  const get = async u => { const r = await fetch(u, { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'towline', Accept: 'application/vnd.github+json' } }); if (!r.ok) throw new Error('HTTP ' + r.status); return r; };
  const list = await (await get(`https://api.github.com/repos/${REPO}/releases?per_page=10`)).json();
  const best = list.filter(r => !r.draft && /^v\d+\.\d+\.\d+$/.test(r.tag_name) && r.assets.some(a => a.name === 'towline-update.json.sig')).map(r => r.tag_name.slice(1)).sort((a, b) => newer(a, b) ? -1 : 1)[0];
  if (!best || !newer(best, current)) return null; const base = `https://github.com/${REPO}/releases/download/v${best}/`;
  const text = await (await get(base + 'towline-update.json')).text(), m = checkManifest(text, await (await get(base + 'towline-update.json.sig')).text());
  if (m.version !== best || !newer(m.version, current)) return null; const f = m.files[system]; if (!f || !/^[\w.-]+$/.test(f.name)) return null; return { version: m.version, file: { ...f, url: base + f.name } };
}
async function download(fetch, f, dir, progress) {
  fs.mkdirSync(dir, { recursive: true }); const to = path.join(dir, f.name), part = to + '.part', h = crypto.createHash('sha512'), out = fs.createWriteStream(part, { mode: 0o755 }); let n = 0;
  try {
    const r = await fetch(f.url, { signal: AbortSignal.timeout(20 * 60000) }); if (!r.ok) throw new Error('HTTP ' + r.status);
    for await (const b of r.body) { n += b.length; if (n > f.size) throw new Error('The update has the wrong size.'); h.update(b); if (!out.write(b)) await new Promise(ok => out.once('drain', ok)); progress?.(n / f.size); }
    await new Promise((ok, no) => out.end(e => e ? no(e) : ok())); if (n !== f.size || h.digest('hex') !== f.sha512) throw new Error('The update arrived damaged.');
    fs.renameSync(part, to); return to;
  } catch (e) { out.destroy(); fs.rmSync(part, { force: true }); throw e; }
}
function install(app, file) {
  if (process.platform === 'win32') { spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref(); app.exit(0); return; }
  const me = process.env.APPIMAGE; if (!me) throw new Error('Only the AppImage updates itself.');
  const next = me + '.new'; fs.copyFileSync(file, next); fs.chmodSync(next, 0o755); fs.renameSync(next, me); fs.rmSync(file, { force: true });
  const env = { ...process.env, APPIMAGE_EXIT_AFTER_INSTALL: undefined }; delete env.APPIMAGE; delete env.APPDIR; delete env.OWD; spawn(me, process.argv.slice(1).filter(a => a !== '--updated').concat('--updated'), { detached: true, stdio: 'ignore', env }).unref(); app.exit(0);
}
module.exports = { newer, checkManifest, look, download, install };
