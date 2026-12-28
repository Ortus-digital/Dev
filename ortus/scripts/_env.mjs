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

const NESTA_MAQUINA = ['127.0.0.1', 'localhost', '[::1]', '::1'];

function lerEndereco(url) {
  try {
    const u = new URL(url);
    return { local: NESTA_MAQUINA.includes(u.hostname), usuario: decodeURIComponent(u.username), banco: decodeURIComponent(u.pathname.slice(1)), maquina: u.hostname || 'soquete' };
  } catch {
    return null;
  }
}

/**
 * Banco que se pode mudar sem perguntar: nesta máquina E com o superusuário `postgres`, que só os servidores de teste
 * deixam entrar por senha. Na VM o banco de verdade também está em 127.0.0.1, mas com os logins `…_dono` e `…_api`.
 */
export function ehBancoDeTeste(url = env('DATABASE_URL')) {
  const e = lerEndereco(url);
  return Boolean(e?.local) && e.usuario === 'postgres';
}

/** Configuração do `pg.Client` para a DATABASE_URL atual. */
export function conexaoPg() {
  const { DATABASE_URL } = exigir('DATABASE_URL');
  const e = lerEndereco(DATABASE_URL);
  return { connectionString: DATABASE_URL, ssl: !e || e.local || e.maquina === 'soquete' ? false : { rejectUnauthorized: false } };
}

/** O banco em que o comando mexe. Nunca é segredo. */
export function nomeDoBanco(url = env('DATABASE_URL')) {
  return lerEndereco(url)?.banco || '(desconhecido)';
}

/** O mesmo, para mostrar: qual banco e em que máquina. */
export function ondeMexe(url = env('DATABASE_URL')) {
  const e = lerEndereco(url);
  if (!e) return '(desconhecido)';
  return `${nomeDoBanco(url)} em ${e.maquina}${ehBancoDeTeste(url) ? ' (teste)' : ''}`;
}
