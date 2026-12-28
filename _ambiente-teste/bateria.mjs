// Roda todas as baterias de ponta a ponta, uma por vez (elas dividem o mesmo banco e a mesma caixa de e-mails),
// e no fim diz quais falharam. Uso (ambiente e app no ar): node bateria.mjs [parte-do-nome …]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const pedidas = process.argv.slice(2);
const todas = [
  ...fs.readdirSync(AQUI).filter((f) => /^e2e-.+\.mjs$/.test(f)).sort(),
  'paginas.mjs',
  'telas.mjs',
].filter((f) => pedidas.length === 0 || pedidas.some((x) => f.includes(x)));

const placar = [];
for (const arquivo of todas) {
  const inicio = Date.now();
  const r = spawnSync(process.execPath, [path.join(AQUI, arquivo)], { cwd: AQUI, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const saida = `${r.stdout || ''}${r.stderr || ''}`;
  const conta = saida.match(/(\d+)\/(\d+) verificações OK/);
  const ok = r.status === 0;
  placar.push({ arquivo, ok, certas: Number(conta?.[1] || 0), total: Number(conta?.[2] || 0) });
  console.log(`${ok ? 'OK   ' : 'FALHA'} ${arquivo.padEnd(34)} ${conta ? `${conta[1]}/${conta[2]}` : 'sem placar'}  ${((Date.now() - inicio) / 1000).toFixed(0)} s`);
  if (!ok) console.log(saida.split('\n').filter((l) => /^FALHA|Error|erro/i.test(l)).slice(0, 25).map((l) => `      ${l}`).join('\n') || saida.slice(-1500));
}
const certas = placar.reduce((s, x) => s + x.certas, 0);
const total = placar.reduce((s, x) => s + x.total, 0);
const falhas = placar.filter((x) => !x.ok);
console.log(`\n${certas}/${total} verificações OK em ${placar.length} baterias${falhas.length ? ` — falharam: ${falhas.map((x) => x.arquivo).join(', ')}` : ''}`);
process.exit(falhas.length ? 1 : 0);
