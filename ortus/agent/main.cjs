'use strict';

const path = require('node:path');
const { app, Tray, Menu, nativeImage, shell, dialog } = require('electron');
const { criarAgente } = require('./lib/agente.cjs');

// Uma instância só: abrir pelo atalho ou pelo protocolo or_reusar a que já está no tray.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

const desenvolvimento = !app.isPackaged;
const RAIZ = path.join(__dirname, '..');
const gatewayScript = desenvolvimento
  ? path.join(RAIZ, 'services', 'whatsapp', 'server.mjs')
  : path.join(process.resourcesPath, 'whatsapp', 'server.mjs');
app.setName('Ortus WhatsApp');
const dados = process.env.ORTUS_AGENTE_DATA || path.join(app.getPath('appData'), 'Ortus WhatsApp');
const log = (...partes) => console.log(`[${new Date().toISOString()}]`, ...partes);

let agente = null;
let tray = null;

function linkDosArgumentos(lista) {
  return (lista || []).find((a) => /^ortus-whatsapp:\/\//i.test(String(a || ''))) || '';
}

async function processarLink(link) {
  if (!link || !agente) return;
  try {
    const url = new URL(link);
    const codigo = url.searchParams.get('codigo') || '';
    const servidor = url.searchParams.get('servidor') || '';
    if (!codigo || !servidor) return;
    await agente.parear({ codigo, servidor });
    log(`pareado com ${servidor} (clínica ${agente.status().clinicaId})`);
    atualizarMenu();
  } catch (err) {
    log('falha ao parear pelo link:', err instanceof Error ? err.message : err);
  }
}

function abrirNoOrtus() {
  const base = String(agente?.status()?.servidor || 'https://ortus.digital').replace(/\/$/, '');
  void shell.openExternal(`${base}/whatsapp`);
}

function atualizarMenu() {
  if (!tray) return;
  const s = agente ? agente.status() : { pareado: false };
  tray.setToolTip(s.pareado ? `Ortus WhatsApp · ${s.clinicaNome || s.clinicaId || 'conectado'}` : 'Ortus WhatsApp · aguardando o site');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: s.pareado ? `Clínica: ${s.clinicaNome || s.clinicaId}` : 'Aguardando conexão pelo site do Ortus', enabled: false },
    { label: s.erro ? `Aviso: ${s.erro}` : 'Auxiliar do WhatsApp ativo', enabled: false },
    { type: 'separator' },
    { label: 'Abrir WhatsApp no Ortus', click: abrirNoOrtus },
    { type: 'separator' },
    { label: 'Sair', click: () => app.quit() },
  ]));
}

app.on('second-instance', (_evento, argv) => {
  const link = linkDosArgumentos(argv);
  if (link) void processarLink(link);
  else abrirNoOrtus();
});

app.on('open-url', (evento, url) => {
  evento.preventDefault();
  void processarLink(url);
});

app.whenReady().then(async () => {
  if (process.platform === 'darwin' && app.dock) app.dock.hide();
  if (app.isPackaged) {
    try { app.setLoginItemSettings({ openAtLogin: true }); } catch { /* opcional */ }
    try { app.setAsDefaultProtocolClient('ortus-whatsapp'); } catch { /* opcional */ }
  }
  agente = criarAgente({ dados, gatewayScript, versao: app.getVersion(), log });
  try {
    await agente.iniciar();
  } catch (err) {
    const mensagem = err instanceof Error ? err.message : String(err);
    log('não abriu o controle local:', mensagem);
    try { dialog.showErrorBox('Ortus WhatsApp', `Não foi possível abrir o auxiliar.\n\n${mensagem}`); } catch { /* sem tela */ }
  }
  const icone = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icone);
  atualizarMenu();
  setInterval(atualizarMenu, 4000).unref?.();
  const link = linkDosArgumentos(process.argv);
  if (link) void processarLink(link);
});

app.on('before-quit', () => {
  try { agente?.pararGateway(); } catch { /* já fechou */ }
});

app.on('window-all-closed', (evento) => {
  evento?.preventDefault?.();
});
