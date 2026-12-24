// WhatsApp, num navegador de verdade: Agendadas, Histórico e Automáticas. As três não dependem do serviço do
// WhatsApp (que não existe neste ambiente); Conversas e o envio são conferidos em ortus/testes/whatsapp.test.mjs.
import { sql } from './util.mjs';
import { aparece, ate, clicar, escolherUnidade, irPara, pessoa } from './navegador.mjs';

const ANA = 'ana.admin@maissorriso.test';
const BIA = 'bia.recepcao@maissorriso.test';
const NOME = 'Zap Tela Paciente';
const TEXTO = 'Oi {{paciente_nome}}, mensagem da tela';

const campo = (rotulo) => `input[aria-label="${rotulo}"], textarea[aria-label="${rotulo}"]`;

/** Troca o que está no campo com aquele rótulo. */
async function preencher(p, rotulo, valor) {
  const alvo = await p.waitForSelector(campo(rotulo), { visible: true, timeout: 10000 });
  await alvo.evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.focus(); el.select(); });
  await p.keyboard.press('Backspace');
  await alvo.type(valor, { delay: 5 });
}
const valorDe = (p, rotulo) => p.$eval(campo(rotulo), (el) => el.value).catch(() => null);

/** Espera o botão que está na mesma linha da lista que aquele texto e, se for o caso, clica nele. */
async function naLinha(p, trecho, rotulo, { clicar: clica = false } = {}) {
  const achou = await ate(async () => p.evaluate((t, r, c) => {
    const visivel = (el) => { const caixa = el.getBoundingClientRect(); return caixa.width > 0 && caixa.height > 0; };
    const linha = [...document.querySelectorAll('li')].find((li) => li.innerText.includes(t));
    const botao = [...(linha?.querySelectorAll('button') || [])].find((b) => visivel(b) && b.innerText.trim().includes(r));
    if (c) botao?.click();
    return Boolean(botao);
  }, trecho, rotulo, clica));
  if (!achou) throw new Error(`não achei "${rotulo}" na linha de "${trecho}"`);
}

