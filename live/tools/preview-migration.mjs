import fs from 'node:fs';
import path from 'node:path';
import { FORMAT } from '../public/catalog.js';

 
const file = path.resolve(process.argv[2] || process.env.SRC_DATA_FILE || path.join(import.meta.dirname, '../data/leaderboard.json'));
const manifestFile = file + '.events.json';
const manifest = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : { entries: [{ legacy: true }] };
const events = manifest.entries.map(entry => {
  if (!entry.legacy && !/^[a-f0-9-]{36}$/.test(entry.id)) throw Error('旧联赛 ID 无效');
  const source = entry.legacy ? file : path.join(path.dirname(file), 'leagues', entry.id + '.json');
  const data = JSON.parse(fs.readFileSync(source, 'utf8'));
  const t = data.event.tournament;
  const teams = [...new Set(data.players.map(p => p.team).filter(Boolean))];
  return {
    name: data.event.name, players: data.players.length,
    scoreMigration: data.event.format === FORMAT && (t?.scoreSchema || 0) < 2,
    personalReviewRequired: t?.phase === 'archived' && (t?.scoreSchema || 0) < 2 && data.players.length > 0,
    missingTeamResults: t?.phase === 'archived'
      ? teams.filter(name => !Object.hasOwn(t.archivedTeamScores || {}, name)).length
      : (t?.rounds || []).reduce((sum, round) => sum + teams.filter(name => !Object.hasOwn(round.teamScores || {}, name)).length, 0),
  };
});
console.log(JSON.stringify({ readOnly: true, databaseAlreadyExists: fs.existsSync(path.join(path.dirname(file), 'live.sqlite')), events }, null, 2));
