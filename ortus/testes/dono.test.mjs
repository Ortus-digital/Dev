// Regras do painel do dono da plataforma, das conversas e do suporte. Sem banco e sem rede.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const saas = await import('@/lib/saas');
const { agruparFalhas, estadoDaRotina, lerAlerta, rotuloDaOrigem, ROTINAS } = await import('@/components/saas/operacao');
const { juntarFormulario } = await import('@/components/saas/formulario');
const { juntarMensagens, naoLidaPelaClinica, naoLidaPelaOrtus } = await import('@/lib/conversasRegras');
const { conferirConfiguracao } = await import('@/api/src/saude/configuracao');
const { FRASE_BANCO_DESATUALIZADO } = await import('@/lib/fraseDeErro');

const NOME_INTERNO = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;

// ------------------------------------------------------------------ cobrança

const estado = (nome, cobranca_automatica) => ({ estado: nome, cobranca_automatica, divida_desde: null, bloqueio_suspenso_ate: null, proxima_cobranca: null, ultimo_pagamento_em: null });
const situacao = (valor, dados, status = 'sem_fatura') => saas.situacaoDaCobranca({ valor_mensal_centavos: valor, status_financeiro: status }, dados);

test('a lista diz como cada clínica é cobrada', () => {
  assert.equal(situacao(0, estado('sem_cobranca', false)).id, 'nao_cobrada');
  assert.equal(situacao(29700, estado('sem_cobranca', false)).id, 'manual');
  assert.equal(situacao(29700, estado('sem_cobranca', false), 'inadimplente').id, 'manual_vencida');
  assert.equal(situacao(29700, estado('ativa', true)).id, 'automatica');
  assert.equal(situacao(0, estado('ativa', true)).id, 'sem_valor');
  assert.equal(situacao(29700, estado('em_atraso', true)).id, 'em_atraso');
  assert.equal(situacao(29700, estado('bloqueada', true)).id, 'bloqueada');
  assert.equal(situacao(29700, estado('cancelada', true)).id, 'cancelada');
  assert.equal(situacao(0, estado('suspensa', false)).id, 'suspensa');
});

test('sem o resumo das assinaturas não se afirma nada, nem entra em filtro', () => {
  for (const vazio of [null, undefined]) {
    assert.equal(situacao(0, vazio), null);
    assert.equal(saas.semCobrancaAutomatica(situacao(0, vazio)), false);
    assert.equal(saas.comAtraso(situacao(0, vazio)), false);
  }
});

test('os filtros da lista: quem não entra sozinho e quem deve', () => {
  assert.equal(saas.semCobrancaAutomatica(situacao(0, estado('sem_cobranca', false))), true);
  assert.equal(saas.semCobrancaAutomatica(situacao(29700, estado('sem_cobranca', false))), true);
  assert.equal(saas.semCobrancaAutomatica(situacao(29700, estado('ativa', true))), false);
  // Quem cancelou não é "sem cobrança": já não é cliente.
  assert.equal(saas.semCobrancaAutomatica(situacao(0, estado('cancelada', false))), false);
  assert.equal(saas.comAtraso(situacao(29700, estado('sem_cobranca', false), 'inadimplente')), true);
  assert.equal(saas.comAtraso(situacao(29700, estado('ativa', true))), false);
});

// ------------------------------------------------------------------- acessos

const pessoa = (id, extra) => ({ id, nivel_acesso: 'admin', is_super_admin: false, ativo: true, email: `p${id}@x.test`, clinicas_rede: [{ id: 1, nome: 'Raiz', convidado: false }], ...extra });

test('filial nova: só entra quem administra a raiz e é da casa', () => {
  const detalhe = {
    clinicas: [{ id: 2, is_matriz: false }, { id: 1, is_matriz: true }],
    profissionais: [
      pessoa(10, {}),
      pessoa(11, { clinicas_rede: [{ id: 1, nome: 'Raiz', convidado: true }] }),
      pessoa(12, { clinicas_rede: [{ id: 2, nome: 'Filial', convidado: false }] }),
      pessoa(13, { clinicas_rede: [{ id: 1, nome: 'Raiz' }] }),
      pessoa(14, { nivel_acesso: 'comum' }),
      pessoa(15, { ativo: false }),
      pessoa(16, { is_super_admin: true }),
    ],
  };
  assert.deepEqual(saas.administradoresDaRaiz(detalhe).map((x) => x.id), [10]);
  assert.deepEqual(saas.administradoresDaRaiz({ clinicas: [], profissionais: [pessoa(10, {})] }), []);
});

