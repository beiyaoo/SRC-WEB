// This projection never publishes an event or changes the competition/player store.
export function teamTemplateRosters(stores) {
  return {rounds: [...stores.values()].filter(store => !store.event.siteLink?.missing).slice(0, 50).map(store => ({
    id: store.event.id,
    name: store.event.name,
    status: store.event.published ? 'published' : 'draft',
    players: [...store.players.values()].slice(0, 512).filter(player => /^[A-Za-z0-9_]{1,16}$/.test(player.name || '') && typeof player.team === 'string' && player.team.trim()).map(player => ({name: player.name, uuid: player.id, team: player.team.trim().slice(0, 80)})),
  }))};
}
