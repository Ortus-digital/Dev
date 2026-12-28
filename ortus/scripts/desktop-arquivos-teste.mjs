#!/usr/bin/env node
/**
 * Teste da fila de arquivos do aplicativo (desktop/lib/arquivos.cjs): documentos,
 * fotos e logo entre dois computadores e um site de mentira, no mesmo processo.
 *
 * O que prova:
 *  - sem internet nada se perde nem gasta tentativa; com ela, sobe uma vez só,
 *    mesmo quando a confirmação se perde no caminho;
 *  - o que o site recusa para e diz por quê; o que é passageiro tenta de novo;
 *  - a foto de perfil trocada em outro computador chega, e a daqui nunca é
 *    trocada por uma mais velha;
 *  - duas pessoas no mesmo computador: o arquivo de uma sobe com o login da outra
 *    só se o site deixar, e nunca some;
 *  - acesso retirado: os arquivos da clínica saem do disco.
 *
 * Uso: node scripts/desktop-arquivos-teste.mjs   (roda junto do npm run desktop:teste)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const lib = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'desktop', 'lib');
const { criarBanco } = require(path.join(lib, 'sqlite.cjs'));
const { criarNuvem } = require(path.join(lib, 'nuvem.cjs'));
const { criarArquivos } = require(path.join(lib, 'arquivos.cjs'));

const resultados = [];
const check = (nome, ok, detalhe = '') => resultados.push({ nome, ok: Boolean(ok), detalhe: String(detalhe ?? '') });
const temporaria = fs.mkdtempSync(path.join(os.tmpdir(), 'ortus-arquivos-'));

// ------------------------------------------------------------ o site
/** As rotas de arquivo do site publicado. `modo`: com o R2 atrás, ou com os arquivos no disco do servidor. */
function criarSite() {
  const site = { modo: 'r2', guardados: new Map(), confirmados: new Set(), semInternet: false, travado: false, paginaDaRede: null, pedidos: [], perderConfirmacao: false, recusa: null, logins: [] };
  const json = (status, dados) => Response.json(dados, { status });
  const mandar = (caminho) => (site.guardados.has(caminho) ? new Response(site.guardados.get(caminho)) : json(404, { erro: 'Arquivo indisponível.' }));
  site.http = async (endereco, opcoes = {}) => {
    if (site.semInternet) throw new TypeError('fetch failed');
    // Conexão que aceita e não responde: só o prazo de quem pediu a termina.
    if (site.travado) {
      site.pedidos.push('travado');
      return new Promise((_, recusar) => { opcoes.signal.addEventListener('abort', () => recusar(opcoes.signal.reason)); });
    }
    if (site.paginaDaRede) return new Response('<html>Acesso bloqueado</html>', { status: site.paginaDaRede, headers: { 'content-type': 'text/html; charset=utf-8' } });
    const url = new URL(endereco);
    const cabecalhos = new Headers(opcoes.headers);
    site.pedidos.push(`${opcoes.method || 'GET'} ${url.pathname}`);
    if (opcoes.method === 'PUT') {
      // O endereço assinado basta: o login não vai junto.
      if (cabecalhos.has('authorization')) return json(403, { erro: 'Endereço de envio inválido.' });
      const caminho = url.host === 'r2.local' ? decodeURIComponent(url.pathname.slice(1)) : url.searchParams.get('caminho');
      site.guardados.set(caminho, Buffer.from(opcoes.body));
      return new Response(null, { status: 200 });
    }
    if (url.pathname.startsWith('/api/public/midia/')) return mandar(decodeURIComponent(url.pathname.slice(18)));
    const quem = cabecalhos.get('authorization')?.slice(7) || '';
    if (!quem) return json(401, { erro: 'Sua sessão expirou. Entre de novo.' });
    if (url.pathname === '/api/armazenamento/arquivo') return mandar(url.searchParams.get('caminho'));

    const corpo = JSON.parse(opcoes.body);
    if (corpo.acao === 'apagar') {
      for (const caminho of corpo.caminhos) {
        site.guardados.delete(caminho);
        site.confirmados.delete(caminho);
      }
      return json(200, { ok: true });
    }
    if (corpo.acao === 'confirmar') {
      site.confirmados.add(corpo.caminho);
      if (site.perderConfirmacao) {
        site.perderConfirmacao = false;
        throw new TypeError('fetch failed');
      }
      return json(200, {});
    }
    const recusa = typeof site.recusa === 'function' ? site.recusa(quem, corpo) : site.recusa;
    if (recusa) return json(...recusa);
    if (site.confirmados.has(corpo.caminho) && !corpo.upsert) return json(409, { erro: 'Já existe um arquivo com este nome. Envie de novo com outro nome.' });
    site.logins.push([corpo.caminho, quem]);
    const destino = site.modo === 'r2' ? 'https://r2.local/' : 'https://site.local/api/armazenamento/envio?assinatura=x&caminho=';
    return json(200, { modo: site.modo, url: `${destino}${encodeURIComponent(corpo.caminho)}`, caminho: corpo.caminho });
  };
  return site;
}

