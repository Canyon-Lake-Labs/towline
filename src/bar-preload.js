// SPDX-License-Identifier: LicenseRef-CLL-RCP-NET-A3C-1.0
// Copyright (c) 2026 Canyon Lake Labs.
'use strict';
const { ipcRenderer } = require('electron');
addEventListener('DOMContentLoaded', () => {
  const $ = i => document.getElementById(i); $('end').onclick = () => ipcRenderer.send('bar', 'end'); $('pause').onclick = () => ipcRenderer.send('bar', 'pause');
  ipcRenderer.on('who', (_, w) => { $('person').textContent = `${w.name} ${w.email}`; $('who').title = `${w.name} ${w.email} Is Connected!`; $('pause').hidden = !w.control; document.fonts.ready.then(() => ipcRenderer.send('bar', 'width', Math.ceil($('person').scrollWidth + $('is').offsetWidth + $('end').offsetWidth + $('pause').offsetWidth + 60))); }); ipcRenderer.on('paused', (_, p) => { $('pause').textContent = p ? 'Allow Control' : 'Pause Control'; });
});
