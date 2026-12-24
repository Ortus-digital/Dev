// Acesso: o que cada pessoa abre, para onde o guarda manda, o cookie que o proxy lê, as regras da tela Equipe, as frases
// dos convites, a saída sem internet e o que se lê do cadastro de quem entrou.
//   node --import ./testes/gancho.mjs --test testes/acesso.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import {
  ACESSO_DESCONHECIDO, administraAlguma, administraClinica, destinoDoGuarda, modulosDaPessoa, modulosNaClinica, montarAcesso, podeAbrir,
} from '@/lib/acessoModulos';
import { decodeModulesCookie, encodeModulesCookie, mapaDoCookie } from '@/lib/authCookies';
import { MODULES } from '@/lib/modules';
import { ROUTE_MODULE_MAP } from '@/lib/permissionPresets';
import { ehPaginaPublica } from '@/lib/rotasPublicas';
import { gerarSenhaTemporaria } from '@/lib/senhaTemporaria';
import {
  administraNaEquipe, lerValorComissao, mapasPorUnidade, papelNaEquipe, permissoesParaGravar, problemaNoHorario, semModulo, situacaoNaEquipe,
} from '@/app/ajustes/equipe/regrasEquipe';

const linha = (clinica_id, modulo, pode_acessar = true) => ({ clinica_id, modulo, pode_acessar });
const liberados = (mapa) => Object.keys(mapa).filter((m) => mapa[m]).sort();
const recepcao = {
  donoPlataforma: false,
  nivelAcesso: 'comum',
  clinicas: [{ id: '1', convidado: false }, { id: 2, convidado: false }],
  permissoes: [
    linha(1, 'agenda'), linha(1, 'financeiro'), linha(1, 'ficha_paciente', false), linha(2, 'agenda'), linha(2, 'ficha_paciente'),
    linha(9, 'financeiro'), linha(1, 'modulo_inventado'),
  ],
};
const adminEConvidado = {
  donoPlataforma: false, nivelAcesso: 'admin', clinicas: [{ id: 1, convidado: false }, { id: 2, convidado: true }], permissoes: [linha(2, 'agenda')],
};
const dono = { donoPlataforma: true, nivelAcesso: 'admin', clinicas: [], permissoes: [] };

test('uma clínica: só o que está ligado nela; sem linha é não', () => {
  assert.deepEqual(liberados(modulosDaPessoa(recepcao, '1')), ['agenda', 'financeiro']);
  assert.deepEqual(liberados(modulosDaPessoa(recepcao, '2')), ['agenda', 'ficha_paciente']);
});

test('todas as clínicas: só o que pode em todas', () => {
  assert.deepEqual(liberados(modulosDaPessoa(recepcao, 'all')), ['agenda']);
});

test('clínica em que a pessoa não entra não libera nada, mesmo com permissão sobrando', () => {
  assert.deepEqual(liberados(modulosNaClinica(recepcao, 9)), []);
  assert.deepEqual(liberados(modulosDaPessoa(recepcao, null)), []);
});

test('administrador pode tudo na casa dele e só o que ligaram onde é convidado', () => {
  assert.equal(liberados(modulosDaPessoa(adminEConvidado, '1')).length, MODULES.length);
  assert.deepEqual(liberados(modulosDaPessoa(adminEConvidado, '2')), ['agenda']);
  assert.deepEqual(liberados(modulosDaPessoa(adminEConvidado, 'all')), ['agenda']);
  assert.equal(administraClinica(adminEConvidado, 2), false);
  assert.equal(montarAcesso(adminEConvidado, 'all', null).admin, false);
  const naCasa = montarAcesso(adminEConvidado, '1', null);
  assert.equal(naCasa.admin, true);
  assert.equal(naCasa.pode('financeiro'), true);
  assert.equal(naCasa.pode('financeiro', 2), false);
  assert.equal(naCasa.administra(2), false);
  assert.equal(naCasa.administra(), true);
});

test('Equipe e Assinatura no menu: a unidade ativa ou, em todas, alguma que a pessoa administre', () => {
  assert.equal(administraAlguma(adminEConvidado, '1'), true);
  assert.equal(administraAlguma(adminEConvidado, '2'), false);
  assert.equal(administraAlguma(adminEConvidado, 'all'), true);
  assert.equal(administraAlguma(recepcao, 'all'), false);
  assert.equal(administraAlguma(adminEConvidado, null), false);
});

