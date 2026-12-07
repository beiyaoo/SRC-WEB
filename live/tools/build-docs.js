import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const escape = text => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inline = text => escape(text).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
const lines = fs.readFileSync(path.join(root, 'docs/API.md'), 'utf8').trim().split(/\r?\n/);
let html = '', code = null, table = false;
for (const line of lines) {
  if (line.startsWith('```')) { if (code) { html += `<pre class="api-snippet">${escape(code.join('\n'))}</pre>`; code = null; } else code = []; continue; }
  if (code) { code.push(line); continue; }
  if (line.startsWith('|')) {
    if (/^\|[\s|:-]+\|$/.test(line)) continue;
    const cells = line.slice(1, -1).split('|').map(s => s.trim());
    if (!table) { html += '<div class="table-wrap"><table><thead><tr>' + cells.map(c => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>'; table = true; }
    else html += '<tr>' + cells.map(c => `<td>${inline(c)}</td>`).join('') + '</tr>';
    continue;
  }
  if (table) { html += '</tbody></table></div>'; table = false; }
  if (line.startsWith('## ')) html += `<h2>${inline(line.slice(3))}</h2>`;
  else if (line.startsWith('# ')) html += `<h1>${inline(line.slice(2))}</h1>`;
  else if (line.trim()) html += `<p>${inline(line)}</p>`;
}
if (table) html += '</tbody></table></div>';
fs.writeFileSync(path.join(root, 'public/api-docs.html'), `<!doctype html><html lang="zh-CN" data-live-ui="docs" data-theme="dark"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>API 文档 · SRC Live</title><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/src-design.css?v=4"><link rel="stylesheet" href="/live-design.css?v=4"></head><body><header class="site-header"><div class="header-inner"><a class="brand" href="/">SRC LIVE</a><nav class="main-nav"><a class="nav-link" href="/">赛事直播</a><a class="nav-link" href="/admin">赛事管理</a><a class="nav-link active" href="/api-docs">API 文档</a></nav></div></header><main class="docs-layout">${html}</main><footer class="site-footer shell"><a href="/">← 返回赛事直播</a><a href="/admin">赛事管理</a></footer></body></html>`);
console.log('Updated public/api-docs.html from docs/API.md');
