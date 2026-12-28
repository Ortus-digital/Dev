// Teste de fumaça: a API de pé, com as contas e os dados de exemplo, faz o básico, e cada pessoa vê só o que é dela.
import { api, entrar, fim, novoCliente, ok, sql } from './util.mjs';

const bia = await entrar('bia.recepcao@maissorriso.test');
const dani = await entrar('dani.dentista@bemestar.test');
const ana = await entrar('ana.admin@maissorriso.test');
const gabriel = await entrar('gabriel@ortus.test');

const pb = await bia.c.from('pacientes').select('id, nome, clinica_id, clinicas(nome), planos(nome, tipo)').order('nome');
ok('bia lista pacientes com junções', !pb.error && pb.data.length === 11 && pb.data[0].clinicas?.nome === 'Mais Sorriso', pb.error?.message || `${pb.data?.length} linhas`);
const pd = await dani.c.from('pacientes').select('id, clinica_id');
ok('dani só vê a própria clínica', !pd.error && pd.data.length === 5, `${pd.data?.length} linhas`);
const alvo = pb.data[0].id;
const cruz = await dani.c.from('pacientes').select('id').eq('id', alvo).maybeSingle();
ok('dani não lê paciente da outra clínica', !cruz.error && cruz.data === null, JSON.stringify(cruz.data));
const del = await bia.c.from('pacientes').delete().eq('id', alvo).select('id');
ok('bia (comum) não apaga paciente', !del.error && del.data.length === 0, del.error?.message || `${del.data?.length} apagados`);
const visitante = await novoCliente().from('pacientes').select('id');
ok('visitante sem login não lê pacientes', visitante.error?.status === 401 && !visitante.data, JSON.stringify(visitante));

const ag = await ana.c.from('agendamentos').select('id, data_hora, procedimento, pacientes(nome), profissionais(nome)').in('status', ['agendado']).order('data_hora').limit(3);
ok('ana lista agenda com paciente e profissional', !ag.error && ag.data.length === 3 && !!ag.data[0].pacientes?.nome, ag.error?.message || '');
const cont = await ana.c.from('pacientes').select('*', { count: 'exact', head: true });
ok('contagem exata', cont.count === 11, String(cont.count)); // 8 do começo + 3 das oportunidades (seed de orçamentos)
const ins = await ana.c.from('tarefas').insert({ clinica_id: pb.data[0].clinica_id, titulo: 'Teste de fumaça', status: 'a_fazer' }).select('id, titulo').single();
ok('ana insere tarefa e recebe a linha', !ins.error && ins.data.titulo === 'Teste de fumaça', ins.error?.message || '');
const upd = await ana.c.from('tarefas').update({ status: 'concluido' }).eq('id', ins.data?.id).select('status').single();
ok('ana atualiza tarefa', !upd.error && upd.data.status === 'concluido', upd.error?.message || '');
const rm = await ana.c.from('tarefas').delete().eq('id', ins.data?.id);
ok('ana apaga tarefa', !rm.error && (await sql('SELECT 1 FROM tarefas WHERE id = $1', [ins.data?.id])).length === 0, rm.error?.message || '');
const ups = await ana.c.from('configuracoes_clinica').upsert({ clinica_id: pb.data[0].clinica_id, chave: 'fumaca', valor: { a: 1 }, updated_at: new Date().toISOString() }, { onConflict: 'clinica_id,chave' });
ok('ana faz upsert de configuração', !ups.error, ups.error?.message || '');
await sql(`DELETE FROM configuracoes_clinica WHERE chave = 'fumaca'`);
const orq = await ana.c.from('agendamentos').select('id').or('tipo_registro.is.null,tipo_registro.eq.agenda').limit(2);
ok('filtro or()', !orq.error && orq.data.length === 2, orq.error?.message || '');

const negado = await api(ana, '/api/painel/resumo');
ok('painel SaaS negado para admin de clínica', negado.status === 403 && negado.dados?.code === '42501' && !negado.dados.redes, JSON.stringify(negado.dados));
const painel = await api(gabriel, '/api/painel/resumo');
ok('painel SaaS liberado para dono', painel.status === 200 && painel.dados?.redes?.length >= 3, JSON.stringify(painel.dados)?.slice(0, 200));

const eu = await api(bia, '/api/login/eu');
ok('o passe diz quem é a pessoa', eu.status === 200 && eu.dados?.user?.email === bia.email, JSON.stringify(eu.dados));
const [cabecalho, corpo] = bia.token.split('.');
const falso = await api({ token: `${cabecalho}.${corpo}.assinatura-inventada` }, '/api/login/eu');
ok('passe com a assinatura trocada não entra', falso.status === 401, String(falso.status));
const [pode] = await sql(`SELECT has_function_privilege('service_role', 'public.armazenamento_uso_projeto()', 'EXECUTE') AS servidor, has_function_privilege('anon', 'public.armazenamento_uso_projeto()', 'EXECUTE') AS visitante`);
ok('a conta do espaço usado é do servidor, e não do visitante', pode.servidor === true && pode.visitante === false, JSON.stringify(pode));
fim();
