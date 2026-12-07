import path from 'node:path';

// Match the same decoded path that the static file server resolves, including
// Windows path spellings and encoded slashes. No OBS asset is publicly cacheable.
export function obsPath(pathname) {
  const decoded = decodeURIComponent(pathname).replaceAll('\\', '/');
  const route = path.posix.normalize(decoded).split('/').map(part => part.replace(/[. ]+$/, '')).join('/').toLowerCase();
  return /^\/obs(?:$|[./-])/.test(route) || /^\/assets\/obs(?:\/|$)/.test(route) || /^\/api\/v1\/obs(?:\/|$)/.test(route);
}

const escape = value => String(value).replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));

export function createObsAccess({accountSession, sendJson, env = process.env}) {
  return async function obsAccess(req, res, url) {
    if (!obsPath(url.pathname)) return false;
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Cookie');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const account = await accountSession(req);
    const resource = path.posix.normalize(decodeURIComponent(url.pathname).replaceAll('\\', '/')).toLowerCase();
    const session = resource === '/api/v1/obs/session';
    if (account?.admin === true) {
      if (session) {
        if (req.method !== 'GET') sendJson(res, 405, {ok: false, error: '请使用 GET 请求'});
        else sendJson(res, 200, {ok: true, player: {name: account.name, uuid: account.uuid, admin: true}});
        return true;
      }
      return false;
    }
    const status = account ? 403 : 401;
    const message = account ? 'OBS 直播工具仅限具有管理员权限的玩家账号使用。' : '请先登录具有管理员权限的玩家账号。';
    let login;
    try {
      login = new URL('/login', env.SRC_REGISTRATION_PUBLIC_URL || 'http://127.0.0.1:5175');
      if (!['http:', 'https:'].includes(login.protocol) || login.username || login.password) throw Error();
    } catch { login = new URL('http://127.0.0.1:5175/login'); }
    login.searchParams.set('returnSite', 'live');
    // A path-relative return destination cannot move the login to another origin.
    login.searchParams.set('next', url.pathname + url.search);
    const loginUrl = login.href;
    const document = /^\/obs(?:\/[^.]*)?\/?$/.test(resource) || /^\/obs[^/]*\.html$/.test(resource);
    if (!document || session) {
      sendJson(res, status, {ok: false, code: account ? 'ADMIN_REQUIRED' : 'UNAUTHORIZED', error: message, loginUrl});
      return true;
    }
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'");
    res.writeHead(status, {'Content-Type': 'text/html; charset=utf-8'});
    res.end(req.method === 'HEAD' ? undefined : `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>需要管理员账号 · SRC OBS</title><body style="margin:0;background:#0c201c;color:#e4f3e9;font:16px/1.8 system-ui"><main style="max-width:620px;margin:12vh auto;padding:28px"><p>SRC / OBS</p><h1>需要管理员账号</h1><p>${escape(message)}</p><p>请在当前浏览器中登录。OBS 浏览器源使用独立会话，需要右键浏览器源，打开“互动”后在此登录。</p><p><a style="color:#9ce8ba" href="${escape(loginUrl)}" target="_top">登录管理员玩家账号 →</a></p><p>登录后将返回当前 OBS 页面。账号的管理员权限被取消后，浏览器源会停止展示。</p></main></body></html>`);
    return true;
  };
}
