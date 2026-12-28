// Enche um ambiente de exemplo (develop, staging) com movimento de dois anos: pacientes, agenda, orçamentos, dinheiro,
// prontuário, equipe e o painel do dono. Tudo inventado. Roda depois do seed.mjs, na mesma transação.
import { AGORA, HOJE, HORA_AGORA, criarGente, criarGravador, criarSorteio, dia, instante, somarDias } from './base.mjs';
import { PLANOS, PROCEDIMENTOS } from './catalogo.mjs';
import { QUEM_FAZ, criarEquipe } from './equipe.mjs';
import { criarAgenda, criarHistorias } from './historia.mjs';
import { gravarHistorias } from './gravar.mjs';
import { encherClinica } from './geral.mjs';
import { encherPainel } from './painel.mjs';

export const SEMENTE = 20261228;
/** Pacientes por clínica. */
const QUANTOS = { matriz: 850, filial: 280, bem: 80 };
/** Há quantos dias chegou o primeiro paciente. */
const HISTORICO = 730;

async function criarCatalogo({ sql, grava, clinicas }) {
  const tabela = {};
  const idsPlanos = {};
  for (const [nome, id] of Object.entries(clinicas)) {
    await sql(`INSERT INTO public.especialidades (clinica_id, nome, ordem, ativo) SELECT $1, e, i, true FROM unnest($2::text[]) WITH ORDINALITY AS u(e, i) ON CONFLICT (clinica_id, nome) DO NOTHING`, [id, [...new Set(PROCEDIMENTOS.map((p) => p.especialidade))]]);
    const esp = new Map((await sql('SELECT id, nome FROM public.especialidades WHERE clinica_id = $1', [id])).rows.map((l) => [l.nome, l.id]));
    await grava.gravar('tratamentos_base', []);
    for (const p of PROCEDIMENTOS) {
      await sql(`INSERT INTO public.tratamentos_base (clinica_id, especialidade_id, nome, valor_sugerido, custo_padrao, codigo_tuss_padrao, aceita_faces, ativo, avaliacao)
        VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8)
        ON CONFLICT (clinica_id, nome) DO UPDATE SET especialidade_id = EXCLUDED.especialidade_id, custo_padrao = EXCLUDED.custo_padrao, codigo_tuss_padrao = EXCLUDED.codigo_tuss_padrao, aceita_faces = EXCLUDED.aceita_faces, avaliacao = EXCLUDED.avaliacao`,
        [id, esp.get(p.especialidade), p.nome, p.valor, p.custo, p.tuss, p.faces, p.nome === 'Avaliação']);
    }
    tabela[nome] = new Map((await sql('SELECT id, nome, valor_sugerido, custo_padrao FROM public.tratamentos_base WHERE clinica_id = $1', [id])).rows.map((l) => [l.nome, { id: Number(l.id), valor: Number(l.valor_sugerido), custo: Number(l.custo_padrao) }]));
    for (const p of PROCEDIMENTOS) if (!tabela[nome].has(p.nome)) throw new Error(`faltou ${p.nome} na clínica ${nome}`);
    idsPlanos[nome] = [];
    for (const [plano, tipo, fracao] of PLANOS) {
      let linha = (await sql('SELECT id FROM public.planos WHERE clinica_id = $1 AND nome = $2', [id, plano])).rows[0];
      linha ??= (await sql('INSERT INTO public.planos (clinica_id, nome, tipo, ativo) VALUES ($1, $2, $3, true) RETURNING id', [id, plano, tipo])).rows[0];
      idsPlanos[nome].push({ id: linha.id, fracao });
      await grava.gravar('planos_tratamentos', PROCEDIMENTOS.filter((p) => p.valor > 0 && p.especialidade !== 'Harmonização orofacial').map((p) => ({ clinica_id: id, plano_id: linha.id, tratamento_id: tabela[nome].get(p.nome).id, valor: Math.round(p.valor * fracao), custo: p.custo, codigo_tuss: p.tuss, aceita_faces: p.faces, ativo: true })));
    }
  }
  return { tabela, idsPlanos };
}