test('raiz: a marcada; sem marca, a mais antiga', () => {
  assert.equal(saas.unidadeRaiz([{ id: 9, is_matriz: true }, { id: 3, is_matriz: false }]).id, 9);
  assert.equal(saas.unidadeRaiz([{ id: 9, is_matriz: false }, { id: 3, is_matriz: null }]).id, 3);
  assert.equal(saas.unidadeRaiz([]), null);
});

test('convidado é quem só entra por convite; sem vínculo não é', () => {
  assert.equal(saas.soConvidado({ clinicas_rede: [{ id: 1, convidado: true }, { id: 2, convidado: true }] }), true);
  assert.equal(saas.soConvidado({ clinicas_rede: [{ id: 1, convidado: true }, { id: 2, convidado: false }] }), false);
  assert.equal(saas.soConvidado({ clinicas_rede: [] }), false);
});

test('quem recebe a fatura: o contato e quem administra a unidade principal, sem repetir', () => {
  const clinicas = [{ id: 2, is_matriz: false }, { id: 1, is_matriz: true }];
  const soDaFilial = pessoa(6, { email: 'filial@x.test', clinicas_rede: [{ id: 2, nome: 'Filial', convidado: false }] });
  const profissionais = [
    pessoa(1, { email: 'Ana@x.test' }),
    pessoa(2, { clinicas_rede: [{ id: 1, convidado: true }] }),
    pessoa(3, { nivel_acesso: 'comum' }),
    pessoa(4, { ativo: false }),
    pessoa(5, { email: null }),
    soDaFilial,
  ];
  assert.deepEqual(saas.destinatariosDaCobranca({ rede: { contato_email: 'ana@x.test' }, clinicas, profissionais }), ['ana@x.test']);
  // Só há administrador na filial e nenhum contato: ninguém recebe, e a tela avisa.
  assert.deepEqual(saas.destinatariosDaCobranca({ rede: { contato_email: null }, clinicas, profissionais: [soDaFilial] }), []);
  assert.deepEqual(saas.destinatariosDaCobranca({ rede: { contato_email: null }, clinicas: [], profissionais: [] }), []);
});

test('primeira fatura da cobrança automática: o mês e o vencimento que a rotina vai usar', () => {
  const primeira = (faturas, dia, hoje) => { const f = saas.primeiraFatura(faturas.map((competencia) => ({ competencia })), dia, hoje); return f && `${f.competencia} ${f.vencimento}`; };
  // Até dez dias depois do vencimento ela ainda cobra o mês corrente, com cinco dias de prazo.
  assert.equal(primeira([], 15, '2026-12-24'), '2026-12-01 2026-12-29');
  assert.equal(primeira([], 14, '2026-12-24'), '2026-12-01 2026-12-29');
  assert.equal(primeira([], 13, '2026-12-24'), '2027-01-01 2027-01-13');
  assert.equal(primeira([], 28, '2026-12-01'), '2026-12-01 2026-12-28');
  assert.equal(primeira([], 28, '2026-12-27'), '2026-12-01 2027-01-01');
  assert.equal(primeira([], 1, '2026-12-28'), '2027-01-01 2027-01-02');
  // Mês que já tem fatura, paga ou não, é pulado.
  assert.equal(primeira(['2026-12-01'], 15, '2026-12-24'), '2027-01-01 2027-01-15');
  assert.equal(primeira(['2026-12-01', '2027-01-01'], 15, '2026-12-24'), '2027-02-01 2027-02-15');
  assert.equal(primeira(['2027-01-01'], 15, '2026-12-24'), '2026-12-01 2026-12-29');
  // Dia fora da faixa conta como no banco: de 1 a 28.
  assert.equal(primeira([], 31, '2026-12-01'), '2026-12-01 2026-12-28');
});

