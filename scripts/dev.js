import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const children = [];

function startService(name, scriptRelPath) {
  const child = spawn(process.execPath, [path.join(rootDir, scriptRelPath)], {
    cwd: rootDir,
    stdio: 'inherit',
    env: process.env,
  });

  child.on('exit', (code, signal) => {
    if (signal !== 'SIGTERM' && signal !== 'SIGINT') {
      console.log(`[${name}] exited with code=${code} signal=${signal}`);
    }
  });

  children.push(child);
  return child;
}

startService('FixPilot', 'backend/server.js');
startService('DemoStore', 'demo-store/server.js');

function shutdown() {
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
  setTimeout(() => process.exit(0), 300);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
