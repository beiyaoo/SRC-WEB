export const BROADCAST_SCENES = [
  { id: 'starting', name: '01 · SRC 开播等待' },
  { id: 'live', name: '02 · SRC 比赛直播' },
  { id: 'break', name: '03 · SRC 稍后回来' },
  { id: 'ending', name: '04 · SRC 感谢观看' },
];
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(n => n.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Native OBS scene-collection fields; no account, streaming key or audio-device settings.
export function buildSceneCollection(origin, eventId = '') {
  const base = new URL(origin);
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw Error('请使用 Live 网站的来源地址');
  if (eventId && !/^[a-z\d][a-z\d_-]{0,127}$/i.test(eventId)) throw Error('赛事标识不正确');
  const sources = [];
  for (const scene of BROADCAST_SCENES) {
    const sourceName = `SRC 画面 · ${scene.id}`;
    const sourceId = uuid();
    const url = new URL('/obs/scenes', base);
    url.searchParams.set('scene', scene.id);
    if (eventId) url.searchParams.set('event', eventId);
    sources.push({
      name: sourceName, uuid: sourceId, id: 'browser_source', versioned_id: 'browser_source',
      settings: { url: url.href, width: 1920, height: 1080, fps: 60, fps_custom: true,
        is_local_file: false, shutdown: true, restart_when_active: true, reroute_audio: false,
        css: 'body { background-color: rgba(0, 0, 0, 0); margin: 0; overflow: hidden; }' },
      mixers: 0, muted: true, enabled: true, volume: 1, balance: .5, sync: 0, flags: 0,
      filters: [], hotkeys: {}, private_settings: {},
    });
    sources.push({
      name: scene.name, uuid: uuid(), id: 'scene', versioned_id: 'scene',
      settings: { id_counter: 1, custom_size: false, items: [{
        name: sourceName, source_uuid: sourceId, id: 1, visible: true, locked: true,
        pos: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rot: 0, align: 5,
        bounds_type: 0, bounds_align: 0, bounds: { x: 0, y: 0 },
        crop_left: 0, crop_top: 0, crop_right: 0, crop_bottom: 0,
        scale_filter: 'disable', blend_method: 'default', blend_type: 'normal',
      }] }, mixers: 0, enabled: true, volume: 1, filters: [], hotkeys: {}, private_settings: {},
    });
  }
  return {
    name: 'SRC · 简洁直播场景 60FPS', current_scene: BROADCAST_SCENES[0].name,
    current_program_scene: BROADCAST_SCENES[0].name,
    scene_order: BROADCAST_SCENES.map(({ name }) => ({ name })),
    sources, groups: [], transitions: [], quick_transitions: [], saved_projectors: [],
    current_transition: 'Fade', transition_duration: 300,
    preview_locked: false, scaling_enabled: false,
    migration_resolution: { x: 1920, y: 1080 },
  };
}