test('conta desligada e pessoa sem clínica não podem nada; dono da plataforma pode tudo, menos com a conta desligada', () => {
  assert.deepEqual(liberados(modulosDaPessoa({ ...adminEConvidado, ativo: false }, '1')), []);
  assert.deepEqual(liberados(modulosDaPessoa({ ...recepcao, clinicas: [] }, 'all')), []);
  assert.equal(liberados(modulosDaPessoa(dono, 'all')).length, MODULES.length);
  assert.deepEqual(liberados(modulosDaPessoa({ ...dono, ativo: false }, 'all')), []);
  assert.equal(administraClinica({ ...dono, ativo: false }, 1), false);
  assert.equal(montarAcesso({ ...dono, ativo: false }, 'all', null).admin, false);
});

test('menu e guarda: antes de saber, abre; depois de saber, só o que pode; Início sempre', () => {
  assert.equal(podeAbrir(ACESSO_DESCONHECIDO, '/financeiro'), true);
  assert.equal(ACESSO_DESCONHECIDO.pode('financeiro'), false);
  const lembrado = montarAcesso(null, '1', mapaDoCookie('agenda'));
  assert.equal(lembrado.pronto, false);
  assert.equal(podeAbrir(lembrado, '/financeiro'), false);
  assert.equal(podeAbrir(lembrado, '/agenda'), true);
  const acesso = montarAcesso(recepcao, 'all', null);
  for (const aberta of ['/dashboard', '/tarefas', '/perfil', '/mensagens', '/ajuda/suporte', '/assinatura']) assert.equal(podeAbrir(acesso, aberta), true, aberta);
  for (const fechada of ['/financeiro', '/pacientes', '/pacientes/123', '/configuracoes', '/ajustes/equipe', '/relatorios']) assert.equal(podeAbrir(acesso, fechada), false, fechada);
  assert.equal(acesso.pode(['financeiro', 'agenda']), true);
});

test('cookie: ausente é "não sei", vazio e "-" são nenhum, "*" é tudo', () => {
  assert.equal(decodeModulesCookie(undefined), null);
  assert.equal(decodeModulesCookie('').size, 0);
  assert.equal(decodeModulesCookie('-').size, 0);
  assert.equal(decodeModulesCookie('*'), 'all');
  assert.equal(decodeModulesCookie('%2A'), 'all');
  assert.equal(decodeModulesCookie('%'), null);
  assert.deepEqual([...decodeModulesCookie('agenda%2Cfinanceiro')], ['agenda', 'financeiro']);
  assert.equal(encodeModulesCookie(modulosDaPessoa(recepcao, null)), '-');
  assert.equal(encodeModulesCookie(modulosDaPessoa(adminEConvidado, '1')), '*');
  assert.deepEqual(liberados(mapaDoCookie(encodeModulesCookie(modulosDaPessoa(recepcao, '1')))), ['agenda', 'financeiro']);
  assert.equal(mapaDoCookie(undefined), null);
});

const situacao = (extra) => ({
  caminho: '/dashboard', perfilLido: true, trocarSenha: false, desligada: false, dono: false, unidades: 2, listaConfirmada: true,
  listaCarregando: false, unidadeAtiva: '1', acesso: montarAcesso(recepcao, '1', null), ...extra,
});

