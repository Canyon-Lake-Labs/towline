// SPDX-License-Identifier: LicenseRef-CLL-RCP-NET-A3C-1.0
// Copyright (c) 2026 Canyon Lake Labs.
'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('tow', {
  do: async (k, ...a) => { const r = await ipcRenderer.invoke('do', k, ...a); if (r.no !== undefined) throw new Error(r.no); return r.ok; },
  input: m => ipcRenderer.send('input', m), on: f => ipcRenderer.on('ev', (_, k, v) => f(k, v)), pathOf: f => webUtils.getPathForFile(f),
});