test('e-mail de cobrança: o que saiu, o que falhou, o que espera e o que foi dispensado', () => {
  const aviso = (extra) => saas.situacaoDoAviso({ enviado_em: null, destinatarios: null, tentativas: 0, erro: null, ...extra });
  assert.deepEqual(aviso({}), { texto: 'na fila', falhou: false });
  const saiu = aviso({ enviado_em: '2026-12-24T12:00:00Z', destinatarios: 2, tentativas: 1 });
  assert.match(saiu.texto, /^enviado em 24\/12\/2026.* para 2$/);
  assert.equal(saiu.falhou, false);
  assert.deepEqual(aviso({ enviado_em: '2026-12-24T12:00:00Z', destinatarios: 0, erro: 'dispensado: a fatura já foi paga ou cancelada' }), { texto: 'não enviado: a fatura já foi paga ou cancelada', falhou: false });
  const falhou = aviso({ tentativas: 6, erro: 'A Resend recusou o envio (422): Invalid to' });
  assert.equal(falhou.falhou, true);
  assert.match(falhou.texto, /^não saiu \(6×\): /);
});

test('pagamento de clínica encerrada tem frase própria em "a conferir"', () => {
  assert.match(saas.MOTIVO_REVISAR.assinatura_encerrada, /encerrada ou suspensa/);
});

// ------------------------------------------------------------------- faturas

test('fatura nova vai para o primeiro mês sem fatura', () => {
  const f = (competencia) => ({ competencia });
  assert.equal(saas.mesSemFatura([], '2026-12-23'), '2026-12');
  assert.equal(saas.mesSemFatura([f('2026-12-01'), f('2027-01-01')], '2026-12-23'), '2027-02');
  assert.equal(saas.mesSemFatura([f('2026-11-01')], '2026-12-23'), '2026-12');
});

test('vencimento sugerido: o dia combinado, com pelo menos 5 dias de prazo', () => {
  assert.equal(saas.vencimentoNoMes('2027-01', 10, '2026-12-23'), '2027-01-10');
  assert.equal(saas.vencimentoNoMes('2026-12', 10, '2026-12-23'), '2026-12-28');
  assert.equal(saas.vencimentoNoMes('2026-12', 28, '2026-12-27'), '2027-01-01');
  assert.equal(saas.vencimentoNoMes('2027-02', 31, '2026-12-23'), '2027-02-28');
  assert.equal(saas.vencimentoNoMes('2027-02', Number.NaN, '2026-12-23'), '2027-02-10');
});

test('datas do painel são as de Brasília, seja qual for o fuso do computador', () => {
  assert.equal(saas.formatarData('2026-12-24T01:30:00Z'), '23/12/2026');
  assert.equal(saas.formatarData('2026-12-24'), '24/12/2026');
  assert.match(saas.formatarDataHora('2026-12-24T01:30:00Z'), /^23\/12\/2026.*22:30/);
  assert.equal(saas.formatarData(null), '—');
});

// ---------------------------------------------------------------------- CNPJ

test('CNPJ: o de só número e o de letra e número', () => {
  assert.equal(saas.mascaraCnpj('11222333000181'), '11.222.333/0001-81');
  assert.equal(saas.mascaraCnpj('12abc34501de35'), '12.ABC.345/01DE-35');
  assert.equal(saas.cnpjValido('11.222.333/0001-81'), true);
  assert.equal(saas.cnpjValido('11.222.333/0001-80'), false);
  assert.equal(saas.cnpjValido('12.ABC.345/01DE-35'), true);
  assert.equal(saas.cnpjValido('12.ABC.345/01DE-36'), false);
  assert.equal(saas.cnpjValido('00.000.000/0000-00'), false);
  assert.equal(saas.cnpjValido('11.222.333/0001'), false);
});

// ------------------------------------------------------------- frases de erro

const PADRAO = 'Não foi possível salvar.';