test('guarda: cada situação tem um destino só', () => {
  const vai = (extra) => destinoDoGuarda(situacao(extra));
  assert.equal(vai({}), null);
  assert.equal(vai({ caminho: '/agenda' }), null);
  assert.equal(vai({ caminho: '/relatorios' }), '/dashboard?acesso=negado');
  // Antes de o banco responder ninguém é barrado.
  assert.equal(vai({ caminho: '/relatorios', acesso: montarAcesso(null, '1', mapaDoCookie('agenda')) }), null);
  // Primeiro acesso vem antes de tudo, menos das páginas públicas.
  assert.equal(vai({ caminho: '/relatorios', trocarSenha: true, unidadeAtiva: null }), '/primeiro-acesso');
  assert.equal(vai({ caminho: '/primeiro-acesso', trocarSenha: true }), null);
  assert.equal(vai({ caminho: '/login', trocarSenha: true }), null);
  // Sem unidade escolhida: escolhe e volta para onde ia, com a busca.
  assert.equal(vai({ caminho: '/pacientes', busca: '?filtro=debito', unidadeAtiva: null }), '/selecao?redirect=%2Fpacientes%3Ffiltro%3Ddebito');
  assert.equal(vai({ unidadeAtiva: null }), '/selecao');
  assert.equal(vai({ unidadeAtiva: null, busca: '?acesso=negado&tela=%2Fpacientes%3Ffiltro%3Ddebito' }), '/selecao?redirect=%2Fpacientes%3Ffiltro%3Ddebito');
  assert.equal(vai({ unidadeAtiva: null, listaCarregando: true }), null);
  for (const caminho of ['/perfil', '/convite', '/mensagens', '/ajuda', '/ajuda/suporte', '/selecao', '/redefinir-senha']) assert.equal(vai({ caminho, unidadeAtiva: null }), null, caminho);
  // Nenhuma unidade: só quando o banco disse, e as telas do convite continuam abertas.
  const semClinica = { unidades: 0, unidadeAtiva: null, acesso: montarAcesso({ ...recepcao, clinicas: [] }, null, null) };
  assert.equal(vai({ ...semClinica }), '/selecao');
  assert.equal(vai({ ...semClinica, caminho: '/agenda' }), '/selecao');
  assert.equal(vai({ ...semClinica, listaConfirmada: false }), null);
  assert.equal(vai({ ...semClinica, listaCarregando: true }), null);
  assert.equal(vai({ ...semClinica, perfilLido: false }), null);
  assert.equal(vai({ ...semClinica, dono: true }), null);
  assert.equal(vai({ ...semClinica, caminho: '/perfil' }), null);
  // Painel do dono.
  assert.equal(vai({ caminho: '/super-admin' }), '/dashboard');
  assert.equal(vai({ caminho: '/super-admin', perfilLido: false }), null);
  assert.equal(vai({ caminho: '/super-admin', dono: true, unidadeAtiva: null }), null);
  // Conta desligada fica onde está: a tela explica.
  assert.equal(vai({ caminho: '/financeiro', desligada: true, unidades: 0, unidadeAtiva: null }), null);
});

test('guarda: em nenhuma combinação a pessoa fica rodando entre telas', () => {
  const caminhos = [
    ...ROUTE_MODULE_MAP.map((r) => r.prefix), '/', '/login', '/acesso', '/selecao', '/primeiro-acesso', '/redefinir-senha', '/perfil', '/convite',
    '/mensagens', '/ajuda', '/ajuda/suporte', '/assinatura', '/super-admin', '/configuracoes/sincronizacao', '/pacientes/abc', '/ajustes/comissoes',
  ];
  const acessos = [
    ACESSO_DESCONHECIDO,
    montarAcesso(null, '1', mapaDoCookie('-')),
    montarAcesso({ ...recepcao, permissoes: [] }, '1', null),
    montarAcesso(recepcao, 'all', null),
    montarAcesso(dono, '1', null),
  ];
  const simNao = [false, true];
  let conferidas = 0;
  for (const caminho of caminhos) for (const acesso of acessos) for (const unidades of [0, 1, 2]) for (const unidadeAtiva of unidades ? [null, '1', 'all'] : [null]) {
    for (const perfilLido of simNao) for (const trocarSenha of simNao) for (const desligada of simNao) for (const eDono of simNao) {
      for (const listaConfirmada of simNao) for (const listaCarregando of simNao) {
        const estado = { perfilLido, trocarSenha, desligada, dono: eDono, unidades, listaConfirmada, listaCarregando, unidadeAtiva, acesso };
        let onde = caminho;
        let passos = 0;
        for (;;) {
          const destino = destinoDoGuarda({ ...estado, caminho: onde });
          if (!destino) break;
          passos += 1;
          assert.ok(passos <= 2, `de ${caminho} não para: ${JSON.stringify({ ...estado, acesso: undefined })}`);
          assert.ok(destino.startsWith('/') && !destino.startsWith('/login'), destino);
          onde = destino.split('?')[0];
        }
        if (ehPaginaPublica(caminho)) assert.equal(passos, 0, caminho);
        conferidas += 1;
      }
    }
  }
  assert.ok(conferidas > 5000);
});

