'use client';

import { useEffect, useRef, useState, type KeyboardEvent as TeclaReact, type RefObject } from 'react';

/** Aviso que sobe pela tela quando um campo sem digitação muda (lista, calendário, hora). O Modal escuta. */
export const CAMPO_MUDOU = 'ortus:campo-mudou';

export function avisarMudanca(elemento: HTMLElement | null) {
  elemento?.dispatchEvent(new CustomEvent(CAMPO_MUDOU, { bubbles: true }));
}

/** ESC fecha só o que está por cima (lista, calendário, aviso) e não chega ao popup que está embaixo. */
export function useFecharComEsc(aberto: boolean, fechar: () => void) {
  const atual = useRef(fechar);
  useEffect(() => { atual.current = fechar; });
  useEffect(() => {
    if (!aberto) return;
    const tecla = (evento: KeyboardEvent) => {
      if (evento.key !== 'Escape') return;
      evento.stopImmediatePropagation();
      atual.current();
    };
    // Na descida do evento: roda antes do ouvinte do Modal, que espera a subida.
    window.addEventListener('keydown', tecla, true);
    return () => window.removeEventListener('keydown', tecla, true);
  }, [aberto]);
}

/**
 * Uma janela (popup, aviso) ou uma lista (opções, calendário, menu) aberta. A janela segura o foco: quem usa o
 * teclado ou o leitor de tela não anda pela tela de trás. A lista só segura quem entrou nela.
 */
type Camada = {
  raiz: HTMLElement;
  janela: boolean;
  /** Quem abriu: recebe o foco de volta. */
  origem: HTMLElement | null;
  /** O último lugar com o foco aqui dentro. */
  ultimo: HTMLElement | null;
};

/** As abertas agora, da primeira à de cima. */
const abertas: Camada[] = [];
/** Também as que já fecharam: quem abriu uma janela pode ter sumido com o menu ou com a janela em que estava. */
const camadaDaRaiz = new WeakMap<Element, Camada>();

const FOCAVEIS = 'a[href], button, input, select, textarea, summary, iframe, audio[controls], video[controls], [contenteditable="true"], [tabindex]';
const CAMPOS_DE_TEXTO = 'input:not([type="checkbox"], [type="radio"], [type="file"], [type="button"]), textarea, [contenteditable="true"]';
const CAMPOS = `${CAMPOS_DE_TEXTO}, select, button[aria-haspopup="listbox"]`;

function recebeFoco(el: HTMLElement): boolean {
  return !el.matches(':disabled') && (el.tabIndex >= 0 || el.isContentEditable)
    && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
}

const focaveis = (raiz: HTMLElement) => [...raiz.querySelectorAll<HTMLElement>(FOCAVEIS)].filter(recebeFoco);

/** No celular, campo com foco abre o teclado por cima da tela: ali só a pessoa escolhe quando. */
const noToque = () => window.matchMedia('(pointer: coarse)').matches;

function focoAtual(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const el = document.activeElement;
  return el instanceof HTMLElement && el !== document.body ? el : null;
}

function darFoco(el: HTMLElement | null | undefined): boolean {
  if (!el?.isConnected || (noToque() && el.matches(CAMPOS_DE_TEXTO))) return false;
  // Sem rolar: a tela de trás fica onde estava.
  el.focus({ preventScroll: true });
  return document.activeElement === el;
}

/** Tab e Shift+Tab dão a volta na camada de cima. No meio dela quem anda é o navegador. */
function aoTab(evento: KeyboardEvent) {
  if (evento.key !== 'Tab' || evento.defaultPrevented || evento.altKey || evento.ctrlKey || evento.metaKey) return;
  const atual = focoAtual();
  const camada = [...abertas].reverse().find((c) => c.janela || c.raiz.contains(atual));
  if (!camada) return;
  const dentro = atual !== null && camada.raiz.contains(atual);
  // O botão que estava com o foco foi desligado (Salvar, enquanto grava): segue de onde ele está, e não do começo.
  const onde = dentro ? atual : camada.ultimo?.isConnected ? camada.ultimo : camada.raiz;
  const depois = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const lista = focaveis(camada.raiz);
  const proximo = evento.shiftKey ? lista.filter((el) => depois(el, onde)).pop() : lista.find((el) => depois(onde, el));
  if (proximo && dentro && atual !== camada.raiz) return;
  evento.preventDefault();
  (proximo ?? (evento.shiftKey ? lista[lista.length - 1] : lista[0]) ?? camada.raiz).focus();
}

