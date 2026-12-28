// O que a esteira pergunta e pede ao git. Tudo no usuário `ortus-git`: o que vem do GitHub nunca é aberto pelo root.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Recusa } from './regras.mjs';

const executar = promisify(execFile);
const SEPARADOR = '\x1f';
const FORMATO = ['%H', '%an', '%aI', '%s'].join(SEPARADOR);

/** Na máquina, o git roda sem poder nenhum. Com setpriv, e não runuser, que anotaria um login na máquina a cada vez. */
export function comoOrtusGit({ pasta, chave, conhecidos }) {
  return (argumentos, { variaveis = {} } = {}) => executar('/usr/bin/setpriv', ['--reuid=ortus-git', '--regid=ortus-git', '--init-groups', '--no-new-privs', '--bounding-set=-all', '--inh-caps=-all', '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', 'HOME=/nonexistent', 'LC_ALL=C.UTF-8',
    'GIT_CONFIG_GLOBAL=/dev/null', 'GIT_TERMINAL_PROMPT=0',
    `GIT_SSH_COMMAND=/usr/bin/ssh -F /dev/null -i ${chave} -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 -o UserKnownHostsFile=${conhecidos} -o StrictHostKeyChecking=yes`,
    ...Object.entries(variaveis).map(([nome, valor]) => `${nome}=${valor}`), 'git', '-C', pasta, ...argumentos], { maxBuffer: 16 << 20, timeout: 90_000 });
}