// ------------------------------------------------------- os computadores
function computador(site, { usuario = 'ana', clinicas = { 1: ['*'] } } = {}) {
  const pasta = fs.mkdtempSync(path.join(temporaria, 'pc-'));
  const pc = { pasta, usuario };
  pc.banco = criarBanco(':memory:', { usuarioAtual: () => pc.usuario, aoGravar: (tabela, mudancas) => pc.arquivos?.aoGravar(tabela, mudancas) });
  pc.entrar = (quem, acesso) => {
    pc.usuario = quem;
    pc.banco.definirMeta('acesso', JSON.stringify({ usuario: quem, clinicas: acesso }));
  };
  pc.entrar(usuario, clinicas);
  const comum = {
    banco: pc.banco,
    site: 'https://site.local',
    sessaoAtual: async () => (pc.usuario ? { situacao: 'valida', sessao: { access_token: pc.usuario, user: { id: pc.usuario } } } : { situacao: 'sem_sessao', sessao: null }),
  };
  pc.arquivos = criarArquivos({
    ...comum,
    pasta,
    nuvem: criarNuvem({ ...comum, buscar: site.http }),
    buscarHttp: site.http,
    tempoRespostaMs: 300,
  });
  pc.ler = (caminho) => {
    try {
      return fs.readFileSync(path.join(pasta, ...caminho.split('/')), 'utf8');
    } catch {
      return null;
    }
  };
  pc.anexar = async (caminho, conteudo, tipo = 'image/jpeg') => {
    await pc.arquivos.guardar(caminho, conteudo);
    pc.arquivos.enfileirar({ caminho, op: 'enviar', tipo });
  };
  pc.fila = () => pc.banco.bruto.prepare('SELECT * FROM arquivos_fila ORDER BY criado_em').all();
  return pc;
}

const PACIENTE = '11111111-1111-4111-8111-111111111111';
const FOTO = `pacientes/${PACIENTE}/avatar.jpg`;
const doc = (nome, paciente = PACIENTE) => `pacientes/${paciente}/documentos/${nome}`;
const ficha = (mais = {}) => ({ id: PACIENTE, nome: 'Ana', clinica_id: 1, updated_at: '2026-12-01T00:00:00Z', ...mais });