test('a frase do banco e a das rotas passam; o texto técnico não', () => {
  const recusa = 'A matriz precisa de pelo menos um administrador. Promova outra pessoa antes.';
  assert.equal(saas.mensagemDeErro({ code: 'P0001', message: recusa }, PADRAO), recusa);
  assert.equal(saas.mensagemDeErro({ code: 'P0002', message: 'Fatura não encontrada.' }, PADRAO), 'Fatura não encontrada.');
  assert.equal(saas.mensagemDeErro(new Error('Esta clínica ainda tem unidades.'), PADRAO), 'Esta clínica ainda tem unidades.');
  for (const erro of [
    { code: '23505', message: 'duplicate key value violates unique constraint "x"' },
    { code: 'P0001', message: 'null value in column "x" violates not-null constraint' },
    new Error('update or delete on table "clinicas" violates foreign key constraint "pacientes_clinica_id_fkey"'),
    new TypeError("Cannot read properties of undefined (reading 'id')"),
    { message: '<html><body>502 Bad Gateway</body></html>' },
    { code: 'XX000', message: 'internal error' },
    null, undefined, 42,
  ]) assert.equal(saas.mensagemDeErro(erro, PADRAO), PADRAO);
});

test('banco atrasado, sessão vencida e queda de rede têm frase própria', () => {
  assert.equal(saas.mensagemDeErro({ code: '42883', message: 'function saas_x() does not exist' }, PADRAO), FRASE_BANCO_DESATUALIZADO);
  assert.match(saas.mensagemDeErro(new TypeError('Failed to fetch'), PADRAO), /Sem conexão/);
  assert.match(saas.mensagemDeErro({ message: 'TypeError: Failed to fetch', code: '' }, PADRAO), /Sem conexão/);
  assert.match(saas.mensagemDeErro({ code: 'rede', message: 'Failed to fetch' }, PADRAO), /Sem conexão/);
  assert.match(saas.mensagemDeErro({ code: 'sem_login', message: 'Sua sessão expirou. Entre de novo.' }, PADRAO), /sessão expirou/);
  assert.match(saas.mensagemDeErro({ code: '23503', message: 'violates foreign key constraint' }, PADRAO), /registros ligados/);
});

test('motivo que o servidor guardou sai sem nome interno', () => {
  for (const motivo of [
    'RESEND_API_KEY não configurada', 'RESEND_FROM_EMAIL não configurado',
    'NEXT_PUBLIC_APP_URL não configurada: sem endereço para o link de acesso.',
    'Sem destinatário: defina ALERTA_EMAILS ou um dono da plataforma com e-mail de acesso.',
    'Mercado Pago não configurado: informe o Access Token em Painel SaaS → Integrações (ou defina MERCADOPAGO_ACCESS_TOKEN).',
    'OUTRA_VARIAVEL_NOVA ausente',
  ]) {
    const lido = saas.motivoLegivel(motivo);
    assert.ok(lido.length > 10, motivo);
    assert.doesNotMatch(lido, NOME_INTERNO);
  }
  assert.equal(saas.motivoLegivel('RESEND_API_KEY não configurada'), 'Chave da Resend não configurada');
  assert.equal(saas.motivoLegivel('insert violates check constraint'), '');
  assert.equal(saas.motivoLegivel(null), '');
});

// ------------------------------------------------------------------ operação

test('rotina: rodou, falhou, parou, não terminou e está rodando', () => {
  const agora = Date.parse('2026-12-23T12:00:00Z');
  const lembretes = ROTINAS.find((r) => r.id === 'lembretes');
  const exec = (horas, extra) => ({ rotina: 'lembretes', iniciou_em: new Date(agora - horas * 3_600_000).toISOString(), terminou_em: new Date(agora).toISOString(), ok: true, ...extra });
  assert.equal(estadoDaRotina(lembretes, null, agora).texto, 'Nunca rodou');
  assert.equal(estadoDaRotina(lembretes, exec(3), agora).tom, 'bom');
  assert.match(estadoDaRotina(lembretes, exec(3, { ok: false }), agora).texto, /^Falhou/);
  // Parada vale mais que falha: a falha de três dias atrás não diz que ninguém rodou desde então.
  assert.match(estadoDaRotina(lembretes, exec(72, { ok: false }), agora).texto, /^Sem sinal/);
  assert.match(estadoDaRotina(lembretes, exec(1, { terminou_em: null, ok: null }), agora).texto, /^Não terminou/);
  assert.equal(estadoDaRotina(lembretes, exec(0.05, { terminou_em: null, ok: null }), agora).texto, 'Rodando agora');
});

