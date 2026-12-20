'use client';

export type CorCadeira = 'azul' | 'verde' | 'roxo' | 'coral';

export interface PaletaCadeira {
  id: CorCadeira;
  rotulo: string;
  swatchCor: string;
  topoClaro: string;
  meio: string;
  sombra: string;
  profundo: string;
  assentoTopo: string;
  assentoFrente: string;
  brilho: string;
  dipCor: string;
  fundoGradiente: string;
}

export const PALETAS_CADEIRA: Record<CorCadeira, PaletaCadeira> = {
  azul: {
    id: 'azul',
    rotulo: 'Cobalt Blue',
    swatchCor: '#1a6fe3',
    topoClaro: '#3b95ff',
    meio: '#0f56c9',
    sombra: '#07307c',
    profundo: '#031742',
    assentoTopo: '#4ca2ff',
    assentoFrente: '#0b44a8',
    brilho: '#85c6ff',
    dipCor: '#0c3b82',
    fundoGradiente:
      'radial-gradient(circle at 74% 38%, #2d8ff2 0%, #1665cc 38%, #0a3c8c 72%, #052254 100%)',
  },
  verde: {
    id: 'verde',
    rotulo: 'Emerald Green',
    swatchCor: '#18a35a',
    topoClaro: '#42d482',
    meio: '#128a49',
    sombra: '#084f29',
    profundo: '#032914',
    assentoTopo: '#53e091',
    assentoFrente: '#0c6e39',
    brilho: '#8ef5b8',
    dipCor: '#093c5f',
    fundoGradiente:
      'radial-gradient(circle at 74% 38%, #249e72 0%, #116f68 38%, #083e63 72%, #042142 100%)',
  },
  roxo: {
    id: 'roxo',
    rotulo: 'Royal Violet',
    swatchCor: '#5b3cd6',
    topoClaro: '#8a6dff',
    meio: '#4b2ec2',
    sombra: '#291578',
    profundo: '#13083d',
    assentoTopo: '#9980ff',
    assentoFrente: '#3a209e',
    brilho: '#bfa8ff',
    dipCor: '#142670',
    fundoGradiente:
      'radial-gradient(circle at 74% 38%, #5268f0 0%, #2a48ba 38%, #162a80 72%, #09154a 100%)',
  },
  coral: {
    id: 'coral',
    rotulo: 'Terracotta Coral',
    swatchCor: '#d45142',
    topoClaro: '#ff816e',
    meio: '#c74334',
    sombra: '#7d2018',
    profundo: '#3d0c08',
    assentoTopo: '#ff907d',
    assentoFrente: '#a33124',
    brilho: '#ffb3a6',
    dipCor: '#0c3574',
    fundoGradiente:
      'radial-gradient(circle at 74% 38%, #3583dc 0%, #1959b8 40%, #0b3478 74%, #051f4d 100%)',
  },
};

export function MiniCadeiraIcone({ cor }: { cor: string }) {
  return (
    <svg viewBox="0 0 36 36" className="h-5 w-5" aria-hidden>
      <path
        d="M9 14c0-4.2 3.2-7 9-7s9 2.8 9 7v14.5c0 1.1-.8 2-2 2h-1.8c-1 0-1.8-.8-1.8-1.8V24h-6.8v4.7c0 1-.8 1.8-1.8 1.8H11c-1.2 0-2-.9-2-2V14Z"
        fill={cor}
      />
      <rect x="13" y="13" width="10" height="5" rx="2.5" fill="rgba(255,255,255,0.28)" />
      <rect x="12" y="18.5" width="12" height="4.8" rx="2.2" fill="rgba(0,0,0,0.22)" />
    </svg>
  );
}

