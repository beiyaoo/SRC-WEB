import {settings,status} from '../launcher/common.mjs';
const config=settings(),current=await status(config.ports.launcher);
if(!current||current.stopping||current.sites.length!==(config.forgeEnabled?4:3)||current.sites.some(site=>!site.ready))process.exit(1);
const routes={main:'/api/health',live:'/api/v1/health',registration:'/api/health'};
if(config.forgeEnabled)routes.forge='/api/health';
await Promise.all(Object.entries(routes).map(async([site,route])=>{
  const response=await fetch(`http://127.0.0.1:${config.ports[site]}${route}`,{signal:AbortSignal.timeout(4000)});
  if(!response.ok||(await response.json()).ok!==true)throw Error(`${site} 未就绪`);
})).catch(error=>{console.error(error.message);process.exitCode=1;});