/** `enderecos` devolve de onde ler, em ordem: o seguinte só é usado se o GitHub recusar o anterior. */
export function criarGit({ rodar, enderecos, enderecoDeEnvio }) {
  const git = async (...argumentos) => (await rodar(argumentos)).stdout.trim();
  /** Sim ou não, pelo código de saída. Outro código é erro de verdade. */
  const responde = (...argumentos) => rodar(argumentos).then(() => true, (erro) => { if (erro.code === 1) return false; throw erro; });
  /** De um commit ou de uma branch. Nunca de uma etiqueta: quem tem push cria uma com o nome de uma branch. */
  const sha = (ref) => git('rev-parse', '--verify', '--quiet', `${/^[0-9a-f]{40}$/.test(ref) ? ref : `refs/heads/${ref}`}^{commit}`);
  const dentroDe = (antigo, novo) => responde('merge-base', '--is-ancestor', antigo, novo);
  const ler = (texto) => texto.split('\n').filter(Boolean).map((linha) => {
    const [commit, autor, quando, assunto] = linha.split(SEPARADOR);
    return { commit, curto: commit.slice(0, 7), autor, quando, assunto };
  });
  const lista = async (maximo, ...argumentos) => ler(await git('log', `--format=${FORMATO}`, `-n${maximo}`, ...argumentos));

  /**
   * Até onde da origem o destino já foi, pelo conteúdo. Serve quando os históricos se separaram sem ninguém mudar nada lá: um
   * pull request juntado no GitHub, por exemplo, põe no destino um commit que a origem não tem, com o mesmo conteúdo.
   *
   * Os estados por que o destino passou têm de aparecer na origem, e na mesma ordem. Se um deles não aparece, alguém mexeu
   * direto lá; se aparece fora de ordem, alguém desfez uma mudança lá. Nos dois casos devolve null: levar apagaria isso.
   */
  async function atePor(a, b, base) {
    const linhas = async (...argumentos) => (await git('log', ...argumentos)).split('\n').filter(Boolean).map((l) => l.split(' '));
    const [daOrigem, daBase, doDestino, nela] = await Promise.all([
      linhas('--topo-order', '--reverse', '--format=%H %T', '-n2000', `${base}..${a}`), linhas('--format=%H %T', '-n1', base),
      linhas('--first-parent', '--format=%H %T %P', '-n500', b, `^${base}`), git('rev-list', '-n5000', a),
    ]);
    const estados = [...daBase, ...daOrigem];
    const naOrigem = new Set(nela.split('\n'));
    // Do mais novo ao mais velho, até a junção que já trouxe a origem para cá: o que veio antes dela está resolvido.
    const juncao = doDestino.findIndex(([, , , ...outros]) => outros.some((p) => naOrigem.has(p)));
    let onde = 0;
    for (const [, arvore] of doDestino.slice(0, juncao < 0 ? undefined : juncao + 1).reverse()) {
      onde = estados.findIndex(([, outra], n) => n >= onde && outra === arvore);
      if (onde < 0) return null;
    }
    return estados[onde][0];
  }

  /**
   * O que um ramo tem que o outro ainda não tem.
   *
   *   igual      não há o que levar;
   *   direto     o destino só avança até onde a origem está;
   *   juntar     os históricos se separaram, mas não o conteúdo (atePor): um commit de junção resolve, sem perder nada;
   *   separados  o destino tem mudança que a origem não conhece. Levar agora a apagaria: ela precisa vir antes.
   */
  async function relacao(de, para) {
    const [a, b] = await Promise.all([sha(de), sha(para)]);
    const vazia = { de: a, para: b, modo: 'igual', envios: [], total: 0, migrations: [], proprios: [] };
    const proprios = () => lista(30, '--no-merges', `${a}..${b}`);
    if (a === b) return vazia;
    if (await dentroDe(a, b)) return await responde('diff', '--quiet', a, b) ? vazia : { ...vazia, proprios: await proprios() };
    let base = b;
    let modo = 'direto';
    if (!(await dentroDe(b, a))) {
      // Sem nada em comum: alguém recriou uma das branches do zero.
      const comum = await git('merge-base', a, b).catch((erro) => { if (erro.code === 1) return null; throw erro; });
      const ate = comum && await atePor(a, b, comum);
      modo = ate ? 'juntar' : 'separados';
      base = ate || comum;
    }
    const intervalo = base ? `${base}..${a}` : a;
    const [envios, total, migrations] = await Promise.all([
      lista(60, '--no-merges', intervalo),
      git('rev-list', '--count', '--no-merges', intervalo),
      base ? git('diff', '--name-only', '--diff-filter=AMR', base, a, '--', 'ortus/banco/migrations') : '',
    ]);
    return { ...vazia, modo, envios, total: Number(total), migrations: migrations.split('\n').filter(Boolean).map((m) => m.split('/').at(-1)), proprios: modo === 'separados' ? await proprios() : [] };
  }

  const autoria = (quem) => ({ GIT_AUTHOR_NAME: quem, GIT_COMMITTER_NAME: quem, GIT_AUTHOR_EMAIL: 'envios@ortus.digital', GIT_COMMITTER_EMAIL: 'envios@ortus.digital' });
  const juntar = async (arvore, pais, frase, quem) => (await rodar(['commit-tree', arvore, ...pais.flatMap((p) => ['-p', p]), '-m', frase], { variaveis: autoria(quem) })).stdout.trim();
  /** Sem --force, sempre: se alguém empurrou nesse meio-tempo, o GitHub recusa. */
  const empurrar = (commit, ramo) => rodar(['push', '--quiet', enderecoDeEnvio, `${commit}:refs/heads/${ramo}`]).catch((erro) => {
    throw new Recusa(/remote rejected|protected branch|GH0\d\d/i.test(erro.stderr ?? '') ? `O GitHub não deixou: o ${ramo} está protegido. Libere a chave desta máquina nas regras da branch.`
      : /rejected|non-fast-forward|fetch first/.test(erro.stderr ?? '') ? `O ${ramo} mudou agora há pouco. Confira e mande de novo.`
      : /denied|not found|read.only|publickey/i.test(erro.stderr ?? '') ? 'O GitHub não aceitou a chave desta máquina. Confira em Settings → Deploy keys se ela existe e pode escrever.'
        : 'Não consegui enviar ao GitHub agora. Tente de novo em instantes.', 502);
  });
  const conferirPonta = async (ramo, esperado) => { if (await sha(ramo) !== esperado) throw new Recusa(`O ${ramo} mudou depois que esta tela abriu. Confira o que vai junto e mande de novo.`); };

  const doGitHub = async (perguntar) => {
    let falha;
    for (const endereco of enderecos()) try { return await perguntar(endereco); } catch (erro) { falha = erro; }
    throw falha;
  };

  return {
    buscar: () => doGitHub((endereco) => git('fetch', '--quiet', '--prune', '--no-tags', endereco, '+refs/heads/*:refs/heads/*')),
    /** Onde cada branch está agora, no GitHub. */
    async pontas(ramos) {
      const texto = await doGitHub((endereco) => git('ls-remote', '--heads', endereco, ...ramos.map((r) => `refs/heads/${r}`)));
      return Object.fromEntries(texto.split('\n').filter(Boolean).map((l) => l.split('\t')).map(([commit, ref]) => [ref.replace('refs/heads/', ''), commit]));
    },
    async commit(ref) { return (await lista(1, ref).catch(() => []))[0] ?? null; },
    contar: async (de, ate) => Number(await git('rev-list', '--count', '--no-merges', `${de}..${ate}`)),
    /** `ate` traz mudança nesse caminho que `de` ainda não tem? Estar mais adiante não conta. */
    mudou: async (de, ate, caminho) => Number(await git('rev-list', '--count', `${de}..${ate}`, '--', caminho)) > 0 && !(await responde('diff', '--quiet', de, ate, '--', caminho)),
    relacao,
    /** Um ensaio de envio, que não muda nada: o GitHub só o aceita de quem pode escrever. */
    podeEscrever: (commit) => rodar(['push', '--dry-run', '--quiet', enderecoDeEnvio, `${commit}:refs/heads/develop`]).then(() => true, () => false),

    /** Leva tudo de um ramo ao seguinte. O destino fica com o conteúdo da origem. */
    async levar({ de, para, esperado, quem }) {
      await conferirPonta(de, esperado);
      const r = await relacao(de, para);
      if (r.modo === 'igual') throw new Recusa(`O ${para} já tem tudo o que está no ${de}.`);
      if (r.modo === 'separados') throw new Recusa(`O ${para} tem mudança que o ${de} não tem. Traga de volta para o develop antes.`);
      const commit = r.modo === 'direto' ? r.de : await juntar(`${r.de}^{tree}`, [r.para, r.de], `Envio do ${de} para o ${para}`, quem);
      await empurrar(commit, para);
      return commit;
    },

    /** Traz para o develop o que foi feito direto noutro ramo (um conserto às pressas no main, por exemplo). */
    async trazer({ de, para, esperado, quem }) {
      await conferirPonta(de, esperado);
      const [a, b] = await Promise.all([sha(de), sha(para)]);
      if (await dentroDe(a, b)) throw new Recusa(`O ${para} já tem tudo o que está no ${de}.`);
      if (await dentroDe(b, a)) { await empurrar(a, para); return a; }
      const juncao = await rodar(['merge-tree', '--write-tree', '--name-only', '--no-messages', b, a]).then((r) => ({ arvore: r.stdout.trim() }), (erro) => {
        if (erro.code !== 1) throw erro;
        return { conflitos: erro.stdout.trim().split('\n').slice(1) };
      });
      if (juncao.conflitos) throw new Recusa(`As duas mudanças mexem no mesmo trecho de ${juncao.conflitos.slice(0, 3).join(', ')}. Alguém precisa juntar à mão, no computador.`);
      const commit = await juntar(juncao.arvore, [b, a], `Traz o ${de} de volta para o ${para}`, quem);
      await empurrar(commit, para);
      return commit;
    },
  };
}
