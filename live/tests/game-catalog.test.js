import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Leagues} from '../server/leagues.js';
import {availableGames} from '../public/tournament.js';

test('Stored leagues gain the new games while preserving edits and rounds',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'src-live-catalog-'));
  const leagues=new Leagues(path.join(folder,'store.json'));
  t.after(()=>{for(const store of leagues.stores.values())clearTimeout(store._saveTimer);leagues.storage.db.close();fs.rmSync(folder,{recursive:true,force:true});});
  const store=leagues.get(leagues.activeId,true);
  const saved=store.event.tournament;
  saved.games=saved.games.filter(game=>!['star-battle','parkour-temple'].includes(game.id));
  saved.games[0].name='Custom party';saved.games[0].gameId='custom_party';
  saved.rounds=[{number:1,gameId:saved.games[0].id,scores:{player:42},completedAt:100}];
  const previous=structuredClone(saved);store.markDirty();store.saveNow();
  leagues.attach(store,store.event.id);
  assert.deepEqual(saved.games.filter(game=>!['star-battle','parkour-temple'].includes(game.id)),previous.games);
  assert.deepEqual(saved.rounds,previous.rounds);
  assert.equal(saved.games.length,13);
  assert.ok(availableGames(saved).some(game=>game.id==='star-battle'));
  assert.ok(availableGames(saved).some(game=>game.id==='parkour-temple'));
  const data=structuredClone(saved);leagues.attach(store,store.event.id);
  assert.deepEqual(store.event.tournament,data);
  const restored=leagues.storage.read(store.dataFile);
  assert.equal(restored.event.tournament.games.length,13);
});
