// Quem trabalha em cada clínica de exemplo, com que horário, e quem faz o quê. As pessoas do seed.mjs continuam; estas somam.
import { somarDias } from './base.mjs';

const TODOS_MODULOS = ['agenda', 'ficha_paciente', 'configuracoes', 'controle_protese', 'financeiro', 'inteligencia', 'marketing', 'estoque', 'loja', 'orcamentos', 'conversas'];
// Os conjuntos são os de ortus/lib/permissionPresets.ts.
const MODULOS = {
  dentista: ['agenda', 'ficha_paciente', 'controle_protese', 'orcamentos', 'conversas'],
  recepcionista: ['agenda', 'ficha_paciente', 'orcamentos', 'conversas'],
  comercial: ['agenda', 'ficha_paciente', 'orcamentos', 'conversas'],
  gestor: ['agenda', 'ficha_paciente', 'controle_protese', 'financeiro', 'inteligencia', 'orcamentos', 'conversas'],
};

const SEG_A_SEX = [1, 2, 3, 4, 5];
/** Horários por clínica: dias da semana (0 = domingo), começo e fim em horas. */
const HORARIOS = {
  ana: { matriz: [[1, 2, 3, 4], 8, 15], filial: [[5], 8, 14] },
  bruna: { matriz: [SEG_A_SEX, 13, 19] },
  henrique: { matriz: [[1, 3, 5], 8, 18] },
  paula: { matriz: [[2, 4], 9, 18], filial: [[1, 3], 9, 17] },
  livia: { matriz: [[3, 5, 6], 9, 18] },
  renato: { matriz: [[1, 4], 8, 17], filial: [[2], 8, 17] },
  tatiana: { matriz: [[2, 4, 6], 8, 16] },
  marta: { matriz: [[1, 2, 5], 9, 18] },
  igor: { filial: [SEG_A_SEX, 8, 18] },
  caio: { bem: [SEG_A_SEX, 8, 17] },
  dani: { bem: [[1, 3, 5], 13, 19] },
  elaine: { bem: [[2, 4], 8, 17] },
};

const NOVOS = [
  ['bruna', 'Bruna Falcão', 'Dentista', 'Clínica geral', 'feminino', 'dentista', ['matriz']],
  ['henrique', 'Henrique Lacerda', 'Implantodontista', 'Implantodontia', 'masculino', 'dentista', ['matriz']],
  ['paula', 'Paula Serrano', 'Ortodontista', 'Ortodontia', 'feminino', 'dentista', ['matriz', 'filial']],
  ['livia', 'Lívia Amaral', 'Dentista', 'Harmonização orofacial', 'feminino', 'dentista', ['matriz']],
  ['renato', 'Renato Vilela', 'Endodontista', 'Endodontia', 'masculino', 'dentista', ['matriz', 'filial']],
  ['tatiana', 'Tatiana Brandão', 'Odontopediatra', 'Odontopediatria', 'feminino', 'dentista', ['matriz']],
  ['marta', 'Marta Sampaio', 'Protesista', 'Prótese', 'feminino', 'dentista', ['matriz']],
  ['igor', 'Igor Pessoa', 'Dentista', 'Clínica geral', 'masculino', 'dentista', ['filial']],
  ['joyce', 'Joyce Alves', 'Auxiliar de saúde bucal', null, 'feminino', 'dentista', ['matriz']],
  ['kelly', 'Kelly Ramos', 'Recepcionista', null, 'feminino', 'recepcionista', ['filial']],
  ['tiago', 'Tiago Freire', 'Consultor comercial', null, 'masculino', 'comercial', ['matriz', 'filial']],
  ['vanda', 'Vanda Pires', 'Gestora', null, 'feminino', 'gestor', ['matriz', 'filial']],
  ['elaine', 'Elaine Couto', 'Ortodontista', 'Ortodontia', 'feminino', 'dentista', ['bem']],
  ['vitor', 'Vitor Paes', 'Recepcionista', null, 'masculino', 'recepcionista', ['bem']],
];

/** Quem atende cada especialidade em cada clínica; o primeiro que couber na agenda fica com a consulta. */
export const QUEM_FAZ = {
  matriz: {
    'Clínica geral': ['ana', 'bruna'], Prevenção: ['bruna', 'ana'], Dentística: ['bruna', 'ana'], Periodontia: ['ana', 'bruna'], Radiologia: ['bruna', 'ana'], Cirurgia: ['henrique', 'ana'],
    Implantodontia: ['henrique'], Endodontia: ['renato'], Prótese: ['marta'], Ortodontia: ['paula'], Odontopediatria: ['tatiana'], 'Harmonização orofacial': ['livia'],
  },
  filial: {
    'Clínica geral': ['igor', 'ana'], Prevenção: ['igor', 'ana'], Dentística: ['igor', 'ana'], Periodontia: ['igor'], Radiologia: ['igor'], Cirurgia: ['igor'], Implantodontia: ['igor'],
    Endodontia: ['renato', 'igor'], Prótese: ['igor'], Ortodontia: ['paula'], Odontopediatria: ['igor'], 'Harmonização orofacial': ['ana'],
  },
  bem: {
    'Clínica geral': ['caio', 'dani'], Prevenção: ['dani', 'caio'], Dentística: ['caio', 'dani'], Periodontia: ['caio'], Radiologia: ['caio'], Cirurgia: ['caio'], Implantodontia: ['caio'],
    Endodontia: ['caio'], Prótese: ['caio'], Ortodontia: ['elaine'], Odontopediatria: ['dani'], 'Harmonização orofacial': ['caio'],
  },
};

