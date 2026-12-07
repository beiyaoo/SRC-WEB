import http from 'node:http';
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {Transform} from 'node:stream';
import {projectRequest} from './audit.mjs';
import {renderAudit} from './audit-page.mjs';

const safeMethods=new Set(['GET','HEAD','OPTIONS']);
const connectionHeaders=new Set(['connection','keep-alive','proxy-authenticate','proxy-authorization','te','trailer','transfer-encoding','upgrade']);
export const forgeUsername=player=>'src_'+player.uuid.replaceAll('-','').toLowerCase();
export function createGateway({publicOrigin,signupOrigin,upstream,mainOrigin,resolveSession,ensureUser,resolveGitUser,logout,audit,resolveAttachment}) {
  const address=new URL(publicOrigin),backend=new URL(upstream),secret=randomBytes(32);
  if(backend.protocol!=='http:'||backend.hostname!=='127.0.0.1')throw Error('代码站上游必须是本机 HTTP 地址');
  const stamp=(player,cookie)=>createHmac('sha256',secret).update(player.uuid+'\n'+cookie).digest('hex');
  const identityCookie=value=>`src_forge_identity=${value}; Path=/; HttpOnly; SameSite=Lax${address.protocol==='https:'?'; Secure':''}`;
  const equal=(a,b)=>typeof a==='string'&&/^[a-f0-9]{64}$/.test(a)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
  const server=http.createServer(async(req,res)=>{
    const fail=(code,message)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store','Vary':'Cookie'});res.end(JSON.stringify({ok:false,message}));};
    try {
      if(req.url==='/api/health'&&req.method==='GET') {
        if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))return fail(403,'无权访问');
        const result=await fetch(new URL('/api/healthz',backend),{signal:AbortSignal.timeout(2000)});
        res.writeHead(result.ok?200:503,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end(JSON.stringify({ok:result.ok}));
      }
      if(req.headers.host!==address.host)return fail(400,'访问地址不正确');
      if(!req.url.startsWith('/')||req.url.startsWith('//')||/[\\\u0000-\u0020\u007f]/.test(req.url))return fail(400,'请求地址不正确');
      const url=new URL(req.url,address),git=/^\/[^/]+\/[^/]+\.git\/(?:info\/refs|git-upload-pack|git-receive-pack)$/.test(url.pathname);
      const cookie=req.headers.cookie||'';
      let player=await resolveSession(req),tokenAuth=false;
      if(!player&&git&&resolveGitUser&&req.headers.authorization) {player=await resolveGitUser(req);tokenAuth=!!player;}
      if(!player) {
        if(git||url.pathname.startsWith('/api/')||url.pathname==='/-/src-audit/data'||!safeMethods.has(req.method)) {
          if(git)res.setHeader('WWW-Authenticate','Basic realm="SRC signup account token"');
          return fail(401,'请先使用 signup 账号登录');
        }
        const login=new URL('/login',signupOrigin);login.searchParams.set('returnSite','forge');login.searchParams.set('next',req.url);
        res.writeHead(302,{'Location':login.href,'Cache-Control':'private, no-store','Vary':'Cookie','Set-Cookie':identityCookie('')+'; Max-Age=0'});return res.end();
      }
      if(!safeMethods.has(req.method)&&!tokenAuth&&req.headers.origin!==address.origin&&req.headers['sec-fetch-site']!=='same-origin')return fail(403,'请求来源不正确');
      if(req.headers.origin&&req.headers.origin!==address.origin)return fail(403,'请求来源不正确');
      if(req.headers['sec-fetch-site']==='cross-site'&&!safeMethods.has(req.method))return fail(403,'请求来源不正确');
      const route=decodeURIComponent(url.pathname).replace(/\/+$/,'');
      if(!safeMethods.has(req.method)&&/^\/(?:(?:-\/)?admin\/users|api\/v1\/admin\/users)(?:\/|$)/.test(route))return fail(403,'账号和管理员权限请在 signup 的用户与权限页面修改');
      if(['/user/login','/user/sign_up','/user/forgot_password','/user/link_account'].includes(url.pathname)) {res.writeHead(303,{Location:'/','Cache-Control':'no-store'});return res.end();}
      if(url.pathname==='/user/logout') {
        if(req.method==='POST'&&logout)await logout(req);
        res.writeHead(303,{Location:new URL('/portal',signupOrigin).href,'Cache-Control':'no-store','Set-Cookie':[identityCookie('')+'; Max-Age=0','i_like_gitea=; Path=/; HttpOnly; Max-Age=0']});return res.end();
      }
      await ensureUser(player);
      if(audit&&(route==='/-/src-audit'||route==='/-/src-audit/data')){
        if(player.admin!==true)return fail(403,'仅 signup 管理员可以查看访问与下载记录');
        if(req.method!=='GET')return fail(405,'请求方式不支持');
        const data=audit.list(url.searchParams);
        res.setHeader('Cache-Control','private, no-store');res.setHeader('Vary','Cookie');
        res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');
        if(route.endsWith('/data')){res.setHeader('Content-Type','application/json; charset=utf-8');return res.end(JSON.stringify(data));}
        res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
        res.setHeader('Content-Type','text/html; charset=utf-8');
        return res.end(renderAudit(data,{mainOrigin,signupOrigin,theme:url.searchParams.get('theme')}));
      }
      if(route==='/admin'&&safeMethods.has(req.method)){res.writeHead(302,{Location:'/-/admin','Cache-Control':'private, no-store','Vary':'Cookie'});return res.end();}
      const sessionToken=cookie.split(';').map(s=>s.trim()).find(s=>/^src_player=[a-f0-9]{64}$/.test(s))||'';
      const expected=stamp(player,sessionToken);
      const previous=cookie.split(';').map(s=>s.trim()).find(s=>s.startsWith('src_forge_identity='))?.slice(19);
      const sameIdentity=equal(previous,expected);
      if(!tokenAuth&&!sameIdentity&&!safeMethods.has(req.method))return fail(409,'登录状态已变化，请刷新页面后重试');
      const headers={};
      const hopHeaders=new Set([...connectionHeaders,...String(req.headers.connection||'').toLowerCase().split(',').map(s=>s.trim())]);
      for(const [key,value]of Object.entries(req.headers)) {
        if(hopHeaders.has(key)||key==='authorization'||key==='cookie'||key==='host'||key.startsWith('x-webauth-')||key.startsWith('x-src-')||key.startsWith('x-forwarded-')||key==='x-real-ip')continue;
        headers[key]=value;
      }
      const cookies=cookie.split(';').map(s=>s.trim()).filter(s=>s.startsWith('_csrf=')||(sameIdentity&&s.startsWith('i_like_gitea=')));
      if(cookies.length&&!tokenAuth)headers.cookie=cookies.join('; ');
      if(tokenAuth)headers.authorization=req.headers.authorization;
      Object.assign(headers,{host:address.host,'x-forwarded-proto':address.protocol.slice(0,-1),'x-forwarded-host':address.host,'x-webauth-user':forgeUsername(player),'x-webauth-fullname':player.name});
      res.setHeader('Cache-Control','private, no-store');res.setHeader('Vary','Cookie');
      if(!tokenAuth)res.setHeader('Set-Cookie',identityCookie(expected));
      const event=audit?projectRequest(req.method,url.pathname,resolveAttachment):null;
      let bytes=0,record,status=0,recorded=false;
      if(event){
        try{record=audit.begin(player,event,url.pathname);}catch{return fail(503,'访问记录暂不可用，请稍后重试');}
        const finish=complete=>{if(recorded)return;recorded=true;try{audit.finish(record,status,bytes,complete);}catch{console.error('代码站访问记录更新失败，请检查数据目录。');}};
        res.once('finish',()=>finish(true));res.once('close',()=>finish(res.writableFinished));
      }
      const outgoing=http.request({hostname:backend.hostname,port:backend.port,method:req.method,path:req.url,headers,timeout:120000},incoming=>{
        status=incoming.statusCode;
        const responseHeaders={...incoming.headers,'cache-control':'private, no-store','vary':'Cookie'};
        for(const key of connectionHeaders)delete responseHeaders[key];
        const setCookies=[...(res.getHeader('Set-Cookie')?[res.getHeader('Set-Cookie')]:[]),...(incoming.headers['set-cookie']||[])];
        if(setCookies.length)responseHeaders['set-cookie']=setCookies;
        res.writeHead(incoming.statusCode,responseHeaders);
        if(event){const meter=new Transform({transform(chunk,encoding,done){bytes+=chunk.length;done(null,chunk);}});meter.on('error',()=>res.destroy());incoming.pipe(meter).pipe(res);res.once('close',()=>meter.destroy());}
        else incoming.pipe(res);
        incoming.on('error',()=>res.destroy());
      });
      outgoing.on('timeout',()=>outgoing.destroy());
      outgoing.on('error',()=>{if(!res.headersSent){status=502;fail(502,'代码站暂时无法访问，请稍后重试');}else res.destroy();});
      req.on('aborted',()=>outgoing.destroy());res.on('close',()=>outgoing.destroy());req.pipe(outgoing);
    } catch {if(!res.headersSent)fail(503,'代码站暂时无法验证账号，请稍后重试');else res.destroy();}
  });
  server.on('upgrade',(_req,socket)=>{socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');});
  return server;
}