export const grupos = {
  async whatsapp(nav, ok) {
    const [{ id: clinica }] = await sql(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso'`);
    const limpar = async () => {
      await sql(`DELETE FROM whatsapp_agendadas WHERE nome = $1 OR telefone = '59894123456' OR telefone = '+59894123456'`, [NOME]);
      await sql(`DELETE FROM whatsapp_envios WHERE nome = $1`, [NOME]);
      await sql(`DELETE FROM pacientes WHERE nome = $1`, [NOME]);
    };
    await limpar();
    const [{ id: paciente }] = await sql(`INSERT INTO pacientes (nome, telefone, clinica_id) VALUES ($1, '(55)9 9999-1234', $2) RETURNING id`, [NOME, clinica]);
    const agendadas = () => sql(`SELECT id, telefone, texto, status, enviar_em FROM whatsapp_agendadas WHERE nome = $1 OR telefone = '+59894123456' ORDER BY id`, [NOME]);

    const bia = await pessoa(nav, BIA);
    const p = bia.pagina;
    try {
      await irPara(p, '/whatsapp?aba=agendadas');
      ok('a aba Agendadas abre', await aparece(p, 'Próximos envios', { tempo: 20000 }));

      await preencher(p, 'Buscar paciente', 'zap tela');
      await clicar(p, NOME, { exato: false, seletor: 'button' });
      await preencher(p, 'Mensagem', TEXTO);
      await preencher(p, 'Data', '31/02/2031');
      await clicar(p, 'Agendar', { seletor: 'button' });
      ok('data que não existe não agenda para outro dia', await aparece(p, 'Escolha a data.') && (await agendadas()).length === 0);

      await clicar(p, 'Histórico', { seletor: 'button' });
      await aparece(p, 'Falhas recentes');
      await clicar(p, 'Agendadas', { seletor: 'button' });
      ok('o que foi escrito continua depois de olhar outra aba', Boolean(await ate(async () => (await valorDe(p, 'Mensagem')) === TEXTO)) && await aparece(p, NOME));

      await preencher(p, 'Data', '15/03/2031');
      await preencher(p, 'Hora', '09:30');
      await preencher(p, 'Número com DDD', '+598 94 123 456');
      await clicar(p, 'Adicionar', { seletor: 'button' });
      await clicar(p, 'Agendar para 2 pessoas', { seletor: 'button' });
      ok('agenda e diz para quando', await aparece(p, '2 mensagens agendadas para 15/03'));
      const linhas = await agendadas();
      ok('o DDD 55 ganha o código do país e o número de fora fica com o dele', linhas.map((l) => l.telefone).sort().join(' ') === '+59894123456 5555999991234', JSON.stringify(linhas));
      ok('no dia e na hora escolhidos', linhas.every((l) => new Date(l.enviar_em).toISOString() === '2031-03-15T12:30:00.000Z'), JSON.stringify(linhas));

      // Saiu por outro computador com a tela aberta: cancelar não pode dizer que deu certo.
      await naLinha(p, NOME, 'Cancelar');
      await sql(`UPDATE whatsapp_agendadas SET status = 'enviada', enviada_em = now() WHERE nome = $1`, [NOME]);
      await naLinha(p, NOME, 'Cancelar', { clicar: true });
      await clicar(p, 'Cancelar envio', { seletor: 'button' });
      ok('cancelar o que já saiu avisa', await aparece(p, 'Esta mensagem mudou enquanto a tela estava aberta'));
      await clicar(p, 'OK', { seletor: 'button' });
      ok('e continua enviada', (await agendadas()).find((l) => l.telefone === '5555999991234').status === 'enviada');

      // Três tentativas de um lembrete são uma linha só, com o aviso nas outras abas.
      for (const [n, sufixo] of ['', '#2', '#3'].entries()) {
        await sql(
          `INSERT INTO whatsapp_envios (clinica_id, chave, tipo, paciente_id, nome, telefone, texto, status, erro, created_at)
           VALUES ($1, $2, 'lembrete', $3, $4, '(55)9 9999-1234', 'Lembrete da tela', 'falha', 'Não foi possível enviar.', now() - make_interval(mins => $5))`,
          [clinica, `lembrete:zap-tela:203103151230${sufixo}`, paciente, NOME, 80 - n * 35],
        );
      }
      await sql(
        `INSERT INTO whatsapp_envios (clinica_id, chave, tipo, paciente_id, nome, telefone, texto, status) VALUES ($1, 'mudanca:zap-tela:203103151400', 'mudanca', $2, $3, '(55)9 9999-1234', 'Novo horário da tela', 'enviada')`,
        [clinica, paciente, NOME],
      );
      await irPara(p, '/whatsapp?aba=agendadas');
      ok('mensagem que não saiu avisa em qualquer aba', await aparece(p, /não saiu|não saíram/, { tempo: 20000 }));
      await clicar(p, 'Ver no Histórico', { seletor: 'button' });
      await clicar(p, 'Falharam', { seletor: 'button' });
      ok('o Histórico junta as tentativas', await aparece(p, '3 tentativas'));
      ok('numa linha só', (await p.evaluate((nome) => [...document.querySelectorAll('li')].filter((li) => li.innerText.includes(nome)).length, NOME)) === 1);

      await clicar(p, 'Mudança de horário', { seletor: 'button' });
      const daPaciente = () => p.evaluate((nome) => [...document.querySelectorAll('li')].filter((li) => li.innerText.includes(nome)).map((li) => li.innerText.replace(/\s+/g, ' ')), NOME);
      ok('a mudança de horário aparece com o próprio nome', Boolean(await ate(async () => { const l = await daPaciente(); return l.length === 1 && l[0].includes('Mudança de horário'); })), JSON.stringify(await daPaciente()));

      await clicar(p, 'Automáticas', { seletor: 'button' });
      ok('quem não administra vê as automáticas, mas não muda', await aparece(p, 'Só o administrador da clínica muda as mensagens automáticas.')
        && await p.evaluate(() => [...document.querySelectorAll('input[role=switch]')].every((i) => i.disabled || i.matches(':disabled'))));
      ok('nenhum erro de página no caminho', bia.erros.length === 0, bia.erros[0]);
    } finally {
      await bia.fechar();
      await limpar();
    }
  },

  async whatsappautomaticas(nav, ok) {
    const [{ id: clinica }] = await sql(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso Centro'`);
    const gravada = async () => (await sql(`SELECT valor FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'whatsapp_automacoes'`, [clinica]))[0]?.valor;
    await sql(`DELETE FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'whatsapp_automacoes'`, [clinica]);
    const ana = await pessoa(nav, ANA);
    const p = ana.pagina;
    try {
      await escolherUnidade(p, 'Mais Sorriso Centro');
      await irPara(p, '/whatsapp?aba=automaticas');
      await aparece(p, 'Horário de envio', { tempo: 20000 });
      await clicar(p, 'Ligar Lembrete da consulta', { exato: false, seletor: 'label' });
      await preencher(p, 'Texto de Lembrete da consulta', 'Texto da tela {{hora_consulta}}');

      // Outra pessoa salva outra mensagem enquanto esta edita.
      await sql(
        `INSERT INTO configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'whatsapp_automacoes', $2::jsonb)`,
        [clinica, JSON.stringify({ aniversario: { ativo: true, hora: '10:00', texto: 'Da outra pessoa' } })],
      );
      await clicar(p, 'Salvar automações', { seletor: 'button' });
      ok('salvar diz que salvou', await aparece(p, 'Automações salvas.'));
      const valor = await gravada();
      ok('fica o que cada uma mudou', valor?.lembrete?.ativo === true && valor.lembrete.texto === 'Texto da tela {{hora_consulta}}' && valor.aniversario?.texto === 'Da outra pessoa', JSON.stringify(valor));
      ok('nenhum erro de página no caminho', ana.erros.length === 0, ana.erros[0]);
    } finally {
      await ana.fechar();
      await sql(`DELETE FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'whatsapp_automacoes'`, [clinica]);
    }
  },
};
