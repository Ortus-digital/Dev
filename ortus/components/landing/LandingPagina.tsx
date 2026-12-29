'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { preload } from 'react-dom';
import Image from 'next/image';
import Link from 'next/link';
import { ArrowRight, ArrowUp, ArrowUpRight, Menu, Minus, Plus, Search, X } from 'lucide-react';
import { reais } from '@/lib/assinaturas';
import { numerosSuporte } from '@/lib/suporte';
import s from './LandingPagina.module.css';
import c from './LandingCapa.module.css';
import { CONTATO_EMAIL } from './conteudo';
import LandingPlanos from './LandingPlanos';
import ClinicasCapa from './ClinicasCapa';
import LandingAgenda from './LandingAgenda';
import LandingProntuario, { etapas } from './LandingProntuario';

const secoes = [
  ['Recursos', '#catalogo'],
  ['Como funciona', '#demonstracao'],
  ['Planos', '#precos'],
  ['Dúvidas', '#faq'],
  ['Contato', '#contato'],
];

const perguntas = [
  ['Já uso outro sistema. Como faço a migração?', 'Antes de contratar, confirme com o atendimento quais dados podem ser importados e em quais formatos.'],
  ['Quem tem acesso aos dados dos pacientes?', 'A clínica define as permissões de cada profissional por módulo. Consulte a Política de Privacidade no rodapé para saber como os dados são tratados.'],
  ['Onde encontro suporte?', 'Dentro da Ortus, abra Ajuda para consultar os guias ou enviar um relato à equipe.'],
  ['Posso usar a Ortus se atendo sozinho?', 'Sim. Compare o número de profissionais e os recursos de cada plano para escolher o que cabe na sua rotina.'],
  ['Como faço para cadastrar minha clínica?', 'Escolha um plano e informe os dados da clínica e do responsável na assinatura. A conta de administrador é criada após a confirmação do pagamento.'],
  ['Quais são as formas de pagamento?', 'Você pode pagar a mensalidade por Pix ou cartão. Os dados de pagamento são preenchidos na página do provedor.'],
  ['Já tenho uma conta. Como acesso o sistema?', 'Use o botão Entrar no topo da página. Se precisar de uma nova senha, selecione a opção de recuperação na tela de login.'],
];

const denteOrtus = 'M80 113C76.6 113 73.6 110.5 70.9 110.5C66.4 110.5 62 115.4 62 120.4C62 125.5 65 127.4 65 134.5C65 142.6 67.2 148.5 71.3 148.5C77 148.5 75.2 135 80 135C84.8 135 83 148.5 88.7 148.5C92.8 148.5 95 142.6 95 134.5C95 127.4 98 125.5 98 120.4C98 115.4 93.6 110.5 89.1 110.5C86.4 110.5 83.4 113 80 113Z';

function SimboloOrtus() {
  return (
    <>
      <path fillRule="evenodd" d="M80 50C33 50 0 83 0 129.5S33 209 80 209S160 176 160 129.5S127 50 80 50ZM80 84C106 84 123.5 102.5 123.5 129.5S106 175 80 175S36.5 156.5 36.5 129.5S54 84 80 84Z"/>
      <path d={denteOrtus}/>
    </>
  );
}

