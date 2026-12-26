// SPDX-License-Identifier: LicenseRef-CLL-RCP-NET-A3C-1.0
// Copyright (c) 2026 Canyon Lake Labs.
// Files that arrive: only into the download folder, never over an existing file, checked, and never opened.
'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const BAD = /^(con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$|clock\$)(\.|$)/i, MAX = 50 * 2 ** 30;
function cleanName(s) { s = String(s).normalize('NFC').replace(/[\p{C}<>:"/\\|?*]/gu, '_').replace(/^\s+|[. ]+$/g, ''); if (!s || /^\.+$/.test(s)) s = 'file'; if (BAD.test(s)) s = '_' + s; if (s.length > 120) { const e = path.extname(s).slice(0, 12); s = s.slice(0, 120 - e.length) + e; } return s; }
const cleanPath = s => String(s).split(/[\\/]+/).filter(x => x && x !== '.' && x !== '..').slice(-12).map(cleanName);
function free(dir, name) { const e = path.extname(name), b = name.slice(0, name.length - e.length); for (let i = 0; i < 10000; i++) { const p = path.join(dir, i ? `${b} (${i})${e}` : name); if (!fs.existsSync(p)) return p; } throw new Error('Too many files with this name.'); }
class Inbox {
  constructor(root) { this.root = root; this.open = new Map(); }
  async begin(id, name, size) {
    if (this.open.has(id) || this.open.size >= 8) throw new Error('Too many files at once.'); if (!Number.isSafeInteger(size) || size < 0 || size > MAX) throw new Error('The file is too big.');
    const p = cleanPath(name); if (!p.length) p.push('file'); const dir = path.join(this.root(), ...p.slice(0, -1)); await fs.promises.mkdir(dir, { recursive: true });
    const real = await fs.promises.realpath(dir), root = await fs.promises.realpath(this.root()); if (real !== root && !real.startsWith(root + path.sep)) throw new Error('Bad folder.');
    const s = await fs.promises.statfs(dir); if (s.bavail * s.bsize < size + 2 ** 28) throw new Error('Not enough free space.');
    const part = path.join(dir, `.towline-${crypto.randomBytes(6).toString('hex')}.part`), fh = await fs.promises.open(part, 'wx', 0o600); this.open.set(id, { fh, part, dir, name: p.at(-1), size, n: 0, h: crypto.createHash('sha256') });
  }
  async chunk(id, b) { const f = this.open.get(id); if (!f) throw new Error('No such file.'); b = Buffer.from(b); if (f.n + b.length > f.size) { await this.drop(id); throw new Error('The file is longer than announced.'); } f.h.update(b); await f.fh.write(b, 0, b.length, f.n); f.n += b.length; return f.n; }
  async end(id, sum) {
    const f = this.open.get(id); if (!f) throw new Error('No such file.'); this.open.delete(id); await f.fh.close(); if (f.n !== f.size || f.h.digest('hex') !== sum) { await fs.promises.rm(f.part, { force: true }); throw new Error('The file arrived damaged.'); }
    const to = free(f.dir, f.name); await fs.promises.rename(f.part, to); await fs.promises.chmod(to, 0o644).catch(() => {});
    if (process.platform === 'win32') await fs.promises.writeFile(to + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n').catch(() => {});   // Windows then warns before it runs, as for any download
    return to;
  }
  async drop(id) { const f = this.open.get(id); if (!f) return; this.open.delete(id); await f.fh.close().catch(() => {}); await fs.promises.rm(f.part, { force: true }); }
  async dropAll() { for (const id of [...this.open.keys()]) await this.drop(id); }
}
class Outbox {
  constructor() { this.f = new Map(); this.n = 0; }
  async add(p, base = path.dirname(p), depth = 0, list = []) {           // a folder goes with everything in it; links are left out
    const s = await fs.promises.lstat(p); if (list.length >= 2000) throw new Error('More than 2000 files. Please put them in a ZIP file first.');
    if (s.isDirectory() && depth < 12) for (const x of (await fs.promises.readdir(p)).sort()) await this.add(path.join(p, x), base, depth + 1, list);
    else if (s.isFile()) { const id = ++this.n; this.f.set(id, { p, size: s.size, h: crypto.createHash('sha256') }); list.push({ id, name: path.relative(base, p).split(path.sep).join('/'), size: s.size }); } return list;
  }
  async read(id, at, n) { const f = this.f.get(id); if (!f) throw new Error('No such file.'); f.fh ||= await fs.promises.open(f.p, 'r'); const b = Buffer.alloc(Math.min(n, 1 << 20)); const { bytesRead } = await f.fh.read(b, 0, b.length, at); f.h.update(b.subarray(0, bytesRead)); return b.subarray(0, bytesRead); }
  async sum(id) { const f = this.f.get(id); const d = f.h.digest('hex'); await this.drop(id); return d; }
  async drop(id) { const f = this.f.get(id); this.f.delete(id); await f?.fh?.close().catch(() => {}); }
}
module.exports = { cleanName, cleanPath, Inbox, Outbox };
