// Deixa o corredor de testes do Node ler os arquivos .ts do projeto como o Next lê:
// resolve o atalho "@/…" e o import sem extensão. Uso:
//   node --import ./testes/gancho.mjs --test "testes/*.test.mjs"
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FINAIS = ['', '.ts', '.tsx', '.mjs', '.js', '.cjs', '/index.ts', '/index.js'];

function achar(base) {
  for (const final of FINAIS) {
    const alvo = base + final;
    if (fs.existsSync(alvo) && fs.statSync(alvo).isFile()) return pathToFileURL(alvo).href;
  }
  return null;
}

registerHooks({
  resolve(pedido, contexto, seguir) {
    if (pedido.startsWith('@/')) {
      const url = achar(path.join(RAIZ, pedido.slice(2)));
      if (url) return { url, shortCircuit: true };
    } else if (/^\.{1,2}\//.test(pedido) && contexto.parentURL?.startsWith('file:') && !contexto.parentURL.includes('/node_modules/')) {
      const url = achar(path.resolve(path.dirname(fileURLToPath(contexto.parentURL)), pedido));
      if (url) return { url, shortCircuit: true };
    }
    return seguir(pedido, contexto);
  },
});