function Marca() {
  const id = useId();
  // Amostras subpixel para suavizar o desenho em telas de baixa densidade.
  const deslocamentos = [-1.8, -0.6, 0.6, 1.8];
  return (
    <a href="#inicio" aria-label="Início da Ortus">
      <svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" className={s.marca} shapeRendering="geometricPrecision" viewBox="-1 -1 608 211" fill="#174DFF">
        <defs>
          <g id={id}>
            <SimboloOrtus />
            <path d="M149 209V182.6C160.1 168.4 166.5 150.2 166.5 129.5C166.5 113.1 162.5 98.3 155.9 85.9C166 65.1 185.9 54 214 54C223.2 54 231 55 237.5 56.8V97C232.5 91.2 224.8 88 214 88C194.1 88 185 99.5 185 126.5V209Z"/>
            <path d="M244 0H280V54H324.5V88H280V147.5C280 166 288.6 175 305.5 175C317.4 175 325.1 169.6 328.1 159.9C331.3 173.6 338 185.7 347.5 194.7C337.5 204.2 323.5 209 304 209C264 209 244 187.5 244 147.5Z"/>
            <path d="M331 54H367V134.5C367 160.5 379.5 175 404.5 175S442 160.5 442 134.5V54H478V134.5C478 182.5 449.5 209 404.5 209S331 182.5 331 134.5Z"/>
            <path d="M602.5 97H567C565.6 86.8 556.5 81 542.5 81C528.5 81 520 87.5 520 97.5C520 124.5 606 97 606 158.5C606 188.5 581.5 208 543.5 208C506.5 208 482 189.5 480 159.5H517C517.8 170.7 527.5 176.5 543.5 176.5C560.5 176.5 570 170.5 570 159.5C570 131.5 484.5 160.5 484.5 99C484.5 69.5 507.5 49.5 542.5 49.5C577.5 49.5 600.5 67.5 602.5 97Z"/>
          </g>
        </defs>
        <use className={s.vetor} href={`#${id}`} />
        <g className={s.suavizado}>
          {deslocamentos.flatMap(x => deslocamentos.map(y => (
            <use key={`${x}:${y}`} href={`#${id}`} x={x} y={y} />
          )))}
        </g>
      </svg>
    </a>
  );
}

function Inicio({ selecionarEtapa }: { selecionarEtapa: (indice: number) => void }) {
  const topo = useRef<HTMLElement>(null);
  const [compacto, setCompacto] = useState(false);
  useEffect(() => {
    const capa = topo.current?.parentElement;
    if (!capa) return;
    const observer = new IntersectionObserver(([entry]) => {
      setCompacto(!entry.isIntersecting);
    }, { rootMargin: '-100px 0px 0px' });
    observer.observe(capa);
    return () => observer.disconnect();
  }, []);

  const [menu, setMenu] = useState(false);
  const [busca, setBusca] = useState('');
  const dialogo = useRef<HTMLDialogElement>(null);
  const pesquisar = () => {
    setMenu(false);
    setBusca('');
    dialogo.current?.showModal();
  };
  const opcoes = [
    ['Agenda', '#demonstracao', 'próximas consultas horários'], ['Prontuário digital', '#sobre'], ['Planos', '#precos', 'preços'],
    ...secoes.filter(([, href]) => href !== '#precos'),
    ...etapas.map(({ titulo }) => [titulo, '#sobre']),
    ['Pacientes sem retorno', '#trabalhos', 'faltas remarcação avaliação orçamento parado'],
    ['Taxas e repasses', '#detalhes', 'gestão da clínica calculadora maquininha comissão'],
    ['Orçamentos aprovados', '#simulador', 'simulador'], ['Entrar', '/login'],
    ...grupos.map(([nome, descricao]) => [nome, '#catalogo', descricao]),
  ];
  const normalizar = (valor: string) => valor.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const termo = normalizar(busca);
  const resultados = termo
    ? opcoes.filter(([nome, , termos]) => normalizar(`${nome} ${termos || ''}`).includes(termo))
    : opcoes.slice(0, 3);

  return (
    <div>
      <header ref={topo} className={s.topo} hidden={!compacto} onKeyDown={e => { if (e.key === 'Escape') setMenu(false); }}>
        <div className={s.recorteLogo}>
          <Marca />
        </div>
        <nav id="secoes-ortus" aria-label="Navegação principal" className={menu ? s.aberto : undefined}>
          {secoes.map(([nome, href]) => <a key={href} href={href} onClick={() => setMenu(false)}>{nome}</a>)}
        </nav>
        <div className={s.acoes}>
          <button aria-label="Pesquisar na página" onClick={pesquisar}><Search size={20} /></button>
          <Link href="/login">Entrar</Link>
          <a className={s.botao} href="#precos">Ver planos <ArrowUpRight size={19} /></a>
          <button className={s.menu} aria-label={menu ? 'Fechar menu' : 'Abrir menu'} aria-expanded={menu} aria-controls="secoes-ortus" onClick={() => setMenu(!menu)}>
            {menu ? <X /> : <Menu />}
          </button>
        </div>
        {compacto && <a className={s.voltar} data-dev={process.env.NODE_ENV === 'development'} aria-label="Voltar ao topo" href="#inicio" onClick={() => setMenu(false)}><ArrowUp /></a>}
      </header>
      <Capa verAnamnese={() => selecionarEtapa(0)} pesquisar={pesquisar} />
      <dialog className={s.busca} ref={dialogo} aria-label="Pesquisar na página"
        onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <div>
          <div className={s.campoBusca}>
            <Search size={18} />
            <input aria-label="Buscar seção" role="searchbox" autoComplete="off" placeholder="Pesquisar na Ortus"
              value={busca} onChange={e => setBusca(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') dialogo.current?.querySelector('a')?.click();
              }} />
            <button type="button" aria-label="Fechar busca" onClick={() => dialogo.current?.close()}><X size={18} /></button>
          </div>
          <div className={s.resultados} key={termo}>
            {resultados.map(([nome, href]) => (
              <a key={nome} href={href} onClick={() => {
                const grupo = grupos.findIndex(([titulo]) => titulo === nome);
                if (grupo >= 0) {
                  const item = document.querySelectorAll<HTMLDetailsElement>('#catalogo details')[grupo];
                  if (item) item.open = true;
                }
                const indice = etapas.findIndex(item => item.titulo === nome);
                if (indice >= 0) selecionarEtapa(indice);
                dialogo.current?.close();
              }}>
                {nome}<ArrowUpRight size={15} />
              </a>
            ))}
            {!resultados.length && <p role="status">Nenhum resultado</p>}
          </div>
        </div>
      </dialog>
    </div>
  );
}

