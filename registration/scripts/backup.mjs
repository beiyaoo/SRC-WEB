import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
const siteRoot=path.resolve(import.meta.dirname,'..');
const directory=path.resolve(process.env.DATA_DIR || (existsSync(path.join(siteRoot,'../data/storage-layout.json'))?path.join(siteRoot,'../data/registration'):path.join(siteRoot,'data')));
const source = path.join(directory,'registration.sqlite');
const target = path.resolve(process.argv[2] || path.join(directory,`backups/registration-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`));
if (!existsSync(source)) throw new Error(`Database not found: ${source}`);
if (source === target || existsSync(target)) throw new Error('Choose a new backup filename; existing files will not be overwritten.');
mkdirSync(path.dirname(target), { recursive: true });
const db = new DatabaseSync(source);
try { db.exec('PRAGMA busy_timeout=10000'); db.prepare('VACUUM INTO ?').run(target); console.log(`Backup saved: ${target}`); }
finally { db.close(); }
