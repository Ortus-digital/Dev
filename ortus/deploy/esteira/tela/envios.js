// A tela de envios. Desenha o retrato que a esteira manda e devolve pedidos. Texto de commit nunca vira HTML: tudo é nó de texto.
const raiz = document.getElementById('raiz');
const janela = document.getElementById('janela');
const aviso = document.getElementById('aviso');

/** Cria um elemento: e('p', { class: 'miudo' }, 'texto', outroElemento). Filho vazio é pulado. */
function e(nome, atributos = {}, ...filhos) {
  const no = document.createElement(nome);
  for (const [chave, valor] of Object.entries(atributos)) {
    if (valor === undefined || valor === null || valor === false) continue;
    if (chave.startsWith('on')) no.addEventListener(chave.slice(2), valor);
    else no.setAttribute(chave, valor === true ? '' : valor);
  }
  no.append(...filhos.flat().filter((f) => f !== null && f !== undefined && f !== false));
  return no;
}

async function pedir(caminho, corpo) {
  const r = await fetch(`/api/${caminho}`, corpo === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-envios': '1' }, body: JSON.stringify(corpo) })
    .catch(() => null);
  if (!r) throw new Error('Sem conexão com a internet.');
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401 && caminho !== 'entrar') { entrar(); throw new Error('Entre para continuar.'); }
  if (!r.ok) throw new Error(dados.error || 'Não deu certo agora. Tente de novo.');
  return dados;
}