test('as cinco rotinas, com a folga de cada uma', () => {
  assert.deepEqual(ROTINAS.map((r) => [r.id, r.toleranciaHoras]), [['lembretes', 20], ['assinaturas', 20], ['backup', 26], ['vigia', 1], ['rapida', 1]]);
});

test('todo item de configuração do servidor tem explicação, sem nome interno', () => {
  const nada = { env: {}, endereco: 'nenhum', pastaAceitaArquivo: false, segredos: 'ilegivel', pagamento: 'x', redesComCobranca: 2, planosAVenda: 3, googleIncompleto: true };
  const meio = { ...nada, env: { R2_ACCOUNT_ID: 'x', TWILIO_FROM: 'x' }, segredos: 'nenhum', redesComCobranca: 0 };
  const noDisco = { ...nada, env: { ORTUS_ARQUIVOS_PASTA: '/var/lib/ortus/arquivos' }, pastaAceitaArquivo: true };
  const itens = [nada, meio, noDisco].flatMap(conferirConfiguracao);
  // As duas de cada item que tem as duas.
  for (const duas of ['arquivos', 'cifra', 'pagamento']) assert.equal(new Set(itens.filter((i) => i.chave === duas).map((i) => i.nivel)).size, 2, duas);
  assert.ok(itens.length > 15);
  for (const item of itens) {
    const chave = `${item.nivel === 'aviso' ? 'aviso' : 'config'}:${item.chave}`;
    const lido = lerAlerta({ chave, detalhe: item.texto });
    assert.equal(lido.grupo, item.nivel === 'aviso' ? 'configuracao' : 'problema', chave);
    assert.notEqual(lido.titulo, 'Configuração do servidor', `${chave} sem explicação própria`);
    assert.doesNotMatch(`${lido.titulo} ${lido.texto}`, NOME_INTERNO, chave);
  }
});

test('alerta que o painel ainda não conhece aparece assim mesmo, sem nome interno', () => {
  const novo = lerAlerta({ chave: 'aviso:novidade', detalhe: 'Falta NOVA_VARIAVEL_X: algo não funciona.' });
  assert.equal(novo.grupo, 'configuracao');
  assert.doesNotMatch(novo.texto, NOME_INTERNO);
  assert.match(novo.texto, /algo não funciona/);
  assert.ok(lerAlerta({ chave: 'coisa_estranha', detalhe: null }).texto.length > 10);
});

test('alerta de rotina e de cobrança: título em palavras e onde resolver', () => {
  const rotina = lerAlerta({ chave: 'rotina:backup', detalhe: 'Cópia de segurança: nenhuma execução registrada. Confira o agendador.' });
  assert.deepEqual([rotina.titulo, rotina.texto, rotina.aba], ['Cópia de segurança', 'Nenhuma execução registrada. Confira o agendador.', null]);
  const pagamento = lerAlerta({ chave: 'pagamento:123', detalhe: 'Pagamento nº 123 precisa de conferência: Pagamento em duplicidade.' });
  assert.equal(pagamento.titulo, 'Pagamento a conferir');
  assert.equal(pagamento.aba, 'assinaturas');
  assert.match(pagamento.texto, /nº 123/);
});

test('cópia diária do banco e disco cheio: título em palavras, e o texto sem repetir o título', () => {
  const copia = lerAlerta({ chave: 'copia_banco', detalhe: 'Cópia diária do banco: a última é de 40 horas atrás. Veja o timer da cópia na VM.' });
  assert.deepEqual([copia.titulo, copia.texto, copia.grupo], ['Cópia diária do banco', 'A última é de 40 horas atrás. Veja o timer da cópia na VM.', 'problema']);
  const disco = lerAlerta({ chave: 'disco', detalhe: 'Disco do servidor: só 7% livre (3,1 GB). Cheio, o banco para de gravar.' });
  assert.deepEqual([disco.titulo, disco.texto], ['Disco do servidor', 'Só 7% livre (3,1 GB). Cheio, o banco para de gravar.']);
});

