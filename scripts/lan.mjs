// One command to run the whole game on this PC for players on the same network:  npm run lan
// Starts the web server (this repo), the Colyseus game server and the notifications server, which are
// expected as sibling folders:  ../Air-Hockey-Colyseus-Server  and  ../Air-Hockey-Notifications
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const services = [
  { name: 'web', dir: web, cmd: 'node index.js', port: 3001, color: 36 },
  { name: 'game', dir: path.resolve(web, '../Air-Hockey-Colyseus-Server'), cmd: 'node src/index.js', port: 2567, color: 35, env: { NODE_ENV: 'development' } },
  { name: 'notify', dir: path.resolve(web, '../Air-Hockey-Notifications'), cmd: 'node index.js', port: 3005, color: 33 },
];

export function lanAddresses() {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  }
  return out;
}

const probe = (port, host = '127.0.0.1') => new Promise((resolve) => {
  const s = net.connect({ port, host }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
  s.setTimeout(800, () => { s.destroy(); resolve(false); });
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!(await probe(6379))) console.warn('\n!  Redis is not answering on localhost:6379. Start it first (Docker: docker run -p 6379:6379 redis, or Memurai / WSL on Windows).\n');
  for (const s of services) {
    if (!existsSync(s.dir)) { console.error(`Missing ${s.dir}\nClone all three repos side by side.`); process.exit(1); }
    if (!existsSync(path.join(s.dir, 'node_modules'))) console.warn(`!  ${s.name}: run "npm install" in ${s.dir} first.`);
  }
  const kids = services.map((s) => {
    const p = spawn(s.cmd, { cwd: s.dir, shell: true, env: { ...process.env, ...s.env } });
    const tag = `\x1b[${s.color}m[${s.name}]\x1b[0m `;
    for (const stream of [p.stdout, p.stderr]) stream.on('data', (d) => String(d).split(/\r?\n/).filter(Boolean).forEach((l) => console.log(tag + l)));
    p.on('exit', (c) => console.log(`${tag}exited (${c})`));
    return p;
  });
  const ips = lanAddresses();
  setTimeout(() => {
    console.log('\n  Play here:            http://localhost:3001');
    ips.forEach((ip) => console.log(`  Other players (LAN):  http://${ip}:3001`));
    console.log('  Windows Firewall must allow inbound TCP 3001, 2567 and 3005 (see docs/LAN_SETUP.md)\n');
  }, 3000);
  const stop = () => { kids.forEach((k) => k.kill()); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
