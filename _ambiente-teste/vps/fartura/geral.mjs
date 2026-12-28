// O que é da clínica e não de um paciente: contas, metas, próteses, tarefas, conversas da equipe, chamadas, avisos.
import { HOJE, HORA_AGORA, centavos, dia, diasEntre, instante, primeiroDoMes, somarDias, somarMeses } from './base.mjs';
import { quandoFoi } from './gravar.mjs';

const CATEGORIAS = [
  ['cat_consulta', 'Consulta', 'receita', '#10b981'], ['cat_procedimento', 'Procedimento', 'receita', '#3b82f6'], ['cat_protese', 'Prótese', 'receita', '#8b5cf6'], ['cat_outras', 'Outras receitas', 'receita', '#14b8a6'],
  ['cat_material', 'Material', 'despesa', '#f59e0b'], ['cat_laboratorio', 'Laboratório', 'despesa', '#ef4444'], ['cat_aluguel', 'Aluguel', 'despesa', '#64748b'], ['cat_salarios', 'Salários', 'despesa', '#0ea5e9'], ['cat_marketing', 'Marketing', 'despesa', '#ec4899'],
  ['cat_contas', 'Água, luz e internet', 'despesa', '#f97316'], ['cat_impostos', 'Impostos', 'despesa', '#a16207'], ['cat_equipamentos', 'Equipamentos', 'despesa', '#7c3aed'], ['cat_servicos', 'Serviços', 'despesa', '#475569'],
].map(([id, nome, tipo, cor]) => ({ id, nome, tipo, cor, ativo: true }));

const FIXAS = {
  matriz: [['Aluguel do consultório', 7800, 'Aluguel', 5], ['Salário - Bia Nunes', 2150, 'Salários', 5], ['Salário - Joyce Alves', 2320, 'Salários', 5], ['Salário - Rui Teles', 1890, 'Salários', 5], ['Salário - Fabi Moura', 2980, 'Salários', 5], ['Comissão comercial - Tiago Freire', 2600, 'Salários', 5], ['Energia elétrica', 1130, 'Água, luz e internet', 12], ['Água', 240, 'Água, luz e internet', 14], ['Internet e telefone', 310, 'Água, luz e internet', 10], ['Contador', 890, 'Serviços', 15], ['Coleta de resíduos', 260, 'Serviços', 18], ['Limpeza da clínica', 1400, 'Serviços', 5], ['Anúncios no Instagram', 1500, 'Marketing', 20], ['Simples Nacional', 3900, 'Impostos', 20], ['Manutenção do autoclave', 180, 'Equipamentos', 25]],
  filial: [['Aluguel da sala', 3900, 'Aluguel', 5], ['Salário - Kelly Ramos', 2050, 'Salários', 5], ['Energia elétrica', 540, 'Água, luz e internet', 12], ['Água', 130, 'Água, luz e internet', 14], ['Internet e telefone', 210, 'Água, luz e internet', 10], ['Contador', 420, 'Serviços', 15], ['Anúncios no Google', 700, 'Marketing', 20], ['Simples Nacional', 1450, 'Impostos', 20]],
  bem: [['Aluguel', 3200, 'Aluguel', 5], ['Salário - Vitor Paes', 1980, 'Salários', 5], ['Energia elétrica', 480, 'Água, luz e internet', 12], ['Contador', 380, 'Serviços', 15], ['Simples Nacional', 980, 'Impostos', 20]],
};
const MATERIAIS = [['Luvas e máscaras', 280, 520], ['Resina composta', 340, 900], ['Anestésicos e agulhas', 190, 420], ['Material de moldagem', 220, 610], ['Brocas e pontas', 150, 480], ['Fios e braquetes', 380, 1200], ['Descartáveis', 160, 340], ['Material de higienização', 120, 260], ['Kit cirúrgico para implante', 900, 2600]];