test('proxy: o cookie barra só quem se sabe que não pode, e diz a tela pedida', async () => {
  registerHooks({ resolve: (pedido, contexto, seguir) => seguir(pedido === 'next/server' ? 'next/server.js' : pedido, contexto) });
  const { proxy } = await import('@/proxy');
  const { NextRequest } = await import('next/server.js');
  const pedir = async (caminho, cookie) => {
    const r = await proxy(new NextRequest(`http://localhost:3000${caminho}`, { headers: cookie ? { cookie } : {} }));
    return { status: r.status, para: (r.headers.get('location') || '').replace('http://localhost:3000', '') };
  };
  const seguiu = { status: 200, para: '' };
  assert.deepEqual(await pedir('/financeiro', 'ortus_auth=1'), seguiu, 'sem cookie de módulos ninguém sabe: passa');
  assert.deepEqual(await pedir('/financeiro', 'ortus_auth=1; ortus_modules=*'), seguiu);
  assert.deepEqual(await pedir('/financeiro', 'ortus_auth=1; ortus_modules=%2A'), seguiu);
  assert.deepEqual(await pedir('/agenda', 'ortus_auth=1; ortus_modules=agenda%2Cfinanceiro'), seguiu);
  for (const nenhum of ['ortus_modules=', 'ortus_modules=-', 'ortus_modules=agenda']) {
    assert.deepEqual(await pedir('/financeiro', `ortus_auth=1; ${nenhum}`), { status: 307, para: '/dashboard?acesso=negado&tela=%2Ffinanceiro' }, nenhum);
  }
  assert.deepEqual(await pedir('/pacientes?filtro=debito', 'ortus_auth=1; ortus_modules=-'), { status: 307, para: '/dashboard?acesso=negado&tela=%2Fpacientes%3Ffiltro%3Ddebito' });
  for (const livre of ['/dashboard?acesso=negado', '/perfil', '/mensagens', '/ajuda', '/convite?id=1&chave=x']) assert.deepEqual(await pedir(livre, 'ortus_auth=1; ortus_modules=-'), seguiu, livre);
  assert.deepEqual(await pedir('/pacientes?filtro=debito'), { status: 307, para: '/login?redirect=%2Fpacientes%3Ffiltro%3Ddebito' });
  assert.equal((await pedir('/api/backup')).status, 401);
  assert.deepEqual(await pedir('/api/backup/processar'), seguiu, 'a rotina do agendador não tem cookie');
});

test('senha temporária: sem caracteres que se confundem, do tamanho pedido', () => {
  for (let i = 0; i < 300; i += 1) assert.match(gerarSenhaTemporaria(), /^[A-HJ-NP-Za-hjkm-np-z2-9]{10}$/);
  assert.equal(gerarSenhaTemporaria(16).length, 16);
  assert.notEqual(gerarSenhaTemporaria(), gerarSenhaTemporaria());
});

test('Equipe: grava só o módulo que mudou, na unidade certa', () => {
  const unidades = [{ id: 1, convidado: false }, { id: 2, convidado: true }];
  const lidos = mapasPorUnidade([1, 2], [linha(1, 'agenda'), linha(2, 'agenda'), linha(2, 'financeiro', null), linha(7, 'loja'), linha(1, 'inventado')]);
  assert.deepEqual(liberados(lidos['1']), ['agenda']);
  assert.deepEqual(liberados(lidos['2']), ['agenda']);
  const mapas = { 1: { ...lidos['1'], financeiro: true }, 2: { ...lidos['2'], agenda: false } };
  const base = { profissionalId: 5, unidades, lidos, mapas };
  assert.deepEqual(permissoesParaGravar({ ...base, nivel: 'comum' }), [
    { profissional_id: 5, clinica_id: 1, modulo: 'financeiro', pode_acessar: true },
    { profissional_id: 5, clinica_id: 2, modulo: 'agenda', pode_acessar: false },
  ]);
  // Administrador tem tudo na casa dele; onde é convidado os módulos continuam valendo.
  assert.deepEqual(permissoesParaGravar({ ...base, nivel: 'admin' }), [{ profissional_id: 5, clinica_id: 2, modulo: 'agenda', pode_acessar: false }]);
  assert.deepEqual(permissoesParaGravar({ ...base, nivel: 'comum', mapas: lidos }), []);
  // Leitura que não veio não vira "tudo desligado".
  assert.deepEqual(permissoesParaGravar({ ...base, nivel: 'comum', lidos: {} }), []);
  assert.equal(semModulo(lidos['1']), false);
  assert.equal(semModulo(mapasPorUnidade([3], [])['3']), true);
});

