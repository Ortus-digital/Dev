import fs from 'node:fs';

/** Só fora de produção: na VM quem entrega as variáveis é o systemd (/etc/ortus/ortus.env). */
export function carregarEnvLocal(): void {
  if (process.env.NODE_ENV === 'production') return;
  for (const arquivo of ['.env.local', '../.env.local']) if (fs.existsSync(arquivo)) process.loadEnvFile(arquivo);
}

/** Falta de algo sem o que a API seria insegura ou inútil: melhor não subir do que descobrir no meio de um pedido. */
export function conferirConfiguracao(env: NodeJS.ProcessEnv = process.env): string[] {
  const problemas: string[] = [];
  if (!env.DATABASE_URL) problemas.push('DATABASE_URL: o endereço do Postgres, com o login da API');
  const segredo = (env.ORTUS_JWT_SEGREDO || '').trim();
  if (segredo.length < 32) problemas.push('ORTUS_JWT_SEGREDO: pelo menos 32 caracteres ao acaso (openssl rand -hex 32)');
  return problemas;
}
