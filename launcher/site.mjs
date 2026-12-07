import path from 'node:path';
import { pathToFileURL } from 'node:url';

 
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  const timer = setTimeout(() => process.exit(0), 7000); timer.unref();
  if (process.listenerCount('SIGTERM')) process.emit('SIGTERM');
  else process.exit(0);
}
process.on('message', message => { if (message === 'stop') stop(); });
process.on('disconnect', stop);
await import(pathToFileURL(path.resolve(process.argv[2])).href);
