import bridge from './site-bridge.cjs';
import {HttpError} from './validation.mjs';

export function createRosterPublication(rounds, {getLink, request = bridge.request, env = process.env} = {}) {
  function reference(roundId) {
    if (typeof roundId !== 'string' || !roundId || roundId.length > 100) throw new HttpError(400, '请选择本届报名');
    rounds.get(roundId);
    const link = getLink?.(roundId);
    if (link?.missing) throw new HttpError(409, '本届关联活动已移除，请先核对三站联动');
    return link?.source_id ? {sourceId: link.source_id} : {roundId};
  }
  function configuration() {
    if (!env.SRC_LIVE_INTERNAL_URL || !env.SRC_SITE_BRIDGE_KEY) throw new HttpError(503, 'Live 联动尚未配置，请通过整合启动器启动网站');
    try {
      const url = new URL(env.SRC_LIVE_INTERNAL_URL);
      if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password) throw Error();
    } catch { throw new HttpError(503, 'Live 联动地址配置不正确'); }
    return env.SRC_LIVE_INTERNAL_URL;
  }
  async function read(roundId) {
    const query = new URLSearchParams(reference(roundId));
    return request(configuration(), '/api/internal/site-roster-publication?' + query);
  }
  async function publish(roundId, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['revision', 'batchSize', 'teamIds'].includes(key))) throw new HttpError(400, '公布分队请求包含未知字段');
    if (typeof input.revision !== 'string' || !/^[a-f0-9]{64}$/.test(input.revision)) throw new HttpError(400, '请刷新公布分队状态后重试');
    if (![1, 4, 8].includes(input.batchSize)) throw new HttpError(400, '每次可公布 1、4 或 8 支队伍');
    if (input.teamIds !== undefined && (!Array.isArray(input.teamIds) || input.teamIds.length !== input.batchSize || new Set(input.teamIds).size !== input.teamIds.length || input.teamIds.some(id => typeof id !== 'string' || !/^(red|orange|yellow|green|cyan|blue|purple|pink)$/.test(id)))) throw new HttpError(400, '勾选的队伍数量须与本次公布数量一致');
    return request(configuration(), '/api/internal/site-roster-publication', {...reference(roundId), ...input});
  }
  return {read, publish};
}
