// WhatsApp: regras, agendador com dois computadores, reserva na nuvem, religação e o serviço inteiro
// (server.mjs) sobre peças de mentira. Nada aqui abre porta, navegador ou internet.
import test, { after, before, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { resolverTemplate, textoSemModelo } from '@/lib/comunicacao';
import { FALHAS_DEFINITIVAS, envioInterrompido, erroDeEnvio, juntarTentativas } from '@/lib/whatsappEnvios';
import { AUTOMACOES_PADRAO, juntarAutomacoes, normalizarAutomacoes } from '@/lib/whatsappAutomacoes';
import { ligarGatewayNaApi } from '@/lib/whatsappGateway';
import { chaveDaClinica, criarRotaWhatsapp } from '@/lib/whatsappRota';
import { RESPOSTAS_RAPIDAS_PADRAO, normalizarRespostasRapidas } from '@/lib/whatsappRespostas';
import { chaveTelefone, formatarTelefone, linkWhatsappDoAparelho, numeroWhatsapp, telefoneParaMandar } from '@/lib/whatsappTelefone';
import { noAplicativo } from './rota-do-next.mjs';
import { criarNuvem, ligarServico, zap } from './whatsapp-falso.mjs';
import { criarAgendador } from '../services/whatsapp/lib/agendador.mjs';
import { criarReligacao } from '../services/whatsapp/lib/religacao.mjs';
import {
  FRASE_INTERROMPIDO, FRASE_MUDOU, agendadaPronta, aplicarVariaveis, avisoDeMudanca, chaveConfirmacao, chaveLembrete, comHorarioDoTexto, dentroDaJanela,
  depoisDaFalha, desdeAPrimeira, digitosTelefone, dizOHorario, esperaParaReligar, falhaDefinitiva, inicioDoDia, marcaVale, noFuso,
  proximaTentativa, telefoneParaGuardar, tipoDeQueda, ultimaMensagem,
} from '../services/whatsapp/lib/regras.mjs';

const doAplicativo = createRequire(import.meta.url);
const { criarReservaWhatsapp } = doAplicativo('../desktop/lib/reservaWhatsapp.cjs');
const { criarNuvem: criarClienteDaNuvem } = doAplicativo('../desktop/lib/nuvem.cjs');

/** Quarta-feira, meio-dia em Brasília. */
const T0 = Date.parse('2026-12-23T15:00:00Z');
const MINUTO = 60_000;
const HORA = 60 * MINUTO;
const iso = (ms) => new Date(ms).toISOString();
const calado = (nome) => { mock.method(console, nome, () => {}); };

const TELEFONES = {
  '(55) 99999-1234': '5555999991234',
  '55 3222-1234': '555532221234',
  '+55 55 99999-1234': '5555999991234',
  '+55 99999-1234': '5555999991234',
  '(11)9 1234-7598': '5511912347598',
  '011 98888-7777': '5511988887777',
  '0 15 11 98888-7777': '5511988887777',
  '0055 11 98888-7777': '5511988887777',
  '5511999998888': '5511999998888',
  '+351 912 345 678': '351912345678',
  '+598 94 123 456': '59894123456',
  '98888-7777': null,
  '': null,
};

// ---------------------------------------------------------------------
describe('regras', () => {
  test('telefone: DDD 55, zero na frente, operadora, com e sem país', () => {
    for (const [digitado, certo] of Object.entries(TELEFONES)) assert.equal(digitosTelefone(digitado), certo, digitado);
    assert.equal(telefoneParaGuardar('(11) 98888-7777 recado mãe'), '5511988887777', 'a coluna do banco tem 20 caracteres');
  });

  test('variáveis: nome vazio não deixa espaço sobrando; o que não existe fica como está', () => {
    assert.equal(aplicarVariaveis('Olá {{paciente_nome}}! {{outra}}', { paciente_nome: 'Ana' }), 'Olá Ana! {{outra}}');
    assert.equal(aplicarVariaveis('Olá {{paciente_nome}}, tudo bem?', { paciente_nome: '' }), 'Olá, tudo bem?');
    assert.equal(aplicarVariaveis('Da 【nome da clínica】', { clinica_nome: 'Sol' }), 'Da Sol');
  });

  test('relógio da clínica: dia, hora e janela que passa da meia-noite', () => {
    const noite = new Date('2026-12-24T03:30:00Z');
    assert.equal(inicioDoDia(noite, 'America/Manaus').toISOString(), '2026-12-23T04:00:00.000Z');
    assert.equal(inicioDoDia(noite, 'America/Sao_Paulo').toISOString(), '2026-12-24T03:00:00.000Z');
    assert.equal(noFuso(noite, 'America/Rio_Branco').hm, '22:30');
    assert.equal(dentroDaJanela('07:59', { inicio: '08:00', fim: '20:00' }), false);
    assert.equal(dentroDaJanela('20:00', { inicio: '08:00', fim: '20:00' }), false);
    assert.equal(dentroDaJanela('23:10', { inicio: '08:00', fim: '00:00' }), true);
    assert.equal(dentroDaJanela('12:00', undefined), true);
  });

  test('lembrete: a chave leva a data; a marca sem data só vale na véspera', () => {
    assert.equal(chaveLembrete({ id: 9, data_hora: '2026-12-24T10:00:00-03:00' }), 'lembrete:9:202612241300');
    assert.equal(marcaVale('2026-12-23T12:00:00Z', '2026-12-24T13:00:00Z', 48), true);
    assert.equal(marcaVale('2026-12-23T12:00:00Z', '2026-12-30T13:00:00Z', 48), false);
    assert.equal(marcaVale(null, '2026-12-24T13:00:00Z', 48), false);
  });

  test('a última mensagem com o paciente: a que falhou não conta, a interrompida conta, e a chave antiga não diz o horário', () => {
    const linha = (chave, min, status = 'enviada', erro = null) => ({ chave, status, erro, created_at: iso(T0 - min * MINUTO), updated_at: iso(T0 - min * MINUTO) });
    const de = (...linhas) => { const u = ultimaMensagem(linhas); return u && [u.tipo, u.horario, u.volta]; };
    assert.equal(ultimaMensagem(undefined), null);
    assert.deepEqual(de(linha('confirmacao:9:202612241300', 60), linha('mudanca:9:202612241800:2#3', 10)), ['mudanca', '202612241800', 2]);
    assert.deepEqual(de(linha('confirmacao:9:202612241300', 60), linha('mudanca:9:202612241800', 10, 'falha', 'Não foi possível enviar.')), ['confirmacao', '202612241300', 1]);
    assert.deepEqual(de(linha('lembrete:9:202612241300', 60, 'falha', FRASE_INTERROMPIDO)), ['lembrete', '202612241300', 1]);
    assert.deepEqual(de(linha('confirmacao:9', 60)), ['confirmacao', null, 1]);
    assert.equal(chaveConfirmacao({ id: -9, data_hora: '2026-12-24T10:00:00-03:00' }), 'confirmacao:-9:202612241300');
    assert.equal(desdeAPrimeira([{ created_at: iso(T0) }, { created_at: iso(T0 - HORA) }]), iso(T0 - 25 * HORA));
    assert.equal(desdeAPrimeira([{ created_at: null }]), iso(0), 'sem a data de quando foi marcada, olha tudo');
  });

  test('mudou de horário: espera o sossego, corrige, e dois computadores que discordam não ficam se corrigindo', () => {
    const linha = (chave, min) => ({ chave, status: 'enviada', created_at: iso(T0 - min * MINUTO), updated_at: iso(T0 - min * MINUTO) });
    const ag = (hora, mudouHa) => ({ id: 9, data_hora: `2026-12-24T${hora}:00:00Z`, updated_at: iso(T0 - mudouHa * MINUTO) });
    const as13 = linha('confirmacao:9:202612241300', 600);
    assert.equal(avisoDeMudanca(ag(18, 5), [], T0), null, 'nenhuma mensagem saiu: não há o que corrigir');
    assert.equal(avisoDeMudanca(ag(18, 5), [linha('confirmacao:9', 600)], T0), null, 'chave antiga: não se sabe o horário que ela dizia');
    assert.equal(avisoDeMudanca(ag(13, 5), [as13], T0), null);
    assert.deepEqual(avisoDeMudanca(ag(18, 1), [as13], T0), { espera: true });
    assert.deepEqual(avisoDeMudanca(ag(18, 5), [as13], T0), { base: 'mudanca:9:202612241800' });
    const as18 = linha('mudanca:9:202612241800', 60);
    assert.deepEqual(avisoDeMudanca(ag(13, 5), [as13, as18], T0), { base: 'mudanca:9:202612241300' });
    const de13 = linha('mudanca:9:202612241300', 30);
    assert.deepEqual(avisoDeMudanca(ag(18, 5), [as13, as18, de13], T0), { base: 'mudanca:9:202612241800:2' }, 'foi, voltou e foi de novo');
    // A consulta daqui não mudou depois da última mensagem: quem avisou da mudança sabe mais do que este computador.
    assert.deepEqual(avisoDeMudanca(ag(13, 700), [as13, linha('mudanca:9:202612241800', 59)], T0), { espera: true });
    assert.deepEqual(avisoDeMudanca(ag(13, 700), [as13, as18], T0), { base: 'mudanca:9:202612241300' }, 'uma hora depois, não é atraso');
    assert.equal(avisoDeMudanca(ag(18, 90), [as13, as18, linha('mudanca:9:202612241300', 60)], T0), null, 'e cada um corrige o outro uma vez só');
    // Foi para as 18 h e voltou, e um computador sem internet ainda avisou das 18 h. Já ter dito as 13 h antes disso não impede.
    const foiEVoltou = [as13, linha('mudanca:9:202612241300', 500), linha('mudanca:9:202612241800', 90)];
    assert.deepEqual(avisoDeMudanca(ag(13, 200), foiEVoltou, T0), { base: 'mudanca:9:202612241300:2' });
    assert.equal(avisoDeMudanca(ag(13, 200), [...foiEVoltou, linha('mudanca:9:202612241300:2', 80), linha('mudanca:9:202612241800:2', 70)], T0), null, 'e também uma vez só');
    // Lembrete do horário velho, mandado por um computador que ainda não sabia da mudança: corrige.
    assert.deepEqual(avisoDeMudanca(ag(18, 90), [as13, linha('mudanca:9:202612241800', 80), linha('lembrete:9:202612241300', 5)], T0), { base: 'mudanca:9:202612241800:2' });
  });

  test('mensagem da versão antiga: o horário que ela dizia está no texto', () => {
    const ag = { id: 9, data_hora: '2026-12-24T13:00:00Z' };
    const agora = { data_consulta: '24/12', hora_consulta: '10:00' };
    const modelos = { confirmacao: { texto: 'Dia {{data_consulta}} às 【Hora da consulta】' }, lembrete: { texto: 'Amanhã às {{hora_consulta}}. Abrimos às 08:00.' } };
    const dizia = (chave, texto, m = modelos) => ultimaMensagem(comHorarioDoTexto([{ chave, texto, status: 'enviada', created_at: iso(T0) }], ag, m, agora)).horario;
    assert.equal(dizia('confirmacao:9', 'Dia 24/12 às 10:00'), '202612241300');
    assert.equal(dizia('confirmacao:9', 'Dia 23/12 às 10:00'), 'outro');
    assert.equal(dizia('lembrete:9', 'Amanhã às 10:00. Abrimos às 08:00.'), '202612241300', 'o modelo do lembrete não diz o dia');
    assert.equal(dizia('lembrete:9', 'Amanhã às 15:00. Abrimos às 08:00.'), 'outro');
    assert.equal(dizia('confirmacao:9', 'Dia 23/12 às 10:00', { confirmacao: { texto: 'Até breve!' } }), null, 'modelo que não diz o horário não resolve');
    assert.equal(dizia('confirmacao:9', null), null);
    assert.equal(comHorarioDoTexto([{ chave: 'confirmacao:9', texto: 'Até breve, Ana!' }], ag, modelos, agora).length, 0, 'não dizia o dia nem a hora: não há o que corrigir');
    assert.equal(dizia('confirmacao:9', 'Confirmada às 10:00'), '202612241300', 'o modelo ganhou o dia depois');
    assert.equal(dizia('confirmacao:9:202612231300', 'Dia 24/12 às 10:00'), '202612231300', 'com o horário na chave, o texto não importa');
    assert.equal(dizia('confirmacao:9', 'Dia 24/12 às 15:00h'), 'outro', 'a hora com o "h" colado também é hora');
    for (const texto of ['Às 10:00h', 'Dia _24/12_', 'Às _10:00_', 'Até _amanhã_', 'Até amanha']) {
      assert.equal(comHorarioDoTexto([{ chave: 'confirmacao:9:202612231300', texto }], ag, modelos, agora).length, 1, texto);
    }
  });

  test('modelo que diz o dia ou a hora', () => {
    for (const sim of ['{{data_consulta}}', 'às {{ hora_consulta }}', '【Hora da consulta】']) assert.equal(dizOHorario(sim), true, sim);
    for (const nao of ['Oi {{paciente_nome}}, até amanhã!', '', null]) assert.equal(dizOHorario(nao), false, String(nao));
  });

  test('nova tentativa: 10 minutos, 1 hora, e para na terceira', () => {
    const falha = (chave, erro, min) => ({ chave, status: 'falha', erro, updated_at: iso(T0 - min * MINUTO) });
    assert.deepEqual(proximaTentativa('a', [], T0), { chave: 'a' });
    assert.equal(proximaTentativa('a', [{ chave: 'a', status: 'enviada' }], T0), null);
    assert.equal(proximaTentativa('a', [{ chave: 'a', status: 'enviando' }], T0), null);
    assert.deepEqual(proximaTentativa('a', [falha('a', 'x', 5)], T0), { espera: true });
    assert.deepEqual(proximaTentativa('a', [falha('a', 'x', 11)], T0), { chave: 'a#2' });
    assert.deepEqual(proximaTentativa('a', [falha('a', 'x', 90), falha('a#2', 'x', 30)], T0), { espera: true });
    assert.deepEqual(proximaTentativa('a', [falha('a', 'x', 90), falha('a#2', 'x', 61)], T0), { chave: 'a#3' });
    assert.equal(proximaTentativa('a', [falha('a', 'x', 900), falha('a#2', 'x', 800), falha('a#3', 'x', 700)], T0), null);
    assert.equal(proximaTentativa('a', [falha('a', 'Este número não tem WhatsApp.', 900)], T0), null);
    assert.equal(proximaTentativa('a', [falha('a', FRASE_INTERROMPIDO, 900)], T0), null, 'não se sabe se chegou: ninguém repete');
  });

  test('agendada: volta para a fila até três vezes, com a espera contada da última', () => {
    let item = depoisDaFalha({ erro: null }, 'Não foi possível enviar.');
    assert.deepEqual(item, { status: 'pendente', erro: 'Tentativa 1 de 3: Não foi possível enviar.' });
    assert.equal(agendadaPronta({ ...item, updated_at: iso(T0 - 5 * MINUTO) }, T0), false);
    assert.equal(agendadaPronta({ ...item, updated_at: iso(T0 - 11 * MINUTO) }, T0), true);
    item = depoisDaFalha(depoisDaFalha(item, 'x'), 'x');
    assert.deepEqual(item, { status: 'falha', erro: 'x' });
    assert.equal(depoisDaFalha({}, 'Telefone inválido.').status, 'falha');
  });
});

// ---------------------------------------------------------------------
describe('o que a tela usa', () => {
  test('telefone: a mesma regra do serviço, e o de outro país não ganha o 55 no caminho', () => {
    for (const [digitado, certo] of Object.entries(TELEFONES)) {
      assert.equal(numeroWhatsapp(digitado), certo, digitado);
      // O que a tela guarda para o serviço mandar depois tem de voltar no mesmo número.
      assert.equal(digitosTelefone(telefoneParaMandar(digitado)), certo, digitado);
      assert.ok((telefoneParaMandar(digitado) || '').length <= 20);
    }
    assert.equal(linkWhatsappDoAparelho('(55) 99999-1234', 'oi'), 'https://wa.me/5555999991234?text=oi');
    assert.equal(formatarTelefone('5511988887777'), '(11) 98888-7777');
    assert.equal(formatarTelefone('+598 94 123 456'), '+598 94 123 456');
  });

  test('conversa e cadastro se encontram pelo telefone, com ou sem o 9, o zero e o país', () => {
    for (const [conversa, cadastro] of [
      ['5511988887777', '(11)9 8888-7777'], ['551188887777', '011 98888-7777'], ['555599991234', '(55) 99999-1234'], ['59894123456', '+598 94 123 456'],
    ]) assert.equal(chaveTelefone(conversa), chaveTelefone(cadastro), cadastro);
    assert.equal(chaveTelefone('98888-7777'), null);
  });

  test('histórico: as tentativas de uma mensagem viram uma linha', () => {
    const linha = (id, chave, status, minutos, erro = null) => ({ id, chave, tipo: 'lembrete', status, erro, created_at: iso(T0 - minutos * MINUTO), updated_at: iso(T0 - minutos * MINUTO) });
    const juntas = juntarTentativas([
      linha(1, 'lembrete:1:x', 'falha', 80, 'Não foi possível enviar.'), linha(2, 'lembrete:1:x#2', 'enviada', 70),
      linha(3, 'lembrete:2:x', 'falha', 5, 'WhatsApp desconectado.'),
      linha(4, 'lembrete:3:x', 'falha', 90, 'x'), linha(5, 'lembrete:3:x#2', 'falha', 80, 'x'), linha(6, 'lembrete:3:x#3', 'falha', 20, 'erro cru do navegador'),
      linha(7, 'lembrete:4:x', 'falha', 5, 'Este número não tem WhatsApp.'),
      linha(8, 'lembrete:5:x', 'enviando', 90),
      linha(9, 'lembrete:6:x', 'falha', 600, 'Não foi possível enviar.'),
    ], T0);
    assert.deepEqual(Object.fromEntries(juntas.map((e) => [e.chave.split(':')[1], [e.situacao, e.tentativas, e.motivo]])), {
      1: ['enviada', 2, null],
      2: ['refazendo', 1, 'WhatsApp desconectado.'],
      3: ['falha', 3, 'Não foi possível enviar.'],
      4: ['falha', 1, 'Este número não tem WhatsApp.'],
      5: ['falha', 1, FRASE_INTERROMPIDO],
      6: ['falha', 1, 'Não foi possível enviar.'],
    });
    assert.deepEqual(juntarTentativas([]), []);
  });

  test('agendada: a frase da tentativa e a que ficou presa', () => {
    assert.equal(erroDeEnvio('Tentativa 1 de 3: Não foi possível enviar.'), 'Ainda não saiu (tentativa 1 de 3). O Ortus tenta de novo sozinho.');
    assert.equal(erroDeEnvio(FRASE_INTERROMPIDO), FRASE_INTERROMPIDO);
    assert.equal(erroDeEnvio('Error: net::ERR'), 'Não foi possível enviar.');
    assert.equal(erroDeEnvio(null), null);
    assert.equal(envioInterrompido({ status: 'enviando', updated_at: iso(T0 - 61 * MINUTO) }, T0), true);
    assert.equal(envioInterrompido({ status: 'enviando', updated_at: iso(T0 - 5 * MINUTO) }, T0), false);
  });

  test('tela e serviço concordam sobre o que não se repete', () => {
    for (const frase of FALHAS_DEFINITIVAS) assert.equal(falhaDefinitiva(frase), true, frase);
    assert.equal(falhaDefinitiva('Não foi possível enviar.'), false);
  });

  test('toda frase que o serviço escreve para a pessoa passa pelo site', () => {
    const raiz = path.join(import.meta.dirname, '..');
    const ler = (arquivo) => fs.readFileSync(path.join(raiz, arquivo), 'utf8');
    const servico = ler('services/whatsapp/server.mjs');
    const gateway = ler('lib/whatsappGateway.ts');
    const frases = [
      ...[...servico.matchAll(/erroHttp\(\d+, '([^']+)'\)/g)].map((m) => m[1]),
      ...[...servico.matchAll(/sessao\.erro = '([^']+)'/g)].map((m) => m[1]),
      ...[...servico.matchAll(/^\s+[?:] '((?:O WhatsApp|Não foi)[^']+)'/gm)].map((m) => m[1]),
      ...[...servico.matchAll(/^(?:const FRASE_\w+ =|\s+[A-Z_]+:) '([^']+\.)'/gm)].map((m) => m[1]),
      FRASE_INTERROMPIDO,
    ];
    assert.ok(frases.length > 25, `${frases.length} frases`);
    // Estas duas respostas são da conversa entre programas; a tela nunca as vê.
    const internas = new Set(['JSON inválido.', 'Rota não encontrada.']);
    assert.deepEqual([...new Set(frases)].filter((f) => !internas.has(f) && !gateway.includes(`'${f}'`)), []);
  });

  test('modelo de mensagem: cada evento usa o seu, e o lembrete sem modelo fica com o texto padrão', () => {
    const modelo = (id, canal = 'whatsapp') => ({ id, canal, nome: id, corpo: id, ativo: true });
    const todos = [modelo('wa_confirmacao'), modelo('wa_aniversario'), modelo('wa_lembrete'), modelo('meu')];
    assert.equal(resolverTemplate(todos, 'lembrete', 'whatsapp').id, 'wa_lembrete');
    // A clínica apagou o do lembrete: não pode sair a confirmação nem o parabéns no lugar.
    const semLembrete = todos.filter((t) => t.id !== 'wa_lembrete');
    assert.equal(resolverTemplate(semLembrete, 'lembrete', 'whatsapp'), undefined);
    assert.equal(resolverTemplate(semLembrete, 'pos_consulta', 'whatsapp').id, 'meu');
    assert.equal(resolverTemplate(semLembrete.slice(0, 2), 'pos_consulta', 'whatsapp'), undefined);
    assert.equal(resolverTemplate(todos, 'confirmacao', 'whatsapp').id, 'wa_confirmacao');
    // O atalho de WhatsApp abre a conversa de quem pode nunca ter vindo: só a saudação, nem um modelo que a clínica criou.
    assert.equal(resolverTemplate(todos, 'generico', 'whatsapp'), undefined);
    assert.equal(textoSemModelo('generico', { paciente_nome: 'Maria Souza Alves', clinica_nome: 'Sol' }), 'Olá Maria!');
    assert.equal(textoSemModelo('generico', {}), 'Olá!');
    assert.equal(resolverTemplate([modelo('email_padrao', 'email')], 'generico', 'email').id, 'email_padrao');
  });

  test('automáticas: duas pessoas mudando mensagens diferentes não desfazem uma à outra', () => {
    const base = normalizarAutomacoes(null);
    const minha = { ...base, lembrete: { ...base.lembrete, ativo: true } };
    const daOutra = { ...base, aniversario: { ...base.aniversario, ativo: true }, janela: { inicio: '09:00', fim: '18:00' } };
    const junta = juntarAutomacoes(base, minha, daOutra);
    assert.equal(junta.lembrete.ativo, true);
    assert.equal(junta.aniversario.ativo, true);
    assert.deepEqual(junta.janela, { inicio: '09:00', fim: '18:00' });
    assert.deepEqual(Object.keys(junta), Object.keys(AUTOMACOES_PADRAO), 'mesma ordem: a tela compara o texto do JSON');
  });
});

// ---------------------------------------------------------------------
describe('o motor Baileys', () => {
  test('normaliza mensagem, citação, mídia e conversa sem abrir o WhatsApp', async () => {
    const { ClienteBaileys } = await import('../services/whatsapp/lib/baileys.mjs');
    const c = new ClienteBaileys({ clinicaId: '1', pasta: '/tmp/ortus-baileys-teste' });
    c.lib = { getContentType: (m) => Object.keys(m)[0] };
    c.euJids.add('5511000000000@c.us');
    c.registrarContato({ id: '5511999999999@s.whatsapp.net', name: 'Rosa Lima' });
    const raw = {
      key: { remoteJid: '5511999999999@s.whatsapp.net', id: 'ABC123', fromMe: false },
      message: {
        extendedTextMessage: {
          text: 'oi',
          contextInfo: {
            participant: '5511000000000@s.whatsapp.net',
            quotedMessage: { conversation: 'mensagem anterior' },
          },
        },
      },
      messageTimestamp: 1_700_000_000,
      pushName: 'Rosa',
    };
    const item = c.processarMensagem(raw, { contarNaoLida: true });
    assert.equal(item.id, 'false_5511999999999@c.us_ABC123');
    assert.deepEqual([item.chatId, item.deMim, item.texto, item.tipo, item.em], ['5511999999999@c.us', false, 'oi', 'chat', 1_700_000_000_000]);
    assert.deepEqual(item.citacao, { texto: 'mensagem anterior', tipo: 'chat', deMim: true, autor: '5511000000000' });
    const conversa = (await c.listarConversas())[0];
    assert.deepEqual([conversa.id, conversa.nome, conversa.telefone, conversa.ultima, conversa.naoLidas], ['5511999999999@c.us', 'Rosa Lima', '5511999999999', 'oi', 1]);
    assert.equal(c.buscarMensagens('5511999999999@c.us')[0].texto, 'oi');

    const imagem = c.processarMensagem({
      key: { remoteJid: '5511999999999@s.whatsapp.net', id: 'IMG123', fromMe: true },
      message: { imageMessage: { caption: 'foto', mimetype: 'image/jpeg', directPath: '/x' } },
      messageTimestamp: 1_700_000_100,
      status: 3,
    });
    assert.deepEqual([imagem.tipo, imagem.temMidia, imagem.texto, imagem.ack], ['image', true, 'foto', 3]);

    const apagada = c.processarMensagem({
      key: { remoteJid: '5511999999999@s.whatsapp.net', id: 'REV123', fromMe: false },
      message: { protocolMessage: { type: 0 } },
      messageTimestamp: 1_700_000_200,
    });
    assert.equal(apagada, null, 'protocolo de revogação não vira balão próprio');
    const c2 = c.getMessageById(item.id);
    assert.equal((await c2).hasMedia, false);
  });

  test('mídia e citação usam o @lid quando é o único endereço, e resolvem pelo número quando aparece', async () => {
    const { ClienteBaileys } = await import('../services/whatsapp/lib/baileys.mjs');
    const c = new ClienteBaileys({ clinicaId: '1', pasta: '/tmp/ortus-baileys-teste' });
    c.lib = { getContentType: (m) => Object.keys(m)[0] };
    c.registrarMapeamento('123456@lid', '5511977777777@s.whatsapp.net');
    const item = c.processarMensagem({
      key: { remoteJid: '123456@lid', id: 'LID123', fromMe: false },
      message: { conversation: 'pelo lid' },
      messageTimestamp: 1_700_000_300,
    });
    assert.equal(item.chatId, '5511977777777@c.us');
    assert.equal(item.texto, 'pelo lid');
  });
});

// ---------------------------------------------------------------------
describe('respostas rápidas da clínica', () => {
  test('sem nada salvo valem as padrão; lista salva é respeitada, inclusive vazia', () => {
    assert.deepEqual(normalizarRespostasRapidas(null), RESPOSTAS_RAPIDAS_PADRAO);
    assert.deepEqual(normalizarRespostasRapidas(undefined), RESPOSTAS_RAPIDAS_PADRAO);
    assert.deepEqual(normalizarRespostasRapidas([]), []);
    assert.deepEqual(normalizarRespostasRapidas('troço'), RESPOSTAS_RAPIDAS_PADRAO);
    assert.deepEqual(
      normalizarRespostasRapidas([
        { id: 'minha', nome: '  Bom dia  ', corpo: ' Olá {{paciente_nome}}! ' },
        { id: 'sem-corpo', nome: 'Vazia', corpo: '   ' },
        null,
      ]),
      [{ id: 'minha', nome: 'Bom dia', corpo: 'Olá {{paciente_nome}}!' }],
    );
  });
});

// ---------------------------------------------------------------------
describe('a rota /api/whatsapp, igual no site e no aplicativo', () => {
  const DONA = { clinicaId: '7', podeConectar: true, podeConversar: true };
  const RECEPCAO = { ...DONA, podeConectar: false };
  const SO_OLHA = { ...RECEPCAO, podeConversar: false };
  const NAO_CONCLUIU = 'O WhatsApp não conseguiu concluir agora. Tente de novo.';

  /** `servico(pedido, corpo)` faz as vezes do serviço: devolve [status, resposta], ou nada quando está fora do ar. */
  function ligar(t, servico, casa = {}) {
    const pedidos = [];
    const registros = [];
    const registrar = async ({ extra }, erro) => { registros.push(`${extra.etapa ?? extra.motivo}: ${erro.message}`); };
    Object.assign(process.env, { WHATSAPP_GATEWAY_URL: 'http://servico.teste', WHATSAPP_GATEWAY_SECRET: 'segredo' });
    ligarGatewayNaApi({ registrar });
    t.mock.method(globalThis, 'fetch', async (endereco, { method, headers, body }) => {
      assert.equal(headers['x-ortus-whatsapp-secret'], 'segredo');
      pedidos.push(`${method} ${endereco.replace('http://servico.teste/sessoes/7', '')}`);
      const resposta = servico(pedidos.at(-1), body && JSON.parse(body));
      if (!resposta) throw new TypeError('fetch failed');
      return Response.json(resposta[1], { status: resposta[0] });
    });
    return { ...criarRotaWhatsapp({ lerPacientes: async () => [], registrar, ...casa }), pedidos, registros };
  }

  test('o QR só vai para quem conecta, e o texto cru do navegador não vai para ninguém', async (t) => {
    const { consultar } = ligar(t, () => [200, { status: 'qr', qr: 'data:image/png;base64,x', numero: '+55 (11) 98888-7777', erro: 'net::ERR em /opt/ortus', pausa: 'sem_sinal', pasta: '/opt/ortus' }]);
    const { status, corpo } = await consultar(DONA, {});
    assert.equal(status, 200);
    assert.deepEqual(corpo, {
      configurado: true, modo: 'servidor', status: 'qr', qr: 'data:image/png;base64,x', numero: '5511988887777', nome: null, erro: NAO_CONCLUIU,
      agendador: true, religando: false, pausa: 'sem_sinal', outro: false, podeConectar: true, podeConversar: true,
    });
    assert.equal((await consultar(RECEPCAO, {})).corpo.qr, null);
  });

  test('quem não pode nem chega ao serviço, e cada leitura vai ao endereço dela', async (t) => {
    const { consultar, executar, pedidos } = ligar(t, () => [200, {}]);
    for (const acao of ['conversas', 'mensagens', 'midia', 'resolver']) assert.equal((await consultar(SO_OLHA, { acao })).status, 403, acao);
    assert.equal((await executar(SO_OLHA, { acao: 'enviar' })).status, 403);
    for (const acao of ['iniciar', 'desconectar']) assert.equal((await executar(RECEPCAO, { acao })).status, 403, acao);
    assert.equal((await executar(DONA, { acao: 'apagar' })).status, 400);
    assert.deepEqual(pedidos, []);
    await consultar(RECEPCAO, { acao: 'mensagens', chat: '55&lida=1', lida: '1' });
    await consultar(RECEPCAO, { acao: 'mensagens', chat: 'a@c.us' });
    await consultar(RECEPCAO, { acao: 'midia', msg: 'm/1' });
    await consultar(RECEPCAO, { acao: 'resolver', telefone: '+55 11' });
    await executar(DONA, { acao: 'desconectar' });
    assert.deepEqual(pedidos, ['GET /mensagens?chat=55%26lida%3D1&lida=1', 'GET /mensagens?chat=a%40c.us', 'GET /midia?msg=m%2F1', 'GET /resolver?telefone=%2B55%2011', 'DELETE ']);
    assert.deepEqual(['7', 7, '07', '0', '-7', '7 ', '', null, '1'.repeat(13)].map(chaveDaClinica), ['7', '7', null, null, null, null, null, null, null]);
  });

  test('conversa com o nome da ficha: o cadastro é lido uma vez por minuto, e a lista abre mesmo sem ele', async (t) => {
    let leituras = 0;
    const lerPacientes = async () => {
      leituras += 1;
      if (leituras > 1) throw new Error('banco fora');
      return [{ id: 'p1', nome: 'Rosa', telefone: '(11) 98888-7777' }, { id: 'p2', nome: 'Filho da Rosa', telefone: '11988887777' }];
    };
    t.mock.timers.enable({ apis: ['Date'], now: T0 });
    const { consultar, registros } = ligar(t, () => [200, [{ id: 'a', telefone: '5511988887777' }, { id: 'b', telefone: null }, { id: 'c', telefone: '5521900000000' }]], { lerPacientes });
    const nomes = async () => (await consultar(RECEPCAO, { acao: 'conversas' })).corpo.map((c) => c.paciente?.nome ?? null);
    assert.deepEqual([await nomes(), await nomes(), leituras], [['Rosa', null, null], ['Rosa', null, null], 1]);
    t.mock.timers.tick(MINUTO);
    assert.deepEqual([await nomes(), registros], [[null, null, null], ['pacientes_por_telefone: banco fora']]);
  });

  test('envio: só com a clínica em dia, e o arquivo tem de ser o que diz', async (t) => {
    let emDia = true;
    const { executar, pedidos } = ligar(t, (_pedido, corpo) => [200, corpo], { conferirEnvio: async () => { if (!emDia) throw new Error('modo de consulta'); } });
    const mandar = (arquivo) => executar(RECEPCAO, { acao: 'enviar', chatId: 'c', texto: 'oi', arquivo });
    const pdf = { mimetype: 'application/pdf', data: 'JVBERi0xLjQ=', nome: '../exame da Rosa?.pdf' };
    assert.deepEqual(await mandar(null), { status: 200, corpo: { chatId: 'c', texto: 'oi', arquivo: null } });
    assert.deepEqual((await mandar(pdf)).corpo.arquivo, { ...pdf, nome: '.._exame da Rosa_.pdf' });
    assert.equal((await mandar({ ...pdf, mimetype: 'image/png' })).status, 415);
    assert.equal((await mandar({ ...pdf, data: 'J'.repeat(14_000_001) })).status, 413);
    emDia = false;
    await assert.rejects(mandar(null), { message: 'modo de consulta' });
    assert.equal(pedidos.length, 2, 'o que foi recusado não chegou ao serviço');
  });

  test('responder, voz e apagar passam pela rota com o que a tela mandou', async (t) => {
    const { executar, consultar, pedidos } = ligar(t, () => [200, { ok: true }], { conferirEnvio: async () => {} });
    await executar(RECEPCAO, { acao: 'enviar', chatId: 'c', texto: 'oi', citacao: 'true_1@c.us_ABC', voz: true });
    await executar(RECEPCAO, { acao: 'excluir', chatId: 'c', msg: 'm1', paraTodos: true });
    assert.equal((await executar(SO_OLHA, { acao: 'excluir', chatId: 'c', msg: 'm1' })).status, 403);
    assert.equal((await consultar(RECEPCAO, { acao: 'mensagens', chat: 'c' })).status, 200);
    assert.deepEqual(pedidos, ['POST /enviar', 'POST /excluir', 'GET /mensagens?chat=c']);
  });

  test('serviço fora do ar ou que responde errado: frase fixa na tela, e o telefone não vai para o registro', async (t) => {
    let resposta = [404, { erro: 'Este número não tem WhatsApp.' }];
    const { consultar, registros } = ligar(t, () => resposta);
    const resolver = () => consultar(RECEPCAO, { acao: 'resolver', telefone: '11988887777' });
    assert.deepEqual(await resolver(), { status: 404, corpo: { erro: 'Este número não tem WhatsApp.' } });
    resposta = [500, { erro: 'Protocol error: Target closed' }];
    assert.deepEqual(await resolver(), { status: 502, corpo: { erro: NAO_CONCLUIU } });
    resposta = [401, { erro: 'Não autorizado.' }];
    assert.deepEqual(await resolver(), { status: 502, corpo: { erro: 'O serviço do WhatsApp recusou este servidor. Avise o suporte.' } });
    resposta = null;
    const { status, corpo } = await consultar(RECEPCAO, {});
    assert.deepEqual([status, corpo.status, corpo.erro], [200, 'offline', 'O WhatsApp ainda está abrindo. Tente de novo em alguns segundos.']);
    assert.equal(registros.length, 3, registros.join(' | '));
    assert.ok(registros[0].includes('Target closed') && !registros.join().includes('88887777'), registros.join(' | '));
  });

  test('no aplicativo, quem pode o quê sai do banco deste computador; fora dele a rota não existe', async (t) => {
    const { GET } = await import('@/app/api/whatsapp/route');
    const passe = (sub) => `x.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.x`;
    const pedir = (token = passe('u1')) => GET(new Request('http://127.0.0.1:3000/api/whatsapp?clinicaId=7', { headers: { authorization: `Bearer ${token}` } }));
    assert.equal((await pedir()).status, 404);

    noAplicativo(t, { WHATSAPP_GATEWAY_URL: 'http://servico.teste' });
    let sessao;
    let tabelas;
    t.mock.method(console, 'error', () => {});
    t.mock.method(globalThis, 'fetch', async (endereco, { body }) => {
      const { origin, pathname } = new URL(endereco);
      if (origin === 'http://servico.teste') return Response.json({ status: 'conectado' });
      if (!tabelas) throw new TypeError('fetch failed');
      if (pathname === '/sessao') return Response.json({ dados: sessao });
      const { tabela, filtros } = JSON.parse(body);
      return Response.json({ dados: (tabelas[tabela] || []).filter((l) => filtros.every((f) => String(l[f.col]) === String(f.valor))) });
    });
    const conta = (perfil = {}, vinculo = {}, comModulo = false) => ({
      profissionais: [{ id: 5, user_id: 'u1', nivel_acesso: 'comum', ...perfil }],
      profissionais_clinicas: [{ profissional_id: 5, clinica_id: 7, ...vinculo }],
      permissoes_modulos: [{ profissional_id: 5, clinica_id: 7, modulo: 'ficha_paciente', pode_acessar: comModulo }],
    });
    const DO_ADMIN = conta({ nivel_acesso: 'admin' });
    const SEM_VINCULO = [403, 'Sem permissão para esta clínica.'];
    for (const [caso, esperado, daSessao, doBanco, token] of [
      ['administrador', [true, true], {}, DO_ADMIN],
      ['administrador na clínica de origem, convidado nesta', [false, false], {}, conta({ nivel_acesso: 'admin' }, { convidado: true })],
      ['convidado com o módulo', [false, true], {}, conta({ nivel_acesso: 'admin' }, { convidado: true }, true)],
      ['recepção com o módulo', [false, true], {}, conta({}, {}, true)],
      ['sem o módulo', [false, false], {}, conta()],
      ['dono da plataforma', [true, true], {}, { profissionais: [{ id: 5, user_id: 'u1', is_super_admin: true }] }],
      ['conta desligada', SEM_VINCULO, {}, conta({ nivel_acesso: 'admin', ativo: false })],
      ['perfil que ainda não desceu: vê o estado, e só', [false, false], {}, {}],
      ['clínica em que a pessoa não entra', SEM_VINCULO, { clinicas: [] }, { ...DO_ADMIN, profissionais_clinicas: [] }],
      ['login que o site recusou', SEM_VINCULO, { precisa_entrar: true }, DO_ADMIN],
      ['outra pessoa acabou de entrar', [503, 'Conferindo o seu acesso. Espere alguns segundos e tente de novo.'], { acesso_pronto: false }, DO_ADMIN],
      ['passe de outra pessoa', SEM_VINCULO, {}, DO_ADMIN, passe('u2')],
      ['sem passe', [401, 'Sua sessão expirou. Entre de novo.'], {}, DO_ADMIN, ''],
      ['ninguém entrou neste computador', SEM_VINCULO, { user: null }, DO_ADMIN],
      ['o programa não respondeu', [503, 'Não foi possível confirmar a sessão neste computador.'], {}, null],
    ]) {
      sessao = { access_token: 'outro', user: { id: 'u1' }, clinicas: [{ id: 7, nome: 'Sol' }], ...daSessao };
      tabelas = doBanco;
      const resposta = await pedir(token);
      const corpo = await resposta.json();
      assert.deepEqual(resposta.status === 200 ? [corpo.podeConectar, corpo.podeConversar] : [resposta.status, corpo.erro], esperado, caso);
    }
  });
});

describe('religação', () => {
  test('motivo da queda: pessoa, passageira ou desconhecida', () => {
    for (const m of ['LOGOUT', 'UNPAIRED', 'CONFLICT', 'TOS_BLOCK']) assert.equal(tipoDeQueda(m), 'pessoa', m);
    for (const m of ['TIMEOUT', 'timeout', 'NAVEGADOR']) assert.equal(tipoDeQueda(m), 'passageira', m);
    for (const m of ['Max qrcode retries reached', '', undefined]) assert.equal(tipoDeQueda(m), 'desconhecida', String(m));
    assert.deepEqual([1, 2, 6, 99].map(esperaParaReligar), [1, 2, 30, 30].map((m) => m * MINUTO));
  });

  test('a espera cresce e só recomeça depois de uma conexão firme', () => {
    let agora = T0;
    const r = criarReligacao({ agora: () => agora });
    assert.equal(r.caiu('1', 'TIMEOUT'), true);
    assert.deepEqual(r.naHora(), []);
    agora += MINUTO;
    assert.deepEqual(r.naHora(), ['1']);
    r.conectou('1');
    assert.equal(r.esperando('1'), false);
    agora += MINUTO;
    r.caiu('1', 'TIMEOUT');
    agora += MINUTO;
    assert.deepEqual(r.naHora(), [], 'caiu logo em seguida: agora espera 2 minutos');
    agora += MINUTO;
    assert.deepEqual(r.naHora(), ['1']);
    r.conectou('1');
    agora += 11 * MINUTO;
    r.caiu('1', 'TIMEOUT');
    agora += MINUTO;
    assert.deepEqual(r.naHora(), ['1'], 'ficou firme: a conta recomeça');
  });

  test('quem saiu no celular não é religado; motivo desconhecido tem três chances', () => {
    let agora = T0;
    const r = criarReligacao({ agora: () => agora });
    assert.equal(r.caiu('1', 'LOGOUT'), false);
    agora += 24 * HORA;
    assert.deepEqual(r.naHora(), []);
    assert.deepEqual([1, 2, 3, 4].map(() => r.caiu('2', 'ALGO_NOVO')), [true, true, true, false]);
    agora += 24 * HORA;
    assert.deepEqual(r.naHora(), []);
  });
});

// ---------------------------------------------------------------------
describe('agendador, com dois computadores na mesma nuvem', () => {
  /** Uma nuvem e quantos computadores forem precisos, cada um com o próprio agendador e a própria memória. */
  async function clinica({ cfg = {}, fuso = 'America/Sao_Paulo' } = {}) {
    const c = { agora: T0 };
    const nuvem = criarNuvem({ agora: () => c.agora });
    nuvem.por('clinicas', { id: 1, nome: 'Sol', telefone: '1133334444', fuso_horario: fuso });
    nuvem.por('configuracoes_clinica', { clinica_id: 1, chave: 'whatsapp_automacoes', valor: cfg });
    Object.assign(process.env, { DATABASE_URL: nuvem.endereco, ORTUS_LOCAL_DB: '' });
    const { criarRepositorioNuvem } = await import('../services/whatsapp/lib/repositorioNuvem.mjs');
    c.nuvem = nuvem;
    c.pc = ({ repositorio = {} } = {}) => {
      const pc = { enviados: [], falhar: null, ligado: true, memoria: {}, registros: [] };
      const agendador = criarAgendador({
        repositorio: { ...criarRepositorioNuvem(), ...repositorio },
        agora: () => c.agora,
        pausa: async () => {},
        fraseDaFalha: (err) => err.message,
        registrar: (_id, etapa, err) => pc.registros.push(`${etapa}: ${err.message}`),
        enviar: async (_c, telefone, texto) => {
          await null;
          const falha = pc.falhar?.(telefone);
          if (falha) throw new Error(falha);
          pc.enviados.push([telefone, texto]);
        },
      });
      pc.rodar = () => agendador.processarClinica('1', { ligado: () => pc.ligado, memoria: pc.memoria });
      pc.textos = () => pc.enviados.map(([, texto]) => texto);
      return pc;
    };
    /** Deixa os computadores trabalharem até esta hora: de minuto em minuto no começo, depois mais espaçado. */
    c.ate = async (fim, ...pcs) => {
      for (let volta = 0; c.agora < fim; volta += 1) {
        await Promise.all(pcs.map((pc) => pc.rodar()));
        c.agora = Math.min(c.agora + (volta < 15 ? 1 : volta < 60 ? 5 : 20) * MINUTO, fim);
      }
    };
    c.consulta = (n, extra = {}) => {
      const p = nuvem.por('pacientes', { id: `p${n}`, clinica_id: 1, nome: `Pac${n} Silva`, telefone: `1198888${1000 + n}`, data_nascimento: null, ...extra.paciente });
      const { paciente: _dela, ...ag } = extra;
      return nuvem.por('agendamentos', {
        id: n, clinica_id: 1, paciente_id: p.id, status: 'agendado', data_hora: iso(T0 + 20 * HORA + n * 1000), created_at: iso(T0 - 30 * HORA), ...ag,
      });
    };
    return c;
  }

  test('confirmação percorre todas as consultas e cada mensagem sai uma vez', async () => {
    const c = await clinica({ cfg: { confirmacao: { ativo: true, texto: 'Oi {{paciente_nome}}', desde: iso(T0 - 40 * HORA) } } });
    for (let n = 1; n <= 45; n += 1) c.consulta(n);
    const [a, b] = [c.pc(), c.pc()];
    for (let i = 0; i < 6; i += 1) {
      await Promise.all([a.rodar(), b.rodar()]);
      c.agora += MINUTO;
    }
    const todos = [...a.enviados, ...b.enviados].map(([telefone]) => telefone);
    assert.equal(todos.length, 45);
    assert.equal(new Set(todos).size, 45);
    assert.ok(a.enviados.length && b.enviados.length, 'os dois computadores trabalharam');
  });

  test('sem a nuvem ninguém manda; quando ela volta, manda uma vez', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, texto: 'Dia {{data_consulta}} às {{hora_consulta}}', horasAntes: 24 } } });
    c.consulta(1);
    let fora = true;
    const espera = () => { throw Object.assign(new Error('reserva: sem_nuvem'), { espere: true, motivo: 'sem_nuvem' }); };
    const { criarRepositorioNuvem } = await import('../services/whatsapp/lib/repositorioNuvem.mjs');
    const original = criarRepositorioNuvem();
    const a = c.pc({ repositorio: { reservarEnvio: (...args) => (fora ? espera() : original.reservarEnvio(...args)) } });
    assert.deepEqual(await a.rodar(), { espera: 'sem_nuvem' });
    assert.equal(a.enviados.length, 0);
    fora = false;
    assert.deepEqual(await a.rodar(), { espera: null });
    assert.deepEqual(a.enviados, [['11988881001', 'Dia 24/12 às 08:00']]);
  });

  test('assinatura em modo de consulta: nada sai, e o motivo aparece', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, texto: 'x', horasAntes: 24 } } });
    c.consulta(1);
    c.nuvem.aceita.set('1', false);
    const a = c.pc();
    assert.deepEqual(await a.rodar(), { espera: 'consulta' });
    assert.equal(a.enviados.length, 0);
  });

  test('fuso da clínica no texto e na hora de mandar', async () => {
    const c = await clinica({ fuso: 'America/Rio_Branco', cfg: { lembrete: { ativo: true, texto: '{{hora_consulta}}', horasAntes: 24 } } });
    c.consulta(1);
    const a = c.pc();
    await a.rodar();
    assert.deepEqual(a.enviados.map(([, texto]) => texto), ['06:00']);
    c.agora = Date.parse('2026-12-23T12:30:00Z');
    c.consulta(2);
    await a.rodar();
    assert.equal(a.enviados.length, 1, '07:30 no Acre: ainda não abriu');
  });

  test('falha passageira é refeita três vezes; número sem WhatsApp, nenhuma', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, texto: 'x', horasAntes: 24 } } });
    c.consulta(1);
    c.consulta(2);
    const a = c.pc();
    a.falhar = (telefone) => (telefone.endsWith('1001') ? 'Não foi possível enviar.' : 'Este número não tem WhatsApp.');
    for (let i = 0; i < 200; i += 1) {
      await a.rodar();
      c.agora += MINUTO;
    }
    const chaves = c.nuvem.tabelas.whatsapp_envios.map((e) => e.chave.replace(/:\d{12}/, '')).sort();
    assert.deepEqual(chaves, ['lembrete:1', 'lembrete:1#2', 'lembrete:1#3', 'lembrete:2']);
    assert.ok(c.nuvem.tabelas.whatsapp_envios.every((e) => e.status === 'falha'));
  });

  test('uma falha no meio não segura as outras, e a que falhou sai depois', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, texto: 'x', horasAntes: 24 } } });
    for (let n = 1; n <= 3; n += 1) c.consulta(n);
    const a = c.pc();
    let caiu = true;
    a.falhar = (telefone) => (caiu && telefone.endsWith('1001') ? 'Não foi possível enviar.' : null);
    await a.rodar();
    caiu = false;
    assert.equal(a.enviados.length, 2);
    c.agora += 11 * MINUTO;
    await a.rodar();
    assert.deepEqual(a.enviados.map(([telefone]) => telefone.slice(-1)), ['2', '3', '1']);
    assert.equal(c.nuvem.tabelas.lembretes_agenda.length, 3, 'cada lembrete enviado marca a Agenda');
  });

  /** A que corrige, quando não há confirmação ligada que diga o dia e a hora. */
  const agoraE = (nome, dia, hora) => `Olá ${nome}! Sua consulta na Sol agora é dia ${dia} às ${hora}.\n\n${FRASE_MUDOU}`;

  test('remarcada recebe outra com o horário novo; o que a clínica mandou pela Agenda não repete', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, texto: '{{hora_consulta}}', horasAntes: 24 } } });
    const [um, dois] = [c.consulta(1), c.consulta(2)];
    c.nuvem.por('lembretes_agenda', { agendamento_id: dois.id, clinica_id: 1, canal: 'manual', enviado_em: iso(T0 - HORA) });
    const a = c.pc();
    await c.ate(T0 + 10 * MINUTO, a);
    assert.deepEqual(a.textos(), ['08:00']);
    c.nuvem.mudar(um, { data_hora: iso(T0 + 22 * HORA) });
    await c.ate(T0 + 30 * MINUTO, a);
    assert.deepEqual(a.textos(), ['08:00', agoraE('Pac1', '24/12', '10:00')]);
    assert.deepEqual(c.nuvem.tabelas.lembretes_agenda.map((l) => l.agendamento_id).sort(), [um.id, dois.id], 'a que corrige na véspera marca a Agenda');
  });

  // Confirmação e lembrete de 24 horas ligados, que é o mais comum.
  const HORARIOS = {
    confirmacao: { ativo: true, desde: iso(T0 - 90 * 24 * HORA), texto: 'Confirmada {{data_consulta}} {{hora_consulta}}' },
    lembrete: { ativo: true, horasAntes: 24, texto: 'Lembrete {{data_consulta}} {{hora_consulta}}' },
  };
  const mudou = (texto) => `${texto}\n\n${FRASE_MUDOU}`;
  const cada = (pcs) => pcs.flatMap((pc) => pc.textos());

  test('marcada para longe e trocada para amanhã: a última mensagem diz amanhã, uma vez, com dois computadores', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const pcs = [c.pc(), c.pc()];
    const ag = c.consulta(1, { created_at: iso(T0), data_hora: iso(T0 + 98 * HORA) });
    await c.ate(T0 + 30 * MINUTO, ...pcs);
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 21 * HORA) });
    await c.ate(T0 + 21 * HORA, ...pcs);
    assert.deepEqual(cada(pcs).sort(), ['Confirmada 24/12 09:00', 'Confirmada 27/12 14:00'].map((texto, i) => (i ? texto : mudou(texto))));
  });

  test('marcada para amanhã 9 h e trocada para 8 h', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const pcs = [c.pc(), c.pc()];
    const ag = c.consulta(1, { created_at: iso(T0), data_hora: iso(T0 + 21 * HORA) });
    await c.ate(T0 + HORA, ...pcs);
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 20 * HORA) });
    await c.ate(T0 + 20 * HORA, ...pcs);
    assert.deepEqual(cada(pcs).sort(), [mudou('Confirmada 24/12 08:00'), 'Confirmada 24/12 09:00']);
  });

  test('lembrada para 10 h, passa para 15 h, volta para 10 h, e vai de novo para 15 h', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const [a, b] = [c.pc(), c.pc()];
    const saiu = [];
    for (const pc of [a, b]) pc.enviados = { push: ([, texto]) => saiu.push(texto) };
    const [as10, as15] = [iso(T0 + 22 * HORA), iso(T0 + 27 * HORA)];
    const ag = c.consulta(1, { created_at: iso(T0 - 20 * HORA), data_hora: as10 });
    c.agora = T0 - 20 * HORA;
    await c.ate(T0 + HORA, a, b);
    for (const [horas, quando] of [[2, as15], [3, as10], [4, as15]]) {
      c.nuvem.mudar(ag, { data_hora: quando });
      await c.ate(T0 + horas * HORA, a, b);
    }
    await c.ate(T0 + 27 * HORA, a, b);
    assert.deepEqual(saiu, [
      'Confirmada 24/12 10:00', 'Lembrete 24/12 10:00', mudou('Confirmada 24/12 15:00'), mudou('Confirmada 24/12 10:00'), mudou('Confirmada 24/12 15:00'),
    ]);
  });

  test('mexeu e voltou no mesmo minuto, ou mudou outra coisa: nada sai', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const a = c.pc();
    const ag = c.consulta(1, { created_at: iso(T0), data_hora: iso(T0 + 98 * HORA) });
    const antes = ag.data_hora;
    await c.ate(T0 + 10 * MINUTO, a);
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 50 * HORA) });
    await c.ate(T0 + 11 * MINUTO, a);
    c.nuvem.mudar(ag, { data_hora: antes });
    await c.ate(T0 + 30 * MINUTO, a);
    c.nuvem.mudar(ag, { procedimento: 'Limpeza' });
    await c.ate(T0 + HORA, a);
    assert.deepEqual(a.textos(), ['Confirmada 27/12 14:00']);
  });

  test('só com o lembrete ligado: corrige na hora e lembra de novo na véspera do dia novo', async () => {
    const c = await clinica({ cfg: { lembrete: HORARIOS.lembrete } });
    const a = c.pc();
    const ag = c.consulta(1, { data_hora: iso(T0 + 20 * HORA) });
    await c.ate(T0 + HORA, a);
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 7 * 24 * HORA) });
    await c.ate(T0 + 2 * HORA, a);
    assert.deepEqual(a.textos(), ['Lembrete 24/12 08:00', agoraE('Pac1', '30/12', '12:00')], 'quem recebeu "amanhã" não vai à toa');
    assert.equal(c.nuvem.tabelas.lembretes_agenda.length, 0, 'fora da véspera, a Agenda ainda mostra que falta lembrar');
    await c.ate(T0 + 7 * 24 * HORA, a);
    assert.deepEqual(a.textos().slice(2), ['Lembrete 30/12 12:00']);
  });

  test('lembrete que diz "amanhã" e só a hora: a que corrige diz o dia certo, e mudar só o dia não repete a mensagem', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, horasAntes: 24, texto: 'Sua consulta é amanhã às {{hora_consulta}}.' } } });
    const a = c.pc();
    const ag = c.consulta(1, { data_hora: iso(T0 + 20 * HORA) });
    await c.ate(T0 + HORA, a);
    for (const [volta, dias] of [[1, 7], [2, 8]]) {
      c.nuvem.mudar(ag, { data_hora: iso(T0 + 20 * HORA + dias * 24 * HORA) });
      await c.ate(T0 + (1 + volta) * HORA, a);
    }
    assert.deepEqual(a.textos(), ['Sua consulta é amanhã às 08:00.', agoraE('Pac1', '31/12', '08:00'), agoraE('Pac1', '01/01', '08:00')]);
  });

  test('confirmação que não diz o dia, ou trocada depois por uma que não diz nada: a que corrige sai com o dia e a hora', async () => {
    const c = await clinica({ cfg: { confirmacao: { ...HORARIOS.confirmacao, texto: 'Confirmada às {{hora_consulta}}' } } });
    const a = c.pc();
    const [um, dois] = [c.consulta(1, { created_at: iso(T0), data_hora: iso(T0 + 98 * HORA) }), c.consulta(2, { created_at: iso(T0), data_hora: iso(T0 + 98 * HORA) })];
    await c.ate(T0 + HORA, a);
    c.nuvem.mudar(um, { data_hora: iso(T0 + 122 * HORA) });
    await c.ate(T0 + 2 * HORA, a);
    c.nuvem.tabelas.configuracoes_clinica[0].valor.confirmacao.texto = 'Até breve!';
    c.nuvem.mudar(dois, { data_hora: iso(T0 + 123 * HORA) });
    await c.ate(T0 + 3 * HORA, a);
    assert.deepEqual(a.textos().slice(2), [agoraE('Pac1', '28/12', '14:00'), agoraE('Pac2', '28/12', '15:00')]);
  });

  test('"te esperamos amanhã", sem dia nem hora, também fica errado quando a consulta passa para outra semana', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, horasAntes: 24, texto: 'Oi {{paciente_nome}}, te esperamos amanhã!' } } });
    const a = c.pc();
    const ag = c.consulta(1, { data_hora: iso(T0 + 20 * HORA) });
    await c.ate(T0 + HORA, a);
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 188 * HORA) });
    await c.ate(T0 + 2 * HORA, a);
    assert.deepEqual(a.textos(), ['Oi Pac1, te esperamos amanhã!', agoraE('Pac1', '31/12', '08:00')]);
  });

  test('sem a nuvem e com o relógio do computador atrasado: a que corrige sai uma vez, e não a cada dois minutos', async () => {
    const c = await clinica({ cfg: HORARIOS });
    // A reserva feita sem a nuvem leva a hora do computador, que está uma hora atrás da de lá.
    let semNuvem = false;
    const a = c.pc({ repositorio: { reservarEnvio: async (_clinica, chave, dados) => {
      if (c.nuvem.tabelas.whatsapp_envios.some((e) => e.chave === chave)) return null;
      const em = iso(c.agora - (semNuvem ? HORA : 0));
      return c.nuvem.por('whatsapp_envios', { clinica_id: 1, chave, status: 'enviando', ...dados, created_at: em, updated_at: em });
    } } });
    const ag = c.consulta(1, { created_at: iso(T0), data_hora: iso(T0 + 98 * HORA) });
    await c.ate(T0 + 10 * MINUTO, a);
    semNuvem = true;
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 122 * HORA) });
    await c.ate(T0 + 55 * MINUTO, a);
    assert.deepEqual(a.textos(), ['Confirmada 27/12 14:00', mudou('Confirmada 28/12 14:00')]);
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 123 * HORA) });
    await c.ate(T0 + 100 * MINUTO, a);
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 122 * HORA) });
    await c.ate(T0 + 140 * MINUTO, a);
    assert.deepEqual(a.textos().slice(2), [mudou('Confirmada 28/12 15:00'), mudou('Confirmada 28/12 14:00')], 'e continua corrigindo quando muda de novo');
  });

  test('um paciente desiste e outro fica com o horário: quem entrou é avisado, e quem saiu não recebe mais nada', async () => {
    const c = await clinica({ cfg: HORARIOS });
    // A marca na hora do teste: a de verdade usa o relógio da máquina.
    const a = c.pc({ repositorio: { marcarLembrete: async (_clinica, id) => c.nuvem.por('lembretes_agenda', { agendamento_id: id, clinica_id: 1, canal: 'whatsapp', enviado_em: iso(c.agora) }) } });
    const outro = (n) => c.nuvem.por('pacientes', { id: `outro${n}`, clinica_id: 1, nome: `Outro${n} Lima`, telefone: `1197777${1000 + n}`, data_nascimento: null });
    const [hoje, antiga] = [
      c.consulta(1, { created_at: iso(T0), data_hora: iso(T0 + 98 * HORA) }),
      c.consulta(2, { created_at: iso(T0 - 90 * HORA), data_hora: iso(T0 + 22 * HORA) }),
    ];
    await c.ate(T0 + 10 * MINUTO, a);
    assert.deepEqual(a.enviados, [['11988881001', 'Confirmada 27/12 14:00'], ['11988881002', 'Lembrete 24/12 10:00']]);
    c.nuvem.mudar(hoje, { paciente_id: outro(1).id });
    c.nuvem.mudar(antiga, { paciente_id: outro(2).id });
    await c.ate(T0 + HORA, a);
    c.nuvem.mudar(hoje, { data_hora: iso(T0 + 99 * HORA) });
    await c.ate(T0 + 2 * HORA, a);
    assert.deepEqual(a.enviados.slice(2), [
      ['11977771001', 'Confirmada 27/12 14:00'], ['11977771002', 'Lembrete 24/12 10:00'], ['11977771001', mudou('Confirmada 27/12 15:00')],
    ]);
  });

  test('o paciente trocou enquanto a rodada mandava as outras: quem saiu não é avisado', async () => {
    const c = await clinica({ cfg: { lembrete: HORARIOS.lembrete } });
    const a = c.pc();
    const [, dois] = [c.consulta(1), c.consulta(2)];
    const entrou = c.nuvem.por('pacientes', { id: 'outro', clinica_id: 1, nome: 'Outro Lima', telefone: '11977771000', data_nascimento: null });
    a.falhar = () => { c.nuvem.mudar(dois, { paciente_id: entrou.id }); a.falhar = null; return null; };
    await c.ate(T0 + 10 * MINUTO, a);
    assert.deepEqual(a.enviados.map(([telefone]) => telefone), ['11988881001', '11977771000']);
  });

  test('volta do recesso: remarcada de casa, com o programa fechado há doze dias', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const ag = c.consulta(1, { created_at: iso(T0), data_hora: iso(T0 + 16 * 24 * HORA) });
    await c.ate(T0 + HORA, c.pc());
    c.agora = T0 + 3 * 24 * HORA;
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 17 * 24 * HORA) });
    c.agora = T0 + 15 * 24 * HORA;
    const reaberto = c.pc();
    await c.ate(T0 + 15 * 24 * HORA + HORA, reaberto);
    assert.deepEqual(reaberto.textos(), [mudou('Confirmada 09/01 12:00')]);
  });

  test('volta do recesso no aplicativo: aberto antes de alguém entrar, a olhada do mês espera a agenda ficar em dia', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const ag = c.consulta(1, { created_at: iso(T0), data_hora: iso(T0 + 16 * 24 * HORA) });
    await c.ate(T0 + HORA, c.pc());
    const velha = { ...ag };
    c.agora = T0 + 3 * 24 * HORA;
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 17 * 24 * HORA) });
    c.agora = T0 + 15 * 24 * HORA;
    const { criarRepositorioNuvem } = await import('../services/whatsapp/lib/repositorioNuvem.mjs');
    const original = criarRepositorioNuvem();
    let entrou = false;
    const reaberto = c.pc({ repositorio: {
      porEmDia: async () => entrou,
      agendamentosMudados: async (clinicaId, desde, ate) => (entrou ? original.agendamentosMudados(clinicaId, desde, ate) : [velha].filter((x) => Date.parse(x.updated_at) >= Date.parse(desde))),
    } });
    await c.ate(c.agora + 10 * MINUTO, reaberto);
    entrou = true;
    await c.ate(c.agora + HORA, reaberto);
    assert.deepEqual(reaberto.textos(), [mudou('Confirmada 09/01 12:00')]);
  });

  test('só com a confirmação ligada: consulta marcada há semanas também é corrigida', async () => {
    const c = await clinica({ cfg: { confirmacao: HORARIOS.confirmacao } });
    c.agora = T0 - 20 * 24 * HORA;
    const a = c.pc();
    const ag = c.consulta(1, { created_at: iso(c.agora), updated_at: iso(c.agora), data_hora: iso(T0 + 50 * HORA) });
    await c.ate(c.agora + HORA, a);
    c.agora = T0;
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 100 * HORA) });
    await c.ate(T0 + HORA, a);
    assert.deepEqual(a.textos(), ['Confirmada 25/12 14:00', mudou('Confirmada 27/12 16:00')]);
  });

  test('mudou com o programa fechado há dias, ou enquanto a mensagem saía', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const a = c.pc();
    const [um, dois] = [c.consulta(1, { created_at: iso(T0), data_hora: iso(T0 + 200 * HORA) }), c.consulta(2, { created_at: iso(T0), data_hora: iso(T0 + 201 * HORA) })];
    a.falhar = (telefone) => {
      if (telefone.endsWith('1002') && !dois.mexida) c.nuvem.mudar(dois, { data_hora: iso(T0 + 151 * HORA), mexida: true });
      return null;
    };
    await c.ate(T0 + 10 * MINUTO, a);
    assert.deepEqual(a.textos(), ['Confirmada 31/12 20:00', 'Confirmada 31/12 21:00', mudou('Confirmada 29/12 19:00')]);
    c.agora = T0 + 5 * HORA;
    c.nuvem.mudar(um, { data_hora: iso(T0 + 150 * HORA) });
    c.agora = T0 + 72 * HORA;
    const reaberto = c.pc();
    await c.ate(T0 + 73 * HORA, reaberto);
    assert.deepEqual(reaberto.textos(), [mudou('Confirmada 29/12 18:00')]);
  });

  test('mexeram na consulta enquanto este computador dormia: a que corrige espera a agenda em dia e sai na rodada seguinte', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const ag = c.consulta(1, { created_at: iso(T0), data_hora: iso(T0 + 98 * HORA) });
    await c.ate(T0 + 10 * MINUTO, c.pc());
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 99 * HORA) });
    const daqui = { ...ag };
    c.agora += 5 * MINUTO;
    c.nuvem.mudar(ag, { procedimento: 'Limpeza' });
    c.agora = T0 + 3 * HORA;
    const { criarRepositorioNuvem } = await import('../services/whatsapp/lib/repositorioNuvem.mjs');
    const original = criarRepositorioNuvem();
    let emDia = false;
    const acordou = c.pc({ repositorio: { agendamentosMudados: (...args) => (emDia ? original.agendamentosMudados(...args) : [daqui]) } });
    await acordou.rodar();
    assert.deepEqual(acordou.textos(), []);
    emDia = true;
    c.agora += MINUTO;
    await acordou.rodar();
    assert.deepEqual(acordou.textos(), [mudou('Confirmada 27/12 15:00')]);
  });

  test('computador com a agenda atrasada não manda o horário velho por cima do novo', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const ag = c.consulta(1, { created_at: iso(T0 - 72 * HORA), updated_at: iso(T0 - 72 * HORA), data_hora: iso(T0 + 20 * HORA) });
    c.nuvem.por('whatsapp_envios', { clinica_id: 1, chave: chaveConfirmacao(ag), tipo: 'confirmacao', status: 'enviada', created_at: iso(T0 - 71 * HORA), updated_at: iso(T0 - 71 * HORA) });
    // Este só enxerga a consulta como ela era. O outro está em dia.
    const velha = { ...ag, paciente: c.nuvem.tabelas.pacientes[0] };
    const atrasado = c.pc({ repositorio: {
      agendamentosParaLembrete: async () => [{ ...velha }],
      agendamentosMudados: async () => [{ ...velha }],
      agendamentoAgora: async () => ({ status: 'agendado', data_hora: velha.data_hora }),
    } });
    const emDia = c.pc();
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 22 * HORA) });
    await c.ate(T0 + 10 * MINUTO, emDia);
    await c.ate(T0 + 50 * MINUTO, emDia, atrasado);
    assert.deepEqual([emDia.textos(), atrasado.textos()], [[mudou('Confirmada 24/12 10:00')], []]);
    // Atrasado para sempre: corrige uma vez, e os dois param.
    await c.ate(T0 + 5 * HORA, emDia, atrasado);
    assert.deepEqual([emDia.textos().length, atrasado.textos()], [1, [mudou('Confirmada 24/12 08:00')]]);
  });

  test('computador que acorda sem internet e avisa um horário que já não vale: a que corrige sai, mesmo sendo a volta de um horário', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const a = c.pc();
    const ag = c.consulta(1, { created_at: iso(T0), data_hora: iso(T0 + 97 * HORA) });
    await c.ate(T0 + 10 * MINUTO, a);
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 98 * HORA) });
    await c.ate(T0 + 30 * MINUTO, a);
    // Dormindo, só ficou sabendo da ida para as 15 h; na nuvem ela já tinha voltado para as 14 h.
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 99 * HORA) });
    c.agora += 5 * MINUTO;
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 98 * HORA) });
    c.agora += 5 * MINUTO;
    c.nuvem.por('whatsapp_envios', { clinica_id: 1, chave: `mudanca:${chaveConfirmacao({ ...ag, data_hora: iso(T0 + 99 * HORA) }).slice('confirmacao:'.length)}`, tipo: 'mudanca', status: 'enviada', texto: mudou('Confirmada 27/12 15:00'), created_at: iso(c.agora), updated_at: iso(c.agora) });
    await c.ate(T0 + 6 * HORA, c.pc());
    await c.ate(T0 + 8 * HORA, a);
    assert.deepEqual(c.nuvem.tabelas.whatsapp_envios.map((e) => e.texto), [
      'Confirmada 27/12 13:00', mudou('Confirmada 27/12 14:00'), mudou('Confirmada 27/12 15:00'), mudou('Confirmada 27/12 14:00'),
    ]);
  });

  test('notebook que acorda e lembra o horário velho antes de sincronizar: a que corrige sai de novo', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const ag = c.consulta(1, { created_at: iso(T0), updated_at: iso(T0), data_hora: iso(T0 + 26 * HORA) });
    const emDia = c.pc();
    await c.ate(T0 + HORA, emDia);
    const velha = { ...ag, paciente: c.nuvem.tabelas.pacientes[0] };
    const historicoVelho = c.nuvem.tabelas.whatsapp_envios.map((e) => ({ ...e }));
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 30 * HORA) });
    await c.ate(T0 + 3 * HORA, emDia);
    const notebook = c.pc({ repositorio: {
      agendamentosParaLembrete: async () => [{ ...velha }], agendamentosMudados: async () => [], enviosDoTipo: async () => historicoVelho,
      lembretesEnviados: async () => new Map(), agendamentoAgora: async () => ({ status: 'agendado', data_hora: velha.data_hora }),
    } });
    await notebook.rodar();
    await c.ate(T0 + 4 * HORA, emDia);
    assert.deepEqual([emDia.textos(), notebook.textos()], [
      ['Confirmada 24/12 14:00', mudou('Confirmada 24/12 18:00'), mudou('Confirmada 24/12 18:00')], ['Lembrete 24/12 14:00'],
    ]);
  });

  test('modelo sem dia nem hora: mudar a hora não repete a mesma mensagem', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, horasAntes: 24, texto: 'Oi {{paciente_nome}}, até a sua consulta!' } } });
    const a = c.pc();
    const ag = c.consulta(1);
    await c.ate(T0 + 10 * MINUTO, a);
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 22 * HORA) });
    await c.ate(T0 + 22 * HORA, a);
    assert.equal(a.enviados.length, 1);
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 100 * HORA) });
    await c.ate(T0 + 100 * HORA, a);
    assert.equal(a.enviados.length, 2, 'no dia novo, lembra');
  });

  test('marca feita junto com a mensagem do horário velho não segura a do novo; a que a clínica fez à mão segura', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, horasAntes: 24, texto: 'Oi {{paciente_nome}}' } } });
    const [um, dois] = [c.consulta(1), c.consulta(2)];
    for (const ag of [um, dois]) {
      c.nuvem.por('whatsapp_envios', { clinica_id: 1, chave: chaveLembrete({ ...ag, data_hora: iso(T0 - 30 * HORA) }), tipo: 'lembrete', status: 'enviada', texto: `Oi Pac${ag.id}`, created_at: iso(T0 - 50 * HORA), updated_at: iso(T0 - 27 * HORA) });
    }
    c.nuvem.por('lembretes_agenda', { agendamento_id: um.id, clinica_id: 1, canal: 'whatsapp', enviado_em: iso(T0 - 27 * HORA + 5_000) });
    c.nuvem.por('lembretes_agenda', { agendamento_id: dois.id, clinica_id: 1, canal: 'manual', enviado_em: iso(T0 - 3 * HORA) });
    const a = c.pc();
    await c.ate(T0 + 5 * MINUTO, a);
    assert.deepEqual(a.textos(), ['Oi Pac1']);
  });

  test('a que corrige falha: refaz, e se desistir o lembrete ainda vai; número sem WhatsApp aparece uma vez', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const a = c.pc();
    const [um, dois] = [c.consulta(1, { created_at: iso(T0), data_hora: iso(T0 + 98 * HORA) }), c.consulta(2, { created_at: iso(T0), data_hora: iso(T0 + 98 * HORA) })];
    await c.ate(T0 + 10 * MINUTO, a);
    a.falhar = (telefone) => (telefone.endsWith('1002') ? 'Este número não tem WhatsApp.' : 'Não foi possível enviar.');
    c.nuvem.mudar(um, { data_hora: iso(T0 + 23 * HORA) });
    c.nuvem.mudar(dois, { data_hora: iso(T0 + 23 * HORA) });
    for (; c.agora < T0 + 83 * MINUTO; c.agora += MINUTO) await a.rodar();
    a.falhar = null;
    await c.ate(T0 + 23 * HORA, a);
    assert.deepEqual(a.textos().slice(2), ['Lembrete 24/12 11:00']);
    const depois = c.nuvem.tabelas.whatsapp_envios.slice(2).map((e) => [e.chave.replace(/:\d{12}/, ''), e.status]);
    assert.deepEqual(depois, [
      [`mudanca:${um.id}`, 'falha'], [`mudanca:${dois.id}`, 'falha'], [`mudanca:${um.id}#2`, 'falha'], [`mudanca:${um.id}#3`, 'falha'], [`lembrete:${um.id}`, 'enviada'],
    ]);
  });

  test('confirmação que a versão antiga mandou (chave sem o horário) não sai de novo', async () => {
    const c = await clinica({ cfg: HORARIOS });
    const ag = c.consulta(1, { created_at: iso(T0 - HORA) });
    c.nuvem.por('whatsapp_envios', { clinica_id: 1, chave: `confirmacao:${ag.id}`, tipo: 'confirmacao', status: 'enviada', created_at: iso(T0 - HORA), updated_at: iso(T0 - HORA) });
    const a = c.pc();
    await c.ate(T0 + 20 * HORA, a);
    assert.deepEqual(a.textos(), []);
  });

  test('confirmada pela versão antiga com um modelo que não dizia a hora: mexer na consulta não anuncia mudança nenhuma', async () => {
    const c = await clinica({ cfg: { confirmacao: HORARIOS.confirmacao } });
    const ag = c.consulta(1, { created_at: iso(T0 - 5 * HORA), updated_at: iso(T0 - 5 * HORA), data_hora: iso(T0 + 22 * HORA) });
    c.nuvem.por('whatsapp_envios', { clinica_id: 1, chave: `confirmacao:${ag.id}`, tipo: 'confirmacao', status: 'enviada', texto: 'Consulta confirmada. Até breve!', created_at: iso(T0 - 5 * HORA), updated_at: iso(T0 - 5 * HORA) });
    c.nuvem.mudar(ag, { duracao_minutos: 30 });
    const a = c.pc();
    await c.ate(T0 + HORA, a);
    assert.deepEqual(a.textos(), []);
  });

  test('confirmada pela versão antiga: mexer na consulta não manda nada; mudar o horário manda a que corrige', async () => {
    const c = await clinica({ cfg: { confirmacao: HORARIOS.confirmacao } });
    const ag = c.consulta(1, { created_at: iso(T0 - 5 * HORA), updated_at: iso(T0 - 5 * HORA), data_hora: iso(T0 + 22 * HORA) });
    c.nuvem.por('whatsapp_envios', { clinica_id: 1, chave: `confirmacao:${ag.id}`, tipo: 'confirmacao', status: 'enviada', texto: 'Confirmada 24/12 10:00', created_at: iso(T0 - 5 * HORA), updated_at: iso(T0 - 5 * HORA) });
    const [a, b] = [c.pc(), c.pc()];
    c.nuvem.mudar(ag, { procedimento: 'Limpeza' });
    await c.ate(T0 + HORA, a, b);
    assert.deepEqual([a.textos(), b.textos()], [[], []]);
    c.nuvem.mudar(ag, { data_hora: iso(T0 + 26 * HORA) });
    await c.ate(T0 + 3 * HORA, a, b);
    assert.deepEqual([...a.textos(), ...b.textos()], [mudou('Confirmada 24/12 14:00')]);
  });

  test('cancelada ou remarcada no meio da rodada não recebe o horário antigo', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, texto: 'x', horasAntes: 24 } } });
    const consultas = [1, 2, 3].map((n) => c.consulta(n));
    const a = c.pc();
    a.falhar = (telefone) => {
      if (telefone.endsWith('1001')) {
        consultas[1].status = 'cancelado';
        consultas[2].data_hora = iso(T0 + 23 * HORA);
      }
      return null;
    };
    await a.rodar();
    assert.deepEqual(a.enviados.map(([telefone]) => telefone), ['11988881001']);
  });

  test('marcada em cima da hora: a confirmação basta, e quem não a recebeu ganha o lembrete', async () => {
    const c = await clinica({ cfg: {
      confirmacao: { ativo: true, texto: 'confirmada', desde: iso(T0 - 2 * HORA) }, lembrete: { ativo: true, texto: 'lembrete', horasAntes: 24 },
    } });
    c.consulta(1, { created_at: iso(T0 - HORA) });
    c.consulta(2, { created_at: iso(T0 - 3 * HORA) });
    const a = c.pc();
    await a.rodar();
    assert.deepEqual(a.enviados, [['11988881001', 'confirmada'], ['11988881002', 'lembrete']]);
  });

  test('pós-consulta percorre todas as do dia', async () => {
    const c = await clinica({ cfg: { pos_consulta: { ativo: true, texto: 'obrigado', desde: iso(T0 - 72 * HORA), horasDepois: 2 } } });
    for (let n = 1; n <= 55; n += 1) c.consulta(n, { status: n % 2 ? 'concluido' : 'fiado', data_hora: iso(T0 - 10 * HORA + n * 1000) });
    const a = c.pc();
    for (let i = 0; i < 7; i += 1) {
      await a.rodar();
      c.agora += MINUTO;
    }
    assert.equal(new Set(a.enviados.map(([telefone]) => telefone)).size, 55);
  });

  test('limite de retornos por dia é contado no histórico: reabrir o programa não zera', async () => {
    const c = await clinica({ cfg: { retorno: { ativo: true, texto: 'volte', meses: 6, limiteDia: 12 } } });
    for (let n = 1; n <= 30; n += 1) c.consulta(n, { status: 'concluido', data_hora: iso(T0 - 300 * 24 * HORA) });
    let total = 0;
    for (let i = 0; i < 6; i += 1) {
      const reaberto = c.pc();
      await reaberto.rodar();
      total += reaberto.enviados.length;
      c.agora += MINUTO;
    }
    assert.equal(total, 12);
    c.agora = T0 + 24 * HORA;
    const amanha = c.pc();
    await amanha.rodar();
    await amanha.rodar();
    assert.equal(amanha.enviados.length, 12, 'no dia seguinte continua de onde parou');
  });

  test('retorno: quem já tem consulta marcada ou não tem telefone fica de fora, sem travar os outros', async () => {
    const c = await clinica({ cfg: { retorno: { ativo: true, texto: 'volte', meses: 6, limiteDia: 20 } } });
    const antiga = { status: 'concluido', data_hora: iso(T0 - 300 * 24 * HORA) };
    for (let n = 1; n <= 60; n += 1) c.consulta(n, { ...antiga, paciente: { telefone: '' } });
    c.consulta(61, antiga);
    c.consulta(62, antiga);
    c.nuvem.por('agendamentos', { clinica_id: 1, paciente_id: 'p62', status: 'agendado', data_hora: iso(T0 + 100 * HORA) });
    const a = c.pc();
    await a.rodar();
    assert.deepEqual(a.enviados.map(([telefone]) => telefone), ['11988881061']);
  });

  test('aniversário: 29 de fevereiro, e quem falhou é refeito no mesmo dia', async () => {
    const c = await clinica({ cfg: { aniversario: { ativo: true, texto: 'parabéns', hora: '09:00' } } });
    c.agora = Date.parse('2027-02-28T15:00:00Z');
    for (const [n, dia] of [['a', '1990-02-28'], ['b', '1992-02-29'], ['c', '1980-03-01']]) {
      c.nuvem.por('pacientes', { id: n, clinica_id: 1, nome: n, telefone: `1197777000${n.charCodeAt(0) - 96}`, data_nascimento: dia });
    }
    const a = c.pc();
    let caiu = true;
    a.falhar = (telefone) => (caiu && telefone.endsWith('1') ? 'WhatsApp desconectado.' : null);
    await a.rodar();
    caiu = false;
    await a.rodar();
    assert.deepEqual(a.enviados.map(([telefone]) => telefone.slice(-1)), ['2']);
    c.agora += 11 * MINUTO;
    await a.rodar();
    await a.rodar();
    assert.deepEqual(a.enviados.map(([telefone]) => telefone.slice(-1)), ['2', '1']);
  });

  test('aniversário: cadastro apagado ou corrigido depois que a lista do dia foi lida', async () => {
    const c = await clinica({ cfg: { aniversario: { ativo: true, texto: 'parabéns {{paciente_nome}}', hora: '09:00' } } });
    c.agora = Date.parse('2027-05-10T15:00:00Z');
    const nasce = (id, nome, telefone) => c.nuvem.por('pacientes', { id, clinica_id: 1, nome, telefone, data_nascimento: '1990-05-10' });
    nasce('a', 'Ana Sá', '11977770001');
    const trocado = nasce('b', 'Bia Sá', '11977770002');
    const a = c.pc();
    a.falhar = () => 'WhatsApp desconectado.';
    await a.rodar();
    // Dez minutos depois é hora da segunda tentativa, com a lista de quem faz aniversário ainda guardada.
    a.falhar = null;
    c.agora += 11 * MINUTO;
    c.nuvem.tabelas.pacientes.splice(0, 1);
    Object.assign(trocado, { nome: 'Beatriz Sá', telefone: '11977770009' });
    await a.rodar();
    assert.deepEqual(a.enviados, [['11977770009', 'parabéns Beatriz']]);
  });

  test('registro que o banco recusa não segura os que vêm atrás; banco fora do ar para a etapa', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, texto: 'x', horasAntes: 24 } } });
    for (let n = 1; n <= 6; n += 1) c.consulta(n);
    c.nuvem.por('whatsapp_agendadas', { id: 71, clinica_id: 1, telefone: '11900000001', texto: 'a', enviar_em: iso(T0 - HORA), status: 'pendente', erro: null });
    c.nuvem.por('whatsapp_agendadas', { id: 72, clinica_id: 1, telefone: '11900000002', texto: 'b', enviar_em: iso(T0 - MINUTO), status: 'pendente', erro: null });
    const { criarRepositorioNuvem } = await import('../services/whatsapp/lib/repositorioNuvem.mjs');
    const deVerdade = criarRepositorioNuvem();
    let recusa = (chave) => /^lembrete:[13]:/.test(chave);
    const pedidos = [];
    const a = c.pc({ repositorio: {
      reservarEnvio: async (clinicaId, chave, dados) => {
        pedidos.push(chave);
        if (recusa(chave)) throw new Error('recusado');
        return deVerdade.reservarEnvio(clinicaId, chave, dados);
      },
      reservarAgendada: async (clinicaId, id) => {
        if (id === 71) throw new Error('recusado');
        return deVerdade.reservarAgendada(clinicaId, id);
      },
    } });
    await a.rodar();
    assert.deepEqual(a.enviados.map(([telefone]) => telefone), ['11900000002', '11988881002', '11988881004', '11988881005', '11988881006']);

    for (let n = 11; n <= 18; n += 1) c.consulta(n);
    pedidos.length = 0;
    recusa = () => true;
    await a.rodar();
    assert.equal(pedidos.length, 3, 'com o banco fora não insiste com cada um da lista');
  });

  test('débito lançado à mão não é consulta; telefone inválido aparece uma vez no histórico', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, texto: 'x', horasAntes: 24 } } });
    c.consulta(1, { tipo_registro: 'debito_manual' });
    c.consulta(2, { observacoes: 'Débito manual' });
    c.consulta(3, { paciente: { telefone: '123' } });
    const a = c.pc();
    for (let i = 0; i < 80; i += 1) {
      await a.rodar();
      c.agora += MINUTO;
    }
    assert.equal(a.enviados.length, 0);
    assert.deepEqual(c.nuvem.tabelas.whatsapp_envios.map((e) => e.erro), ['Telefone inválido.']);
  });

  test('agendada: uma só entre dois computadores; a que falha volta para a fila e a cancelada não sai', async () => {
    const c = await clinica();
    const nova = (n, extra) => c.nuvem.por('whatsapp_agendadas', {
      clinica_id: 1, nome: `Ana${n} Lima`, telefone: `5599999000${n}`, texto: 'Oi {{paciente_nome}}', enviar_em: iso(T0 - n * 1000), status: 'pendente', erro: null, ...extra,
    });
    nova(1);
    const ruim = nova(2);
    nova(3, { status: 'cancelada' });
    nova(4, { enviar_em: iso(T0 + HORA) });
    const [a, b] = [c.pc(), c.pc()];
    a.falhar = b.falhar = (telefone) => (telefone.endsWith('2') ? 'Não foi possível enviar.' : null);
    for (let i = 0; i < 3; i += 1) {
      await Promise.all([a.rodar(), b.rodar()]);
      c.agora += MINUTO;
    }
    assert.deepEqual([...a.enviados, ...b.enviados], [['55999990001', 'Oi Ana1']]);
    assert.equal(ruim.status, 'pendente');
    assert.match(ruim.erro, /^Tentativa 1 de 3: /);
    c.agora += 90 * MINUTO;
    await a.rodar();
    c.agora += 90 * MINUTO;
    await a.rodar();
    assert.deepEqual([ruim.status, ruim.erro], ['falha', 'Não foi possível enviar.']);
    assert.equal(a.enviados.length + b.enviados.length, 2, 'a das 16h saiu na hora dela');
  });

  test('vinte agendadas esperando nova tentativa não ocupam o lugar das outras', async () => {
    const c = await clinica();
    for (let n = 1; n <= 40; n += 1) {
      c.nuvem.por('whatsapp_agendadas', {
        clinica_id: 1, telefone: `1190000${1000 + n}`, texto: 'oi', enviar_em: iso(T0 - HORA + n), status: 'pendente',
        erro: n <= 20 ? 'Tentativa 1 de 3: Não foi possível enviar.' : null,
      });
    }
    const a = c.pc();
    await a.rodar();
    assert.deepEqual(a.enviados.map(([telefone]) => Number(telefone.slice(-2))), Array.from({ length: 20 }, (_, i) => i + 21));
  });

  test('presa em "Enviando" há mais de uma hora vira falha e não é repetida', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, texto: 'x', horasAntes: 24 } } });
    const ag = c.consulta(1);
    const presa = c.nuvem.por('whatsapp_envios', { clinica_id: 1, chave: chaveLembrete(ag), tipo: 'lembrete', status: 'enviando', updated_at: iso(T0 - 61 * MINUTO) });
    const recente = c.nuvem.por('whatsapp_agendadas', { clinica_id: 1, telefone: '11900000000', texto: 'x', enviar_em: iso(T0 - HORA), status: 'enviando', updated_at: iso(T0 - 5 * MINUTO) });
    const a = c.pc();
    await a.rodar();
    c.agora += 3 * HORA;
    await a.rodar();
    assert.deepEqual([presa.status, presa.erro], ['falha', FRASE_INTERROMPIDO]);
    assert.deepEqual([recente.status, recente.erro], ['falha', FRASE_INTERROMPIDO]);
    assert.equal(a.enviados.length, 0);
  });

  test('resultado que o banco não anotou de primeira é anotado de novo, sem mandar outra vez', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, texto: 'x', horasAntes: 24 } } });
    c.consulta(1);
    let quedas = 2;
    c.nuvem.recusarSql = (sql) => sql.startsWith('UPDATE whatsapp_envios') && c.nuvem.tabelas.whatsapp_envios.length > 0 && quedas-- > 0;
    const a = c.pc();
    await a.rodar();
    await a.rodar();
    assert.equal(a.enviados.length, 1);
    assert.equal(c.nuvem.tabelas.whatsapp_envios[0].status, 'enviada');
  });

  test('uma etapa com erro não impede as outras', async () => {
    const c = await clinica({ cfg: { confirmacao: { ativo: true, texto: 'c', desde: iso(T0 - 40 * HORA) }, lembrete: { ativo: true, texto: 'l', horasAntes: 24 } } });
    c.consulta(1);
    const a = c.pc({ repositorio: { agendamentosParaConfirmacao: async () => { throw new Error('banco'); } } });
    await a.rodar();
    assert.deepEqual(a.registros, ['confirmacao: banco']);
    assert.equal(a.enviados.length, 1);
  });

  test('WhatsApp que cai no meio para na hora e não gasta as tentativas dos outros', async () => {
    const c = await clinica({ cfg: { lembrete: { ativo: true, texto: 'x', horasAntes: 24 } } });
    for (let n = 1; n <= 8; n += 1) c.consulta(n);
    const a = c.pc();
    a.falhar = (telefone) => {
      if (!telefone.endsWith('3')) return null;
      a.ligado = false;
      return 'WhatsApp desconectado.';
    };
    await a.rodar();
    assert.equal(c.nuvem.tabelas.whatsapp_envios.length, 3);
  });
});