// ------------------------------------------------------------------ palavras
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const NOMES = { develop: 'Develop', staging: 'Staging', main: 'Produção' };
const relativo = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' });
function haQuanto(quando) {
  const s = (Date.parse(quando) - Date.now()) / 1000;
  if (s > -45) return 'agora há pouco';
  for (const [unidade, tamanho] of [['day', 86_400], ['hour', 3_600], ['minute', 60]]) if (-s >= tamanho) return relativo.format(Math.round(s / tamanho), unidade);
  return 'há 1 minuto';
}
const naHora = (quando) => new Date(quando).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', '');
const duracao = (de, ate) => { const s = Math.max(0, Math.round((Date.parse(ate) - Date.parse(de)) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const SITUACOES = {
  'no-ar': ['No ar', 'bom'], trabalhando: ['Trabalhando', 'andando'], 'na-fila': ['Na fila', 'andando'], falhou: ['No ar, com envio que falhou', 'ruim'],
  voltado: ['Versão anterior no ar', 'atencao'], 'fora-do-ar': ['Fora do ar', 'ruim'], vazio: ['Ainda não publicado', ''],
};
const EM_CURSO = { publicar: 'Publicando', voltar: 'Voltando versão', 'banco-do-zero': 'Recomeçando o banco', endereco: 'Mudando o endereço' };
const frase = (texto) => texto.charAt(0).toUpperCase() + texto.slice(1);
const autoria = (c) => `${c.curto} · ${c.autor} · ${haQuanto(c.quando)}`;

function avisar(texto) {
  aviso.textContent = texto; aviso.hidden = false;
  clearTimeout(avisar.relogio);
  avisar.relogio = setTimeout(() => { aviso.hidden = true; }, 5000);
}

// ------------------------------------------------------------------ janelas
function abrir({ titulo, corpo, botoes = [], larga = false }) {
  const erro = e('p', { class: 'erro', role: 'alert', hidden: true });
  const fechar = () => janela.close();
  janela.className = larga ? 'larga' : '';
  janela.replaceChildren(e('h2', { id: 'janela-titulo' }, titulo), e('form', {
    onsubmit: async (ev) => {
      ev.preventDefault();
      const botao = ev.submitter;
      const { fazer } = botoes[Number(botao?.dataset.n)] ?? {};
      if (!fazer) return fechar();
      erro.hidden = true;
      for (const b of janela.querySelectorAll('button')) b.disabled = true;
      try {
        const resposta = await fazer(new FormData(ev.target));
        fechar();
        if (resposta) avisar(resposta);
      } catch (falha) {
        erro.textContent = falha.message; erro.hidden = false;
      } finally {
        for (const b of janela.querySelectorAll('button')) b.disabled = false;
      }
      return undefined;
    },
  }, corpo, erro, e('div', { class: 'fecho' }, botoes.map(({ nome, tipo = '' }, n) => e('button', { class: `botao ${tipo}`, 'data-n': n }, nome)))));
  if (!janela.open) janela.showModal();
}
janela.addEventListener('click', (ev) => { if (ev.target === janela) janela.close(); });

const mandar = async (corpo) => { const { frase: resposta } = await pedir('pedido', corpo); void atualizar(true); return resposta; };
const CANCELAR = { nome: 'Cancelar' };

function listaDeMudancas(envios, total, maximo) {
  const itens = envios.slice(0, maximo).map((c) => e('li', {}, e('span', {}, c.assunto), e('span', { class: 'miudo' }, `${c.autor} · ${haQuanto(c.quando)}`)));
  const resto = total - itens.length;
  return e('ul', { class: 'mudancas' }, itens, resto > 0 && e('li', { class: 'miudo' }, `e mais ${resto}`));
}

function janelaDeEnvio(de, p) {
  const destino = NOMES[p.ramo];
  abrir({
    titulo: `Enviar ${plural(p.total, 'mudança', 'mudanças')} para ${p.ramo === 'main' ? 'produção' : destino}?`,
    corpo: e('div', { class: 'corpo' },
      p.ramo === 'main' && e('p', { class: 'recado atencao' }, 'Quem usa o Ortus recebe em seguida. Se algo não subir, o que está no ar continua, e dá para voltar a versão daqui.'),
      p.migrations.length > 0 && e('p', { class: 'recado' }, `Muda o banco: ${p.migrations.join(', ')}. ${p.ramo === 'main' ? 'Uma cópia do banco é tirada antes.' : ''}`),
      listaDeMudancas(p.envios, p.total, 30)),
    botoes: [CANCELAR, { nome: 'Enviar', tipo: 'principal', fazer: () => mandar({ acao: 'levar', de, para: p.ramo, esperado: p.de }) }],
  });
}

function janelaDeVoltar(a) {
  abrir({
    titulo: `Voltar ${a.ramo === 'main' ? 'a produção' : `o ${a.titulo}`} para qual versão?`,
    corpo: e('div', { class: 'corpo' },
      e('p', { class: 'miudo' }, 'Leva alguns segundos. O banco fica como está: as versões guardadas trabalham com ele. O próximo envio publica de novo.'),
      e('div', { class: 'opcoes' }, a.versoes.map((v, n) => e('label', {}, e('input', { type: 'radio', name: 'versao', value: v.versao, required: true, checked: n === 0 }),
        e('span', {}, v.assunto ?? v.versao), e('span', { class: 'miudo' }, `${v.versao} · no ar em ${naHora(v.publicadaEm)}`))))),
    botoes: [CANCELAR, { nome: 'Voltar versão', tipo: a.ramo === 'main' ? 'perigo' : 'principal', fazer: (dados) => mandar({ acao: 'voltar', sistema: a.sistema, versao: dados.get('versao') }) }],
  });
}

async function janelaDoRegistro(id, titulo) {
  const pre = e('pre', {}, 'Abrindo…');
  abrir({ titulo, larga: true, corpo: pre, botoes: [{ nome: 'Fechar' }] });
  const ler = async () => {
    const colado = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
    pre.textContent = (await pedir(`registro?id=${id}`).catch((falha) => ({ texto: falha.message }))).texto.trim() || 'Ainda sem nada escrito.';
    if (colado) pre.scrollTop = pre.scrollHeight;
  };
  await ler();
  pre.scrollTop = pre.scrollHeight;
  const relogio = setInterval(() => { if (!janela.open || !pre.isConnected) clearInterval(relogio); else if (retrato?.ambientes.some((a) => a.trabalho?.id === id)) void ler(); }, 2000);
}

async function janelaDasContas(a) {
  try {
    const { senha, caixa, contas } = await pedir(`contas?sistema=${a.sistema}`);
    abrir({
      titulo: `Contas de exemplo do ${a.titulo}`,
      corpo: e('div', { class: 'corpo' },
        e('dl', { class: 'contas' }, contas.flatMap(([quem, email]) => [e('dt', {}, quem), e('dd', { class: 'codigo' }, email)]), e('dt', {}, 'Senha de todas'), e('dd', { class: 'codigo' }, senha ?? '—')),
        e('p', { class: 'miudo' }, 'O login da equipe também entra aqui, com a senha dele.'),
        e('p', { class: 'miudo' }, 'Nenhum e-mail sai de verdade. Os que o sistema manda ficam na ', e('a', { href: caixa, target: '_blank', rel: 'noopener' }, 'caixa deste ambiente'), '.')),
      botoes: [{ nome: 'Fechar' }],
    });
  } catch (falha) { avisar(falha.message); }
}

function janelaDoBanco(a) {
  abrir({
    titulo: `Recomeçar o banco do ${a.titulo}?`,
    corpo: e('p', { class: 'recado atencao' }, 'Tudo o que foi cadastrado neste ambiente some, e voltam os dados de exemplo. A produção não é tocada.'),
    botoes: [CANCELAR, { nome: 'Recomeçar', tipo: 'perigo', fazer: () => mandar({ acao: 'banco-do-zero', sistema: a.sistema }) }],
  });
}

// ------------------------------------------------------------------ desenho
const agir = (corpo) => () => { mandar(corpo).then(avisar, (falha) => avisar(falha.message)); };

function andamento(t) {
  return e('div', { class: 'andamento' },
    e('div', { class: 'linha' }, e('span', {}, t.texto), e('time', { 'data-desde': t.comecouEm }, duracao(t.comecouEm, new Date()))),
    e('div', { class: 'trilho', 'aria-hidden': 'true' }, Array.from({ length: t.total }, (_, n) => e('i', { class: n < t.indice ? 'feita' : n === t.indice ? 'atual' : '' }))),
    e('div', { class: 'linha' }, e('span', { class: 'miudo' }, t.quem ? `Pedido por ${t.quem}` : 'Por um push'), e('button', { class: 'texto', onclick: () => janelaDoRegistro(t.id, 'Acompanhar') }, 'Acompanhar')));
}

/** Enquanto esta máquina não pode escrever no GitHub, quem leva é a pessoa, com o login dela, por um pull request já preenchido. */
const noGitHub = (geral, de, para) => `${geral.repositorio}/compare/${para}...${de}?expand=1&title=${encodeURIComponent(`${NOMES[de]} → ${NOMES[para]}`)}`;

/** O que está no ar não é o que está na branch. */
const atrasado = (a) => Boolean(a.noAr && a.ponta && a.noAr.commit !== a.ponta.commit);

function recados(a, geral) {
  const lista = [];
  const cheia = a.trabalho || a.situacao === 'na-fila';
  if (a.falha && !cheia) {
    // Quem não conseguiu voltar uma versão quer voltar, e não publicar a que está com defeito.
    const voltando = a.falha.acao === 'voltar';
    lista.push(e('div', { class: 'recado ruim' }, e('strong', {}, voltando ? 'Não deu para voltar a versão' : 'O último envio não foi ao ar'), e('span', {}, frase(a.falha.motivo)),
      e('div', { class: 'linha' }, e('button', { class: 'texto', onclick: () => janelaDoRegistro(a.falha.id, 'O que aconteceu') }, 'Ver o que aconteceu'),
        (!voltando || a.versoes.length > 0) && e('button', { class: 'texto', onclick: voltando ? () => janelaDeVoltar(a) : agir({ acao: 'publicar', sistema: a.sistema }) }, 'Tentar de novo'))));
  }
  if (atrasado(a) && !a.falha && !a.pausado && !cheia) {
    const comecou = a.noAr.como === 'volta' ? `Voltado ${a.noAr.quem ? `por ${a.noAr.quem} ` : ''}${haQuanto(a.noAr.desde)}. ` : '';
    lista.push(e('div', { class: 'recado atencao' }, e('span', {}, `${comecou}A branch ${a.ramo} está mais adiante.`),
      e('button', { class: 'texto', onclick: agir({ acao: 'publicar', sistema: a.sistema }) }, 'Publicar a mais nova')));
  }
  if (a.pausado) {
    lista.push(e('div', { class: 'recado atencao' }, e('span', {}, `Pausado por ${a.pausado.quem} ${haQuanto(a.pausado.desde)}.${a.esperando ? ` ${plural(a.esperando, 'mudança espera', 'mudanças esperam')}.` : ''}`),
      e('button', { class: 'texto', onclick: agir({ acao: 'pausar', sistema: a.sistema, pausar: false }) }, 'Retomar')));
  }
  if (a.proximo?.proprios.length) {
    const { ramo, proprios } = a.proximo;
    lista.push(e('div', { class: 'recado atencao' }, e('strong', {}, `${NOMES[ramo]} tem ${plural(proprios.length, 'mudança que não passou', 'mudanças que não passaram')} por aqui`), listaDeMudancas(proprios, proprios.length, 4),
      geral.podeLevar ? e('button', { class: 'texto', onclick: agir({ acao: 'trazer', de: ramo, para: 'develop', esperado: a.proximo.para }) }, 'Trazer para o develop')
        : e('a', { class: 'texto', href: noGitHub(geral, ramo, 'develop'), target: '_blank', rel: 'noopener' }, 'Trazer para o develop pelo GitHub')));
  }
  return lista;
}

/** Na produção, no lugar do que levar adiante: para onde dá para voltar. */
function guardadas(a) {
  if (!a.versoes.length) return null;
  return e('div', { class: 'seguir' }, e('h3', {}, 'Versões guardadas'),
    e('ul', { class: 'mudancas' }, a.versoes.slice(0, 3).map((v) => e('li', {}, e('span', {}, v.assunto ?? v.versao), e('span', { class: 'miudo' }, `${v.versao} · no ar em ${naHora(v.publicadaEm)}`)))),
    e('button', { class: 'botao largo', disabled: Boolean(a.trabalho), onclick: () => janelaDeVoltar(a) }, 'Voltar versão'));
}

function seguir(a, geral) {
  const p = a.proximo;
  if (a.ramo === 'main') return guardadas(a);
  if (!p) return e('div', { class: 'seguir' }, e('p', { class: 'miudo' }, 'Não consegui comparar com a branch seguinte. Ela existe no GitHub?'));
  const destino = p.ramo === 'main' ? 'produção' : NOMES[p.ramo];
  if (!p.total) return e('div', { class: 'seguir' }, e('p', { class: 'miudo' }, `${NOMES[p.ramo]} já tem tudo o que está aqui.`));
  return e('div', { class: 'seguir' },
    e('h3', {}, `${plural(p.total, 'mudança', 'mudanças')} para levar`),
    listaDeMudancas(p.envios, p.total, 4),
    p.migrations.length > 0 && e('p', { class: 'miudo' }, `Muda o banco (${plural(p.migrations.length, 'migration', 'migrations')}).`),
    !p.pronto && !a.trabalho && a.situacao !== 'na-fila' && e('p', { class: 'miudo' }, 'Só segue adiante o que está no ar aqui.'),
    geral.podeLevar || !p.pronto || p.modo === 'separados'
      ? e('button', { class: 'botao principal largo', disabled: !p.pronto || p.modo === 'separados', onclick: () => janelaDeEnvio(a.ramo, p) }, `Enviar para ${destino}`)
      : [e('a', { class: 'botao principal largo', href: noGitHub(geral, a.ramo, p.ramo), target: '_blank', rel: 'noopener' }, `Enviar para ${destino} pelo GitHub`),
        e('p', { class: 'miudo' }, 'Lá, toque em "Create pull request", "Merge pull request" e "Confirm merge". Publica sozinho em seguida.')]);
}

function ambiente(a, geral) {
  const [texto, tom] = SITUACOES[a.situacao];
  const cheia = a.trabalho || a.situacao === 'na-fila';
  return e('section', { class: 'ambiente', 'aria-label': a.titulo },
    e('header', {}, e('h2', {}, a.titulo), e('span', { class: `situacao ${tom}` }, a.trabalho ? EM_CURSO[a.trabalho.acao] : texto),
      e('a', { href: a.endereco, target: '_blank', rel: 'noopener' }, a.endereco.replace('https://', '')),
      a.definitivo && e('span', { class: 'miudo' }, `Endereço provisório. Vira ${a.definitivo} quando o DNS existir.`)),
    a.noAr && e('div', { class: 'versao' }, e('p', {}, a.noAr.assunto ?? a.noAr.versao), a.noAr.curto && e('span', { class: 'miudo' }, autoria(a.noAr))),
    a.trabalho && andamento(a.trabalho),
    recados(a, geral),
    e('div', { class: 'acoes' },
      a.proximo && a.versoes.length > 0 && e('button', { class: 'texto', disabled: Boolean(a.trabalho), onclick: () => janelaDeVoltar(a) }, 'Voltar versão'),
      a.exemplo && a.noAr && e('button', { class: 'texto', onclick: () => janelaDasContas(a) }, 'Contas de exemplo'),
      e('details', { class: 'menu', 'data-menu': a.sistema }, e('summary', { class: 'texto suave' }, 'Mais'), e('div', {},
        a.noAr && e('button', { disabled: Boolean(cheia), onclick: agir({ acao: 'publicar', sistema: a.sistema }) }, atrasado(a) ? 'Publicar a mais nova' : 'Publicar de novo'),
        e('button', { onclick: agir({ acao: 'pausar', sistema: a.sistema, pausar: !a.pausado }) }, a.pausado ? 'Retomar os envios' : 'Pausar os envios'),
        a.exemplo && a.noAr && e('button', { disabled: Boolean(cheia), onclick: () => janelaDoBanco(a) }, 'Recomeçar o banco')))),
    seguir(a, geral));
}

/** O que foi feito, em uma linha. */
const OQUE = {
  publicar: (h) => h.assunto ?? h.alvo, voltar: (h) => `Voltou para ${h.alvo}: ${h.assunto ?? ''}`,
  'banco-do-zero': () => 'Recomeçou o banco', endereco: (h) => `Passou para o endereço ${h.alvo}`,
};
function linhaDoHistorico(h, ambientes) {
  const a = ambientes.find((x) => x.sistema === h.sistema);
  const oque = OQUE[h.acao](h);
  return e('li', {}, e('button', { onclick: () => janelaDoRegistro(h.id, `${a?.titulo ?? h.sistema} · ${naHora(h.terminouEm)}`) },
    e('span', { class: 'quando' }, naHora(h.terminouEm)), e('span', { class: 'onde' }, a?.titulo ?? h.sistema),
    e('span', { class: 'oque' }, h.deu ? oque : e('span', { class: 'ruim' }, `Não foi ao ar: ${h.motivo}`)),
    e('span', { class: 'quem' }, h.quem ?? { push: 'por push', dns: 'sozinho', terminal: 'no terminal' }[h.como] ?? ''),
    e('span', { class: 'tempo' }, duracao(h.comecouEm, h.terminouEm))));
}

let retrato = null;
let desenhado = '';
/** Desde quando a esteira não responde (duas vezes seguidas): a tela não pode passar por verdade o que é antigo. */
let semResposta = null;
let faltas = 0;
function desenhar() {
  const g = retrato;
  const aberto = document.querySelector('.menu[open]')?.dataset.menu;
  document.title = g.ambientes.some((a) => a.trabalho) ? 'Publicando… · Envios' : 'Envios · Ortus';
  raiz.replaceChildren(e('div', { class: 'pagina' },
    semResposta && e('p', { class: 'recado ruim faixa', role: 'alert' }, `Sem resposta desde ${naHora(semResposta)}. O que aparece aqui embaixo pode ter mudado.`),
    e('div', { class: 'topo' }, e('img', { src: '/marca.svg', alt: '' }), e('h1', {}, 'Envios'),
      e('div', { class: 'pessoa' }, e('span', {}, g.pessoa), e('button', { class: 'texto suave', onclick: async () => { await pedir('sair', {}).catch(() => null); entrar(); } }, 'Sair'))),
    g.github.erro && e('p', { class: 'recado ruim faixa' }, `Sem falar com o GitHub desde ${naHora(g.github.erro)}. Push novo não publica até ele voltar; voltar versão continua funcionando.`),
    g.esteiraVelha && e('div', { class: 'recado faixa' }, e('span', {}, 'A main traz mudança na própria esteira (ortus/deploy), que só entra quando alguém da máquina manda:'), e('code', {}, 'sudo bash /opt/ortus-esteira/deploy/esteira/atualizar.sh')),
    e('div', { class: 'ambientes' }, g.ambientes.map((a) => ambiente(a, g))),
    g.historico.length > 0 && e('section', { class: 'historico' }, e('h2', {}, 'Histórico'), e('ol', {}, g.historico.map((h) => linhaDoHistorico(h, g.ambientes))))));
  if (aberto) raiz.querySelector(`.menu[data-menu="${aberto}"]`)?.setAttribute('open', '');
}
// Tocar fora, ou escolher, fecha o menu.
document.addEventListener('click', (ev) => { for (const m of document.querySelectorAll('.menu[open]')) if (!m.contains(ev.target) || ev.target.closest('.menu button')) m.removeAttribute('open'); });

let relogio;
async function atualizar(ja = false) {
  clearTimeout(relogio);
  let trabalhando = false;
  if (ja || !document.hidden) {
    try {
      retrato = await pedir('estado');
      semResposta = null; faltas = 0;
      const texto = JSON.stringify(retrato);
      if (texto !== desenhado || Date.now() - (atualizar.em ?? 0) > 60_000) { desenhar(); desenhado = texto; atualizar.em = Date.now(); }
      trabalhando = retrato.ambientes.some((a) => a.trabalho || a.situacao === 'na-fila');
    } catch (falha) {
      if (!retrato && raiz.querySelector('.entrada') === null) raiz.replaceChildren(e('div', { class: 'entrada' }, e('p', { class: 'erro' }, falha.message), e('button', { class: 'botao', onclick: () => atualizar(true) }, 'Tentar de novo')));
      if (raiz.querySelector('.entrada form')) return;
      faltas += 1;
      if (retrato && faltas === 2) { semResposta = new Date().toISOString(); desenhar(); desenhado = ''; }
    }
  }
  clearTimeout(relogio);
  relogio = setTimeout(atualizar, trabalhando ? 2_000 : 7_000);
}
setInterval(() => { if (semResposta) return; for (const t of document.querySelectorAll('time[data-desde]')) t.textContent = duracao(t.dataset.desde, new Date()); }, 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && retrato) void atualizar(true); });

function entrar() {
  clearTimeout(relogio);
  retrato = null; desenhado = ''; semResposta = null; faltas = 0;
  if (janela.open) janela.close();
  if (raiz.querySelector('.entrada form')) return;
  const erro = e('p', { class: 'erro', role: 'alert', hidden: true });
  raiz.replaceChildren(e('main', { class: 'entrada' }, e('form', {
    onsubmit: async (ev) => {
      ev.preventDefault();
      const dados = new FormData(ev.target);
      const botao = ev.target.querySelector('button');
      botao.disabled = true; erro.hidden = true;
      try { await pedir('entrar', { email: dados.get('email'), senha: dados.get('senha') }); raiz.replaceChildren(); void atualizar(true); } catch (falha) { erro.textContent = falha.message; erro.hidden = false; botao.disabled = false; }
    },
  }, e('img', { src: '/marca.svg', alt: 'Ortus' }), e('h1', {}, 'Envios'), e('p', { class: 'miudo' }, 'Entre com o login da equipe, o mesmo do develop e do staging.'),
  e('label', { class: 'campo' }, 'E-mail', e('input', { name: 'email', type: 'email', autocomplete: 'username', required: true, autofocus: true })),
  e('label', { class: 'campo' }, 'Senha', e('input', { name: 'senha', type: 'password', autocomplete: 'current-password', required: true })),
  erro, e('button', { class: 'botao principal largo' }, 'Entrar'))));
}

void atualizar(true);
