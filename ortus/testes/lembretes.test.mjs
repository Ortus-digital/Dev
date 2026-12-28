// Lembretes de consulta: o modelo, a marca e as garantias do envio (nem em dobro, nem para a pessoa errada). O banco e
// os provedores são de mentira; o SQL de verdade é provado em _ambiente-teste/e2e-lembretes.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { TEMPLATES_COMUNICACAO_PADRAO } = await import('@/lib/configDefaults');
const { RESERVA_DE_LEMBRETE, comLembrete, ehModeloDoLembrete, marcaDeLembreteVale, modeloDoLembrete } = await import('@/lib/lembretesModelo');
const { LembretesService } = await import('@/api/dist/api/src/lembretes/lembretes.service.js');

const NOMES = ['RESEND_API_KEY', 'RESEND_FROM_EMAIL', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM', 'TWILIO_FROM_NUMBER'];
const ambiente = Object.fromEntries(NOMES.map((nome) => [nome, process.env[nome]]));
const rede = globalThis.fetch;
test.beforeEach(() => { for (const nome of NOMES) delete process.env[nome]; });
test.after(() => { globalThis.fetch = rede; for (const [nome, valor] of Object.entries(ambiente)) if (valor === undefined) delete process.env[nome]; else process.env[nome] = valor; });

// ------------------------------------------------------------ modelo e marca

test('sem o modelo certo, ou com ele inativo, não sai outro texto no lugar', () => {
  assert.match(modeloDoLembrete(TEMPLATES_COMUNICACAO_PADRAO, 'email').corpo, /amanhã/);
  assert.equal(modeloDoLembrete(TEMPLATES_COMUNICACAO_PADRAO.filter((m) => m.id !== 'email_lembrete'), 'email'), null);
  assert.equal(modeloDoLembrete(comLembrete(TEMPLATES_COMUNICACAO_PADRAO, 'email', false), 'email'), null);
  assert.equal(modeloDoLembrete(comLembrete(TEMPLATES_COMUNICACAO_PADRAO, 'email', false), 'sms').id, 'sms_lembrete');
  assert.equal(modeloDoLembrete([{ id: 'email_lembrete', canal: 'email', nome: 'x', corpo: '   ', ativo: true }], 'email'), null);
});

test('ligar de novo guarda o texto da clínica e recria o padrão se ele foi excluído', () => {
  const meu = TEMPLATES_COMUNICACAO_PADRAO.map((m) => (m.id === 'email_lembrete' ? { ...m, corpo: 'Até amanhã!', ativo: false } : m));
  assert.equal(modeloDoLembrete(comLembrete(meu, 'email', true), 'email').corpo, 'Até amanhã!');
  const semModelo = meu.filter((m) => m.id !== 'email_lembrete');
  assert.equal(comLembrete(semModelo, 'email', false), semModelo);
  assert.match(modeloDoLembrete(comLembrete(semModelo, 'email', true), 'email').corpo, /amanhã/);
  assert.equal(ehModeloDoLembrete('sms_lembrete'), true);
  assert.equal(ehModeloDoLembrete('email_padrao'), false);
});

test('marca de lembrete: vale para a data em que foi feita, e reserva não conta como enviado', () => {
  const consulta = '2026-12-24T10:00:00-03:00';
  assert.equal(marcaDeLembreteVale('2026-12-23T13:00:00Z', consulta), true);
  // O WhatsApp automático pode avisar três dias antes.
  assert.equal(marcaDeLembreteVale('2026-12-21T13:00:00Z', consulta), true);
  // Feita para outra data: a consulta foi remarcada no aplicativo, sem o gatilho do banco.
  assert.equal(marcaDeLembreteVale('2026-12-10T13:00:00Z', consulta), false);
  assert.equal(marcaDeLembreteVale(RESERVA_DE_LEMBRETE, consulta), false);
  assert.equal(marcaDeLembreteVale(null, consulta), false);
  assert.equal(marcaDeLembreteVale('2026-12-23T13:00:00Z', ''), false);
});

// --------------------------------------------------------- banco e provedores

/**
 * O pedaço do banco que a rotina usa: uma clínica, as consultas de amanhã e as marcas. Reconhece cada comando pelo que
 * ele faz e responde como o Postgres responderia; comando que não conhece derruba o teste.
 */
const CLINICA = { id: 1, nome: 'Clínica', fuso_horario: null, modelos: null, em_dia: true };
function bancoDeLembretes(consultas, clinicas = [CLINICA]) {
  const marcas = [];
  const agora = () => new Date().toISOString();
  const marcaDe = (id, canal) => marcas.find((m) => m.agendamento_id === id && m.canal === canal);
  const caiu = (m) => m.enviado_em === RESERVA_DE_LEMBRETE && Date.parse(m.updated_at) < Date.now() - 600_000;
  const doBanco = {
    /** Chamado logo antes da primeira reserva: o que a recepção faz enquanto a passada trabalha. */
    antesDeReservar: null,
    async linhas(sql, v) {
      if (/^\s*SELECT c\.id, c\.nome/.test(sql)) return structuredClone(clinicas);
      if (/ AS marcas/.test(sql)) {
        return structuredClone(consultas.filter((c) => c.status === 'agendado').map((c) => ({
          ...c,
          marcas: Object.fromEntries(['email', 'sms'].map((canal) => [canal, marcaDe(c.id, canal)]).filter(([, m]) => m)
            .map(([canal, m]) => [canal, { caiu: caiu(m), lote: m.lote ?? '', desde: m.updated_at }])),
        })));
      }
      if (/INSERT INTO lembretes_agenda/.test(sql)) {
        doBanco.antesDeReservar?.();
        doBanco.antesDeReservar = null;
        const [canal, reserva, ids, pacientes, horas, contatos] = v;
        const valem = consultas.filter((c) => {
          const i = ids.indexOf(c.id);
          return i >= 0 && c.status === 'agendado' && c.paciente_id === pacientes[i] && c.data_hora === horas[i] && c[canal === 'email' ? 'email' : 'telefone'] === contatos[i];
        });
        return valem.map((c) => {
          const m = marcaDe(c.id, canal);
          if (!m) marcas.push({ agendamento_id: c.id, clinica_id: c.clinica_id, canal, enviado_em: reserva, updated_at: agora(), lote: null });
          else if (caiu(m)) m.updated_at = agora();
          else return { id: c.id, minha: false };
          return { id: c.id, minha: true };
        });
      }
      throw new Error(`comando que o banco de mentira não conhece: ${sql}`);
    },
    async executar(sql, [canal, ids, reserva, lote]) {
      const alvo = marcas.filter((m) => m.canal === canal && ids.includes(m.agendamento_id) && (!/enviado_em = \$3/.test(sql) || m.enviado_em === reserva));
      if (/^UPDATE lembretes_agenda SET lote = \$4/.test(sql)) alvo.forEach((m) => Object.assign(m, { lote, updated_at: agora() }));
      else if (/^UPDATE lembretes_agenda SET enviado_em = now\(\), lote = NULL/.test(sql)) alvo.forEach((m) => Object.assign(m, { enviado_em: agora(), lote: null, updated_at: agora() }));
      else if (/^DELETE FROM lembretes_agenda/.test(sql)) alvo.forEach((m) => marcas.splice(marcas.indexOf(m), 1));
      else throw new Error(`comando que o banco de mentira não conhece: ${sql}`);
      return alvo.length;
    },
  };
  /** Horas depois: a reserva de quem caiu venceu. */
  const horasDepois = () => marcas.forEach((m) => { m.updated_at = new Date(Date.now() - 3_600_000).toISOString(); });
  return { banco: doBanco, marcas, horasDepois };
}

const consulta = (id, nome = `p${id}`, dados = {}) => ({
  id, clinica_id: 1, paciente_id: `paciente-${id}`, data_hora: `2027-03-10T1${id}:00:00+00:00`, status: 'agendado', paciente: nome, email: `${nome}@x.test`, telefone: null, ...dados,
});
const VESPERA = new Date('2027-03-09T13:00:00Z');
const passar = (banco) => new LembretesService(banco, { falha: async () => undefined }).processar({ enviar: true, agora: VESPERA });

/** A Resend de mentira: `responder` devolve uma recusa, lança, ou nada (aceita). `receberam` só conta entrega: o mesmo envio repetido não entrega de novo. */
function resend() {
  const vistas = new Set();
  const receberam = [];
  const entregar = (lista) => {
    const chave = JSON.stringify(lista);
    if (!vistas.has(chave)) { vistas.add(chave); receberam.push(...lista.map((e) => e.to[0])); }
  };
  const passada = async (banco, responder = () => null) => {
    process.env.RESEND_API_KEY = 're_teste';
    process.env.RESEND_FROM_EMAIL = 'Ortus <x@y.test>';
    globalThis.fetch = async (_url, { body }) => {
      const corpo = JSON.parse(body);
      const lista = [].concat(corpo);
      const recusa = responder(lista, entregar);
      if (recusa) return recusa;
      entregar(lista);
      return new Response(JSON.stringify(Array.isArray(corpo) ? { data: lista.map((_, i) => ({ id: `i${i}` })) } : { id: 'i' }), { status: 200 });
    };
    return passar(banco);
  };
  return { passada, receberam };
}
const recusar = (status, corpo) => new Response(JSON.stringify(corpo), { status });
const cair = (code = 'ECONNRESET') => { throw Object.assign(new TypeError('fetch failed'), { cause: { code } }); };

// ------------------------------------------------------------------ garantias

test('o pedaço do lote que ficou sem resposta é refeito, e ninguém fica marcado sem ter recebido', async () => {
  // Sem resposta, a Resend pode ter entregado ou não. Nos dois casos cada um recebe uma vez.
  for (const entregou of [false, true]) {
    const { banco, horasDepois } = bancoDeLembretes(['ana', 'recusado', 'bia', 'caio'].map((nome, i) => consulta(i + 1, nome)));
    const { passada, receberam } = resend();
    let fora = true;
    const responder = (lista, entregar) => {
      // A chamada com um endereço recusado não entrega nenhum: o lote é partido ao meio até sobrar só ele.
      if (lista.some((e) => e.to[0] === 'recusado@x.test')) return recusar(422, { name: 'validation_error', message: 'Invalid to' });
      if (!fora) return null;
      if (entregou) entregar(lista);
      return cair();
    };
    const caiu = await passada(banco, responder);
    assert.deepEqual([caiu.resumo.enviados_email, caiu.resumo.erros, caiu.resumo.pendentes], [0, 1, 3]);
    // Horas depois: a reserva venceu e a Resend voltou. A agenda não mudou.
    fora = false;
    horasDepois();
    const voltou = await passada(banco, responder);
    assert.deepEqual(receberam.sort(), ['ana@x.test', 'bia@x.test', 'caio@x.test'], `entregou: ${entregou}`);
    assert.deepEqual([voltou.resumo.enviados_email, voltou.resumo.ja_enviados, voltou.resumo.recusados], [3, 0, 1]);
  }
});

test('lote que pode já ter ido continua em dúvida se, na volta, a cota acabou ou a Resend está fora', async () => {
  const naVolta = [[429, { name: 'daily_quota_exceeded', message: 'You have reached your daily email sending quota.' }], [503, { name: 'service_unavailable', message: 'x' }]];
  for (const [status, corpo] of naVolta) {
    const consultas = [1, 2].map((id) => consulta(id));
    const { banco, horasDepois } = bancoDeLembretes(consultas);
    const { passada, receberam } = resend();
    // A Resend entregou e a resposta se perdeu.
    await passada(banco, (lista, entregar) => { entregar(lista); return cair(); });
    horasDepois();
    assert.equal((await passada(banco, () => recusar(status, corpo))).ok, false);
    horasDepois();
    // Entrou uma consulta nova: refeito junto com ela, o lote seria outro, e os dois receberiam de novo.
    consultas.push(consulta(3));
    await passada(banco);
    assert.deepEqual(receberam.sort(), ['p1@x.test', 'p2@x.test', 'p3@x.test']);
  }
});

test('horário que passa a outro paciente no meio da passada não vai para quem desistiu', async () => {
  const consultas = [1, 2].map((id) => consulta(id));
  const { banco, marcas } = bancoDeLembretes(consultas);
  const { passada, receberam } = resend();
  // A recepção troca o paciente da primeira consulta entre a leitura da agenda e o envio.
  banco.antesDeReservar = () => Object.assign(consultas[0], { paciente_id: 'paciente-9', paciente: 'p9', email: 'p9@x.test' });
  await passada(banco);
  assert.deepEqual(receberam, ['p2@x.test']);
  // Sem marca, a passada seguinte avisa quem ficou com o horário.
  assert.equal(marcas.some((m) => m.agendamento_id === 1), false);
  await passada(banco);
  assert.deepEqual(receberam, ['p2@x.test', 'p9@x.test']);
});

test('consulta desmarcada, remarcada ou com o e-mail corrigido no meio da passada também não sai como estava', async () => {
  const mudancas = [{ status: 'cancelado' }, { data_hora: '2027-03-10T19:30:00+00:00' }, { email: 'certo@x.test' }];
  for (const mudanca of mudancas) {
    const consultas = [1, 2].map((id) => consulta(id));
    const { banco, marcas } = bancoDeLembretes(consultas);
    const { passada, receberam } = resend();
    banco.antesDeReservar = () => Object.assign(consultas[0], mudanca);
    const { itens } = await passada(banco);
    assert.deepEqual(receberam, ['p2@x.test'], JSON.stringify(mudanca));
    assert.equal(itens[0].email, 'mudou');
    assert.equal(marcas.some((m) => m.agendamento_id === 1), false);
  }
});

test('o que outra passada já reservou fica com ela', async () => {
  const { banco, marcas } = bancoDeLembretes([1, 2].map((id) => consulta(id)));
  const { passada, receberam } = resend();
  // Entre a leitura e a reserva, a outra passada pegou a primeira.
  banco.antesDeReservar = () => marcas.push({ agendamento_id: 1, clinica_id: 1, canal: 'email', enviado_em: RESERVA_DE_LEMBRETE, updated_at: new Date().toISOString(), lote: null });
  const { resumo } = await passada(banco);
  assert.deepEqual([receberam, resumo.enviados_email, resumo.ja_enviados], [['p2@x.test'], 1, 1]);
});

test('modelo estragado numa clínica não para o lembrete das outras', async () => {
  const estragados = [[{ id: 'email_lembrete', canal: 'email', ativo: true, corpo: 5 }], [null, { id: 'email_lembrete', canal: 'email', ativo: true, corpo: 'Oi', assunto: {} }], { corpo: 'nem lista é' }];
  const clinicas = [CLINICA, ...estragados.map((modelos, i) => ({ ...CLINICA, id: i + 2, modelos }))];
  const { banco } = bancoDeLembretes(clinicas.map((c) => consulta(c.id, `p${c.id}`, { clinica_id: c.id })), clinicas);
  const { passada, receberam } = resend();
  const { itens } = await passada(banco);
  assert.deepEqual(itens.map((i) => i.email), ['enviado', 'desligado', 'desligado', 'enviado']);
  assert.deepEqual(receberam, ['p1@x.test', 'p4@x.test']);
});

/** O Twilio de mentira. Cada SMS é pago, e ninguém reconhece um repetido. */
function twilio() {
  const receberam = [];
  const passada = async (banco, responder = () => null) => {
    Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_FROM: '+15550000' });
    globalThis.fetch = async (_url, { body }) => {
      const para = body.get('To');
      const recusa = responder(para);
      if (recusa) return recusa;
      receberam.push(para);
      return new Response('{}', { status: 201 });
    };
    return passar(banco);
  };
  return { passada, receberam };
}
const comCelular = (id) => consulta(id, `p${id}`, { telefone: `(11) 98888-000${id}` });

