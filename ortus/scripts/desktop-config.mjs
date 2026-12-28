#!/usr/bin/env node
/**
 * Gera `desktop/config.json` com o endereço do site publicado: é ele que o
 * aplicativo usa para o login, os dados, os arquivos e o aviso de versão nova.
 *
 * É a única configuração que vai no instalador. Nenhuma chave vai com ela: quem
 * decide o que cada pessoa lê e grava é a API, pelo login dela.
 *
 * Uso: node scripts/desktop-config.mjs   (lê NEXT_PUBLIC_APP_URL do ambiente ou do .env.local)
 */
import fs from 'node:fs';
import path from 'node:path';
import { lerArquivoEnv, RAIZ } from './desktop-verificar.mjs';

const site = URL.parse(process.env.NEXT_PUBLIC_APP_URL || lerArquivoEnv(path.join(RAIZ, '.env.local')).get('NEXT_PUBLIC_APP_URL') || '');
if (site?.protocol !== 'https:') {
  console.error('NEXT_PUBLIC_APP_URL precisa ser o endereço do site publicado, com https (ex.: https://ortus.exemplo.com.br). Sem ele o aplicativo não abre.');
  process.exit(1);
}

fs.writeFileSync(path.join(RAIZ, 'desktop', 'config.json'), `${JSON.stringify({ siteUrl: site.origin }, null, 2)}\n`);
console.log(`desktop/config.json gerado (site ${site.origin})`);