function SetaDiagonal() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5.5 17.5 18 5M6 5h12v12" />
    </svg>
  );
}

function NavegacaoCapa({ pesquisar }: { pesquisar: () => void }) {
  const [menu, setMenu] = useState(false);
  return (
    <header className={c.cabecalho} onKeyDown={e => { if (e.key === 'Escape') setMenu(false); }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false); }}>
      <a className={c.logo} href="#inicio" aria-label="Início da Ortus" onClick={() => setMenu(false)}>
        <Image src="/landing/marca/ortus.svg" width={112} height={39} alt="Ortus" unoptimized />
      </a>
      <div className={c.acoes}>
        <svg className={c.canto} viewBox="0 0 579 119" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 0 Q22 0 35 19 L65 64 Q78 83 102 83 H543 Q579 83 579 119 H581 V-2 H0Z" />
        </svg>
        <button type="button" className={c.pesquisa} aria-label="Pesquisar na página" onClick={() => { setMenu(false); pesquisar(); }}>
          <Search size={18} strokeWidth={1.7} />
        </button>
        <Link href="/login">Entrar</Link>
        <a className={c.planos} href="#precos">Ver planos <SetaDiagonal /></a>
        <button type="button" className={c.menu} aria-expanded={menu} aria-controls="menu-capa"
          aria-label={menu ? 'Fechar menu' : 'Abrir menu'} onClick={() => setMenu(!menu)}>
          {menu ? <X /> : <Menu />}
        </button>
      </div>
      <nav id="menu-capa" aria-label="Navegação inicial" data-aberto={menu} onClick={() => setMenu(false)}>
        <a href="#inicio" aria-current="location">Início</a>
        <a href="#catalogo">Recursos</a>
        <a href="#demonstracao">Como funciona</a>
        <a href="#faq">Dúvidas</a>
        <button type="button" className={c.buscarMenu} onClick={pesquisar}>Pesquisar</button>
        <a className={c.atalho} href="#precos">Ver planos</a>
      </nav>
    </header>
  );
}