export default function CadeiraHero({
  cor,
  hotspotAtivo,
  onSelectHotspot,
}: {
  cor: CorCadeira;
  hotspotAtivo: number | null;
  onSelectHotspot: (id: number | null) => void;
}) {
  const p = PALETAS_CADEIRA[cor];

  const hotspots = [
    {
      id: 0,
      x: '68%',
      y: '25%',
      lado: 'right' as const,
      texto: 'Sculpted ergonomic backrest with continuous tubular curvature.',
    },
    {
      id: 1,
      x: '67%',
      y: '62%',
      lado: 'right' as const,
      texto: 'Premium microfiber upholstery – soft, durable, and easy to care for.',
    },
    {
      id: 2,
      x: '23%',
      y: '78%',
      lado: 'left' as const,
      texto: 'Weighted architectural base engineered for lasting balance.',
    },
  ];

  return (
    <div className="relative mx-auto w-[235px] select-none sm:w-[285px] md:w-[320px] lg:w-[min(395px,54vh)] xl:w-[min(430px,56vh)]">
      <svg
        viewBox="0 0 460 400"
        className="h-auto w-full overflow-visible"
        role="img"
        aria-label={`Designer armchair in ${p.rotulo}`}
      >
        <defs>
          <radialGradient id="chair-floor-shadow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#020c24" stopOpacity="0.72" />
            <stop offset="55%" stopColor="#031438" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#031438" stopOpacity="0" />
          </radialGradient>

          <linearGradient id={`arch-outer-${cor}`} x1="15%" y1="5%" x2="85%" y2="95%">
            <stop offset="0%" stopColor={p.topoClaro} />
            <stop offset="30%" stopColor={p.meio} />
            <stop offset="72%" stopColor={p.sombra} />
            <stop offset="100%" stopColor={p.profundo} />
          </linearGradient>

          <linearGradient id={`leg-left-${cor}`} x1="0%" y1="15%" x2="100%" y2="80%">
            <stop offset="0%" stopColor={p.profundo} />
            <stop offset="44%" stopColor={p.sombra} />
            <stop offset="86%" stopColor={p.meio} />
            <stop offset="100%" stopColor={p.profundo} />
          </linearGradient>

          <linearGradient id={`leg-right-${cor}`} x1="0%" y1="10%" x2="100%" y2="70%">
            <stop offset="0%" stopColor={p.profundo} />
            <stop offset="35%" stopColor={p.sombra} />
            <stop offset="76%" stopColor={p.meio} />
            <stop offset="100%" stopColor={p.topoClaro} />
          </linearGradient>

          <linearGradient id={`inner-cavity-${cor}`} x1="50%" y1="0%" x2="50%" y2="100%">
            <stop offset="0%" stopColor={p.profundo} stopOpacity="0.92" />
            <stop offset="55%" stopColor={p.sombra} stopOpacity="0.52" />
            <stop offset="100%" stopColor={p.profundo} stopOpacity="0.86" />
          </linearGradient>

          <radialGradient id={`seat-top-${cor}`} cx="54%" cy="32%" r="65%">
            <stop offset="0%" stopColor={p.brilho} />
            <stop offset="36%" stopColor={p.assentoTopo} />
            <stop offset="78%" stopColor={p.meio} />
            <stop offset="100%" stopColor={p.sombra} />
          </radialGradient>

          <linearGradient id={`seat-front-${cor}`} x1="50%" y1="0%" x2="50%" y2="100%">
            <stop offset="0%" stopColor={p.meio} />
            <stop offset="56%" stopColor={p.assentoFrente} />
            <stop offset="100%" stopColor={p.profundo} />
          </linearGradient>

          <linearGradient id={`top-highlight-${cor}`} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={p.brilho} stopOpacity="0.18" />
            <stop offset="50%" stopColor="#ffffff" stopOpacity="0.52" />
            <stop offset="100%" stopColor={p.brilho} stopOpacity="0.34" />
          </linearGradient>

          <filter id="chair-soft-blur" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="10" />
          </filter>
          <filter id="chair-floor-blur" x="-30%" y="-60%" width="160%" height="220%">
            <feGaussianBlur stdDeviation="14" />
          </filter>
        </defs>

        {/* Soft studio floor shadows */}
        <ellipse
          cx="224"
          cy="358"
          rx="192"
          ry="28"
          fill="url(#chair-floor-shadow)"
          filter="url(#chair-floor-blur)"
        />
        <ellipse
          cx="116"
          cy="354"
          rx="52"
          ry="12"
          fill="#020b21"
          opacity="0.65"
          filter="url(#chair-soft-blur)"
        />
        <ellipse
          cx="340"
          cy="354"
          rx="54"
          ry="12"
          fill="#020b21"
          opacity="0.58"
          filter="url(#chair-soft-blur)"
        />

        {/* Back depth shadow behind seat */}
        <path
          d="M118 112 C118 58 164 46 230 46 C296 46 342 58 342 112 L348 214 L112 214 Z"
          fill={p.profundo}
          opacity="0.66"
        />

        {/* Main continuous U-shaped arch shell */}
        <path
          d="M68 330
             C66 248 70 156 80 108
             C90 58 134 38 230 38
             C326 38 370 58 380 108
             C390 156 394 248 392 330
             C391 349 374 356 344 356
             C318 356 306 349 304 331
             L300 184
             C298 134 278 118 230 118
             C182 118 162 134 160 184
             L156 331
             C154 349 142 356 116 356
             C86 356 69 349 68 330 Z"
          fill={`url(#arch-outer-${cor})`}
        />

        {/* Left leg volumetric modeling */}
        <path
          d="M68 330
             C66 252 70 162 80 114
             C86 84 102 68 128 60
             C148 92 158 138 158 196
             L156 331
             C154 349 142 356 116 356
             C86 356 69 349 68 330 Z"
          fill={`url(#leg-left-${cor})`}
          opacity="0.88"
        />

        {/* Right leg & arm luminous modeling */}
        <path
          d="M332 60
             C358 68 374 84 380 114
             C390 162 394 252 392 330
             C391 349 374 356 344 356
             C318 356 306 349 304 331
             L302 196
             C302 138 312 92 332 60 Z"
          fill={`url(#leg-right-${cor})`}
          opacity="0.92"
        />

        {/* Inner arch beveled wall */}
        <path
          d="M148 188
             C150 130 174 110 230 110
             C286 110 310 130 312 188
             L304 196
             C302 140 282 122 230 122
             C178 122 158 140 156 196 Z"
          fill={`url(#inner-cavity-${cor})`}
        />

        {/* Under-seat ambient shadow */}
        <path
          d="M136 252 L324 252 L318 294 C290 276 170 276 142 294 Z"
          fill="#020b21"
          opacity="0.54"
          filter="url(#chair-soft-blur)"
        />

        {/* Plush seat cushion - front face */}
        <path
          d="M116 206
             C116 184 136 174 230 174
             C324 174 344 184 344 206
             L342 246
             C340 268 314 276 230 276
             C146 276 120 268 118 246 Z"
          fill={`url(#seat-front-${cor})`}
        />

        {/* Plush seat cushion - top lit plane */}
        <path
          d="M122 196
             C126 176 164 166 230 166
             C296 166 334 176 338 196
             C340 210 314 218 230 218
             C146 218 120 210 122 196 Z"
          fill={`url(#seat-top-${cor})`}
        />

        {/* Soft cushion lip highlight */}
        <path
          d="M138 210 C172 219 288 219 322 210"
          fill="none"
          stroke="#ffffff"
          strokeOpacity="0.34"
          strokeWidth="2.4"
          strokeLinecap="round"
        />

        {/* Top tubular backrest specular sheen */}
        <path
          d="M124 64 C162 46 298 46 336 64"
          fill="none"
          stroke={`url(#top-highlight-${cor})`}
          strokeWidth="9"
          strokeLinecap="round"
          filter="url(#chair-soft-blur)"
        />

        {/* Vertical arm rim sheen */}
        <path
          d="M96 124 C90 178 88 246 90 314"
          fill="none"
          stroke={p.brilho}
          strokeOpacity="0.22"
          strokeWidth="10"
          strokeLinecap="round"
          filter="url(#chair-soft-blur)"
        />
        <path
          d="M366 124 C372 178 374 246 372 314"
          fill="none"
          stroke={p.brilho}
          strokeOpacity="0.38"
          strokeWidth="11"
          strokeLinecap="round"
          filter="url(#chair-soft-blur)"
        />
      </svg>

      {/* Interactive hotspots */}
      {hotspots.map((item) => {
        const aberto = hotspotAtivo === item.id;
        return (
          <div
            key={item.id}
            style={{ left: item.x, top: item.y }}
            className={`absolute -translate-x-1/2 -translate-y-1/2 ${aberto ? 'z-30' : 'z-20'}`}
          >
            <button
              type="button"
              onClick={() => onSelectHotspot(aberto ? null : item.id)}
              aria-label={aberto ? 'Close feature detail' : 'View feature detail'}
              aria-expanded={aberto}
              className={`flex h-6 w-6 items-center justify-center rounded-full border border-white/45 text-xs font-medium text-white backdrop-blur-md transition-all duration-200 hover:scale-110 md:h-7 md:w-7 ${
                aberto ? 'bg-white/30 shadow-[0_0_20px_rgba(255,255,255,0.35)]' : 'bg-white/15 hover:bg-white/25'
              }`}
            >
              {aberto ? '×' : '+'}
            </button>

            {aberto ? (
              <div
                className={`pointer-events-auto absolute top-1 z-30 w-36 rounded-2xl border border-white/30 bg-white/15 px-3 py-2 text-left text-[10px] leading-snug text-white shadow-[0_12px_30px_rgba(4,24,66,0.35)] backdrop-blur-md sm:w-40 md:text-[10.5px] ${
                  item.lado === 'left'
                    ? 'left-7 sm:left-auto sm:right-8'
                    : 'right-7 sm:left-7 sm:right-auto'
                }`}
              >
                {item.texto}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
