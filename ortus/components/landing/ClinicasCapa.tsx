import c from './LandingCapa.module.css';

// Marcas ilustrativas para a prévia da landing. Substituir pelos SVGs das clínicas autorizadas.
const clinicas = [
  {
    nome: 'Lúmora Odontologia',
    logo: (
      <>
        <g transform="translate(24 25)" fill="none" stroke="currentColor" strokeWidth="1.55">
          {[0, 30, 60, 90, 120, 150].map(angulo => (
            <ellipse key={angulo} rx="6" ry="21" transform={`rotate(${angulo})`} />
          ))}
        </g>
        <text x="51" y="30" fontFamily="Georgia, serif" fontSize="28" letterSpacing="-1.4">Lúmora</text>
        <text x="53" y="42" fontSize="7.3" letterSpacing="2.46">ODONTOLOGIA</text>
      </>
    ),
  },
  {
    nome: 'Orvia Dental',
    logo: (
      <>
        <g transform="translate(7 5)">
          <path d="M0 20A20 20 0 0 1 40 20H30A10 10 0 0 0 10 20ZM0 23H10A10 10 0 0 0 20 33V43A20 20 0 0 1 0 23Z" />
          <path d="M23 23H40Q40 40 23 43Z" />
        </g>
        <text x="54" y="31" fontWeight="680" fontSize="35" letterSpacing="-2.1">orvia</text>
        <text x="57" y="44" fontSize="8" fontWeight="560" letterSpacing="3.9">DENTAL</text>
      </>
    ),
  },
  {
    nome: 'Vélis Clínica Dental',
    logo: (
      <>
        <path d="M2 6H13L27 43H21ZM17 6H23L30 24L37 6H42L29 39Z" />
        <text x="49" y="31" fontWeight="430" fontSize="26.5" letterSpacing="2.3">VÉLIS</text>
        <text x="50" y="43" fontSize="7.3" letterSpacing="1.83">CLÍNICA DENTAL</text>
      </>
    ),
  },
  {
    nome: 'Nuvora Odonto',
    logo: (
      <>
        <path d="M21 12C7 1-1 14 6 27C9 33 8 43 14 43C19 43 17 30 22 30S25 43 30 43C36 43 35 33 38 27C46 11 35 2 21 12L14 17"
          fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="3.7" />
        <text x="47" y="30" fontSize="27" fontWeight="585" letterSpacing="-1.72">nuvora</text>
        <text x="50" y="43" fontSize="7.8" letterSpacing="3.6">ODONTO</text>
      </>
    ),
  },
  {
    nome: 'Évia Odontologia',
    logo: (
      <>
        <g transform="translate(25 25)">
          {[0,90,180,270].map(angulo => (
            <path key={angulo} d="M0 0Q-2-20 19-19Q20 1 0 0Z" transform={`rotate(${angulo})`} />
          ))}
          <circle r="6.5" fill="var(--papel)" />
        </g>
        <text x="54" y="32" fontFamily="Georgia, serif" fontSize="31" letterSpacing="1.1">ÉVIA</text>
        <text x="55" y="43" fontSize="7.2" letterSpacing="1.88">ODONTOLOGIA</text>
      </>
    ),
  },
  {
    nome: 'Arco Sul Odontologia',
    logo: (
      <>
        <path d="M4 40V27A17 17 0 0 1 38 27V40M12 40V27A9 9 0 0 1 30 27V40M21 27V40"
          stroke="currentColor" strokeWidth="4.5" fill="none" />
        <text x="48" y="29" fontSize="25.5" fontWeight="560" letterSpacing="-1.2">Arco Sul</text>
        <text x="50" y="42" fontSize="7.3" letterSpacing="2.46">ODONTOLOGIA</text>
      </>
    ),
  },
];

export default function ClinicasCapa() {
  return (
    <div className={c.clinicas} aria-hidden="true">
      <span className={c.faixa}>
        {[0, 1].map(copia => (
          <span key={copia}>
            {clinicas.map(({ nome, logo }) => (
              <svg key={nome} viewBox="0 0 148 52" fill="currentColor">
                {logo}
              </svg>
            ))}
          </span>
        ))}
      </span>
    </div>
  );
}
