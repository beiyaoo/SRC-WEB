import fs from 'node:fs';
import path from 'node:path';
import { isIPv4 } from 'node:net';
import { createHash } from 'node:crypto';
import storage from './storage.cjs';

export const root = path.resolve(import.meta.dirname, '..');
export const identity = createHash('sha256').update(root.toLowerCase()).digest('hex');
export const runtimeDir = path.join(root, '.runtime');
export const controlFile = path.join(runtimeDir, 'control.json');
export function settings() {
  const value = JSON.parse(fs.readFileSync(storage.settingsFile(root), 'utf8').replace(/^\uFEFF/, ''));
  return validateSettings(value);
}
export function validateSettings(value) {
  value.forgeEnabled=value.forgeEnabled!==false;
  value.ports={...value.ports,forge:value.ports?.forge??5176,gitea:value.ports?.gitea??3007};
  const ports = ['main', 'live', 'registration', 'launcher'].map(key => value.ports?.[key]);
  if (ports.some(port => !Number.isInteger(port) || port < 1024 || port > 65535) || new Set(ports).size !== 4) throw Error('data/settings.json 中需要四个不同的端口，范围 1024–65535。');
  if(value.forgeEnabled&&([value.ports.forge,value.ports.gitea].some(port=>!Number.isInteger(port)||port<1024||port>65535)||new Set([...ports,value.ports.forge,value.ports.gitea]).size!==6))throw Error('开源社区端口必须与现有站点端口不同');
  const publicPorts = ['main','live','registration'].map(key => value.publicPorts?.[key] ?? value.ports[key]);
  if (publicPorts.some(port => !Number.isInteger(port) || port < 1 || port > 65535) || new Set(publicPorts).size !== 3) throw Error('publicPorts 中需要三个不同的外网端口，范围 1–65535。');
  value.publicPorts = Object.fromEntries(['main','live','registration'].map((key,i) => [key,publicPorts[i]]));
  if (value.publicIp && (!isIPv4(value.publicIp) || value.publicIp === '0.0.0.0')) throw Error('publicIp 必须填写有效的 IPv4 地址。');
  if (value.listenHost && !['127.0.0.1','0.0.0.0'].includes(value.listenHost)) throw Error('listenHost 仅支持 127.0.0.1 或 0.0.0.0。');
  value.httpsEnabled = !!value.publicOrigins;
  if(value.externalHttpsProxy!==undefined&&typeof value.externalHttpsProxy!=='boolean')throw Error('externalHttpsProxy 必须为 true 或 false');
  if(value.externalHttpsProxy&&!value.httpsEnabled)throw Error('外部 HTTPS 代理需要配置 publicOrigins');
  if (value.httpsEnabled) {
    const origins = {};
    for (const site of ['main','live','registration']) {
      let url;
      try { url = new URL(value.publicOrigins[site]); } catch { throw Error('publicOrigins 必须包含三个完整 HTTPS 域名地址'); }
      if (url.protocol !== 'https:' || url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(url.hostname)) throw Error('publicOrigins 仅支持标准 443 端口的 HTTPS 域名，不带路径');
      origins[site] = url.origin;
    }
    if (new Set(Object.values(origins)).size !== 3) throw Error('三个网站必须使用不同的域名');
    if(value.forgeEnabled){
      const forge=new URL(value.publicOrigins.forge||'https://open.'+value.playerCookieDomain);
      if(forge.protocol!=='https:'||forge.port||forge.username||forge.password||forge.pathname!=='/'||forge.search||forge.hash||Object.values(origins).includes(forge.origin))throw Error('开源社区需要独立的 HTTPS 域名');
      origins.forge=forge.origin;
    }
    const tmlst=new URL(value.publicOrigins.tmlst||'https://tmlst.'+value.playerCookieDomain);
    if(tmlst.protocol!=='https:'||tmlst.port||tmlst.username||tmlst.password||tmlst.pathname!=='/'||tmlst.search||tmlst.hash||Object.values(origins).includes(tmlst.origin))throw Error('队伍模板需要独立的 HTTPS 域名');
    origins.tmlst=tmlst.origin;
    value.publicOrigins = origins;
    if (value.listenHost && value.listenHost !== '127.0.0.1') throw Error('HTTPS 模式的内部网站必须监听 127.0.0.1');
    value.listenHost = '127.0.0.1';
    const domain = value.playerCookieDomain;
    if (typeof domain !== 'string' || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(domain) || Object.values(origins).some(origin => { const host = new URL(origin).hostname; return host !== domain && !host.endsWith('.'+domain); })) throw Error('playerCookieDomain 必须是三个网站共同的父域名');
  } else {
    if (value.playerCookieDomain) throw Error('共享玩家登录域名需要启用 HTTPS');
    value.listenHost ||= value.publicIp ? '0.0.0.0' : '127.0.0.1';
    value.publicOrigins = Object.fromEntries(['main','live','registration'].map(site => [site, `http://${value.publicIp || '127.0.0.1'}:${value.publicIp ? value.publicPorts[site] : value.ports[site]}`]));
    if(value.forgeEnabled)value.publicOrigins.forge=`http://${value.publicIp||'127.0.0.1'}:${value.ports.forge}`;
  }
  return value;
}
export const readControl = () => { try { return JSON.parse(fs.readFileSync(controlFile, 'utf8')); } catch { return null; } };
export async function status(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/status`, { signal: AbortSignal.timeout(1500) });
    return response.ok ? await response.json() : null;
  } catch { return null; }
}