test('SMS que ficou sem resposta conta como enviado: é pago, e repetir sairia em dobro', async () => {
  const { banco, horasDepois } = bancoDeLembretes([1, 2].map(comCelular));
  const { passada, receberam } = twilio();
  const primeira = await passada(banco, (para) => (para.endsWith('1') ? (receberam.push(para), cair()) : null));
  assert.deepEqual([primeira.resumo.enviados_sms, primeira.resumo.erros], [1, 1]);
  horasDepois();
  const segunda = await passada(banco);
  assert.deepEqual([receberam.sort(), segunda.resumo.ja_enviados], [['+5511988880001', '+5511988880002'], 2]);
});

test('SMS que nem saiu do servidor, ou que o Twilio recusou, volta na passada seguinte', async () => {
  const { banco } = bancoDeLembretes([1, 2].map(comCelular));
  const { passada, receberam } = twilio();
  const primeira = await passada(banco, (para) => (para.endsWith('1') ? cair('ENOTFOUND') : recusar(500, { message: 'x' })));
  assert.deepEqual([primeira.resumo.enviados_sms, primeira.resumo.erros, primeira.ok], [0, 2, false]);
  await passada(banco);
  assert.deepEqual(receberam.sort(), ['+5511988880001', '+5511988880002']);
});

test('passada que caiu com o lote de SMS entregue: ninguém recebe de novo, e quem trocou de número recebe', async () => {
  const consultas = [1, 2].map(comCelular);
  const { banco, marcas, horasDepois } = bancoDeLembretes(consultas);
  const { passada, receberam } = twilio();
  // Cai depois de entregar e antes de guardar que saiu.
  const { executar } = banco;
  banco.executar = async (sql, valores) => { if (/SET enviado_em = now/.test(sql)) throw new Error('o banco caiu'); return executar(sql, valores); };
  await passada(banco);
  banco.executar = executar;
  assert.ok(marcas.every((m) => m.enviado_em === RESERVA_DE_LEMBRETE && m.lote));
  horasDepois();
  consultas[1].telefone = '(11) 97777-0002';
  const { resumo } = await passada(banco);
  assert.deepEqual(receberam.sort(), ['+5511977770002', '+5511988880001', '+5511988880002']);
  assert.deepEqual([resumo.enviados_sms, resumo.ja_enviados], [1, 1]);
});
