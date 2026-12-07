import {createPrivateKey, createPublicKey, sign, verify as verifySignature} from 'node:crypto';
import {HttpError} from './validation.mjs';

const API_ORIGIN = 'https://api.bot.qq.com';
const RESPONSE_LIMIT = 256 * 1024;
const IMAGE_LIMIT = 5 * 1024 * 1024;
const TIMEOUT_MS = 8000;
const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;
const safeError = Symbol('safe QQ error');
const isIdentifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

function failure(status, message, code) {
  const error = new HttpError(status, message);
  error[safeError] = true;
  if (code !== undefined) error.code = code;
  return error;
}

export function readQqBotConfig(env = process.env) {
  if (env.QQ_BOT_ENABLED !== 'true') {
    if (env.QQ_BOT_ENABLED && env.QQ_BOT_ENABLED !== 'false') throw failure(500, 'QQ 机器人启用设置无效');
    return null;
  }
  const value = name => typeof env[name] === 'string' ? env[name].trim() : '';
  const appId = value('QQ_BOT_APP_ID'), secret = value('QQ_BOT_SECRET');
  const adminGroupId = value('QQ_BOT_ADMIN_GROUP_ID'), targetGroupId = value('QQ_BOT_TARGET_GROUP_ID');
  const roundId = value('QQ_BOT_ROUND_ID');
  const admins = value('QQ_BOT_ADMIN_OPENIDS').split(',').map(item => item.trim());
  if (!/^\d{1,32}$/.test(appId) || !/^[\x21-\x7e]{1,256}$/.test(secret) ||
      ![adminGroupId, targetGroupId, roundId].every(isIdentifier) || admins.length > 100 || !admins.every(isIdentifier)) {
    throw failure(500, 'QQ 机器人配置不完整或格式不正确');
  }
  return {appId, secret, adminGroupId, targetGroupId, roundId, adminOpenids: new Set(admins)};
}

function identifier(value) {
  if (!isIdentifier(value)) throw failure(400, 'QQ 群标识格式不正确');
  return value;
}

function replyFields({msgId, msgSeq = 1} = {}) {
  if (msgId === undefined) return {};
  if (typeof msgId !== 'string' || !/^[\x21-\x7e]{1,2048}$/.test(msgId) ||
      !Number.isSafeInteger(msgSeq) || msgSeq < 1 || msgSeq > 1000000000) {
    throw failure(400, 'QQ 回复消息参数不正确');
  }
  return {msg_id: msgId, msg_seq: msgSeq};
}

function contentText(content) {
  if (typeof content !== 'string' || !content.trim() || content.length > 20000 || content.includes('\0')) {
    throw failure(400, 'QQ 消息内容为空或过长');
  }
  return content;
}

function platformCode(data) {
  for (const field of ['err_code', 'code']) {
    const value = data?.[field];
    if (value === undefined || value === null || value === 0 || value === '0') continue;
    if ((typeof value === 'number' || (typeof value === 'string' && /^\d{1,12}$/.test(value))) && Number.isSafeInteger(Number(value))) return Number(value);
    return -1;
  }
  return 0;
}

function platformFailure(code, tokenRequest) {
  let message = tokenRequest ? 'QQ 机器人身份验证失败' : 'QQ 官方接口调用失败';
  if (!tokenRequest) {
    if ([304003, 40054010].includes(code)) message = 'QQ 平台限制发送该链接，请检查机器人链接权限或更换报名链接';
    if (code === 304019) message = 'QQ 比赛群今日 @全体次数已用尽，请改为不 @全体或次日再发布';
    if (code === 11282) message = 'QQ 机器人需要设为比赛群管理员，请由群主设置后再发布';
    if ([11253, 40034105].includes(code)) message = 'QQ 机器人没有发布权限，请检查平台权限与群主动消息设置';
    if ([22009, 40034100, 40034128].includes(code)) message = 'QQ 消息发送频率或回复次数受限，请稍后重试';
    if ([304103, 40034005].includes(code)) message = 'QQ 回复消息已过期，请重新发送指令';
    if ([40034101, 40054003].includes(code)) message = 'QQ 机器人尚未加入目标群';
    if ([850018, 40054002].includes(code)) message = 'QQ 机器人在目标群被禁言';
  }
  return failure(502, `${message}（错误码 ${code}）`, code);
}

async function boundedJson(response) {
  const declaredLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > RESPONSE_LIMIT) throw failure(502, 'QQ 官方接口响应过大');
  if (!response.body?.getReader) throw failure(502, 'QQ 官方接口响应异常');
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > RESPONSE_LIMIT) {
        await reader.cancel().catch(() => {});
        throw failure(502, 'QQ 官方接口响应过大');
      }
      chunks.push(Buffer.from(part.value));
    }
  } finally { reader.releaseLock(); }
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch { throw failure(502, 'QQ 官方接口响应异常'); }
}