test('Equipe: papel e situação de cada pessoa', () => {
  const p = (extra) => ({ id: 1, nome: 'X', nivel_acesso: 'admin', clinicas: [{ id: 1, nome: 'A', convidado: false }], ...extra });
  assert.equal(papelNaEquipe(p()), 'Administrador');
  assert.equal(papelNaEquipe(p({ clinicas: [{ id: 1, nome: 'A', convidado: true }] })), 'Convidado de outra rede');
  assert.equal(administraNaEquipe(p({ clinicas: [{ id: 1, nome: 'A', convidado: true }] })), false);
  assert.equal(papelNaEquipe(p({ clinicas: [{ id: 1, nome: 'A', convidado: true }, { id: 2, nome: 'B', convidado: false }] })), 'Administrador');
  assert.equal(papelNaEquipe(p({ nivel_acesso: 'comum' })), null);
  assert.equal(situacaoNaEquipe(p()).rotulo, 'Ativo');
  assert.equal(situacaoNaEquipe(p({ precisa_trocar_senha: true })).rotulo, 'Senha provisória');
  assert.equal(situacaoNaEquipe(p({ ativo: false, precisa_trocar_senha: true })).rotulo, 'Desativado');
});

test('Equipe: horário e comissão conferidos antes de gravar', () => {
  const h = (extra) => ({ inicio: '08:00', fim: '18:00', intervalo: 30, limiteSimultaneo: 1, dias: { seg: true }, observacoes: '', ...extra });
  assert.equal(problemaNoHorario(h()), null);
  assert.equal(problemaNoHorario(h({ intervalo: 720 })), null);
  for (const errado of [{ inicio: '' }, { fim: '24:00' }, { fim: '08:00' }, { intervalo: 0 }, { intervalo: 4 }, { intervalo: 721 }, { intervalo: 10.5 }, { limiteSimultaneo: 0 }, { dias: { seg: false } }]) {
    assert.equal(typeof problemaNoHorario(h(errado)), 'string', JSON.stringify(errado));
  }
  assert.deepEqual(lerValorComissao('percentual', '12,5'), { valor: 12.5 });
  assert.deepEqual(lerValorComissao('percentual', '100'), { valor: 100 });
  assert.deepEqual(lerValorComissao('valor_fixo', '250'), { valor: 250 });
  // O mesmo jeito de escrever dinheiro das outras telas: com três casas, o ponto separa milhar.
  assert.deepEqual(lerValorComissao('valor_fixo', '1.250,50'), { valor: 1250.5 });
  assert.deepEqual(lerValorComissao('valor_fixo', '10.000'), { valor: 10000 });
  for (const [tipo, texto] of [['percentual', '101'], ['percentual', '0'], ['valor_fixo', ''], ['valor_fixo', ' '], ['valor_fixo', '-5'], ['valor_fixo', 'abc'], ['valor_fixo', '0,001']]) {
    assert.ok('erro' in lerValorComissao(tipo, texto), `${tipo} ${texto}`);
  }
});

// Os módulos abaixo criam o cliente do Supabase ao carregar; nada aqui fala com a rede.
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:1';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'chave-de-teste';

test('convite: a tela só mostra o que foi escrito para pessoas', async () => {
  const { conviteErroSemConta, mensagemErroConvite } = await import('@/lib/convites');
  const frase = (code, message) => mensagemErroConvite({ code, message }, 'Frase da tela.');
  // As regras do convite passam inteiras.
  assert.equal(frase('22023', 'Este convite expirou.'), 'Este convite expirou.');
  assert.equal(frase('42501', 'Este convite não é seu.'), 'Este convite não é seu.');
  assert.equal(frase('P0002', 'Convite não encontrado.'), 'Convite não encontrado.');
  assert.match(frase('P0001', 'Antes de aceitar, abra o link do convite que chegou no seu e-mail.'), /^Antes de aceitar/);
  // Texto do Postgres, do PostgREST ou do servidor não passa, tenha ou não palavra conhecida.
  for (const [code, message] of [
    ['XX000', 'banco fora'], ['57014', 'canceling statement due to statement timeout'], ['42P10', 'there is no unique or exclusion index'],
    ['23505', 'duplicate key value violates unique constraint "convites_equipe_pkey"'], ['PGRST116', 'JSON object requested, multiple rows returned'],
    [undefined, 'upstream connect error'], [undefined, ''],
  ]) assert.equal(frase(code, message), 'Frase da tela.', message);
  assert.equal(mensagemErroConvite(null, 'Frase da tela.'), 'Frase da tela.');
  // Conexão que caiu e login vencido têm a frase de sempre, que diz o que fazer.
  assert.match(mensagemErroConvite(new TypeError('Failed to fetch'), 'Frase da tela.'), /^Sem conexão com o servidor/);
  assert.match(frase('PGRST301', 'JWT expired'), /^Sua sessão expirou/);
  assert.equal(conviteErroSemConta({ code: 'P0002', message: 'Nenhuma conta Ortus usa este e-mail.' }), true);
  assert.equal(conviteErroSemConta({ code: '22023', message: 'Você já participa desta equipe.' }), false);
});