let falhaGeral = null;
try {
  const site = criarSite();
  const um = computador(site);
  const dois = computador(site);
  for (const pc of [um, dois]) pc.banco.aplicarRemoto('pacientes', ficha());

  // --- subir e descer -----------------------------------------------------
  const raioX = doc('1_raio-x.jpg');
  await um.anexar(raioX, 'raio-x');
  site.semInternet = true;
  await um.arquivos.rodar();
  check('sem internet: fica na fila sem gastar tentativa', um.fila()[0]?.tentativas === 0 && um.arquivos.contar().esperando === 1);
  site.semInternet = false;
  await um.arquivos.rodar();
  check('com internet sobe e sai da fila', site.guardados.get(raioX)?.toString() === 'raio-x' && um.fila().length === 0);
  check('o outro computador abre e guarda', await dois.arquivos.buscar(raioX) && dois.ler(raioX) === 'raio-x');
  const semR2 = doc('16_sem-r2.jpg');
  site.modo = 'disco';
  await um.anexar(semR2, 'no disco do servidor');
  await um.arquivos.rodar();
  site.modo = 'r2';
  check('site sem R2: o arquivo vai para o disco do servidor, do mesmo jeito', site.guardados.get(semR2)?.toString() === 'no disco do servidor' && site.confirmados.has(semR2) && um.fila().length === 0, JSON.stringify(um.fila()));
  site.semInternet = true;
  const pedidosAntes = site.pedidos.length;
  check('da segunda vez abre sem perguntar ao site', await dois.arquivos.buscar(raioX) && site.pedidos.length === pedidosAntes);
  check('sem internet, o que não está aqui não abre (e não trava)', await dois.arquivos.buscar(doc('nunca.jpg')) === false);
  site.semInternet = false;
  site.travado = true;
  const pedidosTravados = site.pedidos.length;
  await dois.arquivos.buscar(doc('nunca.jpg'));
  for (let i = 0; i < 5; i += 1) await dois.arquivos.buscar(doc(`nunca${i}.jpg`));
  check('internet travada: um pedido espera, e os seguintes nem saem', site.pedidos.length === pedidosTravados + 1, `${site.pedidos.length - pedidosTravados} pedidos`);
  site.travado = false;
  await dois.arquivos.rodar();
  check('…e com a nuvem respondendo de novo, volta a descer', await dois.arquivos.buscar(doc('nunca.jpg')) === false && site.pedidos.length === pedidosTravados + 2);
  check('caminho fora do padrão não é pedido nem gravado', await um.arquivos.buscar(`pacientes/${PACIENTE}/documentos/../../../fora.txt`) === false && await um.arquivos.buscar('C:/Windows/x') === false);
  let recusado = '';
  try {
    um.arquivos.enfileirar({ caminho: '../fora.txt', op: 'apagar' });
  } catch (err) {
    recusado = err.message;
  }
  check('…nem entra na fila', /inválido/.test(recusado), recusado);

  // --- o que dá errado no caminho -----------------------------------------
  const perdido = doc('2_a.pdf');
  await um.anexar(perdido, 'x', 'application/pdf');
  site.perderConfirmacao = true;
  await um.arquivos.rodar();
  check('confirmação perdida: continua na fila', um.fila().length === 1);
  await um.arquivos.rodar();
  check('…e a próxima vez entende que já está lá', um.fila().length === 0);

  const semCota = doc('3_a.pdf');
  await um.anexar(semCota, 'x', 'application/pdf');
  site.recusa = [413, { erro: 'O armazenamento da clínica está cheio.' }];
  await um.arquivos.rodar();
  check('cota cheia: para e diz por quê, com o nome do paciente', um.arquivos.listar()[0]?.parado && /cheio/.test(um.arquivos.listar()[0].frase) && um.arquivos.listar()[0].paciente === 'Ana');
  site.recusa = null;
  await um.arquivos.rodar();
  check('…parado não insiste sozinho', um.fila().length === 1);
  um.arquivos.tentarDeNovo(semCota);
  await um.arquivos.rodar();
  check('…"tentar de novo" envia', um.fila().length === 0 && site.guardados.has(semCota));

  const comDefeito = doc('4_a.pdf');
  const depois = doc('5_b.pdf');
  await um.anexar(comDefeito, 'x', 'application/pdf');
  await um.anexar(depois, 'y', 'application/pdf');
  site.recusa = (quem, corpo) => (corpo.caminho === comDefeito ? [500, { erro: 'Falha.' }] : null);
  await um.arquivos.rodar();
  check('defeito do site num arquivo não segura os outros', site.guardados.has(depois) && um.fila().length === 1 && !um.arquivos.listar()[0].parado && Date.parse(um.fila()[0].proxima_em) > Date.now());
  site.recusa = [429, { erro: 'Muitos envios. Aguarde alguns minutos.' }];
  um.banco.bruto.prepare('UPDATE arquivos_fila SET proxima_em = NULL').run();
  const ritmo = doc('6_c.pdf');
  await um.anexar(ritmo, 'z', 'application/pdf');
  const antesDoRitmo = site.pedidos.length;
  await um.arquivos.rodar();
  await um.arquivos.rodar();
  check('ritmo do site: a fila inteira espera, sem gastar tentativa', site.pedidos.length === antesDoRitmo + 1 && um.fila().every((i) => i.tentativas <= 1 && !i.parado), JSON.stringify(um.fila().map((i) => i.tentativas)));
  site.recusa = null;
  um.arquivos.tentarDeNovo();
  await um.arquivos.rodar();
  check('…e segue quando a pessoa manda', um.fila().length === 0 && site.guardados.has(ritmo) && site.guardados.has(comDefeito));

  // Rede de empresa ou antivírus que responde no lugar do site.
  const barrado = doc('14_barrado.pdf');
  await um.anexar(barrado, 'x', 'application/pdf');
  for (const status of [200, 403]) {
    site.paginaDaRede = status;
    um.banco.bruto.prepare('UPDATE arquivos_fila SET proxima_em = NULL').run();
    await um.arquivos.rodar();
    check(`página de bloqueio com ${status}: o arquivo espera, sem virar "com problema"`, um.fila().length === 1 && !um.arquivos.listar()[0].parado, JSON.stringify(um.fila()));
    check('…e não é guardada no lugar de um documento', await dois.arquivos.buscar(ritmo) === false && dois.ler(ritmo) === null);
  }
  site.paginaDaRede = null;
  um.arquivos.tentarDeNovo();
  await um.arquivos.rodar();
  check('…e a rede liberada, sobe', site.guardados.has(barrado) && um.fila().length === 0);

  const sumido = doc('7_sumido.pdf');
  await um.anexar(sumido, 'x', 'application/pdf');
  fs.rmSync(path.join(um.pasta, ...sumido.split('/')));
  await um.arquivos.rodar();
  check('arquivo apagado do disco à mão: para e diz', um.arquivos.listar()[0]?.parado && /não está mais neste computador/.test(um.arquivos.listar()[0].frase));
  um.arquivos.enfileirar({ caminho: sumido, op: 'apagar' });
  await um.arquivos.rodar();

  // --- paciente e documento que ainda não subiram -------------------------
  const novo = um.banco.gravar('pacientes', 'insert', { nome: 'Novo', clinica_id: 1 });
  const doNovo = doc('1_a.pdf', novo.id);
  await um.anexar(doNovo, 'x', 'application/pdf');
  await um.arquivos.rodar();
  check('paciente que ainda não subiu: o arquivo espera', um.fila().length === 1 && !site.guardados.has(doNovo));
  check('a linha do documento espera o arquivo', um.arquivos.esperandoEnvio(doNovo));
  um.banco.descartarPendencias('pacientes', novo.id);
  await um.arquivos.rodar();
  check('…subiu o paciente, sobe o arquivo, e a linha segue', site.guardados.has(doNovo) && !um.arquivos.esperandoEnvio(doNovo));

  // --- foto de perfil (o único arquivo que troca no mesmo caminho) --------
  const trocarFoto = async (pc, conteudo, versao) => {
    await pc.anexar(FOTO, conteudo);
    pc.banco.gravar('pacientes', 'update', { foto_url: `${FOTO}?v=${versao}` }, PACIENTE);
  };
  await trocarFoto(um, 'foto1', 100);
  await um.arquivos.rodar();
  check('foto de perfil chega ao outro computador', await dois.arquivos.buscar(FOTO, '100') && dois.ler(FOTO) === 'foto1');
  await trocarFoto(dois, 'foto2', 200);
  await dois.arquivos.rodar();
  check('foto trocada no outro computador aparece neste', await um.arquivos.buscar(FOTO, '200') && um.ler(FOTO) === 'foto2');
  site.semInternet = true;
  check('sem internet mostra a que tem', await um.arquivos.buscar(FOTO, '300') === true && um.ler(FOTO) === 'foto2');
  await trocarFoto(um, 'foto3', 300);
  site.semInternet = false;
  check('a daqui, ainda na fila, não é trocada pela velha do site', await um.arquivos.buscar(FOTO, '999') && um.ler(FOTO) === 'foto3');
  await um.arquivos.rodar();
  check('…e sobe por cima da de lá', site.guardados.get(FOTO).toString() === 'foto3');

  // --- apagar --------------------------------------------------------------
  um.arquivos.enfileirar({ caminho: raioX, op: 'apagar' });
  await um.arquivos.rodar();
  check('apagado aqui sai do site', !site.guardados.has(raioX) && um.fila().length === 0);
  const arrependido = doc('8_a.pdf');
  await um.anexar(arrependido, 'x', 'application/pdf');
  um.arquivos.enfileirar({ caminho: arrependido, op: 'apagar' });
  check('apagado antes de subir: nem vai ao site', um.fila().length === 0);
  const linha = um.banco.aplicarRemoto('paciente_documentos', { id: '22222222-2222-4222-8222-222222222222', paciente_id: PACIENTE, nome: 'b', storage_path: depois, updated_at: '2026-12-01T00:00:00Z' });
  um.banco.gravar('paciente_documentos', 'delete', null, linha.id);
  um.arquivos.enfileirar({ caminho: depois, op: 'apagar' });
  await um.arquivos.rodar();
  check('documento cuja exclusão a nuvem ainda não aceitou: o arquivo continua no site', site.guardados.has(depois) && um.fila().length === 0);

  // --- duas pessoas no mesmo computador -----------------------------------
  const daAna = doc('9_ana.pdf');
  await um.anexar(daAna, 'da Ana', 'application/pdf');
  um.entrar('bia', { 2: ['*'] });
  await um.arquivos.rodar();
  check('quem não entra na clínica não envia nem vê o arquivo da outra', !site.guardados.has(daAna) && um.arquivos.listar().length === 0 && um.fila().length === 1);
  um.entrar('caio', { 1: ['agenda'] });
  site.recusa = (quem) => (quem === 'caio' ? [403, { erro: 'Você não tem acesso à ficha dos pacientes nesta clínica.' }] : null);
  await um.arquivos.rodar();
  check('o site não deixou esta pessoa: espera quem anexou, sem virar "parado"', um.fila()[0].espera_autor === 1 && um.fila()[0].parado === 0 && um.arquivos.listar().length === 0);
  um.entrar('ana', { 1: ['*'] });
  await um.arquivos.rodar();
  check('…ela volta e o arquivo sobe com o login dela', site.guardados.get(daAna)?.toString() === 'da Ana' && site.logins.at(-1)[1] === 'ana' && um.fila().length === 0);
  site.recusa = null;
  const daAna2 = doc('10_ana.pdf');
  await um.anexar(daAna2, 'x', 'application/pdf');
  um.entrar('dora', { 1: ['*'] });
  await um.arquivos.rodar();
  check('colega da mesma clínica envia o que ficou, sem esperar', site.guardados.has(daAna2) && site.logins.at(-1)[1] === 'dora');

  // --- acesso retirado e paciente que saiu --------------------------------
  um.entrar('ana', { 1: ['*'] });
  const pendente = doc('11_pendente.pdf');
  await um.anexar(pendente, 'só aqui', 'application/pdf');
  um.entrar('bia', { 2: ['*'] });
  await um.arquivos.esquecer({ clinicaId: 1, pacientes: [PACIENTE], manterFila: true });
  check('trocou a pessoa: sai do disco o que já está no site, fica o que ainda não subiu', um.ler(FOTO) === null && um.ler(pendente) === 'só aqui' && um.fila().length === 1);
  um.entrar('ana', {});
  await um.arquivos.esquecer({ clinicaId: 1, pacientes: [PACIENTE] });
  check('acesso retirado: nada da clínica fica no disco', um.ler(pendente) === null && um.fila().length === 0 && !fs.existsSync(path.join(um.pasta, 'pacientes', PACIENTE)));

  // --- paciente excluído em outro computador, com arquivo que não subiu ---
  um.entrar('ana', { 1: ['*'] });
  um.banco.aplicarRemoto('pacientes', ficha({ id: '44444444-4444-4444-8444-444444444444' }));
  const orfao = doc('13_orfao.pdf', '44444444-4444-4444-8444-444444444444');
  await um.anexar(orfao, 'só aqui', 'application/pdf');
  um.banco.removerRemoto('pacientes', '44444444-4444-4444-8444-444444444444');
  await um.arquivos.esquecer({ pacientes: ['44444444-4444-4444-8444-444444444444'], manterFila: true });
  site.recusa = [400, { erro: 'Caminho inválido.' }];
  await um.arquivos.rodar();
  site.recusa = null;
  const [semMae] = um.arquivos.listar();
  check('paciente excluído lá: o arquivo que só existe aqui fica, com a explicação', um.ler(orfao) === 'só aqui' && semMae?.parado && semMae.sem_paciente && /excluído/.test(semMae.frase), JSON.stringify(semMae));
  await um.arquivos.desistir(orfao);
  check('…até a pessoa mandar apagar', um.ler(orfao) === null && um.fila().length === 0);

  // --- saiu do computador com o arquivo descendo --------------------------
  site.guardados.set(doc('15_descendo.pdf'), Buffer.from('x'));
  um.banco.removerRemoto('pacientes', PACIENTE);
  check('o que chega depois de o paciente sair daqui não fica no disco', await um.arquivos.buscar(doc('15_descendo.pdf')) === false && um.ler(doc('15_descendo.pdf')) === null);

  // --- limpeza interrompida -----------------------------------------------
  um.banco.definirMeta('arquivos_de_antes', '1');
  um.banco.aplicarRemoto('pacientes', ficha());
  await um.arquivos.guardar(doc('fica.pdf'), 'x');
  await um.arquivos.guardar(doc('sai.pdf', '55555555-5555-4555-8555-555555555555'), 'x');
  await um.arquivos.guardar('clinicas/9/logo-1.png', 'x');
  await um.arquivos.varrer();
  check('na abertura saem as pastas de quem não está mais no banco, e só elas', um.ler(doc('fica.pdf')) === 'x' && !fs.existsSync(path.join(um.pasta, 'pacientes', '55555555-5555-4555-8555-555555555555')) && !fs.existsSync(path.join(um.pasta, 'clinicas', '9')));

  // --- o que as versões anteriores deixaram só no disco -------------------
  const antigo = computador(site);
  const soNoDisco = doc('12_antigo.pdf');
  await antigo.arquivos.guardar(soNoDisco, 'só no disco');
  await antigo.arquivos.guardar(FOTO, 'foto velha');
  await antigo.arquivos.guardar(doc('lixo.exe'), 'x');
  await antigo.arquivos.guardar(`pacientes/33333333-3333-4333-8333-333333333333/documentos/1_x.pdf`, 'de paciente que não está aqui');
  await antigo.arquivos.guardar('avatares/22222222-2222-4222-8222-222222222222/avatar.jpg', 'foto de outra pessoa');
  antigo.banco.aplicarRemoto('pacientes', ficha({ foto_url: `${FOTO}?v=${Date.now() - 5 * 86_400_000}` }));
  check('arquivos de antes entram na fila uma vez; foto mais velha que a do site, não', await antigo.arquivos.enfileirarOsDeAntes() === 1 && antigo.fila()[0].caminho === soNoDisco && await antigo.arquivos.enfileirarOsDeAntes({ copiaCompleta: true }) === 0, JSON.stringify(antigo.fila().map((i) => i.caminho)));
  // O programa fechou no meio de uma limpeza: sai a sobra, e não o que só existe aqui.
  const soAqui = 'pacientes/33333333-3333-4333-8333-333333333333/documentos/1_x.pdf';
  await antigo.arquivos.guardar(doc('sobra.pdf', '55555555-5555-4555-8555-555555555555'), 'x');
  await antigo.arquivos.varrer();
  check('…o de paciente que não existe mais nunca é apagado sozinho', antigo.ler(soAqui) === 'de paciente que não está aqui' && antigo.ler(doc('sobra.pdf', '55555555-5555-4555-8555-555555555555')) === null);
  // Outra pessoa abre primeiro, na versão nova: os pacientes da anterior saem do banco, mas o que só existe no disco não.
  antigo.entrar('bia', { 2: ['*'] });
  antigo.banco.removerRemoto('pacientes', PACIENTE);
  await antigo.arquivos.esquecer({ clinicaId: 1, pacientes: [PACIENTE], manterFila: true });
  await antigo.arquivos.varrer();
  await antigo.arquivos.rodar();
  check('…outra pessoa abre primeiro: o que só existe no disco espera alguém daquela clínica', antigo.ler(soNoDisco) === 'só no disco' && antigo.ler(FOTO) === null && !site.guardados.has(soNoDisco) && antigo.fila().length === 1);
  antigo.entrar('ana', { 1: ['*'] });
  antigo.banco.aplicarRemoto('pacientes', ficha());
  await antigo.arquivos.rodar();
  check('…e chegam ao site', site.guardados.get(soNoDisco)?.toString() === 'só no disco');
  const daFoto = computador(site);
  await daFoto.arquivos.guardar(FOTO, 'foto deste computador');
  daFoto.banco.aplicarRemoto('pacientes', ficha({ foto_url: `${FOTO}?v=${Date.now() + 1_000}` }));
  await daFoto.arquivos.enfileirarOsDeAntes();
  check('…a foto que este computador pôs na ficha também', daFoto.fila().map((i) => i.caminho).join() === FOTO);
} catch (err) {
  falhaGeral = err;
} finally {
  fs.rmSync(temporaria, { recursive: true, force: true });
}

console.log('\n=== ARQUIVOS (site de mentira) ===');
let falhas = 0;
for (const r of resultados) {
  if (!r.ok) falhas += 1;
  console.log(`${r.ok ? 'OK  ' : 'FALHA'} ${r.nome}${r.detalhe && !r.ok ? `  → ${r.detalhe}` : ''}`);
}
if (falhaGeral) console.log(`FALHA o teste parou no meio: ${falhaGeral instanceof Error ? falhaGeral.stack : falhaGeral}`);
console.log(`\n${resultados.length - falhas}/${resultados.length} verificações OK`);
process.exit(falhas || falhaGeral ? 1 : 0);
