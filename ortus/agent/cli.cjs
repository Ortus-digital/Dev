#!/usr/bin/env node
'use strict';

// Roda o auxiliar sem Electron (desenvolvimento/testes): node agent/cli.cjs [ortus-whatsapp://parear?...]
const path = require('node:path');
const { criarAgente } = require('./lib/agente.cjs');

const raiz = path.join(__dirname, '..');
const dados = process.env.ORTUS_AGENTE_DATA || path.join(raiz, '.agente-local');
const log = (...partes) => console.log(new Date().toISOString(), ...partes);
const gatewayScript = path.join(raiz, 'services', 'whatsapp', 'server.mjs');
const agente = criarAgente({ dados, gatewayScript, log });

(async () => {
  await agente.iniciar();
  const link = process.argv.find((a) => /^ortus-whatsapp:\/\//i.test(a));
  if (link) {
    const url = new URL(link);
    await agente.parear({ codigo: url.searchParams.get('codigo'), servidor: url.searchParams.get('servidor') });
  }
  log('auxiliar ativo:', JSON.stringify(agente.status()));
  const encerrar = async () => { await agente.parar(); process.exit(0); };
  process.on('SIGINT', () => void encerrar());
  process.on('SIGTERM', () => void encerrar());
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
