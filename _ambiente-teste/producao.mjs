// Build de produção do Ortus e `next start` contra este ambiente (servidor.mjs no ar).
// Serve para testar o que vai ao ar de verdade (o `dev.mjs` compila página por página).
//   node producao.mjs build
//   node producao.mjs start [porta]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const ORTUS = path.join(AQUI, '..', 'ortus');
const gerado = Object.fromEntries(
  fs.readFileSync(path.join(AQUI, process.env.ENV_GERADO || 'env.gerado'), 'utf8').split('\n').filter(Boolean)
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(gerado.ORTUS_API_URL)) throw new Error('env.gerado não aponta para este computador.');

const PORTA = process.argv[3] || process.env.PORT || '3000';
const env = {
  ...process.env,
  ...gerado,
  NODE_ENV: 'production',
  NEXT_TELEMETRY_DISABLED: '1',
  NEXT_PUBLIC_APP_URL: `http://localhost:${PORTA}`,
};
const args = process.argv[2] === 'build' ? ['build'] : ['start', '-p', String(PORTA)];
const filho = spawn(process.execPath, [path.join(ORTUS, 'node_modules', 'next', 'dist', 'bin', 'next'), ...args], { cwd: ORTUS, env, stdio: 'inherit' });
filho.on('exit', (codigo) => process.exit(codigo ?? 1));
for (const sinal of ['SIGINT', 'SIGTERM']) process.on(sinal, () => filho.kill());