export function createQqApi(config, {fetchImpl = fetch, clock = Date.now} = {}) {
  let accessToken = '', expiresAt = 0, tokenRequest;

  async function request(path, body, token, isTokenRequest = false) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(failure(504, 'QQ 官方接口请求超时，请核实发送结果后再重试'));
      }, TIMEOUT_MS);
    });
    try {
      return await Promise.race([timeout, (async () => {
        const headers = {'Content-Type': 'application/json; charset=utf-8'};
        if (token) headers.Authorization = `QQBot ${token}`;
        const response = await fetchImpl(API_ORIGIN + path, {
          method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: controller.signal,
        });
        if (response.status >= 300 && response.status < 400) throw failure(502, 'QQ 官方接口返回了不允许的重定向');
        const data = await boundedJson(response);
        const code = platformCode(data);
        if (code) throw platformFailure(code, isTokenRequest);
        if (!response.ok) throw platformFailure(Number.isInteger(response.status) ? response.status : -1, isTokenRequest);
        return data;
      })()]);
    } catch (error) {
      if (error?.[safeError]) throw error;
      throw failure(502, 'QQ 官方接口连接失败，请核实发送结果后再重试');
    } finally { clearTimeout(timer); }
  }

  function getToken() {
    if (accessToken && clock() < expiresAt - 60000) return Promise.resolve(accessToken);
    if (tokenRequest) return tokenRequest;
    tokenRequest = (async () => {
      const result = await request('/app/getAppAccessToken', {appId: config.appId, clientSecret: config.secret}, null, true);
      const seconds = Number(result.expires_in);
      if (typeof result.access_token !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(result.access_token) ||
          !Number.isFinite(seconds) || seconds <= 0 || seconds > 86400) throw failure(502, 'QQ 机器人凭证响应异常');
      accessToken = result.access_token;
      expiresAt = clock() + seconds * 1000;
      return accessToken;
    })().finally(() => { tokenRequest = undefined; });
    return tokenRequest;
  }

  async function post(groupId, endpoint, body) {
    const group = identifier(groupId);
    return request(`/v2/groups/${group}/${endpoint}`, body, await getToken());
  }

  return {
    sendText(groupId, content, options) {
      return post(groupId, 'messages', {msg_type: 0, content: contentText(content), ...replyFields(options)});
    },
    sendMarkdown(groupId, content, options) {
      return post(groupId, 'messages', {msg_type: 2, markdown: {content: contentText(content)}, ...replyFields(options)});
    },
    async uploadImage(groupId, bytes) {
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > IMAGE_LIMIT) throw failure(400, 'QQ 分队图片需为 5MB 以内的图片');
      const result = await post(groupId, 'files', {
        file_type: 1, file_name: 'src-teams.png', file_data: Buffer.from(bytes).toString('base64'), srv_send_msg: false,
      });
      if (typeof result.file_info !== 'string' || !result.file_info || result.file_info.length > 200000 || /[\x00-\x1f]/.test(result.file_info)) throw failure(502, 'QQ 图片上传响应异常');
      return result.file_info;
    },
    sendImage(groupId, fileInfo, options) {
      if (typeof fileInfo !== 'string' || !fileInfo || fileInfo.length > 200000 || /[\x00-\x1f]/.test(fileInfo)) throw failure(400, 'QQ 图片文件信息无效');
      return post(groupId, 'messages', {msg_type: 7, media: {file_info: fileInfo}, ...replyFields(options)});
    },
  };
}

function header(headers, name) {
  if (typeof headers?.get === 'function') return headers.get(name);
  if (!headers || typeof headers !== 'object') return null;
  const key = Object.keys(headers).find(key => key.toLowerCase() === name);
  return key && typeof headers[key] === 'string' ? headers[key] : null;
}

export function createQqWebhookSecurity(config, {clock = Date.now} = {}) {
  const secretBytes = Buffer.from(config.secret, 'utf8');
  if (!secretBytes.length || secretBytes.length > 256) throw failure(500, 'QQ 机器人密钥设置无效');
  const seed = Buffer.alloc(32);
  for (let offset = 0; offset < seed.length; offset++) seed[offset] = secretBytes[offset % secretBytes.length];
  const privateKey = createPrivateKey({key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8'});
  const publicKey = createPublicKey(privateKey);
  return {
    challenge(payload, headers) {
      if (header(headers, 'x-bot-appid') !== config.appId) throw failure(403, 'QQ 回调身份校验失败');
      const data = payload?.d;
      // Challenges and ordinary callbacks share a signing key and the same
      // timestamp+body construction. A challenge must never sign a JSON body:
      // otherwise it would let anyone mint authenticated command callbacks.
      if (payload?.op !== 13 || !data || typeof data.plain_token !== 'string' ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(data.plain_token) || typeof data.event_ts !== 'string' || !/^\d{10}$/.test(data.event_ts)) {
        throw failure(400, 'QQ 回调验证数据无效');
      }
      return {plain_token: data.plain_token, signature: sign(null, Buffer.from(data.event_ts + data.plain_token), privateKey).toString('hex')};
    },
    verify(rawBody, headers) {
      if (header(headers, 'x-bot-appid') !== config.appId) return false;
      const timestamp = header(headers, 'x-signature-timestamp'), signature = header(headers, 'x-signature-ed25519');
      if (typeof timestamp !== 'string' || !/^\d{1,16}$/.test(timestamp) || typeof signature !== 'string' || !/^[a-f0-9]{128}$/i.test(signature)) return false;
      const milliseconds = Number(timestamp) * 1000;
      if (!Number.isSafeInteger(milliseconds) || Math.abs(clock() - milliseconds) > SIGNATURE_WINDOW_MS) return false;
      if (!(typeof rawBody === 'string' || rawBody instanceof Uint8Array)) return false;
      const body = Buffer.from(rawBody);
      if (!body.byteLength || body.byteLength > 1024 * 1024) return false;
      try { return verifySignature(null, Buffer.concat([Buffer.from(timestamp), body]), publicKey, Buffer.from(signature, 'hex')); }
      catch { return false; }
    },
  };
}