// ---------------------------------------------------------------------
describe('reserva na nuvem, feita pelo aplicativo', () => {
  /** O bastante do banco local (desktop/lib/sqlite.cjs) para a reserva. */
  function bancoFalso(tag) {
    const tabelas = { whatsapp_envios: new Map(), whatsapp_agendadas: new Map() };
    const fila = [];
    let contador = 0;
    const banco = {
      tagMaquina: tag,
      tabelas,
      fila,
      novoId: () => -((1000 + (contador += 1)) * 2 ** 20 + tag * 256),
      obter: (t, id) => tabelas[t].get(String(id)) || null,
      consultar: (t, { filtros }) => [...tabelas[t].values()].filter((l) => filtros.every(({ col, op, valor }) => (op === 'gte' ? l[col] >= valor : String(l[col]) === String(valor)))),
      gravar: (t, op, dados, id) => {
        const linha = op === 'insert' ? { created_at: iso(Date.now()), ...dados } : { ...tabelas[t].get(String(id)), ...dados };
        tabelas[t].set(String(linha.id), linha);
        fila.push({ t, op, id: String(linha.id) });
        return linha;
      },
      aplicarRemoto: (t, linha) => { tabelas[t].set(String(linha.id), { ...linha }); },
      pendenciasDe: (t, id) => fila.filter((p) => p.t === t && p.id === String(id)),
      temPendencia: (t, id) => fila.some((p) => p.t === t && p.id === String(id)),
      obterMeta: () => null,
      definirMeta: () => {},
    };
    return banco;
  }
  function computador(nuvem, tag, login = { situacao: 'valida', sessao: { access_token: 't' } }) {
    const banco = bancoFalso(tag);
    const pc = { banco, login };
    const sessaoAtual = async () => pc.login;
    const cliente = criarClienteDaNuvem({ banco, site: nuvem.url, sessaoAtual, buscar: (...a) => (pc.buscar || nuvem.fetch)(...a) });
    pc.reserva = criarReservaWhatsapp({ banco, nuvem: cliente, sessaoAtual });
    return pc;
  }
  before(() => calado('log'));
  after(() => mock.restoreAll());

  test('dois computadores ao mesmo tempo: uma reserva só', async () => {
    const nuvem = criarNuvem();
    const [a, b] = [computador(nuvem, 11), computador(nuvem, 22)];
    const r = await Promise.all([a, b].map((pc) => pc.reserva.reservarEnvio(1, 'lembrete:1:x', { tipo: 'lembrete', texto: 'oi', nome: null })));
    assert.equal(r.filter((x) => x.id != null).length, 1);
    assert.equal(nuvem.tabelas.whatsapp_envios.length, 1);
    assert.equal(b.banco.tabelas.whatsapp_envios.size, 1, 'quem perdeu já fica sabendo que a mensagem tem dono');
    assert.deepEqual(await b.reserva.reservarEnvio(1, 'lembrete:1:x', { tipo: 'lembrete' }), { id: null });
    assert.notEqual(a.reserva.outroComputadorManda(1), b.reserva.outroComputadorManda(1));
  });

  test('sem a nuvem: quem vem mandando sozinho segue, os outros esperam', async () => {
    const nuvem = criarNuvem();
    const [a, b] = [computador(nuvem, 11), computador(nuvem, 22)];
    await a.reserva.reservarEnvio(1, 'x:1', { tipo: 'lembrete' });
    b.banco.aplicarRemoto('whatsapp_envios', nuvem.tabelas.whatsapp_envios[0]);
    nuvem.fora = true;
    const daqui = await a.reserva.reservarEnvio(1, 'x:2', { tipo: 'lembrete' });
    assert.ok(daqui.id < 0);
    assert.deepEqual(await b.reserva.reservarEnvio(1, 'x:3', { tipo: 'lembrete' }), { espere: true, motivo: 'sem_nuvem' });
    assert.deepEqual(await computador(nuvem, 33).reserva.reservarEnvio(1, 'x:4', { tipo: 'lembrete' }), { espere: true, motivo: 'sem_nuvem' }, 'nunca mandou: não dá para saber se há outro');
  });

  test('resposta que se perdeu no caminho: a nova tentativa reconhece a própria reserva', async () => {
    const nuvem = criarNuvem();
    const a = computador(nuvem, 11);
    const agora = mock.method(Date, 'now', () => T0);
    a.buscar = async (...args) => { await nuvem.fetch(...args); throw new TypeError('fetch failed'); };
    assert.deepEqual(await a.reserva.reservarEnvio(1, 'x:1', { tipo: 'lembrete' }), { espere: true, motivo: 'sem_nuvem' });
    assert.equal(nuvem.tabelas.whatsapp_envios.length, 1, 'chegou lá');
    a.buscar = null;
    agora.mock.mockImplementation(() => T0 + MINUTO);
    const r = await a.reserva.reservarEnvio(1, 'x:1', { tipo: 'lembrete' });
    assert.equal(r.id, nuvem.tabelas.whatsapp_envios[0].id);
    agora.mock.restore();
  });

  test('recusa da nuvem: nada sai, e o motivo vai para a tela', async () => {
    const nuvem = criarNuvem();
    const a = computador(nuvem, 11);
    await a.reserva.reservarEnvio(1, 'x:0', { tipo: 'lembrete' });
    for (const [status, motivo] of [[402, 'consulta'], [403, 'permissao']]) {
      nuvem.recusar = () => ({ status });
      assert.deepEqual(await a.reserva.reservarEnvio(1, `x:${status}`, { tipo: 'lembrete' }), { espere: true, motivo });
    }
    a.login = { situacao: 'recusada', sessao: null };
    assert.deepEqual(await a.reserva.reservarEnvio(1, 'x:9', { tipo: 'lembrete' }), { espere: true, motivo: 'login' });
    a.login = { situacao: 'valida', sessao: { access_token: 't' } };
    nuvem.recusar = () => ({ status: 400, corpo: { code: '22001' } });
    assert.equal((await a.reserva.reservarEnvio(1, 'x:8', { tipo: 'lembrete' })).id, null, 'registro que o banco não aceita não segura os outros');
  });

  test('paciente que ainda não subiu: a reserva vai sem a ligação com ele', async () => {
    const nuvem = criarNuvem();
    const a = computador(nuvem, 11);
    a.buscar = async (url, o) => (JSON.parse(o.body).dados?.paciente_id
      ? Response.json({ code: '23503', message: 'recusado' }, { status: 409 })
      : nuvem.fetch(url, o));
    const r = await a.reserva.reservarEnvio(1, 'x:1', { tipo: 'lembrete', paciente_id: 'p1' });
    assert.ok(r.id < 0);
    assert.equal(nuvem.tabelas.whatsapp_envios[0].paciente_id, undefined);
  });

  test('agendada: um só pega; a que ainda não subiu espera a nuvem quando ela responde, e sai daqui quando não', async () => {
    const nuvem = criarNuvem();
    const linha = nuvem.por('whatsapp_agendadas', { clinica_id: 1, status: 'pendente' });
    const [a, b] = [computador(nuvem, 11), computador(nuvem, 22)];
    for (const pc of [a, b]) pc.banco.aplicarRemoto('whatsapp_agendadas', linha);
    const r = await Promise.all([a, b].map((pc) => pc.reserva.reservarAgendada(1, linha.id)));
    assert.deepEqual(r.map((x) => x.reservada).sort(), [false, true]);
    assert.deepEqual([a, b].map((pc) => pc.banco.obter('whatsapp_agendadas', linha.id).status), ['enviando', 'enviando']);

    a.banco.gravar('whatsapp_agendadas', 'insert', { id: -5, clinica_id: 1, status: 'pendente' });
    assert.deepEqual(await a.reserva.reservarAgendada(1, -5), { reservada: false }, 'sobe em segundos');
    nuvem.fora = true;
    assert.deepEqual(await a.reserva.reservarAgendada(1, -5), { reservada: true }, 'nenhum outro computador sabe dela');
    assert.deepEqual(await a.reserva.reservarAgendada(1, -5), { reservada: false });
    assert.deepEqual(await a.reserva.reservarAgendada(2, -5), { reservada: false }, 'de outra clínica');
  });

  test('cancelada neste computador não é reservada, mesmo que a nuvem ainda não saiba', async () => {
    const nuvem = criarNuvem();
    const linha = nuvem.por('whatsapp_agendadas', { clinica_id: 1, status: 'pendente' });
    const a = computador(nuvem, 11);
    a.banco.aplicarRemoto('whatsapp_agendadas', linha);
    a.banco.gravar('whatsapp_agendadas', 'update', { status: 'cancelada' }, linha.id);
    assert.deepEqual(await a.reserva.reservarAgendada(1, linha.id), { reservada: false });
    assert.equal(linha.status, 'pendente');
  });
});