test('sair sem internet: o aplicativo pergunta antes; o site e quem está conectado, não', async () => {
  const { modoDados } = await import('@/lib/local/cliente');
  const { supabase } = await import('@/lib/supabase');
  const { confirmarSaida } = await import('@/lib/sessao');
  const buscar = globalThis.fetch;
  const navegador = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const rede = (ligada) => Object.defineProperty(globalThis, 'navigator', { value: { onLine: ligada }, configurable: true });
  const quem = supabase.auth.getUser;
  let perguntas = [];
  const responder = (sim) => (mensagem, opcoes) => { perguntas.push({ mensagem, ...opcoes }); return Promise.resolve(sim); };
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ desktop: true }), { headers: { 'content-type': 'application/json' } });
    assert.equal(await modoDados(), 'local');

    rede(true);
    supabase.auth.getUser = async () => ({ data: { user: { id: '1' } }, error: null });
    assert.equal(await confirmarSaida(responder(false)), true, 'com internet sai direto');
    supabase.auth.getUser = async () => ({ data: { user: null }, error: Object.assign(new Error('Auth session missing!'), { status: 400 }) });
    assert.equal(await confirmarSaida(responder(false)), true, 'login que já acabou também sai direto');
    assert.equal(perguntas.length, 0);

    rede(false);
    assert.equal(await confirmarSaida(responder(false)), false, 'sem rede, quem desiste fica');
    assert.equal(await confirmarSaida(responder(true)), true, 'e quem confirma sai');
    // Rede ligada, mas sem chegar à nuvem: o sistema não sabe, a pergunta sim.
    rede(true);
    supabase.auth.getUser = async () => ({ data: { user: null }, error: new TypeError('Failed to fetch') });
    assert.equal(await confirmarSaida(responder(false)), false);
    supabase.auth.getUser = async () => { throw new TypeError('Failed to fetch'); };
    assert.equal(await confirmarSaida(responder(false)), false);
    assert.equal(perguntas.length, 4);
    assert.match(perguntas[0].mensagem, /só dá para entrar de novo quando a conexão voltar/);
    assert.equal(perguntas[0].focoNoCancelar, true, 'o Enter não sai');
  } finally {
    globalThis.fetch = buscar;
    supabase.auth.getUser = quem;
    if (navegador) Object.defineProperty(globalThis, 'navigator', navegador);
  }
});

test('cadastro de quem trabalha: as telas pedem as colunas pelo nome, e nenhuma é pessoal', async () => {
  const { COLUNAS_DO_PERFIL } = await import('@/lib/profileSession');
  const pessoais = ['cpf', 'telefone', 'email', 'usuario_email', 'endereco', 'cep', 'cidade', 'estado', 'uf', 'sexo'];
  const colunas = COLUNAS_DO_PERFIL.split(',').map((c) => c.trim());
  assert.deepEqual(colunas.filter((c) => pessoais.includes(c) || c === '*'), []);
  // O que a casca usa do perfil tem de continuar vindo.
  for (const c of ['id', 'user_id', 'nome', 'cargo', 'foto_url', 'nivel_acesso', 'ativo', 'is_super_admin', 'precisa_trocar_senha']) assert.ok(colunas.includes(c), c);

  const raiz = path.join(import.meta.dirname, '..');
  const achados = [];
  const olhar = (pasta) => {
    for (const nome of fs.readdirSync(path.join(raiz, pasta), { withFileTypes: true })) {
      const caminho = `${pasta}/${nome.name}`;
      if (nome.isDirectory()) { olhar(caminho); continue; }
      if (!/\.tsx?$/.test(nome.name)) continue;
      const texto = fs.readFileSync(path.join(raiz, caminho), 'utf8');
      // Contagem com `head: true` não traz linha nenhuma.
      if (/from\('profissionais'\)\s*\.select\(\s*(\)|['"`]\*['"`]\s*\))/.test(texto)) achados.push(caminho);
    }
  };
  for (const pasta of ['app', 'components', 'hooks', 'lib']) olhar(pasta);
  assert.deepEqual(achados, [], 'peça as colunas: lib/profileSession.ts');
});
