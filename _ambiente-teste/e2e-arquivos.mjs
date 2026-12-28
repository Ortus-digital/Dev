// Fotos, documentos e logotipos: quem pode, o que entra, o que é recusado e o que volta. O mesmo roteiro roda duas vezes:
// contra a API, que aqui guarda no R2 de mentira, e contra o serviço compilado guardando numa pasta, como num servidor
// sem R2, com o mesmo banco de verdade.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TESTE, api, entrar, env, fim, ok, secao, sql } from './util.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const ORTUS = path.join(AQUI, '..', 'ortus');

const [ana, bia, caio, fabi, rui, gabriel] = await Promise.all([
  'ana.admin@maissorriso.test', 'bia.recepcao@maissorriso.test', 'caio.admin@bemestar.test', 'fabi.financeiro@maissorriso.test', 'rui.restrito@maissorriso.test', 'gabriel@ortus.test',
].map((email) => entrar(email)));
const um = async (texto, params) => (await sql(texto, params))[0];
const clinA = (await um(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso'`)).id;
const clinA2 = (await um(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso Centro'`)).id;
const novoPaciente = async (nome, clinica) => (await um('INSERT INTO pacientes (nome, clinica_id) VALUES ($1, $2) RETURNING id', [nome, clinica])).id;
const paciente = await novoPaciente('Arquivos Paciente', clinA);
const doCentro = await novoPaciente('Arquivos Centro', clinA2);
const semClinica = await novoPaciente('Arquivos Antigo', null);

const jpg = (resto) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(resto)]);
const pdf = (resto) => Buffer.from(`%PDF-1.7\n${resto}`);
const sorte = () => crypto.randomBytes(4).toString('hex');

// ---------------------------------------------------------------------------
// Os dois jeitos de falar com o armazenamento, com a mesma cara: { status, dados } e { status, bytes, cabecalhos }
// ---------------------------------------------------------------------------
const peloR2 = {
  nome: 'R2, pela API',
  modo: 'r2',
  pedir: (quem, corpo) => api(quem, '/api/armazenamento', { metodo: 'POST', corpo }),
  uso: (quem, clinica) => api(quem, `/api/armazenamento${clinica ? `?clinicaId=${clinica}` : ''}`),
  entregar: async (url, bytes, tipo) => (await fetch(url, { method: 'PUT', body: bytes, headers: { 'content-type': tipo } })).status,
  abrir: async (quem, caminho) => {
    const r = await api(quem, `/api/armazenamento/arquivo?caminho=${encodeURIComponent(caminho)}`);
    return { status: r.status, bytes: Buffer.from(r.dados instanceof Uint8Array ? r.dados : []), cabecalhos: r.cabecalhos };
  },
  publico: async (caminho) => {
    const r = await api(null, `/api/public/midia/${caminho}`);
    return { status: r.status, bytes: Buffer.from(r.dados instanceof Uint8Array ? r.dados : []), cabecalhos: r.cabecalhos };
  },
  guardados: async () => (await (await fetch(`${TESTE}/objetos`)).json()).map((o) => o.chave.replace(/^ortus-(publico|privado)\//, '')),
};

/** O serviço como a API o monta, com as variáveis de um servidor sem R2. */
async function peloDisco(pasta) {
  Object.assign(process.env, { DATABASE_URL: env.DATABASE_URL, ORTUS_JWT_SEGREDO: env.ORTUS_JWT_SEGREDO, ORTUS_ARQUIVOS_PASTA: pasta, DATABASE_CONEXOES: '4' });
  const daApi = createRequire(path.join(ORTUS, 'api', 'dist', 'api', 'src', 'main.js'));
  const { BancoService } = daApi('./banco/banco.service.js');
  const { RegistroService } = daApi('./comum/registro.service.js');
  const { EscritaService } = daApi('./comum/escrita.service.js');
  const { ChamadorService } = daApi('./chamador/chamador.service.js');
  const { ArquivosService } = daApi('./arquivos/arquivos.service.js');
  const { ArquivosController } = daApi('./arquivos/arquivos.controller.js');
  const banco = new BancoService();
  const registro = new RegistroService(banco);
  const chamadores = new ChamadorService(banco);
  const arquivos = new ArquivosService(banco, chamadores, new EscritaService(banco, registro), registro);
  const controlador = new ArquivosController(arquivos);

  // O arquivo chega por HTTP de verdade, em pedaços: um servidor mínimo só para o endereço de envio.
  const porta = http.createServer((req, res) => {
    req.query = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
    controlador.receber(req, res).then(() => { res.statusCode = 204; res.end(); }, (erro) => {
      res.statusCode = erro.getStatus?.() ?? 500;
      res.end(JSON.stringify(erro.getResponse?.() ?? { erro: erro.message }));
    });
  });
  await new Promise((pronto) => { porta.listen(0, '127.0.0.1', pronto); });
  const origem = `http://127.0.0.1:${porta.address().port}`;

  const quemE = (quem) => chamadores.identificar({ id: quem.user.id, email: quem.email, sessao: 'teste' });
  const responder = async (fazer) => {
    try {
      return { status: 200, dados: await fazer() };
    } catch (erro) {
      if (!erro.getStatus) throw erro;
      return { status: erro.getStatus(), dados: erro.getResponse() };
    }
  };
  const ler = async (abrir) => {
    const { status, dados } = await responder(abrir);
    if (status !== 200 || !dados) return { status: status === 200 ? 404 : status, bytes: Buffer.alloc(0) };
    const partes = [];
    for await (const parte of dados.fluxo) partes.push(parte);
    return { status, bytes: Buffer.concat(partes), tipo: dados.tipo };
  };
  return {
    nome: 'disco, pelo serviço compilado',
    modo: 'disco',
    origem,
    pedir: async (quem, corpo) => {
      const chamador = await quemE(quem);
      return responder(() => controlador.executar({ headers: { host: origem.slice(7) }, protocol: 'http' }, chamador, corpo));
    },
    uso: async (quem, clinica) => { const chamador = await quemE(quem); return responder(() => arquivos.uso(chamador, clinica)); },
    entregar: async (url, bytes, tipo) => (await fetch(url, { method: 'PUT', body: bytes, headers: { 'content-type': tipo } })).status,
    abrir: async (quem, caminho) => { const chamador = await quemE(quem); return ler(() => arquivos.abrirPrivado(chamador, caminho)); },
    publico: (caminho) => ler(() => arquivos.abrirPublico(caminho)),
    guardados: async () => (await fs.readdir(pasta, { recursive: true, withFileTypes: true })).filter((i) => !i.isDirectory())
      .map((i) => path.relative(pasta, path.join(i.parentPath, i.name)).split(path.sep).join('/')),
    fechar: async () => { porta.closeAllConnections(); porta.close(); await banco.onApplicationShutdown(); },
  };
}

// ---------------------------------------------------------------------------
// O roteiro
// ---------------------------------------------------------------------------
/** Os três passos do navegador. `mandar`: o que ele entrega de verdade, se for outra coisa. */
async function enviar(a, quem, caminho, bytes, tipo, mandar = bytes) {
  const licenca = await a.pedir(quem, { acao: 'preparar', caminho, tamanho: bytes.length, contentType: tipo });
  if (licenca.status !== 200) return { ...licenca, passo: 'preparar' };
  const entrega = await a.entregar(licenca.dados.url, mandar, tipo);
  if (entrega >= 300) return { status: entrega, passo: 'entregar', licenca: licenca.dados };
  return { ...(await a.pedir(quem, { acao: 'confirmar', caminho })), passo: 'confirmar', licenca: licenca.dados };
}

/** O que os testes deixaram anotado. Os dois armazenamentos usam o mesmo banco, e o que sobra de um atrapalharia o outro. */
async function limparRegistros() {
  await sql('DELETE FROM armazenamento_objetos WHERE caminho LIKE ANY ($1)', [[...[paciente, doCentro, semClinica].map((id) => `%${id}%`), 'envios/%', `clinicas/${clinA}/%`, `avatares/%`]]);
  await sql('DELETE FROM armazenamento_envios');
}

async function roteiro(a) {
  await limparRegistros();
  const doc = (nome = sorte()) => `pacientes/${paciente}/documentos/${a.modo}-${nome}.pdf`;
  const foto = `pacientes/${paciente}/avatar.jpg`;
  const logo = `clinicas/${clinA}/logo-${Date.now()}.png`;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('logo')]);

  secao(`${a.nome}: documento, do envio à exclusão`);
  const exame = doc();
  const usadoAntes = (await a.uso(ana, clinA)).dados.clinicas[0].usado;
  const conteudo = pdf(`exame ${'x'.repeat(200_000)}`);
  const enviado = await enviar(a, bia, exame, conteudo, 'application/pdf');
  ok('a recepção com o módulo Ficha envia', enviado.status === 200 && enviado.dados.urlPublica === null, JSON.stringify(enviado));
  ok(`a autorização diz onde entregar (${a.modo})`, enviado.licenca?.modo === a.modo && enviado.licenca.caminho === exame && /^https?:\/\//.test(enviado.licenca.url), JSON.stringify(enviado.licenca).slice(0, 200));
  const lido = await a.abrir(ana, exame);
  ok('volta igual, byte por byte', lido.status === 200 && lido.bytes.equals(conteudo), `${lido.status} ${lido.bytes.length}`);
  ok('conta no espaço da clínica pelo tamanho de verdade', (await a.uso(ana, clinA)).dados.clinicas[0].usado === usadoAntes + conteudo.length, JSON.stringify((await a.uso(ana, clinA)).dados));
  ok('nada fica na área de espera', !(await a.guardados()).some((c) => c.startsWith('envios/')) && !(await um(`SELECT 1 FROM armazenamento_objetos WHERE caminho LIKE 'envios/%'`)));

  secao(`${a.nome}: quem não pode`);
  for (const [quem, nome, frase] of [[caio, 'outra clínica', /Sem permissão/], [rui, 'da clínica, sem o módulo Ficha', /ficha dos pacientes/]]) {
    ok(`${nome} não abre`, (await a.abrir(quem, exame)).status === 403);
    const naoEnvia = await a.pedir(quem, { caminho: doc(), tamanho: 10, contentType: 'application/pdf' });
    ok(`${nome} não envia, e lê por quê`, naoEnvia.status === 403 && frase.test(naoEnvia.dados.erro), JSON.stringify(naoEnvia.dados));
    ok(`${nome} não apaga`, (await a.pedir(quem, { acao: 'apagar', caminhos: [exame] })).status === 403);
  }
  ok('o módulo vale por unidade: ligada na matriz, a Ficha não abre documento do Centro', (await a.abrir(fabi, exame)).status === 200
    && (await a.pedir(fabi, { caminho: `pacientes/${doCentro}/documentos/x.pdf`, tamanho: 10, contentType: 'application/pdf' })).status === 403);
  const antigo = `pacientes/${semClinica}/documentos/x.pdf`;
  ok('paciente antigo, sem clínica: só o dono da plataforma', (await a.pedir(ana, { caminho: antigo, tamanho: 10, contentType: 'application/pdf' })).status === 403
    && (await a.pedir(gabriel, { caminho: antigo, tamanho: 10, contentType: 'application/pdf' })).status === 200);
  ok('paciente que não existe', (await a.pedir(ana, { caminho: `pacientes/${crypto.randomUUID()}/avatar.jpg`, tamanho: 10, contentType: 'image/jpeg' })).status === 400);
  ok('confirmar o envio que outra pessoa preparou não funciona', await (async () => {
    const caminho = doc();
    const { dados } = await a.pedir(ana, { caminho, tamanho: pdf('1').length, contentType: 'application/pdf' });
    await a.entregar(dados.url, pdf('1'), 'application/pdf');
    const daOutra = await a.pedir(bia, { acao: 'confirmar', caminho });
    const dela = await a.pedir(ana, { acao: 'confirmar', caminho });
    return daOutra.status === 400 && dela.status === 200;
  })());

  secao(`${a.nome}: o que não entra`);
  const recusados = [
    ['tipo que a ficha não aceita', { caminho: doc('a').replace('.pdf', '.html'), tamanho: 10, contentType: 'text/html' }, 415],
    ['extensão que não é a do tipo', { caminho: doc(), tamanho: 10, contentType: 'image/png' }, 415],
    ['grande demais', { caminho: doc(), tamanho: 10 * 1024 * 1024 + 1, contentType: 'application/pdf' }, 413],
    ['vazio', { caminho: doc(), tamanho: 0, contentType: 'application/pdf' }, 400],
    ['tamanho que não é número', { caminho: doc(), tamanho: 'muito', contentType: 'application/pdf' }, 400],
    ['caminho com ..', { caminho: `pacientes/${paciente}/documentos/../../../x.pdf`, tamanho: 10, contentType: 'application/pdf' }, 400],
    ['caminho absoluto', { caminho: '/etc/passwd', tamanho: 10, contentType: 'text/plain' }, 400],
    ['área de espera pedida direto', { caminho: `envios/${ana.user.id}/${exame}`, tamanho: 10, contentType: 'application/pdf' }, 400],
    ['pasta das cópias de segurança', { caminho: 'backups/1/pacientes-0.json.gz', tamanho: 10, contentType: 'application/pdf' }, 400],
  ];
  for (const [nome, corpo, status] of recusados) {
    const r = await a.pedir(ana, corpo);
    ok(`${nome}: ${status}`, r.status === status && typeof r.dados.erro === 'string', `${r.status} ${JSON.stringify(r.dados)}`);
  }
  for (const caminho of ['../../../etc/passwd', '/etc/passwd', `envios/${ana.user.id}/${exame}`, 'backups/1/pacientes-0.json.gz', `${exame}/..`, '']) {
    ok(`não abre "${caminho.slice(0, 40)}"`, (await a.abrir(ana, caminho)).status === 400);
  }

  await enviar(a, ana, foto, jpg('a de sempre'), 'image/jpeg');
  const falsa = Buffer.from('<html><script>alert(1)</script></html>');
  const disfarcada = await enviar(a, ana, foto, falsa, 'image/jpeg');
  ok('página disfarçada de foto não entra', disfarcada.status === 415 && /não corresponde/.test(disfarcada.dados.erro), JSON.stringify(disfarcada.dados));
  ok('e a foto de antes continua lá', (await a.abrir(ana, foto)).bytes.equals(jpg('a de sempre')));
  const semEntrega = doc();
  await a.pedir(ana, { caminho: semEntrega, tamanho: 10, contentType: 'application/pdf' });
  const cedo = await a.pedir(ana, { acao: 'confirmar', caminho: semEntrega });
  ok('confirmar sem ter entregado', cedo.status === 400 && /não chegou/.test(cedo.dados.erro), JSON.stringify(cedo.dados));

  secao(`${a.nome}: trocar e não trocar`);
  ok('a foto do paciente troca no mesmo endereço', (await enviar(a, bia, foto, jpg('nova'), 'image/jpeg')).status === 200 && (await a.abrir(bia, foto)).bytes.equals(jpg('nova')));
  ok('quem só trabalha na clínica vê a foto, mas não troca', (await a.abrir(rui, foto)).status === 200 && (await enviar(a, rui, foto, jpg('dele'), 'image/jpeg')).status === 403);
  const porCima = await enviar(a, ana, exame, pdf('outro'), 'application/pdf');
  ok('documento não é trocado por outro com o mesmo nome', porCima.status === 409 && (await a.abrir(ana, exame)).bytes.equals(conteudo), JSON.stringify(porCima.dados));
  // Os dois autorizados antes de qualquer um confirmar: só um fica, e o outro lê por quê.
  const disputado = doc();
  const [daAna, daBia] = await Promise.all([ana, bia].map((quem) => a.pedir(quem, { caminho: disputado, tamanho: pdf('1').length, contentType: 'application/pdf' })));
  await Promise.all([a.entregar(daAna.dados.url, pdf('1'), 'application/pdf'), a.entregar(daBia.dados.url, pdf('2'), 'application/pdf')]);
  ok('dois envios para o mesmo nome: o segundo a confirmar é recusado', (await a.pedir(ana, { acao: 'confirmar', caminho: disputado })).status === 200
    && (await a.pedir(bia, { acao: 'confirmar', caminho: disputado })).status === 409 && (await a.abrir(ana, disputado)).bytes.equals(pdf('1')));

  secao(`${a.nome}: o que abre sem login`);
  const daLogo = await enviar(a, ana, logo, png, 'image/png');
  ok('o administrador publica a logo, e ela abre sem login', daLogo.status === 200 && daLogo.dados.urlPublica === `/api/public/midia/${logo}` && (await a.publico(logo)).bytes.equals(png), JSON.stringify(daLogo));
  ok('quem não administra não troca a logo', (await a.pedir(bia, { caminho: logo.replace(/\d+\.png$/, '1.png'), tamanho: 10, contentType: 'image/png' })).status === 403);
  const perfil = `avatares/${bia.user.id}/avatar.jpg`;
  const doPerfil = await enviar(a, bia, perfil, jpg('bia'), 'image/jpeg');
  ok('cada um troca a própria foto de perfil', doPerfil.status === 200 && (await a.publico(perfil)).bytes.equals(jpg('bia')), JSON.stringify(doPerfil.dados));
  ok('a foto de perfil alheia, não', (await a.pedir(ana, { caminho: perfil, tamanho: 10, contentType: 'image/jpeg' })).status === 403);
  for (const caminho of [foto, exame, `pacientes/${paciente}/hof/x.jpg`, `clinicas/${clinA}/logo-1.png`, 'clinicas/../pacientes/x.png']) {
    ok(`sem login não abre ${caminho.replace(paciente, '<paciente>').slice(0, 50)}`, (await a.publico(caminho)).status === 404);
  }

  secao(`${a.nome}: assinatura, cotas e envio abandonado`);
  const rede = (await um('SELECT rede_id FROM clinicas WHERE id = $1', [clinA])).rede_id;
  await sql('UPDATE redes SET ativa = false WHERE id = $1', [rede]);
  const parado = await a.pedir(ana, { caminho: doc(), tamanho: 10, contentType: 'application/pdf' });
  ok('em modo de consulta não envia nem apaga, mas abre', parado.status === 402 && /modo de consulta/.test(parado.dados.erro)
    && (await a.pedir(ana, { acao: 'apagar', caminhos: [exame] })).status === 402 && (await a.abrir(ana, exame)).status === 200, JSON.stringify(parado.dados));
  ok('e a própria foto de perfil segue livre', (await a.pedir(ana, { caminho: `avatares/${ana.user.id}/avatar.jpg`, tamanho: 10, contentType: 'image/jpeg' })).status === 200);
  await sql('UPDATE redes SET ativa = true WHERE id = $1', [rede]);

  const limite = (await um('SELECT limite_armazenamento_mb AS mb FROM clinicas WHERE id = $1', [clinA])).mb;
  await sql('UPDATE clinicas SET limite_armazenamento_mb = 1 WHERE id = $1', [clinA]);
  const cheio = await a.pedir(ana, { caminho: doc(), tamanho: 2 * 1024 * 1024, contentType: 'application/pdf' });
  ok('clínica no limite de espaço: recusa com os números', cheio.status === 413 && /está cheio \(\d+ MB de 1 MB\)/.test(cheio.dados.erro), JSON.stringify(cheio.dados));
  await sql('UPDATE clinicas SET limite_armazenamento_mb = $2 WHERE id = $1', [clinA, limite]);
  await sql(`INSERT INTO armazenamento_envios (usuario_id, caminho, bytes) VALUES ($1, 'teste/cota', 500 * 1048576)`, [ana.user.id]);
  const doDia = await a.pedir(ana, { caminho: doc(), tamanho: 10, contentType: 'application/pdf' });
  ok('quem passou do limite do dia espera', doDia.status === 429 && /limite de envios de hoje/.test(doDia.dados.erro), JSON.stringify(doDia.dados));
  const contagem = (await a.uso(ana)).dados;
  ok('o uso mostra as clínicas da pessoa e o que ela já enviou', contagem.clinicas.length === 2 && contagem.usuario.dia >= 500 * 1048576 && contagem.usuario.limiteDia === 500 * 1048576 && contagem.teto === 9_500_000_000, JSON.stringify(contagem));
  await sql(`DELETE FROM armazenamento_envios WHERE caminho = 'teste/cota'`);
  ok('uso de clínica alheia: 403', (await a.uso(caio, clinA)).status === 403);

  const largado = doc();
  const daLargada = await a.pedir(bia, { caminho: largado, tamanho: pdf('1').length, contentType: 'application/pdf' });
  await a.entregar(daLargada.dados.url, pdf('1'), 'application/pdf');
  const espera = `envios/${bia.user.id}/${largado}`;
  await sql(`UPDATE armazenamento_objetos SET atualizado_em = now() - interval '11 minutes' WHERE caminho = $1`, [espera]);
  await a.pedir(ana, { caminho: doc(), tamanho: 10, contentType: 'application/pdf' });
  ok('envio abandonado sai em 10 minutos, com o arquivo e a cota', !(await um('SELECT 1 FROM armazenamento_objetos WHERE caminho = $1', [espera]))
    && (await a.pedir(bia, { acao: 'confirmar', caminho: largado })).status === 400);

  secao(`${a.nome}: apagar`);
  const outro = doc();
  await enviar(a, ana, outro, pdf('fica'), 'application/pdf');
  const misturado = await a.pedir(bia, { acao: 'apagar', caminhos: [outro, logo] });
  ok('um que não pode na lista: nenhum é apagado', misturado.status === 403 && (await a.abrir(ana, outro)).status === 200, JSON.stringify(misturado.dados));
  const apagou = await a.pedir(ana, { acao: 'apagar', caminhos: [exame, outro, foto, logo] });
  ok('apagados: não abrem mais e saem da conta', apagou.status === 200 && apagou.dados.ok === true && (await a.abrir(ana, exame)).status === 404 && (await a.publico(logo)).status === 404
    && !(await um('SELECT 1 FROM armazenamento_objetos WHERE caminho = ANY ($1)', [[exame, outro, foto, logo]])), JSON.stringify(apagou.dados));
  ok('e saem do armazenamento', !(await a.guardados()).some((c) => [exame, outro, foto, logo].includes(c)));
  ok('apagar de novo não é erro; lista vazia é', (await a.pedir(ana, { acao: 'apagar', caminhos: [exame] })).status === 200 && (await a.pedir(ana, { acao: 'apagar', caminhos: [] })).status === 400);
  await a.pedir(bia, { acao: 'apagar', caminhos: [perfil] });
}

/** O comando de limpeza, como quem cuida do servidor roda. */
const limpar = (opcoes, variaveis) => spawnSync(process.execPath, ['scripts/limpar-orfaos.mjs', ...opcoes], {
  cwd: ORTUS, encoding: 'utf8', input: '',
  env: { ...process.env, DATABASE_URL: env.DATABASE_URL.replace(/\/\/[^@]+@/, '//postgres:postgres@'), ...variaveis },
});

await roteiro(peloR2);

secao('Só pela API: login e cabeçalhos');
ok('sem login: 401', (await api(null, '/api/armazenamento')).status === 401 && (await api(null, '/api/armazenamento/arquivo?caminho=x')).status === 401
  && (await api(null, '/api/armazenamento', { metodo: 'POST', corpo: { caminho: 'x' } })).status === 401);
const comCabecalho = `pacientes/${paciente}/documentos/cabecalho-${sorte()}.txt`;
await enviar(peloR2, ana, comCabecalho, Buffer.from('só texto'), 'text/plain');
const { cabecalhos: privado } = await peloR2.abrir(ana, comCabecalho);
ok('arquivo privado: não fica guardado, não troca de tipo e não roda nada', privado.get('cache-control') === 'private, no-store' && privado.get('x-content-type-options') === 'nosniff'
  && /sandbox/.test(privado.get('content-security-policy')) && privado.get('content-type') === 'text/plain' && privado.get('content-length') === String(Buffer.byteLength('só texto')), JSON.stringify([...privado]));
await sql('DELETE FROM armazenamento_objetos WHERE caminho = $1', [comCabecalho]);
ok('faltar na conta de espaço não esconde o documento de quem pode vê-lo', (await peloR2.abrir(ana, comCabecalho)).status === 200);
await sql('INSERT INTO armazenamento_objetos (caminho, clinica_id, bytes, confirmado) VALUES ($1, $2, 8, false)', [comCabecalho, clinA]);
ok('mas o que está anotado como não conferido não abre', (await peloR2.abrir(ana, comCabecalho)).status === 404);
const logoDoCabecalho = `clinicas/${clinA}/logo-${Date.now()}.webp`;
await enviar(peloR2, ana, logoDoCabecalho, Buffer.from('RIFFxxxxWEBPVP8 '), 'image/webp');
const { cabecalhos: publico } = await peloR2.publico(logoDoCabecalho);
ok('arquivo público: fica guardado no navegador, com as mesmas travas', /^public, max-age=86400/.test(publico.get('cache-control')) && publico.get('x-content-type-options') === 'nosniff'
  && /sandbox/.test(publico.get('content-security-policy')) && publico.get('content-type') === 'image/webp', JSON.stringify([...publico]));
await sql('DELETE FROM armazenamento_objetos WHERE caminho = $1', [logoDoCabecalho]);
ok('sem login, só abre o que o banco conhece', (await peloR2.publico(logoDoCabecalho)).status === 404);
const semNada = await api(null, '/api/public/midia/clinicas/1/logo-1.png');
ok('o que não existe diz que não existe, e isso também fica guardado um pouco', semNada.status === 404 && /s-maxage=600/.test(semNada.cabecalhos.get('cache-control')) && semNada.dados?.erro === 'Não encontrado.', JSON.stringify([semNada.status, semNada.dados]));
const semDisco = await fetch(`${env.ORTUS_API_URL}/api/armazenamento/envio?caminho=x`, { method: 'PUT', body: 'x', headers: { 'content-type': 'text/plain' } });
ok('com o R2 ligado, o endereço de envio do disco não existe', semDisco.status === 404, String(semDisco.status));

secao('Limpeza do que sobrou, no R2 (scripts/limpar-orfaos.mjs)');
const doR2 = Object.fromEntries(Object.entries(env).filter(([nome]) => nome.includes('R2')));
const conhecido = `pacientes/${paciente}/documentos/conhecido-${sorte()}.pdf`;
await enviar(peloR2, ana, conhecido, pdf('fica'), 'application/pdf');
await sql(`DELETE FROM armazenamento_objetos WHERE caminho ~ '^(pacientes|clinicas|avatares)/' AND caminho <> $1`, [conhecido]);
const orfaoNoR2 = `pacientes/${crypto.randomUUID()}/avatar.jpg`;
await fetch(`${TESTE}/objetos`, { method: 'POST', body: JSON.stringify({ chave: `${env.R2_BUCKET_PRIVADO}/${orfaoNoR2}`, conteudo: 'x', tipo: 'image/jpeg' }) });
const listouNoR2 = limpar([], doR2);
ok('lista sem apagar', listouNoR2.status === 0 && listouNoR2.stdout.includes(orfaoNoR2) && !listouNoR2.stdout.includes(conhecido) && (await peloR2.guardados()).includes(orfaoNoR2), listouNoR2.stdout + listouNoR2.stderr);
const apagouNoR2 = limpar(['--apagar'], doR2);
ok('com --apagar tira só a sobra', apagouNoR2.status === 0 && !(await peloR2.guardados()).includes(orfaoNoR2) && (await peloR2.guardados()).includes(conhecido), apagouNoR2.stdout + apagouNoR2.stderr);
await limparRegistros();

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'ortus-e2e-arquivos-'));
const pasta = path.join(base, 'arquivos');
const disco = await peloDisco(pasta);
try {
  await roteiro(disco);

  secao('Só no disco: o endereço de envio');
  const caminho = `pacientes/${paciente}/documentos/envio-${sorte()}.pdf`;
  const { dados: { url } } = await disco.pedir(ana, { caminho, tamanho: 1000, contentType: 'application/pdf' });
  ok('é da própria API, assinado e com prazo', url.startsWith(`${disco.origem}/api/armazenamento/envio?`) && ['assinatura', 'vence', 'tamanho', 'tipo', 'caminho'].every((p) => new URL(url).searchParams.get(p)), url);
  const mudar = (nome, valor) => { const outro = new URL(url); outro.searchParams.set(nome, valor); return outro.href; };
  for (const [nome, valor] of [['caminho', `envios/${ana.user.id}/pacientes/${doCentro}/avatar.jpg`], ['tipo', 'text/plain'], ['tamanho', '999999'], ['vence', '99999999999'], ['assinatura', 'x'.repeat(43)]]) {
    ok(`mudar ${nome}: 403`, await disco.entregar(mudar(nome, valor), Buffer.alloc(1000), nome === 'tipo' ? valor : 'application/pdf') === 403);
  }
  ok('com outro tipo no cabeçalho: 400', await disco.entregar(url, Buffer.alloc(1000), 'text/html') === 400);
  ok('com outro tamanho: 400', await disco.entregar(url, Buffer.alloc(999), 'application/pdf') === 400);
  // Sem dizer o tamanho antes (transfer-encoding: chunked), e mandando muito mais: a conta é feita na chegada.
  const enxurrada = await new Promise((resolver) => {
    const req = http.request(url, { method: 'PUT', headers: { 'content-type': 'application/pdf' } }, (res) => { res.resume(); resolver(res.statusCode); });
    req.on('error', () => resolver('caiu'));
    let mandados = 0;
    const mandar = () => { if (mandados < 400 && !req.destroyed) { mandados += 1; req.write(Buffer.alloc(64 * 1024), () => setImmediate(mandar)); } else req.end(); };
    mandar();
  });
  ok('sem dizer o tamanho e mandando mais do que foi autorizado: para no meio', enxurrada === 413 || enxurrada === 'caiu', String(enxurrada));
  await new Promise((resolver) => {
    const req = http.request(url, { method: 'PUT', headers: { 'content-type': 'application/pdf', 'content-length': '1000' } });
    req.on('error', resolver);
    req.write(Buffer.alloc(300), () => setTimeout(() => req.destroy(), 50));
  });
  await new Promise((r) => { setTimeout(r, 200); });
  ok('envio recusado ou que caiu no meio não deixa nada na pasta', !(await disco.guardados()).some((c) => c.startsWith('envios/')), JSON.stringify(await disco.guardados()));
  ok('o mesmo endereço ainda serve para o envio certo', await disco.entregar(url, Buffer.concat([pdf('ok'), Buffer.alloc(1000 - pdf('ok').length)]), 'application/pdf') === 204
    && (await disco.pedir(ana, { acao: 'confirmar', caminho })).status === 200);
  const falhasDeQueda = await sql(`SELECT mensagem FROM falhas_servidor WHERE origem LIKE '%armazenamento%' AND criado_em > now() - interval '2 minutes'`);
  ok('internet que cai não vira falha do servidor', falhasDeQueda.length === 0, JSON.stringify(falhasDeQueda));

  const grande = Buffer.concat([pdf(''), crypto.randomBytes(10 * 1024 * 1024 - pdf('').length)]);
  const doTamanhoMaximo = `pacientes/${paciente}/documentos/grande.pdf`;
  ok('10 MB, o maior que a ficha aceita, vão e voltam iguais', (await enviar(disco, ana, doTamanhoMaximo, grande, 'application/pdf')).status === 200 && (await disco.abrir(ana, doTamanhoMaximo)).bytes.equals(grande));

  // Arquivo trazido de outro lugar direto para a pasta, sem registro no banco.
  const trazido = `pacientes/${paciente}/documentos/trazido.pdf`;
  await fs.writeFile(path.join(pasta, trazido), pdf('veio de fora'));
  ok('arquivo trazido para a pasta sem registro abre para quem pode, e ninguém passa por cima dele', (await disco.abrir(ana, trazido)).bytes.equals(pdf('veio de fora'))
    && (await disco.abrir(caio, trazido)).status === 403 && (await disco.pedir(ana, { caminho: trazido, tamanho: 10, contentType: 'application/pdf' })).status === 409);

  secao('Limpeza do que sobrou, no disco');
  const deQuemSaiu = `pacientes/${crypto.randomUUID()}/documentos/exame.pdf`;
  await fs.mkdir(path.dirname(path.join(pasta, deQuemSaiu)), { recursive: true });
  await fs.writeFile(path.join(pasta, deQuemSaiu), pdf('órfão'));
  await sql(`INSERT INTO armazenamento_objetos (caminho, clinica_id, bytes) VALUES ($1, $2, 10)`, [deQuemSaiu, clinA]);
  const soLista = limpar([], { ORTUS_ARQUIVOS_PASTA: pasta });
  ok('sem parâmetros só lista, e acha só o que é de quem não existe mais', soLista.status === 0 && soLista.stdout.includes(deQuemSaiu) && /1 sobra/.test(soLista.stdout) && (await disco.guardados()).includes(deQuemSaiu), soLista.stdout + soLista.stderr);
  ok('e conta o que está sem registro no banco', /1 arquivo\(s\) sem registro/.test(soLista.stdout), soLista.stdout);
  const vazia = path.join(base, 'outra');
  await fs.mkdir(path.join(vazia, 'pacientes', crypto.randomUUID()), { recursive: true });
  await fs.writeFile(path.join(vazia, 'pacientes', (await fs.readdir(path.join(vazia, 'pacientes')))[0], 'avatar.jpg'), jpg('x'));
  const trocada = limpar(['--apagar'], { ORTUS_ARQUIVOS_PASTA: vazia });
  ok('arquivos de outro lugar: recusa, mesmo mandando apagar', trocada.status === 2 && /não parecem ser do mesmo lugar/.test(trocada.stderr) && (await fs.readdir(path.join(vazia, 'pacientes'))).length === 1, trocada.stdout + trocada.stderr);
  const apagou = limpar(['--apagar'], { ORTUS_ARQUIVOS_PASTA: pasta });
  ok('com --apagar tira a sobra e o registro dela, e deixa o resto', apagou.status === 0 && !(await disco.guardados()).includes(deQuemSaiu) && (await disco.guardados()).includes(caminho)
    && !(await um('SELECT 1 FROM armazenamento_objetos WHERE caminho = $1', [deQuemSaiu])), apagou.stdout + apagou.stderr);
} finally {
  await disco.fechar();
  await fs.rm(base, { recursive: true, force: true });
  await limparRegistros();
  await sql('DELETE FROM pacientes WHERE id = ANY ($1::uuid[])', [[paciente, doCentro, semClinica]]);
}
fim();
