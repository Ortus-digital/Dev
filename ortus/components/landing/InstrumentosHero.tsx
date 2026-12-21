/**
 * "Grama" do hero: instrumentos odontológicos (espelho, sonda, explorador,
 * cureta e pinça) balançando devagar nos cantos, como no site da Carnilove.
 */
type Tipo = 'explorador' | 'espelho' | 'sonda' | 'cureta' | 'pinca';

const SEQUENCIA: Tipo[] = ['explorador', 'espelho', 'sonda', 'cureta', 'pinca'];

function Peca({ tipo, slot }: { tipo: Tipo; slot: string }) {
  if (tipo === 'pinca') {
    return (
      <div className={`land-inst land-inst--pinca ${slot}`}>
        <span className="ponta" />
        <span className="ponta-b" />
        <span className="cabo" />
        <span className="cabo-b" />
      </div>
    );
  }
  if (tipo === 'espelho') {
    return (
      <div className={`land-inst land-inst--espelho ${slot}`}>
        <span className="cabeca" />
        <span className="cabo" />
      </div>
    );
  }
  return (
    <div className={`land-inst land-inst--${tipo} ${slot}`}>
      <span className="ponta" />
      <span className="cabo" />
    </div>
  );
}

function Lado({ lado }: { lado: 'esq' | 'dir' }) {
  return (
    <div className={`land-inst-lado land-inst-${lado}`}>
      {SEQUENCIA.map((tipo, indice) => (
        <Peca key={tipo} tipo={tipo} slot={`i${indice + 1}`} />
      ))}
    </div>
  );
}

export default function InstrumentosHero() {
  return (
    <div className="land-instrumentos" aria-hidden>
      <Lado lado="esq" />
      <Lado lado="dir" />
    </div>
  );
}
