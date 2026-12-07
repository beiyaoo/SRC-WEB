'use strict';

 
 
 
function migrateChampions(value) {
  if (Array.isArray(value)) {
    return Object.fromEntries(['main','fun'].map(type=>[type,value.map(record=>({
      season:record.season,
      players:(record[type]||[]).map(player=>({...player})),
    }))]));
  }
  return value && typeof value==='object' ? value : {main:[],fun:[]};
}

module.exports={migrateChampions};