const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
const LANCAMENTO_COMISSAO = { ana: ['debito_recebido', 30], bruna: ['debito_recebido', 35], henrique: ['tratamento_finalizado', 40], paula: ['debito_recebido', 45], livia: ['debito_recebido', 40], renato: ['debito_recebido', 45], tatiana: ['debito_recebido', 35], marta: ['orcamento_aprovado', 8], igor: ['debito_recebido', 35], caio: null, dani: ['debito_recebido', 40], elaine: ['debito_recebido', 45] };

/**
 * Cria a equipe nova (com login e a senha de exemplo), os horários, as permissões e as regras de comissão. Devolve cada
 * pessoa pela chave: id, nome, user, e em que clínicas atende.
 */
export async function criarEquipe({ sql, grava, senhaHash, clinicas, s }) {
  const pessoas = {};
  const { rows } = await sql(`SELECT id, nome, email, user_id FROM public.profissionais`);
  const porEmail = new Map(rows.map((p) => [p.email, p]));
  const antigos = { ana: 'ana.admin@maissorriso.test', bia: 'bia.recepcao@maissorriso.test', fabi: 'fabi.financeiro@maissorriso.test', rui: 'rui.restrito@maissorriso.test', caio: 'caio.admin@bemestar.test', dani: 'dani.dentista@bemestar.test' };
  for (const [chave, email] of Object.entries(antigos)) {
    const p = porEmail.get(email);
    pessoas[chave] = { id: Number(p.id), nome: p.nome, user: p.user_id };
  }
  await sql(`UPDATE public.profissionais SET conselho = 'CRO-SP', cro = '48213', especialidade = 'Clínica geral', sexo = 'feminino' WHERE id = $1`, [pessoas.ana.id]);
  await sql(`UPDATE public.profissionais SET conselho = 'CRO-SP', cro = '51877', especialidade = 'Clínica geral', sexo = 'masculino' WHERE id = $1`, [pessoas.caio.id]);
  await sql(`UPDATE public.profissionais SET conselho = 'CRO-SP', cro = '60391', especialidade = 'Clínica geral', sexo = 'feminino' WHERE id = $1`, [pessoas.dani.id]);

  for (const [chave, sexo] of [['bia', 'feminino'], ['fabi', 'feminino'], ['rui', 'masculino']]) await sql('UPDATE public.profissionais SET sexo = $2 WHERE id = $1', [pessoas[chave].id, sexo]);

  for (const [chave, nome, cargo, especialidade, sexo, preset, onde] of NOVOS) {
    const [primeiro, ultimo] = nome.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(' ');
    const email = `${primeiro}.${ultimo}@${onde[0] === 'bem' ? 'bemestar' : 'maissorriso'}.test`;
    const user = (await sql(`INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data)
      VALUES (md5($1)::uuid, $1, $2, now(), $3::jsonb) RETURNING id`, [email, senhaHash, JSON.stringify({ nome })])).rows[0].id;
    const dentista = !!especialidade;
    const id = Number((await sql(`INSERT INTO public.profissionais (user_id, nome, cargo, nivel_acesso, email, telefone, precisa_trocar_senha, especialidade, sexo, conselho, cro, bio, created_at)
      VALUES ($1, $2, $3, 'comum', $4, $5, false, $6, $7, $8, $9, $10, now() - interval '26 months') RETURNING id`,
      [user, nome, cargo, email, `(11) 90${s.int(100, 999)}-${s.int(1000, 9999)}`, especialidade, sexo, dentista ? 'CRO-SP' : null, dentista ? String(s.int(40000, 99999)) : null,
        dentista ? `Atende ${especialidade.toLowerCase()} na clínica desde ${2014 + s.int(0, 9)}.` : null])).rows[0].id);
    pessoas[chave] = { id, nome, user };
    for (const c of onde) {
      await sql(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id, created_at) VALUES ($1, $2, now() - interval '26 months')`, [id, clinicas[c]]);
      await sql(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar)
        SELECT $1, $2, m, m = ANY ($3::text[]) FROM unnest($4::text[]) AS m ON CONFLICT DO NOTHING`, [id, clinicas[c], MODULOS[preset], TODOS_MODULOS]);
    }
  }

  const horarios = [];
  const regras = [];
  for (const [chave, onde] of Object.entries(HORARIOS)) {
    const p = pessoas[chave];
    p.atende = {};
    for (const [c, [dias, ini, fim]] of Object.entries(onde)) {
      p.atende[c] = { dias, ini: ini * 60, fim: fim * 60 };
      horarios.push({ profissional_id: p.id, clinica_id: clinicas[c], inicio: `${String(ini).padStart(2, '0')}:00`, fim: `${String(fim).padStart(2, '0')}:00`, intervalo_minutos: 30, limite_simultaneo: 1, dias_semana: Object.fromEntries(DIAS.map((d, i) => [d, dias.includes(i)])), observacoes: null });
      const regra = LANCAMENTO_COMISSAO[chave];
      if (regra) regras.push({ profissional_id: p.id, clinica_id: clinicas[c], gatilho: regra[0], tipo: 'percentual', valor: regra[1], ativo: true, created_at: `${somarDias(new Date().toISOString().slice(0, 10), -800)}T12:00:00Z` });
    }
  }
  await sql(`DELETE FROM public.profissionais_horarios WHERE clinica_id = ANY ($1)`, [Object.values(clinicas)]);
  await grava.gravar('profissionais_horarios', horarios);
  await grava.gravar('comissoes_regras', regras);
  return pessoas;
}