// ---------------------------------------------------------------------
describe('o serviço inteiro', () => {
  let nuvem;
  let servico;
  let ouvintesAntes;
  /** Os testes andam muitas horas no relógio: estas clínicas mandam o dia inteiro. */
  const janela = { inicio: '00:00', fim: '00:00' };
  const assentar = async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => { setImmediate(r); }); };
  /** Anda o relógio em passos, deixando o serviço trabalhar entre um e outro. */
  async function avancar(ms, passo = 1000) {
    for (let t = 0; t < ms; t += passo) {
      mock.timers.tick(passo);
      await assentar();
    }
  }
  const estado = async (id) => (await servico.pedir('GET', `/sessoes/${id}`)).dados;
  const deles = (id) => zap.clientes.filter((c) => c.clinicaId === String(id));
  const ultimo = (id) => deles(id).at(-1);
  async function conectada(id, cfg = {}) {
    nuvem.por('clinicas', { id, nome: `Clínica ${id}`, telefone: '1133334444', fuso_horario: 'America/Sao_Paulo' });
    nuvem.por('configuracoes_clinica', { clinica_id: id, chave: 'whatsapp_automacoes', valor: cfg });
    zap.aoAbrir = (c) => c.conectar();
    await servico.pedir('POST', `/sessoes/${id}/iniciar`);
    await assentar();
    assert.equal((await estado(id)).status, 'conectado');
    return ultimo(id);
  }

  before(async () => {
    for (const nome of ['log', 'warn', 'error']) calado(nome);
    mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: T0 });
    nuvem = criarNuvem();
    nuvem.por('clinicas', { id: 70, nome: 'Guardada' });
    // A sessão guardada da clínica 70 abre sem internet na partida.
    zap.aoAbrir = () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); };
    ouvintesAntes = process.listenerCount('unhandledRejection');
    servico = await ligarServico(nuvem, { sessoesSalvas: ['70', '071', '999'] });
    await assentar();
  });
  after(() => {
    mock.timers.reset();
    mock.restoreAll();
    servico.apagar();
  });

  test('sessão guardada que abre sem internet volta sozinha quando ela volta', async () => {
    assert.deepEqual([...new Set(zap.clientes.map((c) => c.clinicaId))], ['70'], 'id fora do padrão e clínica que não existe não abrem navegador');
    let e = await estado(70);
    assert.deepEqual([e.status, e.religando, e.erro], ['desconectado', true, 'Não foi possível abrir o WhatsApp. O Ortus vai tentar de novo sozinho.']);
    await avancar(6 * MINUTO);
    const tentativas = deles(70).length;
    assert.ok(tentativas >= 2 && tentativas <= 4, `${tentativas} aberturas em 6 minutos`);
    zap.aoAbrir = (c) => c.conectar();
    await avancar(6 * MINUTO);
    e = await estado(70);
    assert.deepEqual([e.status, e.religando, e.erro], ['conectado', false, null]);
  });

  test('queda passageira: espera o navegador antigo fechar e reconecta', async () => {
    const antigo = await conectada(1);
    antigo.emit('disconnected', 'TIMEOUT');
    await assentar();
    assert.deepEqual([(await estado(1)).status, (await estado(1)).religando], ['desconectado', true]);
    let abertoComOAntigo = false;
    zap.aoAbrir = (c) => { abertoComOAntigo = !antigo.fechado; c.conectar(); };
    await avancar(2 * MINUTO);
    assert.equal((await estado(1)).status, 'conectado');
    assert.equal(deles(1).length, 2);
    assert.equal(abertoComOAntigo, false);
    assert.equal(antigo.saiuDaConta, false);
  });

  test('saiu pelo celular: não fica tentando, e a tela diz o que houve', async () => {
    const c = await conectada(2);
    c.emit('disconnected', 'LOGOUT');
    await avancar(3 * HORA, 20_000);
    const e = await estado(2);
    assert.deepEqual([e.status, e.religando, e.erro], ['desconectado', false, 'A sessão foi encerrada no celular.']);
    assert.equal(deles(2).length, 1);
  });

  test('conta desligada com o programa fechado: mostra o QR com o motivo e fecha se ninguém olhar', async () => {
    const c = await conectada(3);
    c.emit('disconnected', 'TIMEOUT');
    zap.aoAbrir = (novo) => novo.emit('qr', 'novo');
    await avancar(2 * MINUTO);
    const e = await estado(3);
    assert.deepEqual([e.status, e.religando, e.erro], ['qr', false, 'A sessão foi encerrada no celular.']);
    await avancar(8 * MINUTO);
    assert.equal((await estado(3)).status, 'desconectado');
    assert.equal(ultimo(3).fechado, true);
    await avancar(2 * HORA, 20_000);
    assert.equal(deles(3).length, 2, 'sem ninguém para escanear, não abre de novo');
  });

  test('QR com alguém na tela continua', async () => {
    nuvem.por('clinicas', { id: 4, nome: 'Quatro' });
    zap.aoAbrir = (c) => c.emit('qr', 'codigo');
    await servico.pedir('POST', '/sessoes/4/iniciar');
    await assentar();
    assert.equal((await estado(4)).erro, null, 'primeira vez: não há o que explicar');
    for (let i = 0; i < 20; i += 1) {
      await avancar(30_000);
      assert.equal((await estado(4)).status, 'qr');
    }
  });

  test('motivo desconhecido: tenta três vezes, para, e nunca sai da conta', async () => {
    const c = await conectada(5);
    c.emit('disconnected', 'ALGO_NOVO');
    zap.aoAbrir = (novo) => { setImmediate(() => novo.emit('disconnected', 'ALGO_NOVO')); };
    await avancar(3 * HORA, 20_000);
    const e = await estado(5);
    assert.deepEqual([e.status, e.religando, e.erro], ['desconectado', false, 'O WhatsApp desconectou e não voltou sozinho. Conecte de novo.']);
    assert.equal(deles(5).length, 4);
    assert.ok(deles(5).every((x) => !x.saiuDaConta));
  });

  test('primeira conexão que não abre pede o clique; a que trava é solta depois de três minutos', async () => {
    nuvem.por('clinicas', { id: 6, nome: 'Seis' });
    zap.aoAbrir = () => { throw new Error('Failed to launch the browser process'); };
    await servico.pedir('POST', '/sessoes/6/iniciar');
    await assentar();
    const e = await estado(6);
    assert.deepEqual([e.status, e.religando, e.erro], ['falha', false, 'Não foi possível abrir o WhatsApp. Tente de novo; se continuar, avise o suporte.']);
    zap.aoAbrir = () => new Promise(() => {});
    await servico.pedir('POST', '/sessoes/6/iniciar');
    await avancar(2 * MINUTO);
    assert.equal((await estado(6)).status, 'iniciando');
    await avancar(3 * MINUTO);
    assert.equal((await estado(6)).status, 'falha');
    zap.aoAbrir = (c) => c.conectar();
    await servico.pedir('POST', '/sessoes/6/iniciar');
    await assentar();
    assert.equal((await estado(6)).status, 'conectado');
  });

  test('navegador que morreu com a tela dizendo "conectado" é trocado', async () => {
    const c = await conectada(7);
    c.paginaMorta = true;
    c.travado = true;
    zap.aoAbrir = (novo) => novo.conectar();
    await avancar(6 * MINUTO);
    assert.equal((await estado(7)).status, 'conectado');
    assert.equal(deles(7).length, 2);
    assert.equal(c.processo.signalCode, 'SIGKILL', 'o que não fecha por bem não pode segurar a pasta da sessão');
  });

  test('desconectar na tela sai da conta, apaga a sessão e não volta', async () => {
    const c = await conectada(8);
    const guardada = path.join(servico.pasta, 'session-8');
    fs.mkdirSync(guardada, { recursive: true });
    await servico.pedir('DELETE', '/sessoes/8');
    assert.equal(c.saiuDaConta, true);
    assert.equal(fs.existsSync(guardada), false);
    await avancar(HORA, 20_000);
    assert.equal((await estado(8)).status, 'desconectado');
    assert.equal(deles(8).length, 1);
  });

  test('conectar logo depois de desconectar espera a sessão antiga ser apagada', async () => {
    const c = await conectada(9);
    let soltar;
    c.logout = () => new Promise((resolve) => { soltar = resolve; });
    const saida = servico.pedir('DELETE', '/sessoes/9');
    await assentar();
    zap.aoAbrir = (novo) => novo.emit('qr', 'codigo');
    await servico.pedir('POST', '/sessoes/9/iniciar');
    await assentar();
    assert.equal(deles(9).length, 1, 'dois navegadores na mesma pasta brigariam pelo perfil');
    soltar();
    await saida;
    await assentar();
    assert.equal(deles(9).length, 2);
    assert.equal((await estado(9)).status, 'qr');
  });

  test('o agendador manda, anota, e para quando o WhatsApp perde o sinal', async () => {
    const c = await conectada(20, { janela, lembrete: { ativo: true, texto: 'Oi {{paciente_nome}}, {{hora_consulta}}', horasAntes: 24 } });
    const marcar = (n) => {
      nuvem.por('pacientes', { id: `z${n}`, clinica_id: 20, nome: `Rosa${n} Lima`, telefone: `(55) 9 9999-000${n}` });
      nuvem.por('agendamentos', { id: 9000 + n, clinica_id: 20, paciente_id: `z${n}`, status: 'agendado', data_hora: iso(Date.now() + 20 * HORA), created_at: iso(T0 - 48 * HORA) });
    };
    const envios = () => nuvem.tabelas.whatsapp_envios.filter((e) => e.clinica_id === 20);
    c.estado = 'TIMEOUT';
    marcar(1);
    await avancar(3 * MINUTO);
    assert.equal(envios().length, 0);
    assert.equal((await estado(20)).pausa, 'sem_sinal');
    c.estado = 'CONNECTED';
    await avancar(2 * MINUTO);
    assert.deepEqual(envios().map((e) => e.status), ['enviada']);
    assert.equal(zap.enviadas.at(-1).numero, '5555999990001', 'DDD 55 ganha o código do país');
    assert.match(zap.enviadas.at(-1).texto, /^Oi Rosa1, \d\d:\d\d$/);
    assert.equal((await estado(20)).pausa, null);
  });

  test('envio que dá erro no meio: procura na conversa antes de repetir', async () => {
    await conectada(21, { janela, lembrete: { ativo: true, texto: 'Oi {{paciente_nome}}', horasAntes: 24 } });
    const nomes = { 1: 'Saiu', 2: 'NaoSaiu', 3: 'SemConferir', 4: 'Demorou' };
    for (const [n, nome] of Object.entries(nomes)) {
      nuvem.por('pacientes', { id: `y${n}`, clinica_id: 21, nome, telefone: `1198000000${n}` });
      nuvem.por('agendamentos', { id: 9100 + Number(n), clinica_id: 21, paciente_id: `y${n}`, status: 'agendado', data_hora: iso(Date.now() + 10 * HORA + Number(n)), created_at: iso(T0 - 48 * HORA) });
    }
    const caiu = new Error('Execution context was destroyed, most likely because of a navigation.');
    let primeira = true;
    zap.aoMandar = (numero) => {
      const n = numero.slice(-1);
      if (numero.slice(0, -1) !== '551198000000') return null;
      if (n === '1') return ({ guardar }) => { guardar(); throw caiu; };
      if (n === '2' && primeira) { primeira = false; return () => { throw caiu; }; }
      if (n === '3') return ({ cliente }) => { cliente.getContactLidAndPhone = async () => { throw new Error('sem página'); }; throw caiu; };
      if (n === '4') return ({ cliente }) => { delete cliente.getContactLidAndPhone; return new Promise(() => {}); };
      return null;
    };
    await avancar(30 * MINUTO, 5_000);
    zap.aoMandar = null;
    const historico = Object.fromEntries(Object.values(nomes).map((nome) => [nome, nuvem.tabelas.whatsapp_envios.filter((e) => e.clinica_id === 21 && e.nome === nome).map((e) => e.status)]));
    assert.deepEqual(historico, { Saiu: ['enviada'], NaoSaiu: ['falha', 'enviada'], SemConferir: ['falha'], Demorou: ['falha'] });
    const erroDe = (nome) => nuvem.tabelas.whatsapp_envios.find((e) => e.clinica_id === 21 && e.nome === nome).erro;
    assert.equal(erroDe('SemConferir'), FRASE_INTERROMPIDO);
    assert.equal(erroDe('Demorou'), FRASE_INTERROMPIDO);
    const saidas = zap.enviadas.filter((e) => e.clinica === '21');
    assert.deepEqual(saidas.map((e) => e.texto).sort(), ['Oi NaoSaiu', 'Oi Saiu']);
  });

  test('mensagem escrita na conversa: erro no meio também não sai em dobro', async () => {
    await conectada(22);
    const mandar = (texto) => servico.pedir('POST', '/sessoes/22/enviar', { chatId: '5511970000001@c.us', texto });
    const caiu = new Error('Protocol error (Runtime.callFunctionOn): Target closed.');
    zap.aoMandar = (_n, texto) => (texto === 'um' ? ({ guardar }) => { guardar(); throw caiu; } : null);
    const envio = mandar('um');
    await avancar(3_000);
    assert.equal((await envio).status, 200);
    zap.aoMandar = null;
    assert.equal(zap.enviadas.filter((e) => e.clinica === '22' && e.texto === 'um').length, 1);
  });

  test('anexo vai com a legenda; sem legenda e com erro no meio, a pessoa confere antes de repetir', async () => {
    await conectada(24);
    const arquivo = { mimetype: 'application/pdf', data: 'JVBERi0xLjQ=', nome: 'exame.pdf' };
    const mandar = async (texto) => {
      const envio = servico.pedir('POST', '/sessoes/24/enviar', { chatId: '5511970000002@c.us', texto, arquivo });
      await avancar(3_000);
      return envio;
    };
    assert.equal((await mandar('Seu exame')).status, 200);
    zap.aoMandar = () => ({ guardar }) => { guardar(); throw new Error('Protocol error (Runtime.callFunctionOn): Target closed.'); };
    // Com legenda dá para procurar na conversa; sem ela, não.
    assert.equal((await mandar('Outro exame')).status, 200);
    const semLegenda = await mandar('');
    zap.aoMandar = null;
    assert.deepEqual([semLegenda.status, semLegenda.dados.erro], [503, FRASE_INTERROMPIDO]);
    assert.deepEqual(zap.enviadas.filter((e) => e.clinica === '24').map((e) => [e.anexo, e.texto]), [
      ['exame.pdf', 'Seu exame'], ['exame.pdf', 'Outro exame'], ['exame.pdf', ''],
    ]);
  });

  test('responder cita a mensagem, áudio gravado sai como voz, e a citação chega na lista', async () => {
    await conectada(25);
    const chat = '5511970000025@c.us';
    const original = { id: 'true_5511970000025@c.us_ORIG1', chatId: chat, fromMe: false, from: chat, to: 'eu', body: 'mensagem original', type: 'chat', timestamp: Math.floor(T0 / 1000), ack: 1 };
    zap.conversa.set(chat, [original]);
    const mandada = await servico.pedir('POST', '/sessoes/25/enviar', { chatId: chat, texto: 'respondendo', citacao: original.id });
    await avancar(1_000);
    assert.equal(mandada.status, 200);
    const ultima = zap.enviadas.filter((e) => e.clinica === '25').at(-1);
    assert.deepEqual([ultima.texto, ultima.citacao], ['respondendo', original.id]);
    const comCitacao = { ...original, id: 'true_5511970000025@c.us_ORIG2', body: 'resposta', fromMe: true, quotedMsg: { body: original.body, type: 'chat', fromMe: false, notifyName: 'Rosa' } };
    zap.conversa.set(chat, [original, comCitacao]);
    const lista = (await servico.pedir('GET', `/sessoes/25/mensagens?chat=${encodeURIComponent(chat)}`)).dados;
    const achada = lista.find((m) => m.id === comCitacao.id);
    assert.deepEqual([achada?.citacao?.texto, achada?.citacao?.autor, achada?.citacao?.deMim], ['mensagem original', 'Rosa', false]);

    const audio = await servico.pedir('POST', '/sessoes/25/enviar', {
      chatId: chat, texto: '', arquivo: { mimetype: 'audio/ogg', data: 'T2dnUw==', nome: 'audio.ogg' }, voz: true,
    });
    await avancar(1_000);
    assert.equal(audio.status, 200);
    const voz = zap.enviadas.filter((e) => e.clinica === '25').at(-1);
    assert.deepEqual([voz.anexo, voz.voz, voz.texto], ['audio.ogg', true, '']);
  });

  test('apagar: para mim some da conversa; para todos fica como "Mensagem apagada"', async () => {
    await conectada(26);
    const chat = '5511970000026@c.us';
    const minha = { id: 'true_5511970000026@c.us_PARA_MIM', chatId: chat, fromMe: true, from: 'eu', to: chat, body: 'some só aqui', type: 'chat', timestamp: Math.floor(T0 / 1000), ack: 1 };
    const todos = { id: 'true_5511970000026@c.us_PARA_TODOS', chatId: chat, fromMe: true, from: 'eu', to: chat, body: 'some pra todos', type: 'chat', timestamp: Math.floor(T0 / 1000) + 1, ack: 1 };
    zap.conversa.set(chat, [minha, todos]);
    const r1 = await servico.pedir('POST', '/sessoes/26/excluir', { chatId: chat, msg: minha.id, paraTodos: false });
    assert.equal(r1.status, 200);
    const lista1 = (await servico.pedir('GET', `/sessoes/26/mensagens?chat=${encodeURIComponent(chat)}`)).dados;
    assert.ok(!lista1.some((m) => m.id === minha.id));
    assert.ok(lista1.some((m) => m.id === todos.id));
    const r2 = await servico.pedir('POST', '/sessoes/26/excluir', { chatId: chat, msg: todos.id, paraTodos: true });
    assert.equal(r2.status, 200);
    const lista2 = (await servico.pedir('GET', `/sessoes/26/mensagens?chat=${encodeURIComponent(chat)}`)).dados;
    const apagada = lista2.find((m) => m.id === todos.id);
    assert.deepEqual([apagada?.apagada, apagada?.texto, apagada?.temMidia], [true, '', false]);
    assert.deepEqual(ultimo(26).apagadas, [
      { id: minha.id, paraTodos: false },
      { id: todos.id, paraTodos: true },
    ]);
    const sumiu = await servico.pedir('POST', '/sessoes/26/excluir', { chatId: chat, msg: 'true_nao@c.us_EXISTE', paraTodos: false });
    assert.deepEqual([sumiu.status, sumiu.dados.erro], [404, 'Mensagem não encontrada.']);
  });

  test('pela rota do site: vê o QR, conecta, manda e desconecta', async () => {
    nuvem.por('clinicas', { id: 30, nome: 'Trinta' });
    const rota = criarRotaWhatsapp({ lerPacientes: async () => [], registrar: async (_contexto, erro) => { throw erro; } });
    const dona = { clinicaId: '30', podeConectar: true, podeConversar: true };
    const situacao = async (quem = dona) => (({ status, qr }) => [status, qr])((await rota.consultar(quem, {})).corpo);
    zap.aoAbrir = (c) => c.emit('qr', 'codigo');
    assert.equal((await rota.executar(dona, { acao: 'iniciar' })).status, 200);
    await assentar();
    assert.deepEqual(await situacao(), ['qr', 'data:image/png;base64,codigo']);
    assert.deepEqual(await situacao({ ...dona, podeConectar: false }), ['qr', null]);
    ultimo(30).conectar();
    await assentar();
    assert.deepEqual(await situacao(), ['conectado', null]);
    const envio = rota.executar(dona, { acao: 'enviar', telefone: '(11) 97000-0030', texto: 'oi' });
    await avancar(3_000);
    assert.equal((await envio).status, 200);
    assert.deepEqual(zap.enviadas.at(-1), { clinica: '30', numero: '5511970000030', texto: 'oi' });
    assert.equal((await rota.executar(dona, { acao: 'desconectar' })).status, 200);
    assert.deepEqual([await situacao(), ultimo(30).saiuDaConta], [['desconectado', null], true]);
  });

  test('uma promessa perdida da biblioteca não derruba o serviço', () => {
    // Sem ouvinte, o Node encerra o processo, e com ele o WhatsApp de todas as clínicas.
    assert.equal(process.listenerCount('unhandledRejection'), ouvintesAntes + 1);
    process.listeners('unhandledRejection').at(-1)(new Error('EBUSY: resource busy or locked'));
  });
});