test('falhas juntas por parte do servidor, com o detalhe só para copiar', () => {
  const f = (origem, mensagem) => ({ origem, criado_em: '2026-12-23T12:00:00Z', mensagem, codigo: '23505', onde: null });
  const grupos = agruparFalhas([f('api/relatos', 'a'), f('rotina/lembretes', 'b'), f('rotina/lembretes', 'c')]);
  assert.deepEqual(grupos.map((g) => [g.rotulo, g.total]), [['Lembretes de consulta', 2], ['Relatos', 1]]);
  assert.match(grupos[0].detalhe, /23505 \| b/);
  assert.equal(rotuloDaOrigem('algo/novo'), 'Outra parte do servidor');
  // A falha que ninguém tratou chega com o método e o endereço da rota.
  assert.deepEqual(['POST /api/armazenamento', 'GET /api/public/midia/*caminho', 'GET /api/saude/vigia', 'PATCH /api/painel/redes/:id', 'POST /api/login/entrar'].map(rotuloDaOrigem),
    ['Arquivos', 'Arquivos', 'Vigia da operação', 'Painel SaaS', 'Entrada no sistema']);
  assert.deepEqual(agruparFalhas([]), []);
});

// --------------------------------------------------------------- formulários

test('reler o painel não apaga o que está sendo digitado', () => {
  const antes = { nome: 'A', valor: '10' };
  assert.deepEqual(juntarFormulario({ nome: 'A mudado', valor: '10' }, antes, { nome: 'B', valor: '20' }), { nome: 'A mudado', valor: '20' });
  assert.deepEqual(juntarFormulario(antes, antes, { nome: 'B', valor: '20' }), { nome: 'B', valor: '20' });
});

// ----------------------------------------------------------------- conversas

test('mensagens: sem repetir, em ordem, e a que está indo fica no fim', () => {
  const m = (id, segundo, extra) => ({ id, created_at: `2026-12-23T12:00:${String(segundo).padStart(2, '0')}+00:00`, ...extra });
  const indo = m('local-1', 1, { enviando: true });
  const lista = juntarMensagens([m('a', 1), m('b', 2), indo], [m('b', 2), m('c', 3)]);
  assert.deepEqual(lista.map((x) => x.id), ['a', 'b', 'c', 'local-1']);
  assert.deepEqual(juntarMensagens(lista, [m('z', 0)]).map((x) => x.id), ['z', 'a', 'b', 'c', 'local-1']);
  // O banco tira os zeros do fim da fração de segundo: a ordem continua certa.
  assert.deepEqual(juntarMensagens([], [
    { id: '2', created_at: '2026-12-23T12:00:01.123456+00:00' }, { id: '1', created_at: '2026-12-23T12:00:01.1+00:00' }, { id: '0', created_at: '2026-12-23T12:00:01+00:00' },
  ]).map((x) => x.id), ['0', '1', '2']);
});

test('suporte: cada lado sabe quando tem resposta nova', () => {
  const antes = '2026-12-23T12:00:00Z';
  const depois = '2026-12-23T13:00:00Z';
  assert.equal(naoLidaPelaClinica({ ultima_da_ortus_em: depois, clinica_leu_ate: antes }), true);
  assert.equal(naoLidaPelaClinica({ ultima_da_ortus_em: antes, clinica_leu_ate: depois }), false);
  assert.equal(naoLidaPelaClinica({ ultima_da_ortus_em: antes, clinica_leu_ate: null }), true);
  assert.equal(naoLidaPelaClinica({ ultima_da_ortus_em: null, clinica_leu_ate: null }), false);
  assert.equal(naoLidaPelaOrtus({ ultima_da_clinica_em: depois, ortus_leu_ate: antes }), true);
});
