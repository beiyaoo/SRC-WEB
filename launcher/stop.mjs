import { identity, readControl, status } from './common.mjs';
const saved = readControl();
if (!saved || saved.identity !== identity) console.log('此文件夹的网站没有运行。');
else {
  const current = await status(saved.port);
  if (current?.identity !== identity) console.log('此文件夹的网站没有运行；未停止其他程序。');
  else {
    try {
      const response = await fetch(`http://127.0.0.1:${saved.port}/stop`, { method:'POST', headers:{'X-SRC-Launcher':saved.token}, signal:AbortSignal.timeout(3000) });
      if (!response.ok) throw Error('启动器拒绝停止请求');
      let stopped = false;
      for (let i = 0; i < 60; i++) {
        await new Promise(resolve => setTimeout(resolve,250));
        if ((await status(saved.port))?.identity !== identity) { stopped = true; break; }
      }
      if (!stopped) throw Error('停止尚未完成，请查看启动窗口');
      console.log('网站已停止，数据已保留。');
    } catch (error) { console.error(error.message); process.exitCode=1; }
  }
}
