#!/usr/bin/env node


import process from 'node:process';
import fs from 'node:fs';
import path from 'node:path';
import config from '../server/config.js';

const argv = process.argv.slice(2);
const get = (flag, fallback) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const url = get('--url', 'http://127.0.0.1:8787').replace(/\/+$/, '');
const keyFile = path.join(path.dirname(config.dataFile), 'admin-key.txt');
const key = get('--key', process.env.SRC_ADMIN_KEY || (fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').trim() : ''));
if (!key) throw new Error('请设置 SRC_ADMIN_KEY 或传入 --key 管理密钥');
const eventId = get('--event', '');
const keepEvent = !argv.includes('--all');

const res = await fetch(`${url}/api/v1/reset`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
  body: JSON.stringify({ keepEvent, ...(eventId ? { eventId } : {}) }),
}).catch((err) => {
  console.error(`  连接失败: ${err.message}\n  请确认服务端已启动。`);
  process.exit(1);
});

if (!res.ok) {
  console.error(`  重置失败: HTTP ${res.status} ${await res.text()}`);
  process.exit(1);
}
console.log(`  榜单已清空（${keepEvent ? '保留赛事信息' : '含赛事信息'}）:`);
console.log(' ', await res.text());
