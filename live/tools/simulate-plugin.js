#!/usr/bin/env node


import process from 'node:process';

 

function parseArgs(argv) {
  const out = { players: 24, interval: 1200, url: 'http://127.0.0.1:8787', key: 'src-dev-key', seed: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--players' || a === '-p') out.players = Number(next()) || out.players;
    else if (a === '--interval' || a === '-i') out.interval = Number(next()) || out.interval;
    else if (a === '--url' || a === '-u') out.url = String(next()).replace(/\/+$/, '');
    else if (a === '--key' || a === '-k') out.key = String(next());
    else if (a === '--seed') out.seed = true;
    else if (a === '--event') out.eventId = String(next());
    else if (a === '--help' || a === '-h') {
      console.log(`
用法: node tools/simulate-plugin.js [选项]

  -p, --players <n>    模拟玩家数量 (默认 24)
  -i, --interval <ms>  上报间隔毫秒 (默认 1200)
  -u, --url <url>      服务端地址 (默认 http://127.0.0.1:8787)
  -k, --key <key>      API 密钥 (默认 src-dev-key)
      --seed           先 clean 掉榜单再重新开始
      --event <id>     指定联赛 ID（推荐填写）
`);
      process.exit(0);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const INGEST = `${args.url}/api/v1/ingest`;

 

const NAMES = [
  'Steve', 'Alex', 'Herobrine', 'Notch', 'Dream', 'Technoblade', 'Ph1LzA', 'Grian',
  'MumboJumbo', 'TommyInnit', 'Wilbur', 'Ranboo', 'Tubbo', 'Fundy', 'Sapnap', 'GeorgeNotFound',
  'KarlJacobs', 'Quackity', 'Skeppy', 'BadBoyHalo', 'CaptainSparklez', 'DanTDM', 'SkyDoesMC', 'AntVenom',
  'Etho', 'BdoubleO100', 'Keralis', 'iskall85', 'Stressmonster', 'FalseSymmetry', 'Rendog', 'Docm77',
  'Xisumavoid', 'ImpulseSV', 'TangoTek', 'Zedaph', 'Cubfan135', 'Welsknight', 'JoeHills', 'Cleo',
];

const TEAMS = ['红队', '蓝队', '黄队', '绿队', '紫队', '橙队'];

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[rand(0, arr.length - 1)];

const roster = NAMES.slice(0, Math.max(1, Math.min(args.players, NAMES.length))).map((name, i) => ({
  name,
  team: TEAMS[i % TEAMS.length],
  online: true,
  score: 0,
  kills: 0,
  deaths: 0,
  blocks: 0,
  playtime: 0,
}));

 

async function post(payload) {
  const res = await fetch(INGEST, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${args.key}` },
    body: JSON.stringify({ ...payload, ...(args.eventId ? { eventId: args.eventId } : {}) }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} ${text.slice(0, 160)}`);
  }
  return res.json();
}

async function seed() {
   

  const players = roster.map((p) => ({
    name: p.name,
    team: p.team,
    online: true,
    score: rand(200, 900),
    stats: { kills: rand(1, 8), deaths: rand(0, 4), blocks: rand(50, 400), playtime: rand(600, 4200) },
  }));
  const r = await post({ replace: true, event: { status: 'live' }, players });
  console.log(`  已写入 ${r.changed} 名初始玩家`);
}

 

let ticks = 0;
let sent = 0;
let failures = 0;

async function tick() {
  ticks += 1;

   
  const count = rand(1, Math.max(2, Math.round(roster.length / 6)));
  const chosen = new Set();
  while (chosen.size < count) chosen.add(pick(roster));

  const players = [];
  for (const p of chosen) {
    if (!p.online) continue;

    const roll = Math.random();
    const entry = { name: p.name, team: p.team, statsDelta: {} };

    if (roll < 0.62) {
       
      const gain = rand(40, 180);
      entry.delta = gain;
      entry.statsDelta.kills = 1;
      p.kills += 1;
      p.score += gain;
    } else if (roll < 0.82) {
       
      const blocks = rand(8, 60);
      entry.delta = Math.round(blocks * 0.6);
      entry.statsDelta.blocks = blocks;
      p.blocks += blocks;
      p.score += entry.delta;
    } else if (roll < 0.94) {
       
      const loss = -rand(20, 90);
      entry.delta = loss;
      entry.statsDelta.deaths = 1;
      p.deaths += 1;
      p.score += loss;
    } else {
       
      entry.delta = rand(3, 15);
      p.score += entry.delta;
    }

    const seconds = Math.round(args.interval / 1000);
    entry.statsDelta.playtime = seconds;
    p.playtime += seconds;
    players.push(entry);
  }

   
  if (ticks % 17 === 0 && roster.length > 3) {
    const p = pick(roster);
    p.online = !p.online;
    players.push({ name: p.name, online: p.online });
  }

  if (!players.length) return;

  try {
    const r = await post({ event: { status: 'live' }, players });
    sent += 1;
    failures = 0;
    const parts = players
      .filter((x) => x.delta !== undefined)
      .map((x) => `${x.name} ${x.delta > 0 ? '+' : ''}${x.delta}`);
    process.stdout.write(
      `\r  第 ${String(ticks).padStart(4)} 轮 · 累计 ${sent} 次上报 · v${r.version} · ${parts.slice(0, 3).join('  ')}${' '.repeat(18)}`,
    );
  } catch (err) {
    failures += 1;
    process.stdout.write(`\r  ⚠ 上报失败(${failures}): ${err.message}${' '.repeat(20)}\n`);
    if (failures >= 5) {
      console.error('\n  连续 5 次失败，请确认服务端已启动、地址与密钥正确。');
      process.exit(1);
    }
  }
}

async function main() {
  console.log('');
  console.log('  模拟 Minecraft 插件 → 目标: ' + args.url);
  console.log(`  玩家 ${roster.length} 名 · 每 ${args.interval}ms 上报一次 · 密钥 ${args.key}`);
  console.log('');

   
  for (let i = 0; i < 12; i += 1) {
    try {
      const res = await fetch(`${args.url}/api/v1/health`);
      if (res.ok) break;
    } catch {   }
    if (i === 11) {
      console.error('  无法连接服务端，请先运行: node server/server.js');
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  if (args.seed) await seed();

  await tick();
  const timer = setInterval(tick, args.interval);

  const stop = () => {
    clearInterval(timer);
    process.stdout.write('\n\n  已停止模拟。\n\n');
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  console.error('  启动失败:', err.message);
  process.exit(1);
});
