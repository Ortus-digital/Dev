// Build de produção do Ortus e `next start` contra os serviços falsos deste ambiente.
// Serve para testar o que vai ao ar de verdade (o `dev.mjs` compila página por página).
//   node producao.mjs build
//   node producao.mjs start [porta]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const ORTUS = path.join(AQUI, '..', 'ortus');
const modo = process.argv[2] === 'build' ? 'build' : 'start';
const PORTA = process.argv[3] || process.env.PORT || '3000';
const gerado = Object.fromEntries(
  fs.readFileSync(path.join(AQUI, 'env.gerado'), 'utf8').split('\n').filter(Boolean)
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);
const BASE = gerado.NEXT_PUBLIC_SUPABASE_URL;
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(BASE)) throw new Error('env.gerado não aponta para este computador.');

const env = {
  ...process.env,
  ...gerado,
  NODE_ENV: 'production',
  NEXT_TELEMETRY_DISABLED: '1',
  // Sem isto o build de produção recusa os endereços de serviço falso (lib/servicosExternos.ts).
  ORTUS_HOMOLOGACAO: '1',
  NEXT_PUBLIC_APP_URL: `http://localhost:${PORTA}`,
  CRON_SECRET: 'segredo-do-agendador-local',
  RESEND_API_KEY: 're_teste_local_0001',
  RESEND_FROM_EMAIL: 'Ortus <nao-responda@ortus.test>',
  ORTUS_TESTE_URL_RESEND: `${BASE}/resend`,
  R2_ACCOUNT_ID: 'local',
  R2_ACCESS_KEY_ID: 'local',
  R2_SECRET_ACCESS_KEY: 'local',
  R2_BUCKET_PUBLICO: 'ortus-publico',
  R2_BUCKET_PRIVADO: 'ortus-privado',
  ORTUS_TESTE_URL_R2: `${BASE}/s3`,
  PAGAMENTO_PROVEDOR: 'mercadopago',
  MERCADOPAGO_ACCESS_TOKEN: 'TEST-token-local-0001',
  MERCADOPAGO_WEBHOOK_SECRET: 'segredo-do-webhook-local',
  MERCADOPAGO_ACEITAR_TESTE: '1',
  ORTUS_TESTE_URL_PAGAMENTO: `${BASE}/provedor`,
  ORTUS_TESTE_URL_GOOGLE: `${BASE}/google`,
  ORTUS_TESTE_URL_GOOGLE_PUBLICA: `${BASE}/google`,
  ORTUS_CHAVE_CIFRA: 'chave-local-de-teste-das-integracoes-0001',
  SPOTIFY_CLIENT_ID: 'teste-spotify',
  SPOTIFY_CLIENT_SECRET: 'segredo-spotify-local',
  YOUTUBE_CLIENT_ID: 'teste-youtube',
  YOUTUBE_CLIENT_SECRET: 'segredo-youtube-local',
  NEXT_PUBLIC_SUPORTE_WHATSAPP_1: '5511900000001',
  NEXT_PUBLIC_SUPORTE_WHATSAPP_2: '5511900000002',
  NEXT_PUBLIC_WHATSAPP_ATIVO: process.env.NEXT_PUBLIC_WHATSAPP_ATIVO || '1',
};

const next = path.join(ORTUS, 'node_modules', 'next', 'dist', 'bin', 'next');
const args = modo === 'build' ? ['build'] : ['start', '-p', String(PORTA)];
const filho = spawn(process.execPath, [next, ...args], { cwd: ORTUS, env, stdio: 'inherit' });
filho.on('exit', (codigo) => process.exit(codigo ?? 1));
for (const sinal of ['SIGINT', 'SIGTERM']) process.on(sinal, () => filho.kill());