/** O que cada especialidade atende nos horários que completam a agenda. */
const PARA_COMPLETAR = {
  Ortodontia: ['Manutenção de aparelho'], Odontopediatria: ['Aplicação de flúor', 'Selante'], 'Harmonização orofacial': ['Retorno'], Endodontia: ['Retorno', 'Radiografia periapical'],
  Implantodontia: ['Retorno', 'Avaliação'], Prótese: ['Retorno', 'Avaliação'], Cirurgia: ['Retorno', 'Extração simples'],
};

export async function encher(sql, { senhaHash }) {
  const inicio = Date.now();
  // Uma vez só por banco.
  if ((await sql(`SELECT 1 FROM public.profissionais WHERE email = 'bruna.falcao@maissorriso.test'`)).rows.length) return { segundos: 0, pacientes: 0, consultas: 0 };
  const s = criarSorteio(SEMENTE);
  const g = criarGente(s);
  const grava = criarGravador(sql);
  const linha = async (texto, ...p) => (await sql(texto, p)).rows[0];
  const clinicas = { matriz: Number((await linha(`SELECT id FROM public.clinicas WHERE nome = 'Mais Sorriso'`)).id), filial: Number((await linha(`SELECT id FROM public.clinicas WHERE nome = 'Mais Sorriso Centro'`)).id), bem: Number((await linha(`SELECT id FROM public.clinicas WHERE nome = 'Clínica Bem Estar'`)).id) };
  await sql(`UPDATE public.clinicas SET created_at = now() - interval '26 months', horario_abertura = '08:00', horario_fechamento = '20:00', horario_inicio = '08:00', horario_fim = '20:00', cnpj = '12.345.678/0001-95' WHERE id = ANY ($1)`, [Object.values(clinicas)]);

  const pessoas = await criarEquipe({ sql, grava, senhaHash, clinicas, s });
  const { tabela, idsPlanos } = await criarCatalogo({ sql, grava, clinicas });
  const agenda = criarAgenda(pessoas, s);
  // Os horários que o seed.mjs já ocupou.
  const nomes = new Map(Object.entries(pessoas).map(([, p]) => [p.id, p]));
  for (const a of (await sql(`SELECT profissional_id, to_char(data_hora AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS d, extract(hour FROM data_hora AT TIME ZONE 'America/Sao_Paulo') * 60 + extract(minute FROM data_hora AT TIME ZONE 'America/Sao_Paulo') AS ini, duracao_minutos FROM public.agendamentos WHERE profissional_id IS NOT NULL`)).rows) {
    if (nomes.has(Number(a.profissional_id))) agenda.ocupar(Number(a.profissional_id), a.d, Number(a.ini), Number(a.ini) + (a.duracao_minutos || 60));
  }

  const h = criarHistorias({ s, g, clinicas, pessoas, agenda, tabela, idsPlanos });
  const { tudo } = h;
  tudo.pagar = (valor, quando) => h.pagamentoDe(valor, quando);
  // O movimento cresce ao longo do ano: mais gente chega a cada mês.
  const chegadas = [];
  for (const [clinica, n] of Object.entries(QUANTOS)) {
    for (let i = 0; i < n; i += 1) {
      chegadas.push({ clinica, chegou: dia(-Math.round((1 - s.r() ** 0.6) * HISTORICO)) }); // cada vez mais gente por mês
    }
  }
  chegadas.sort((a, b) => (a.chegou < b.chegou ? -1 : 1));
  for (const { clinica, chegou } of chegadas) h.viver(h.novoPaciente(clinica, chegou));

  // Perto de hoje a agenda tem que estar cheia: retornos e gente nova completam os dias que ficaram ralos.
  const antigos = tudo.pacientes.filter((p) => p.chegou < dia(-90));
  for (let n = -1; n <= 25; n += 1) {
    const d = dia(n);
    if (!agenda.abre(d)) continue;
    for (const [chave, p] of Object.entries(pessoas)) {
      for (const [clinica, horario] of Object.entries(p.atende ?? {})) {
        if (!horario.dias.includes(new Date(`${d}T12:00:00Z`).getUTCDay())) continue;
        const alvo = (horario.fim - horario.ini) * (n <= 1 ? 0.55 : 0.46 - n * 0.014);
        for (let t = 0; t < 14 && agenda.minutos(p.id, d) < alvo; t += 1) {
          const especialidade = Object.entries(QUEM_FAZ[clinica]).find(([, quem]) => quem[0] === chave)?.[0] ?? 'Clínica geral';
          const nome = PARA_COMPLETAR[especialidade] ? s.um(PARA_COMPLETAR[especialidade]) : s.um(['Limpeza', 'Limpeza', 'Retorno', 'Avaliação', 'Restauração em resina', 'Restauração em resina 2 faces', 'Raspagem supragengival']);
          const deNovo = s.chance(0.05);
          const quem = deNovo ? h.novoPaciente(clinica, dia(-s.int(0, 6))) : s.um(antigos.filter((x) => x.clinica === clinica));
          const c = h.marcar(quem, deNovo ? 'Avaliação' : nome, d, { chaves: [chave], clinica, ate: d, dias: 1 });
          if (c) h.evoluir(c);
        }
      }
    }
  }

  // Foto de perfil em parte dos pacientes: as imagens são desenhadas depois, por imagens.mjs.
  for (const p of tudo.pacientes) if (s.chance(0.16)) { p.foto = `pacientes/${p.id}/avatar.jpg?v=${Date.parse(`${p.chegou}T12:00:00Z`)}`; tudo.arquivos.push({ caminho: `pacientes/${p.id}/avatar.jpg`, p, tipo: 'avatar' }); }

  // Pessoas novas, com o histórico de cada uma já resolvido.
  const gravou = await gravarHistorias({ grava, clinicas, pessoas, tabela, tudo, s });
  const outros = await encherClinica({ sql, grava, s, clinicas, pessoas, tudo });
  // As consultas do seed.mjs que já passaram hoje: sem isto, a tela inicial mostraria a primeira delas "em atendimento" o dia todo.
  await sql(`UPDATE public.agendamentos SET status = 'concluido', data_pagamento = data_hora + interval '45 minutes', valor_bruto = valor_final, valor_liquido = valor_final, taxa_id = 'pix', taxa_nome = 'PIX', taxa_percentual = 0,
      formas = jsonb_build_array(jsonb_build_object('tipo', 'pix', 'nome', 'PIX', 'bandeira', null, 'parcelas', 1, 'taxa_id', 'pix', 'taxa_percentual', 0, 'valor', valor_final, 'valor_liquido', valor_final))
    WHERE status = 'agendado' AND valor_final > 0 AND data_hora < now() - interval '70 minutes'`);
  // Retratos da equipe: endereço público, como o de quem troca a foto no perfil.
  for (const [, p] of Object.entries(pessoas)) {
    await sql(`UPDATE public.profissionais SET foto_url = $2 WHERE id = $1`, [p.id, `/api/public/midia/avatares/${p.user}/avatar.jpg?v=1`]);
    await sql(`INSERT INTO public.armazenamento_objetos (caminho, clinica_id, bytes, confirmado, usuario_id) VALUES ($1, NULL, 0, false, $2) ON CONFLICT (caminho) DO NOTHING`, [`avatares/${p.user}/avatar.jpg`, p.user]);
  }
  const painel = await encherPainel({ sql, grava, s, g, senhaHash, pessoas, clinicas });
  await sql('ANALYZE public.agendamentos, public.paciente_debitos, public.pacientes, public.paciente_evolucoes, public.orcamentos, public.despesas, public.comissoes_lancamentos').catch(() => {});

  const por = (lista, campo) => lista.reduce((t, x) => { t[x[campo]] = (t[x[campo]] ?? 0) + 1; return t; }, {});
  return {
    segundos: Math.round((Date.now() - inicio) / 100) / 10, hoje: HOJE, hora: HORA_AGORA.toFixed(1), agora: AGORA.toISOString(),
    pacientes: tudo.pacientes.length, consultas: tudo.consultas.length, consultasPorStatus: por(tudo.consultas, 'status'), hojeConsultas: tudo.consultas.filter((c) => c.dia === HOJE).length, futuras: tudo.consultas.filter((c) => c.dia > HOJE).length,
    orcamentos: por(tudo.orcamentos, 'status'), debitos: por(tudo.debitos, 'status'), tratamentos: por(tudo.tratamentos, 'status'), evolucoes: tudo.evolucoes.length, anamneses: tudo.anamneses.length, documentos: tudo.documentos.length, proteses: tudo.proteses.length, arquivos: tudo.arquivos.length, ...gravou, ...outros, ...painel,
  };
}
export { instante, somarDias };
