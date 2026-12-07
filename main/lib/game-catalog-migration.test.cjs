'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {migrateGameCatalog}=require('./game-catalog-migration.cjs');
const {defaults}=require('./content');
function fixture(t){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'src-game-catalog-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const file=path.join(folder,'site.json'),content=defaults();
  content.games=content.games.filter(game=>!['star-battle','parkour-temple'].includes(game.slug));
  const config={content,champions:[{name:'Saved champion'}],links:{resourcePack:{archiveName:'Saved archive'}}};
  fs.writeFileSync(file,JSON.stringify(config));
  return {file,config};
}
test('Existing content, champions and edits survive the catalog upgrade',t=>{
  const {file,config}=fixture(t);
  config.content.games[0].name='Custom game name';
  fs.writeFileSync(file,JSON.stringify(config));
  assert.equal(migrateGameCatalog(file),true);
  const saved=JSON.parse(fs.readFileSync(file));
  assert.deepEqual(saved.content.games.filter(game=>!['star-battle','parkour-temple'].includes(game.slug)),config.content.games);
  assert.deepEqual(saved.champions,config.champions);
  assert.deepEqual(saved.links,config.links);
  assert.equal(saved.content.games.length,13);
  assert.equal(migrateGameCatalog(file),false);
});
test('Completed upgrades respect later edits and removals',t=>{
  const {file}=fixture(t);migrateGameCatalog(file);
  const saved=JSON.parse(fs.readFileSync(file));
  saved.content.games=saved.content.games.filter(game=>game.slug!=='star-battle');
  saved.content.games.find(game=>game.slug==='parkour-temple').name='Custom temple';
  fs.writeFileSync(file,JSON.stringify(saved));
  assert.equal(migrateGameCatalog(file),false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),saved);
});
test('Existing entries are retained without duplication',t=>{
  const {file,config}=fixture(t);
  const entry=defaults().games.find(game=>game.slug==='star-battle');
  config.content.games.push({...entry,name:'Existing star game',published:false});
  fs.writeFileSync(file,JSON.stringify(config));migrateGameCatalog(file);
  const games=JSON.parse(fs.readFileSync(file)).content.games;
  assert.equal(games.filter(game=>game.slug==='star-battle').length,1);
  assert.equal(games.find(game=>game.slug==='star-battle').name,'Existing star game');
  assert.equal(games.find(game=>game.slug==='star-battle').published,false);
});