/**
 * O Voltar do celular fecha o que está por cima, como o Esc, em vez de trocar a tela de trás: o que a pessoa escrevia na
 * janela sumia sem pergunta. Navegador que não deixa segurar a volta, e quem volta de novo sem tocar em nada, saem como
 * antes.
 */
function aoVoltar(evento: Event) {
  if ((evento as Event & { navigationType?: string }).navigationType !== 'traverse' || !evento.cancelable) return;
  if (!abertas.some((c) => c.janela)) return;
  evento.preventDefault();
  // De onde está o foco, e não direto da janela do navegador: só assim quem está por cima responde antes (useFecharComEsc).
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}
const navegacao = () => (window as Window & { navigation?: EventTarget }).navigation;

/** O foco entra na janela. No computador, no primeiro campo, se ele estiver à vista. */
function entrar(raiz: HTMLElement) {
  darFoco(raiz);
  if (noToque()) return;
  // Só depois da tecla que abriu: com o foco já no campo, aquele mesmo Enter cairia nele.
  window.setTimeout(() => {
    if (document.activeElement !== raiz) return;
    const campo = [...raiz.querySelectorAll<HTMLElement>(CAMPOS)].find(recebeFoco);
    if (!campo) return;
    const caixa = raiz.getBoundingClientRect();
    const dele = campo.getBoundingClientRect();
    if (dele.top >= caixa.top && dele.bottom <= caixa.bottom) darFoco(campo);
  }, 0);
}

/** Põe o foco no começo da janela: quem saiu dela por onde o Tab não avisa (um PDF aberto dentro) volta por aqui. */
export function voltarAoComeco(raiz: HTMLElement | null) {
  if (raiz) focaveis(raiz)[0]?.focus();
}

/** A camada em que o elemento está ou estava: some da tela junto, mas continua pendurado nela. */
function camadaDe(el: HTMLElement | null): Camada | undefined {
  const raiz = el?.closest('[data-camada]');
  return raiz ? camadaDaRaiz.get(raiz) : undefined;
}

/** Quem está com o foco ou, se ele se perdeu (o Salvar se desliga enquanto grava), o último da janela de cima. */
function quemAbre(): HTMLElement | null {
  return focoAtual() ?? abertas[abertas.length - 1]?.ultimo ?? null;
}

function abrirCamada(raiz: HTMLElement, janela: boolean, origem: HTMLElement | null): Camada {
  const camada: Camada = { raiz, janela, origem: raiz.contains(origem) ? null : origem, ultimo: null };
  raiz.dataset.camada = '';
  camadaDaRaiz.set(raiz, camada);
  if (!abertas.length) {
    window.addEventListener('keydown', aoTab);
    navegacao()?.addEventListener('navigate', aoVoltar);
  }
  abertas.push(camada);
  return camada;
}

function fecharCamada(camada: Camada) {
  abertas.splice(abertas.indexOf(camada), 1);
  if (!abertas.length) {
    window.removeEventListener('keydown', aoTab);
    navegacao()?.removeEventListener('navigate', aoVoltar);
  }
  // Outra janela, ou o campo em que a pessoa já clicou, está com o foco: fica com ele.
  const atual = focoAtual();
  if (atual && !camada.raiz.contains(atual)) return;
  // Quem abriu pode ter fechado também (item de menu, janela de baixo): volta para quem abriu aquela.
  let alvo = camada.origem;
  const vistas = new Set([camada]);
  for (let dona = camadaDe(alvo); dona && !abertas.includes(dona) && !vistas.has(dona); dona = camadaDe(alvo)) {
    vistas.add(dona);
    alvo = dona.origem;
  }
  const embaixo = abertas.filter((c) => c.janela).pop();
  if ((!embaixo || embaixo.raiz.contains(alvo)) && darFoco(alvo)) return;
  // Quem abriu sumiu ou está desligado: o foco fica na janela de baixo, não na tela atrás dela.
  if (embaixo && !darFoco(embaixo.ultimo)) darFoco(embaixo.raiz);
}

