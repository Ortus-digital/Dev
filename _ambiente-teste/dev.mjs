// Sobe o Next do Ortus em modo de desenvolvimento apontando para este ambiente
// (servidor.mjs no ar). As variáveis vão pelo ambiente do processo, que vence
// qualquer .env.local: mesmo que o arquivo real apareça na pasta do projeto,
// esta execução nunca fala com produção.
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

const PORTA = process.env.PORT || '3000';
const env = { ...process.env, ...gerado, NODE_ENV: 'development', NEXT_TELEMETRY_DISABLED: '1', NEXT_PUBLIC_APP_URL: `http://localhost:${PORTA}` };
const args = ['dev', '-p', PORTA];
const filho = spawn(process.execPath, [path.join(ORTUS, 'node_modules', 'next', 'dist', 'bin', 'next'), ...args], { cwd: ORTUS, env, stdio: 'inherit' });
filho.on('exit', (codigo) => process.exit(codigo ?? 1));
for (const sinal of ['SIGINT', 'SIGTERM']) process.on(sinal, () => filho.kill());