function Capa({ verAnamnese, pesquisar }: { verAnamnese: () => void; pesquisar: () => void }) {
  preload('/landing/marca/instrumentos.webp', { as: 'image', fetchPriority: 'high' });
  return (
    <section className={c.capa} aria-label="Gestão odontológica">
      <div className={c.quadro}>
        <ClinicasCapa />
        <div className={c.fundo} aria-hidden="true">
          <div className={c.foto} />
        </div>
        <NavegacaoCapa pesquisar={pesquisar} />
        <div className={c.chamada}>
          <h1>A gente organiza.<br />Você faz sorrir.</h1>
          <a href="#demonstracao" className={c.conhecer}>Conhecer a Ortus<span><SetaDiagonal /></span></a>
        </div>
        <article className={c.cartao}>
          <h2>Anamnese por link</h2>
          <p>O paciente responde pelo celular. As respostas ficam no prontuário.</p>
          <a href="#sobre" onClick={verAnamnese}>Ver no prontuário <SetaDiagonal /></a>
        </article>
      </div>
    </section>
  );
}

const casos = [
  ['Orçamento parado', 'Ana Costa', 'Sem resposta há 7 dias', 'R$ 2.400', 'Oi, Ana! Ficou alguma dúvida sobre o orçamento? Posso explicar as opções de pagamento.'],
  ['Falta sem remarcação', 'Lucas Reis', 'Faltou há 2 dias', 'Retorno', 'Oi, Lucas! Podemos remarcar sua consulta? Qual dia fica melhor para você?'],
  ['Avaliação sem orçamento', 'Sofia Lima', 'Avaliação há 3 dias', 'Avaliação', 'Oi, Sofia! Posso enviar o plano de tratamento e o orçamento da sua avaliação?'],
];

function Oportunidades() {
  const [indice, mudar] = useState(0);
  const [, nome, motivo, valor, mensagem] = casos[indice];
  return (
    <section className={s.chances} id="trabalhos">
      <div className={s.textoSecao}>
        <h2 id="problema">Pacientes sem retorno</h2>
        <div className={s.escolhas} role="group" aria-label="Motivo do contato">
          {casos.map(([titulo], i) => (
            <button key={titulo} aria-pressed={indice === i} aria-controls="contato-paciente"
              onClick={() => mudar(i)}>{titulo}</button>
          ))}
        </div>
      </div>
      <div className={s.pilha}>
        <Image className={s.escova} src="/landing/marca/escova.webp" alt="" width={1536} height={1024} unoptimized />
        <article id="contato-paciente" aria-live="polite" aria-atomic="true">
          <div className={s.resumo}>
            <span className={s.avatar} style={{ backgroundPosition: `${indice * 50}% center` }} />
            <h3>{nome}</h3>
            <p>{motivo}</p>
            <strong>{valor}</strong>
          </div>
          <div key={indice} className={s.balao}>{mensagem}</div>
        </article>
      </div>
    </section>
  );
}

function Detalhes() {
  const [taxa, editar] = useState(4);
  return (
    <section className={s.detalhes} id="detalhes">
      <h2>Gestão da clínica</h2>
      <div className={s.mosaico}>
        <article>
          <span className={s.etiqueta}>Taxa da maquininha</span>
          <h3>R$&nbsp;1.200 em 12 vezes</h3>
          <label>Taxa total <b>{taxa.toLocaleString('pt-BR')}%</b>
            <input type="range" min="0" max="20" step="0.5" value={taxa} onChange={e => editar(Number(e.target.value))} />
          </label>
          <output>{reais(120000 - taxa * 1200)}</output>
          <p>Valor líquido</p>
        </article>
        <article><div><h3>Repasse por profissional</h3><p>Calcule a comissão sobre o valor líquido.</p></div></article>
        <article><div><h3>Próteses no laboratório</h3><p>Acompanhe a produção, as provas e os ajustes.</p></div></article>
        <article><div><h3>Chamadas na recepção</h3><p>Chame pelo nome ou pela senha na TV da sala de espera.</p></div></article>
      </div>
    </section>
  );
}

