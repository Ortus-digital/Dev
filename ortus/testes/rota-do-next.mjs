// Para testar uma rota do Next (app/api/**) sem o Next: as peças que só existem dentro dele.
// Importe este arquivo antes de carregar a rota, com `await import(...)`.
import { registerHooks } from 'node:module';

/** Os cookies do pedido, como `cookies()` os daria. O teste põe e tira. */
export const pote = new Map();
globalThis.__poteDoNext = pote;

const COOKIES = 'export const cookies = async () => ({ get: (nome) => (globalThis.__poteDoNext.has(nome) ? { value: globalThis.__poteDoNext.get(nome) } : undefined) });';

registerHooks({
  resolve(pedido, contexto, seguir) {
    if (pedido === 'server-only') return { url: 'data:text/javascript,', shortCircuit: true };
    if (pedido === 'next/headers') return { url: `data:text/javascript,${encodeURIComponent(COOKIES)}`, shortCircuit: true };
    // O pacote não declara `exports`: fora do empacotador o Node pede a extensão.
    return seguir(pedido === 'next/server' ? 'next/server.js' : pedido, contexto);
  },
});

/** O que o programa do computador entrega ao Next dele. Antes de carregar a rota: ela guarda o endereço ao abrir. */
Object.assign(process.env, { ORTUS_DB_URL: 'http://programa.teste', ORTUS_DB_SEGREDO: 'segredo-do-programa' });

/** Dentro do aplicativo, até o fim deste teste. */
export function noAplicativo(t, ambiente = {}) {
  Object.assign(process.env, { ORTUS_DESKTOP: '1', ...ambiente });
  t.after(() => { for (const nome of ['ORTUS_DESKTOP', ...Object.keys(ambiente)]) delete process.env[nome]; });
}