export async function encherClinica({ sql, grava, s, clinicas, pessoas, tudo }) {
  for (const id of Object.values(clinicas)) {
    await sql(`INSERT INTO public.configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'categorias_financeiro', $2::jsonb) ON CONFLICT (clinica_id, chave) DO UPDATE SET valor = EXCLUDED.valor`, [id, JSON.stringify(CATEGORIAS)]);
  }
  await sql(`INSERT INTO public.configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'chamada_tv', $2::jsonb) ON CONFLICT (clinica_id, chave) DO UPDATE SET valor = EXCLUDED.valor`, [clinicas.matriz, JSON.stringify({ mostrar: 'nome', locais: ['Consultório 1', 'Consultório 2', 'Consultório 3', 'Sala de cirurgia', 'Raio-X'], voz: true })]);

  // ---------------------------------------------------------------- despesas
  const despesas = [];
  const lancar = (clinica, descricao, valor, venc, categoria, { tipo = 'saida', atrasa = 0.03 } = {}) => {
    const linha = { descricao, valor: centavos(valor), data: venc, categoria, clinica_id: clinicas[clinica], tipo, status: 'andamento', data_pagamento: null, created_at: instante(somarDias(venc, -s.int(3, 20)), 10) };
    if (venc <= HOJE && !s.chance(diasEntre(venc, HOJE) < 60 ? atrasa : 0)) { linha.status = 'concluido'; linha.data_pagamento = s.chance(0.75) ? venc : somarDias(venc, s.int(1, 5)) <= HOJE ? somarDias(venc, s.int(1, 5)) : venc; if (linha.data_pagamento > HOJE) linha.data_pagamento = HOJE; }
    if (linha.created_at.slice(0, 10) > HOJE) linha.created_at = instante(HOJE, 9);
    despesas.push(linha);
    return linha;
  };
  for (let m = -24; m <= 2; m += 1) {
    const mes = somarMeses(primeiroDoMes(HOJE), m).slice(0, 7);
    const inflacao = 1 + (m + 24) * 0.004;
    for (const [clinica, contas] of Object.entries(FIXAS)) {
      for (const [descricao, valor, categoria, d] of contas) {
        const varia = categoria === 'Água, luz e internet' || categoria === 'Impostos' ? 0.8 + s.r() * 0.45 : 1;
        lancar(clinica, descricao, Math.round(valor * varia * (categoria === 'Aluguel' ? 1 : inflacao) * 100) / 100, `${mes}-${String(d).padStart(2, '0')}`, categoria, { atrasa: categoria === 'Salários' ? 0 : 0.06 });
      }
      if (m > 0) continue;
      const vezes = { matriz: 5, filial: 2, bem: 2 }[clinica];
      for (let i = 0; i < vezes; i += 1) { const [descricao, de, ate] = s.um(MATERIAIS); const d = `${mes}-${String(s.int(2, 27)).padStart(2, '0')}`; if (d <= dia(12)) lancar(clinica, descricao, s.int(de * 100, ate * 100) / 100, d, 'Material', { atrasa: 0.1 }); }
      if (s.chance(0.35)) lancar(clinica, s.um(['Conserto do compressor', 'Revisão da cadeira odontológica', 'Caneta de alta rotação', 'Fotopolimerizador novo', 'Pintura da recepção', 'Ar-condicionado: limpeza']), s.int(18000, 280000) / 100, `${mes}-${String(s.int(3, 26)).padStart(2, '0')}`, 'Equipamentos');
      if (clinica !== 'bem') for (let i = 0; i < s.int(1, 3); i += 1) { const d = `${mes}-${String(s.int(1, 27)).padStart(2, '0')}`; if (d <= HOJE) Object.assign(lancar(clinica, s.um(['Venda de kit de higiene', 'Venda de escova elétrica', 'Placa vendida no balcão', 'Aluguel de horário para colega']), s.int(3500, 45000) / 100, d, 'Outras receitas', { tipo: 'entrada', atrasa: 0 }), { forma_pagamento: 'PIX', taxa_nome: 'PIX', taxa_id: 'pix', taxa_percentual: 0 }); }
    }
  }
  for (const x of tudo.proteses) if (x.coluna === 4 || x.coluna === 3) lancar(x.trat.clinica, `Laboratório Arte Dental - ${x.tipo} (${x.trat.p.nome})`, x.valor, somarDias(x.entrega, s.int(5, 20)) , 'Laboratório', { atrasa: 0.12 });
  for (const d of s.varios(despesas.filter((x) => x.status === 'andamento' && x.data < dia(20) && x.tipo === 'saida'), 6)) Object.assign(d, { status: 'cancelado', status_anterior: 'andamento', cancelado_em: instante(d.data < HOJE ? d.data : HOJE, 10), motivo_cancelamento: s.um(['Lançado em dobro', 'Compra não aprovada', 'Fornecedor cancelou o pedido']) });
  for (const d of despesas) if (d.tipo === 'entrada' && d.status === 'concluido') d.valor_liquido = d.valor;
  await grava.gravar('despesas', despesas.sort((a, b) => (a.created_at < b.created_at ? -1 : 1)));

  // ---------------------------------------------------------------- próteses
  for (const [clinica, id] of Object.entries(clinicas)) {
    let colunas = (await sql('SELECT id FROM public.kanban_colunas WHERE clinica_id = $1 ORDER BY ordem, id', [String(id)])).rows.map((l) => Number(l.id));
    if (!colunas.length) {
      await sql(`INSERT INTO public.kanban_colunas (clinica_id, titulo, ordem) SELECT $1, t, i - 1 FROM unnest($2::text[]) WITH ORDINALITY AS u(t, i)`, [String(id), ['Solicitado', 'No Laboratório', 'Em Prova Clínica', 'Aguardando Ajuste', 'Finalizado / Entregue']]);
      colunas = (await sql('SELECT id FROM public.kanban_colunas WHERE clinica_id = $1 ORDER BY ordem, id', [String(id)])).rows.map((l) => Number(l.id));
    }
    const cartoes = tudo.proteses.filter((x) => x.trat.clinica === clinica);
    await grava.gravar('kanban_cartoes', cartoes.map((x) => ({
      coluna_id: colunas[Math.min(x.coluna, colunas.length - 1)], clinica_id: String(id), paciente_nome: x.trat.p.nome, paciente_id: x.trat.p.id, descricao: [x.trat.nome, x.trat.dente && `dente ${x.trat.dente}`, x.descricao].filter(Boolean).join('. '), data_entrega: x.entrega, valor: x.valor,
      created_at: x.criado, status: x.coluna === 1 && s.chance(0.35) ? 'lab' : ['espera', 'espera', 'clinica', 'espera', 'feito'][x.coluna], categoria: x.categoria, tipo_protese: x.tipo, cor_dente: x.cor, cor_gengiva: x.gengiva, posicao: x.posicao, checklist: x.checklist,
    })));
  }

  // ---------------------------------------------------------------- metas de vendas
  await sql('DELETE FROM public.metas_vendas WHERE clinica_id = ANY ($1)', [Object.values(clinicas)]);
  const metas = [];
  for (const [clinica, id] of Object.entries(clinicas)) {
    for (let m = -12; m <= 1; m += 1) {
      const mes = somarMeses(primeiroDoMes(HOJE), m);
      const doMes = tudo.orcamentos.filter((o) => o.clinica === clinica && o.status === 'aprovado' && primeiroDoMes(o.aprovado) === mes);
      const vendido = doMes.reduce((t, o) => t + o.total, 0);
      const base = vendido || { matriz: 42000, filial: 14000, bem: 6000 }[clinica];
      metas.push({ clinica_id: id, mes, profissional_id: null, valor: Math.max(3000, Math.round((base * (m === 0 ? 1.45 : 0.8 + s.r() * 0.5)) / 500) * 500) });
      const porProf = new Map();
      for (const o of doMes) porProf.set(o.prof.id, (porProf.get(o.prof.id) ?? 0) + o.total);
      for (const [prof, valor] of [...porProf].sort((a, b) => b[1] - a[1]).slice(0, 4)) metas.push({ clinica_id: id, mes, profissional_id: prof, valor: Math.max(1500, Math.round((valor * (m === 0 ? 1.4 : 0.8 + s.r() * 0.5)) / 250) * 250) });
    }
  }
  await grava.gravar('metas_vendas', metas);

  // ---------------------------------------------------------------- comissões: as dos meses anteriores já foram pagas
  await sql(`UPDATE public.comissoes_lancamentos l SET competencia = t.data FROM public.paciente_tratamentos t WHERE l.origem = 'tratamento' AND l.origem_id = t.id::text AND t.data IS NOT NULL`);
  await sql(`UPDATE public.comissoes_lancamentos SET status = 'pago', data_pagamento = (date_trunc('month', competencia) + interval '1 month 4 days')::date, pago_por = CASE WHEN clinica_id = $3 THEN 'Caio Lima' ELSE 'Fabi Moura' END
    WHERE status = 'pendente' AND clinica_id = ANY ($1) AND (date_trunc('month', competencia) + interval '1 month 4 days')::date <= $2::date`, [Object.values(clinicas), HOJE, clinicas.bem]);

  // ---------------------------------------------------------------- tarefas
  const tarefas = [];
  const equipe = { matriz: ['bia', 'joyce', 'ana', 'fabi', 'tiago', 'vanda', 'marta', 'henrique'], filial: ['kelly', 'igor', 'vanda'], bem: ['vitor', 'caio', 'dani'] };
  const TAREFAS = [['Confirmar as consultas de amanhã', 'alta'], ['Ligar para quem faltou nesta semana', 'alta'], ['Cobrar as parcelas vencidas', 'alta'], ['Conferir o que chegou do laboratório', 'media'], ['Repor luvas e máscaras', 'media'], ['Fechar o caixa do dia', 'alta'], ['Atualizar o estoque de resina', 'baixa'], ['Mandar orçamento pelo WhatsApp', 'media'], ['Esterilizar kits cirúrgicos', 'alta'], ['Trocar a água da autoclave', 'baixa'], ['Organizar as radiografias antigas', 'baixa'], ['Avisar o contador sobre as notas', 'media'], ['Renovar o alvará', 'alta'], ['Postar o antes e depois autorizado', 'baixa'], ['Conferir a validade dos anestésicos', 'media'], ['Pedir brocas novas', 'media'], ['Treinar a recepção no Ortus', 'baixa'], ['Agendar a revisão da cadeira 2', 'media']];
  const TAREFAS_PACIENTE = [['Ligar para saber como está depois da cirurgia', 'alta'], ['Remarcar a consulta', 'media'], ['Enviar a receita por e-mail', 'baixa'], ['Pedir a radiografia nova', 'media'], ['Avisar que a prótese chegou', 'alta'], ['Mandar as orientações do aparelho', 'baixa']];
  for (const [clinica, quantas] of [['matriz', 34], ['filial', 14], ['bem', 10]]) {
    const pacientes = tudo.pacientes.filter((p) => p.clinica === clinica);
    for (let i = 0; i < quantas; i += 1) {
      const comPaciente = s.chance(0.4);
      const [titulo, prioridade] = s.um(comPaciente ? TAREFAS_PACIENTE : TAREFAS);
      const limite = dia(s.int(-9, 12));
      const paciente = comPaciente ? s.um(pacientes) : null;
      tarefas.push({ clinica_id: clinicas[clinica], titulo: paciente ? `${titulo}: ${paciente.nome.split(' ')[0]}` : titulo, descricao: s.chance(0.35) ? s.um(['Urgente antes do fim do dia.', 'Ver com a Ana antes.', 'Anotar o resultado na ficha.', 'Se não atender, tentar à tarde.']) : null, responsavel_id: pessoas[s.um(equipe[clinica])].id, prioridade, status: limite < HOJE ? s.peso([['concluido', 75], ['a_fazer', 18], ['em_andamento', 7]]) : s.peso([['a_fazer', 62], ['em_andamento', 26], ['concluido', 12]]), data_limite: limite, paciente_id: paciente?.id ?? null, created_at: instante(somarDias(limite, -s.int(1, 9)) > HOJE ? HOJE : somarDias(limite, -s.int(1, 9)), 9) });
    }
  }
  await grava.gravar('tarefas', tarefas.map((t) => ({ ...t, created_at: t.created_at.slice(0, 10) > HOJE ? instante(HOJE, 8) : t.created_at })));

  // ---------------------------------------------------------------- conversas da equipe
  const canais = {};
  for (const [clinica, nomes] of [['matriz', ['Recepção', 'Laboratório', 'Orçamentos']], ['filial', ['Recepção']], ['bem', ['Recepção']]]) {
    canais[clinica] = { geral: (await sql('SELECT id FROM public.conversa_canais WHERE clinica_id = $1 AND geral', [clinicas[clinica]])).rows[0].id };
    for (const nome of nomes) canais[clinica][nome] = (await sql('INSERT INTO public.conversa_canais (clinica_id, nome, criado_por, created_at) VALUES ($1, $2, $3, $4) RETURNING id', [clinicas[clinica], nome, pessoas[clinica === 'bem' ? 'caio' : 'ana'].id, instante(dia(-60), 9)])).rows[0].id;
  }
  const DIALOGOS = [
    ['matriz', 'geral', [['ana', 'Bom dia, pessoal! Reunião rápida às 12h30 na copa.'], ['bia', 'Combinado, vou bloquear a agenda das 12h30.'], ['bruna', 'Consigo sim.'], ['henrique', 'Tenho cirurgia às 12h, chego 12h40.']]],
    ['matriz', 'geral', [['vanda', 'Lembrete: ponto fechado até sexta, por favor.'], ['joyce', 'O meu já está certo.'], ['fabi', 'Recebi de quase todo mundo. Falta o Rui.']]],
    ['matriz', 'Recepção', [['bia', 'A paciente das 15h ligou, vai atrasar uns 20 minutos.'], ['bruna', 'Sem problema, adianto a limpeza das 15h30.'], ['bia', 'Perfeito, já avisei ela.']]],
    ['matriz', 'Recepção', [['bia', 'Alguém viu a chave da sala 3?'], ['joyce', 'Está comigo, devolvo já.']]],
    ['matriz', 'Recepção', [['tiago', 'Se a dona Regina ligar, passa pra mim? Ela quer fechar o implante.'], ['bia', 'Pode deixar!']]],
    ['matriz', 'Laboratório', [['marta', 'Chegaram duas coroas do Arte Dental. Uma está com a cor A2 e pedi A1.'], ['joyce', 'Mando de volta hoje?'], ['marta', 'Manda, com a etiqueta de urgência. Paciente vem quinta.']]],
    ['matriz', 'Laboratório', [['marta', 'Protocolo do seu Valter pronto para prova.'], ['henrique', 'Ótimo. Pode marcar para segunda às 9h.'], ['bia', 'Marcado: segunda, 9h, sala de cirurgia.']]],
    ['matriz', 'Orçamentos', [['tiago', 'Fechei 3 orçamentos ontem. Meta da semana batida.'], ['ana', 'Excelente! Quem ficou de responder?'], ['tiago', 'Dois de orto e um clareamento. Ligo hoje à tarde.']]],
    ['matriz', 'Orçamentos', [['ana', 'Pessoal, avaliação sem orçamento está subindo. Vamos orçar no mesmo dia.'], ['paula', 'Combinado.'], ['tatiana', 'Ok!']]],
    ['matriz', 'geral', [['fabi', 'O cartão da máquina Elo mudou a taxa, já atualizei em Configurações.'], ['ana', 'Obrigada, Fabi!']]],
    ['filial', 'geral', [['kelly', 'Bom dia! Hoje a agenda do Igor está cheia até às 17h.'], ['igor', 'Vamos lá. Alguém confirma a paciente das 14h?'], ['kelly', 'Confirmada.']]],
    ['filial', 'Recepção', [['kelly', 'Chegou material de moldagem.'], ['igor', 'Pode guardar na sala 2, obrigado.']]],
    ['bem', 'geral', [['vitor', 'Paciente pediu nota fiscal da semana passada, onde faço?'], ['caio', 'Pede para mim, faço agora.']]],
    ['bem', 'Recepção', [['vitor', 'Dr. Caio, a moça do clareamento chegou mais cedo.'], ['caio', 'Pode mandar entrar em 10 minutos.']]],
    ['matriz', 'geral', [['livia', 'Alguém tem contato de fornecedor de cânula 25G?'], ['joyce', 'Tenho da última compra, te mando.'], ['livia', 'Valeu!']]],
    ['matriz', 'Recepção', [['bia', 'Sistema da máquina de cartão caiu. Estou recebendo só PIX e dinheiro.'], ['fabi', 'Abri chamado, volta em 1 hora.'], ['bia', 'Voltou!']]],
    ['matriz', 'geral', [['ana', 'Parabéns pela semana, pessoal. Atendemos bem demais!'], ['bruna', 'Time bom é assim.'], ['joyce', '🎉']]],
    ['matriz', 'Laboratório', [['joyce', 'O laboratório pediu a mordida em cera do paciente das 10h.'], ['marta', 'Refaço agora e o motoboy leva às 11h.']]],
  ];
  const mensagens = [];
  const usados = s.varios([...Array(3)].flatMap((_, i) => DIALOGOS.map((x) => ({ x, i }))), 40).sort((a, b) => b.i - a.i);
  usados.forEach(({ x: [clinica, canal, falas] }, k) => {
    const d = dia(-Math.round((usados.length - 1 - k) * 0.55));
    let minuto = s.int(8 * 60, 16 * 60);
    if (d === HOJE) minuto = Math.min(minuto, Math.max(8 * 60, Math.floor(HORA_AGORA * 60) - 40));
    for (const [quem, texto] of falas) { mensagens.push({ canal_id: canais[clinica][canal], clinica_id: clinicas[clinica], autor_id: pessoas[quem].id, texto, created_at: instante(d, Math.floor(minuto / 60), minuto % 60) }); minuto += s.int(1, 14); }
  });
  await grava.gravar('conversa_mensagens', mensagens.sort((a, b) => (a.created_at < b.created_at ? -1 : 1)));
  const leituras = [];
  for (const [clinica, donos] of Object.entries(equipe)) for (const quem of new Set([...donos, ...(clinica === 'matriz' ? ['bruna', 'paula', 'livia', 'tatiana', 'renato'] : [])])) for (const canal of Object.values(canais[clinica])) leituras.push({ canal_id: canal, profissional_id: pessoas[quem].id, clinica_id: clinicas[clinica], lido_ate: instante(dia(s.chance(0.5) ? 0 : -s.int(1, 5)), 8) });
  await grava.gravar('conversa_leituras', leituras);

  // ---------------------------------------------------------------- chamadas de hoje e lembretes
  const hoje = tudo.consultas.filter((c) => c.dia === HOJE && c.clinica === 'matriz' && c.ini <= HORA_AGORA * 60 && !['faltou', 'cancelado'].includes(c.status)).sort((a, b) => a.ini - b.ini);
  const SALAS = { ana: 'Consultório 1', bruna: 'Consultório 2', paula: 'Consultório 3', livia: 'Consultório 3', renato: 'Consultório 2', henrique: 'Sala de cirurgia', marta: 'Consultório 3', tatiana: 'Consultório 1' };
  await grava.gravar('chamadas', hoje.map((c) => ({ clinica_id: clinicas.matriz, agendamento_id: c.id, paciente_id: c.p.id, nome_exibicao: c.p.nome, local: SALAS[c.chave] ?? 'Consultório 1', chamado_por: pessoas.bia.id, created_at: instante(HOJE, Math.floor(Math.max(0, c.ini - 3) / 60), Math.max(0, c.ini - 3) % 60) })));
  const lembretes = [];
  for (const c of tudo.consultas) {
    if (c.dia < dia(-20) || c.dia > dia(1) || c.status === 'cancelado' || !s.chance(0.82)) continue;
    const enviado = instante(somarDias(c.dia, -1), 9, s.int(0, 59));
    if (new Date(enviado) > new Date()) continue;
    lembretes.push({ agendamento_id: c.id, clinica_id: clinicas[c.clinica], canal: s.peso([['whatsapp', 72], ['email', 16], ['manual', 12]]), enviado_em: enviado });
  }
  await grava.gravar('lembretes_agenda', lembretes);

  // ---------------------------------------------------------------- avisos
  const avisos = [];
  const amanha = tudo.consultas.filter((c) => c.dia === dia(1) && c.clinica === 'matriz');
  const parados = tudo.orcamentos.filter((o) => o.clinica === 'matriz' && o.status === 'enviado' && o.enviado && diasEntre(o.enviado, HOJE) > 7).length;
  const vencidos = tudo.debitos.filter((d) => d.clinica === 'matriz' && d.status === 'pendente' && d.vencimento && d.vencimento < HOJE).length;
  const AVISOS = {
    ana: [['Resumo da semana', `Foram ${tudo.consultas.filter((c) => c.clinica === 'matriz' && c.status === 'concluido' && c.dia >= dia(-7)).length} atendimentos concluídos na matriz.`, 'sistema'], ['Orçamentos parados', `${parados} orçamentos estão sem contato há mais de 7 dias.`, 'alerta'], ['Prótese pronta', 'O laboratório devolveu um pedido. Confira em Próteses.', 'aviso'], ['Novo convite aceito', 'Uma pessoa entrou na equipe.', 'mensagem']],
    bia: [['Consultas de amanhã', `Amanhã a matriz tem ${amanha.length} consultas. Confirme até as 17h.`, 'agenda'], ['Paciente faltou', 'Uma consulta de hoje foi marcada como falta. Vale ligar para remarcar.', 'agenda'], ['Estoque baixo', 'Luvas tamanho M no fim.', 'aviso']],
    fabi: [['Parcelas vencidas', `${vencidos} parcelas estão vencidas na matriz.`, 'alerta'], ['Conta para pagar', 'O aluguel vence no dia 5.', 'alerta'], ['Fechamento do mês', 'O extrato do mês já pode ser conferido em Financeiro.', 'sistema']],
    tiago: [['Orçamentos parados', `${parados} orçamentos esperam contato.`, 'alerta'], ['Meta do mês', 'Faltam poucos dias para fechar o mês.', 'aviso']],
    igor: [['Nova consulta para você', 'Um encaixe entrou na sua agenda de amanhã.', 'agenda']],
    caio: [['Bem-vindo ao Ortus', 'Seu acesso está ativo.', 'mensagem']],
  };
  for (const [quem, lista] of Object.entries(AVISOS)) for (let r = 0; r < 3; r += 1) for (const [titulo, mensagem, tipo] of lista) if (r === 0 || s.chance(0.5)) avisos.push({ user_id: pessoas[quem].user, titulo, mensagem, tipo, lida: r > 0 || s.chance(0.35), created_at: instante(dia(-r * 4 - s.int(0, 3)), s.int(8, 17), s.int(0, 59)) });
  await grava.gravar('notificacoes', avisos.filter((a) => new Date(a.created_at) <= new Date()));

  // ---------------------------------------------------------------- convites de equipe
  const rede = (await sql('SELECT rede_id FROM public.clinicas WHERE id = $1', [clinicas.matriz])).rows[0].rede_id;
  await grava.gravar('convites_equipe', [
    ['larissa.teste@convite.test', 'Larissa Medeiros', 'Dentista', 'pendente', 6, -1], ['joao.teste@convite.test', 'João Batista Reis', 'Recepcionista', 'pendente', 3, -4], ['carla.teste@convite.test', 'Carla Nogueira', 'Auxiliar', 'expirado', -8, -15],
  ].map(([email, nome, cargo, status, expira, criado]) => ({ rede_id: rede, clinica_ids: [clinicas.matriz], convidado_email: email, convidado_nome: nome, convidante_profissional_id: pessoas.ana.id, convidante_nome: pessoas.ana.nome, cargo, mensagem: 'Vem trabalhar com a gente!', status, criado_em: instante(dia(criado), 10), expires_at: instante(dia(expira), 10) })));
  return { despesas: despesas.length, metas: metas.length, tarefas: tarefas.length, mensagens: mensagens.length, lembretes: lembretes.length, avisos: avisos.length, chamadas: hoje.length };
}
