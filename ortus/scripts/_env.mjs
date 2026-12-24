/**
 * Variáveis de ambiente dos scripts.
 *
 * Ordem: o que já está no ambiente do processo vence; o que faltar vem de
 * `.env.local`. Assim os scripts rodam igual na máquina de desenvolvimento
 * (arquivo), na VM (EnvironmentFile do systemd) e num banco de teste local
 * (variáveis passadas na linha de comando), sem editar arquivo nenhum.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function lerArquivo() {
  const arquivo = path.join(RAIZ, '.env.local');
  if (!fs.existsSync(arquivo)) return {};
  const saida = {};
  for (const linha of fs.readFileSync(arquivo, 'utf8').split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    saida[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return saida;
}

const DO_ARQUIVO = lerArquivo();

/** Valor da variável, ou '' quando não existe em lugar nenhum. */
export function env(nome) {
  return (process.env[nome] ?? DO_ARQUIVO[nome] ?? '').trim();
}

/** Igual a `env`, mas encerra o script com uma mensagem clara se faltar. */
export function exigir(...nomes) {
  const faltam = nomes.filter((nome) => !env(nome));
  if (faltam.length) {
    console.error(`Faltam variáveis: ${faltam.join(', ')}. Defina no ambiente ou em .env.local.`);
    process.exit(1);
  }
  return Object.fromEntries(nomes.map((nome) => [nome, env(nome)]));
}

/** Banco em 127.0.0.1/localhost é sempre um banco de teste: sem TLS. */
export function ehBancoLocal(url = env('DATABASE_URL')) {
  try {
    const host = new URL(url).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

/** Configuração do `pg.Client` para a DATABASE_URL atual. */
export function conexaoPg() {
  const { DATABASE_URL } = exigir('DATABASE_URL');
  return {
    connectionString: DATABASE_URL,
    ssl: ehBancoLocal(DATABASE_URL) ? false : { rejectUnauthorized: false },
  };
}

/** O projeto que um endereço do Supabase diz: o do site, o do banco direto ou, no pooler, o do usuário (postgres.<projeto>). */
function projetoDe(endereco) {
  if (ehBancoLocal(endereco)) return 'local (ambiente de teste)';
  try {
    const u = new URL(endereco);
    return (/^(?:db\.)?([a-z0-9]+)\.supabase\.co$/i.exec(u.hostname) ?? /\.([a-z0-9]+)$/i.exec(decodeURIComponent(u.username)))?.[1] ?? '';
  } catch {
    return '';
  }
}

/**
 * Project ref do Supabase (ou "local" no banco de teste). Nunca é segredo.
 * Vale o da DATABASE_URL, que é o banco em que os scripts mexem: o endereço do site pode ser o de outro projeto.
 */
export function projectRef() {
  return projetoDe(env('DATABASE_URL')) || env('SUPABASE_PROJECT_REF') || projetoDe(env('NEXT_PUBLIC_SUPABASE_URL')) || '(desconhecido)';
}

/** Para os scripts que apagam arquivo pelo que está no banco: com um de cada projeto, todo arquivo de paciente pareceria sobra. */
export function exigirMesmoProjeto() {
  const [banco, site] = [projetoDe(env('DATABASE_URL')), projetoDe(env('NEXT_PUBLIC_SUPABASE_URL'))];
  if (!banco || !site || banco === site) return;
  console.error(`A DATABASE_URL é do projeto ${banco}, e o NEXT_PUBLIC_SUPABASE_URL é do ${site}. Nada foi feito: acerte as variáveis e rode de novo.`);
  process.exit(2);
}
