// Navegador de verdade (Chrome ou Edge já instalado) para os testes de tela.
// Variável NAVEGADOR: caminho do executável, se ele não estiver nos lugares de sempre.
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { APP, SENHA } from './util.mjs';

const LUGARES = [
  process.env.NAVEGADOR,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

export const COMPUTADOR = { width: 1366, height: 820 };
export const CELULAR = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

export async function abrirNavegador() {
  const executavel = LUGARES.find((lugar) => fs.existsSync(lugar));
  if (!executavel) throw new Error('Nenhum Chrome ou Edge encontrado. Informe o caminho em NAVEGADOR.');
  return puppeteer.launch({
    executablePath: executavel,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=pt-BR', '--window-size=1366,820'],
    defaultViewport: COMPUTADOR,
  });
}

export const esperar = (ms) => new Promise((seguir) => setTimeout(seguir, ms));

/** Espera a condição (função assíncrona) ficar verdadeira. Devolve o valor, ou null se o tempo acabar. */
export async function ate(condicao, { tempo = 12000, passo = 150 } = {}) {
  const fimEm = Date.now() + tempo;
  for (;;) {
    const valor = await condicao().catch(() => null);
    if (valor) return valor;
    if (Date.now() > fimEm) return null;
    await esperar(passo);
  }
}

/** Uma pessoa logada, numa janela só dela (cookies separados), entrando pela tela de login. */
export async function pessoa(navegador, email, { janela = COMPUTADOR, fuso = 'America/Sao_Paulo' } = {}) {
  const contexto = await navegador.createBrowserContext();
  const pagina = await contexto.newPage();
  await pagina.setViewport(janela);
  await pagina.emulateTimezone(fuso);
  const erros = [];
  pagina.on('pageerror', (e) => erros.push(String(e?.message || e)));
  // Sair da página com uma janela preenchida pergunta antes. Aqui a resposta é sempre sair; quem prova a pergunta conta por `perguntas`.
  const perguntas = [];
  pagina.on('dialog', (d) => { if (d.type() !== 'beforeunload') return; perguntas.push(pagina.url()); d.accept().catch(() => undefined); });
  await pagina.goto(`${APP}/login`, { waitUntil: 'domcontentloaded' });
  await pagina.waitForSelector('input[type=email]');
  // O aviso de cookies fica por cima dos botões de baixo. Quem prova o próprio aviso apaga esta resposta.
  await pagina.evaluate(() => localStorage.setItem('ortus_cookie_consent', JSON.stringify({ level: 'essential', accepted_at: new Date().toISOString() })));
  // O formulário só responde depois de o React assumir a página.
  await ate(async () => pagina.$eval('input[type=email]', (el) => Object.keys(el).some((k) => k.startsWith('__reactProps'))));
  await pagina.type('input[type=email]', email);
  await pagina.type('input[type=password]', SENHA);
  await pagina.keyboard.press('Enter');
  const entrou = await ate(async () => !new URL(pagina.url()).pathname.startsWith('/login'), { tempo: 20000 });
  if (!entrou) throw new Error(`${email} não entrou: ${(await texto(pagina)).slice(0, 200)}`);
  return { pagina, contexto, erros, perguntas, email, fechar: () => contexto.close() };
}

export const texto = (pagina) => pagina.evaluate(() => document.body.innerText);

/** Espera um trecho de texto (ou expressão) aparecer na tela. */
export async function aparece(pagina, trecho, opcoes) {
  const regra = trecho instanceof RegExp ? trecho : null;
  return Boolean(await ate(async () => {
    const t = await texto(pagina);
    return regra ? regra.test(t) : t.includes(trecho);
  }, opcoes));
}

/** Clica no botão, link ou aba visível com aquele rótulo (texto ou aria-label). */
export async function clicar(pagina, rotulo, { seletor = 'button, a, [role=button], [role=tab], [role=option], label', exato = true, tempo = 8000 } = {}) {
  const alvo = await ate(async () => {
    const achado = await pagina.evaluateHandle((r, s, ex) => {
      const limpo = (v) => (v || '').replace(/\s+/g, ' ').trim();
      const serve = (v) => (ex ? limpo(v) === r : limpo(v).includes(r));
      return [...document.querySelectorAll(s)].find((el) => {
        const caixa = el.getBoundingClientRect();
        if (!caixa.width || !caixa.height || el.disabled) return false;
        return serve(el.getAttribute('aria-label')) || serve(el.innerText);
      }) || null;
    }, rotulo, seletor, exato);
    const elemento = achado.asElement();
    return elemento || null;
  }, { tempo });
  if (!alvo) throw new Error(`não achei "${rotulo}" para clicar em ${pagina.url()}`);
  await alvo.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await alvo.click().catch(() => alvo.evaluate((el) => el.click()));
  return alvo;
}

/** Escolhe a unidade na tela /selecao, como a pessoa faz depois do login. */
export async function escolherUnidade(pagina, nome) {
  await irPara(pagina, '/selecao');
  await clicar(pagina, nome, { exato: false, seletor: 'button' });
  await ate(async () => !new URL(pagina.url()).pathname.startsWith('/selecao'));
}

export async function irPara(pagina, caminho) {
  await pagina.goto(`${APP}${caminho}`, { waitUntil: 'domcontentloaded' });
}
