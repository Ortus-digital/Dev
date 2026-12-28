import { types } from 'pg';

/**
 * Como cada tipo do Postgres chega no código: do mesmo jeito que ele aparece
 * em JSON. Número é número, data é texto ISO. Assim uma linha lida aqui e a
 * mesma linha vista pela tela têm a mesma cara.
 */

const numero = (v: string) => Number(v);
const texto = (v: string) => v;
/** "2026-12-27 20:04:50.34+00" → "2026-12-27T20:04:50.34+00:00", como o Postgres escreve em JSON. */
const instante = (v: string) => v.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
/** O tipo publicado diz que `arrayParser` é uma função; na biblioteca ele é `{ create(texto, ler).parse() }`. */
const { create } = types.arrayParser as unknown as { create(escrito: string, ler: (item: string | null) => unknown): { parse(): unknown[] } };
const lista = <T>(ler: (v: string) => T) => (v: string): (T | null)[] =>
  create(v, (item) => (item === null ? null : ler(item))).parse() as (T | null)[];

const LEITORES = new Map<number, (v: string) => unknown>([
  [20, numero], [1016, lista(numero)], // bigint
  [1700, numero], [1231, lista(numero)], // numeric
  [1082, texto], [1182, lista(texto)], // date
  [1114, (v) => v.replace(' ', 'T')], [1115, lista((v) => v.replace(' ', 'T'))], // timestamp
  [1184, instante], [1185, lista(instante)], // timestamptz
  [1186, texto], // interval
]);

export const leitores = {
  getTypeParser(oid: number, formato?: string) {
    const nosso = formato === 'binary' ? undefined : LEITORES.get(oid);
    return nosso ?? types.getTypeParser(oid, formato as 'text');
  },
};