const grupos = [
  ['Recepção e agenda', 'Encaixes, confirmações, lembretes e chamadas na TV da sala de espera.'],
  ['Prontuário e documentos', 'Anamnese por link, odontograma, fotos, documentos e histórico de tratamentos.'],
  ['Orçamentos e retornos', 'Acompanhe propostas em aberto, registre o contato e defina quando ligar de novo.'],
  ['Próteses e laboratório', 'Registre a cor, a posição e as observações de cada pedido. Acompanhe as etapas até a entrega.'],
  ['Financeiro e equipe', 'Confira débitos por paciente, taxas, comissões e permissões por profissional.'],
  ['Relatórios', 'Veja faltas, ocupação da agenda, faturamento e pacientes inativos.'],
];

function Lista({ itens }: { itens: string[][] }) {
  return <div>{itens.map(([titulo, texto]) => (
    <details key={titulo}><summary>{titulo}<Plus /></summary><p>{texto}</p></details>
  ))}</div>;
}

function Simulador() {
  const [quantidade, definir] = useState(3);
  return (
    <section className={s.resultado} id="simulador">
      <div>
        <h2>Orçamentos aprovados</h2>
        <p>R$ 800 por orçamento</p>
      </div>
      <div className={s.contador}>
        <div>
          <button aria-label="Diminuir quantidade" disabled={!quantidade} onClick={() => definir(quantidade - 1)}><Minus /></button>
          <b>{quantidade} {quantidade === 1 ? 'orçamento' : 'orçamentos'}</b>
          <button aria-label="Aumentar quantidade" disabled={quantidade >= 99} onClick={() => definir(quantidade + 1)}><Plus /></button>
        </div>
        <output aria-live="polite">{reais(quantidade * 80000)}</output>
      </div>
    </section>
  );
}

export default function LandingPagina() {
  const suporte = numerosSuporte();
  const [etapa, selecionarEtapa] = useState(1);
  const principal = useRef<HTMLElement>(null);
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      for (const item of entries) {
        if (!item.isIntersecting) continue;
        item.target.classList.add(s.entrou);
        observer.unobserve(item.target);
      }
    });
    principal.current?.querySelectorAll('section').forEach(section => observer.observe(section));
    return () => observer.disconnect();
  }, []);

  return (
    <div id="inicio" className={s.pagina}>
      <div className={s.abertura} aria-hidden="true">
        <svg viewBox="-2 47.5 164 164" fill="currentColor">
          <SimboloOrtus />
        </svg>
      </div>
      <Inicio selecionarEtapa={selecionarEtapa} />
      <main className={s.limite} ref={principal}>
        <LandingAgenda />
        <Oportunidades />
        <LandingProntuario selecionada={etapa} selecionar={selecionarEtapa} />
        <Detalhes />
        <section id="catalogo" className={s.faq}>
          <h2 id="recursos">Recursos</h2>
          <Lista itens={grupos} />
        </section>
        <Simulador />
        <LandingPlanos />
        <section id="faq" className={s.faq}>
          <h2 id="duvidas">Dúvidas frequentes</h2>
          <Lista itens={perguntas} />
        </section>
        <section className={s.convite}>
          <div>
            <h2>Comece com a Ortus</h2>
            <Link href="/checkout" className={s.botao}>Cadastrar clínica <ArrowUpRight size={19} /></Link>
          </div>
        </section>
      </main>
      <footer id="contato" className={s.rodape}>
        <div><Marca /><p>Gestão odontológica para consultórios e clínicas.</p></div>
        <div><strong>Produto</strong><a href="#demonstracao">Como funciona</a><a href="#catalogo">Recursos</a><a href="#precos">Planos</a></div>
        <div><strong>Atendimento</strong><a href="#faq">Dúvidas frequentes</a>
          <a href={`mailto:${CONTATO_EMAIL}`}>{CONTATO_EMAIL}</a>
          {suporte.map(numero => <a key={numero.digitos} href={`https://wa.me/${numero.digitos}`}>WhatsApp {numero.exibicao}</a>)}
          <Link href="/login">Entrar na Ortus</Link>
        </div>
        <div><strong>Legal</strong><Link href="/privacidade">Privacidade</Link><Link href="/termos">Termos de uso</Link></div>
        <small>© {new Date().getFullYear()} Ortus Digital · Recode Systems Ltda.</small>
      </footer>
    </div>
  );
}