/**
 * Prende o foco enquanto a camada está aberta e o devolve a quem abriu quando ela fecha. A janela recebe o foco ao
 * abrir (`raiz` com `tabIndex={-1}`), a não ser que a tela já tenha escolhido um campo com `autoFocus`; na lista,
 * quem abre é que entra. `origem` só quando o botão que abre é conhecido.
 */
export function useCamada(aberta: boolean, raiz: RefObject<HTMLElement | null>, { janela = true, origem }: { janela?: boolean; origem?: RefObject<HTMLElement | null> } = {}) {
  // Quem estava com o foco na hora de abrir. No efeito é tarde: com `autoFocus` ele já está no campo da janela.
  const [abertura, setAbertura] = useState<{ aberta: boolean; foco: HTMLElement | null }>({ aberta: false, foco: null });
  if (abertura.aberta !== aberta) setAbertura({ aberta, foco: aberta ? quemAbre() : abertura.foco });
  const { foco } = abertura;
  const ultimo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = raiz.current;
    if (!aberta || !el) return;
    const camada = abrirCamada(el, janela, origem?.current ?? foco);
    const guardar = (evento: FocusEvent) => { if (evento.target instanceof HTMLElement) camada.ultimo = evento.target; };
    el.addEventListener('focusin', guardar);
    if (el.contains(focoAtual())) camada.ultimo = focoAtual();
    else if (janela && !(el.contains(ultimo.current) && darFoco(ultimo.current))) entrar(el);
    return () => {
      el.removeEventListener('focusin', guardar);
      ultimo.current = camada.ultimo;
      fecharCamada(camada);
    };
  }, [aberta, raiz, janela, origem, foco]);
}

/** O foco entra na lista: na opção escolhida, no campo dela ou na primeira opção. */
export function entrarNaLista(lista: HTMLElement | null) {
  (lista?.querySelector<HTMLElement>('[aria-selected="true"], [aria-current="date"], input') ?? lista?.querySelector<HTMLElement>('button'))?.focus();
}

/**
 * Lista, calendário ou menu que um botão abre. Aberta pelo teclado, o foco entra nela; com o mouse ele fica onde
 * estava, para quem prefere digitar no campo. Ao fechar, volta para o botão: devolvido ao campo, abriria o teclado do
 * celular. Devolve a marca que o clique do botão preenche (`evento.detail === 0` é teclado).
 */
export function useLista(aberta: boolean, lista: RefObject<HTMLElement | null>, botao: RefObject<HTMLElement | null>) {
  const peloTeclado = useRef(false);
  useCamada(aberta, lista, { janela: false, origem: botao });
  useEffect(() => { if (aberta && peloTeclado.current) entrarNaLista(lista.current); }, [aberta, lista]);
  return peloTeclado;
}

/** Setas andam pelos botões de uma lista aberta; do campo de busca, a seta para baixo entra nela. */
export function andarComSetas(evento: TeclaReact<HTMLElement>) {
  const passo = evento.key === 'ArrowDown' ? 1 : evento.key === 'ArrowUp' ? -1 : 0;
  if (!passo) return;
  const itens = [...evento.currentTarget.querySelectorAll<HTMLElement>('button')].filter(recebeFoco);
  if (!itens.length) return;
  evento.preventDefault();
  const i = itens.indexOf(document.activeElement as HTMLElement);
  itens[i < 0 ? (passo > 0 ? 0 : itens.length - 1) : (i + passo + itens.length) % itens.length].focus();
}
