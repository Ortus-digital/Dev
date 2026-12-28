// Desenha as fotos e radiografias dos pacientes de exemplo e grava onde a API guarda os arquivos. Nenhuma foto é de gente
// de verdade: tudo é desenho feito aqui, em cima do que o banco diz que existe e ainda não tem arquivo.
// Roda como o usuário da API (o dono da pasta de arquivos), com o api.env dela.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { criarSorteio } from './base.mjs';

const ORTUS = process.env.ORTUS_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'ortus');
const pedir = createRequire(path.join(ORTUS, 'package.json'));
const pg = pedir('pg');
const sharp = pedir('sharp');
const PASTA = process.env.ORTUS_ARQUIVOS_PASTA;
if (!PASTA) throw new Error('Falta ORTUS_ARQUIVOS_PASTA.');
if (!/_(develop|staging|ensaio)$/.test(new URL(process.env.DATABASE_URL).pathname)) throw new Error('Isto só roda em ambiente de exemplo.');

const semente = (texto) => parseInt(crypto.createHash('sha256').update(texto).digest('hex').slice(0, 8), 16);
const PELES = ['#f6d7c0', '#eac0a2', '#d9a27e', '#b97f58', '#8d5a3b', '#6b4028'];
const CABELOS = ['#2b1b14', '#3d2817', '#5a3a22', '#7a4e2a', '#a8672f', '#c79a5b'];
const FUNDOS = ['#dfe9f3', '#e8efe3', '#f3e9dd', '#efe3ee', '#e3eef0', '#f1eadf'];
const ROUPAS = ['#4f7ea8', '#8a5a83', '#5b8d68', '#b0664c', '#555c78', '#c08a3e'];

function pessoa(id, sexo, idade) {
  const s = criarSorteio(semente(id));
  return { pele: s.um(PELES), cabelo: idade > 62 ? s.um(['#c9c9c9', '#e2e2e2', '#a8a8a8']) : s.um(CABELOS), fundo: s.um(FUNDOS), roupa: s.um(ROUPAS), curto: sexo === 'masculino' ? s.chance(0.85) : s.chance(0.18), barba: sexo === 'masculino' && idade > 22 && s.chance(0.35), oculos: s.chance(idade > 45 ? 0.35 : 0.14), idade, crianca: idade < 13 };
}

/** Retrato de frente, 512 por 512. `fundo` nulo deixa só a cabeça. */
function rosto(p, { jaleco = false, fundo = true } = {}) {
  const cabeca = p.crianca ? 128 : 116;
  const cy = p.crianca ? 236 : 226;
  const olho = (x) => `<ellipse cx="${x}" cy="${cy + 4}" rx="9" ry="11" fill="#fff"/><circle cx="${x}" cy="${cy + 6}" r="6" fill="#3a2a22"/><circle cx="${x + 2}" cy="${cy + 3}" r="2" fill="#fff"/><path d="M${x - 17} ${cy - 20} q17 -10 34 0" stroke="${p.cabelo}" stroke-width="5" fill="none" stroke-linecap="round"/>`;
  const cabeloAtras = p.curto ? '' : `<path d="M${256 - cabeca - 16} ${cy - 10} q-10 150 24 170 h${2 * cabeca - 16} q34 -20 24 -170 z" fill="${p.cabelo}"/>`;
  const topete = p.curto
    ? `<path d="M${256 - cabeca - 6} ${cy - 8} q4 -${cabeca + 18} ${cabeca + 6} -${cabeca + 18} q${cabeca + 2} 0 ${cabeca + 6} ${cabeca + 18} q-26 -44 -${cabeca - 14} -44 q-${cabeca - 20} 0 -${cabeca - 14} 44 z" fill="${p.cabelo}"/>`
    : `<path d="M${256 - cabeca - 10} ${cy + 26} q-14 -${cabeca + 56} ${cabeca + 10} -${cabeca + 56} q${cabeca + 24} 0 ${cabeca + 10} ${cabeca + 56} q-18 -52 -58 -72 q-40 24 -${cabeca + 4} 24 q-30 0 -${cabeca - 32} 48 z" fill="${p.cabelo}"/>`;
  const rugas = p.idade > 58 ? `<path d="M${256 - 60} ${cy + 26} q-12 10 -8 22 M${256 + 60} ${cy + 26} q12 10 8 22" stroke="#000" stroke-opacity=".16" stroke-width="4" fill="none"/>` : '';
  const barba = p.barba ? `<path d="M${256 - cabeca + 14} ${cy + 26} q20 ${cabeca + 4} ${cabeca - 14} ${cabeca + 4} q${cabeca - 34} 0 ${cabeca - 14} -${cabeca + 4} q-20 44 -${cabeca - 14} 46 q-${cabeca - 34} -2 -${cabeca - 14} -46 z" fill="${p.cabelo}" opacity=".85"/>` : '';
  const oculos = p.oculos ? `<g fill="none" stroke="#222" stroke-width="5"><circle cx="212" cy="${cy + 6}" r="26"/><circle cx="300" cy="${cy + 6}" r="26"/><path d="M238 ${cy + 4} h36"/></g>` : '';
  const corpo = jaleco
    ? `<path d="M56 512 q24 -140 200 -140 q176 0 200 140 z" fill="#f7f9fb"/><path d="M206 376 l50 70 l50 -70" fill="none" stroke="#c9d4de" stroke-width="8"/><path d="M226 372 l30 44 l30 -44 z" fill="${p.roupa}"/>`
    : `<path d="M64 512 q22 -132 192 -132 q170 0 192 132 z" fill="${p.roupa}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
    ${fundo ? `<rect width="512" height="512" fill="${p.fundo}"/>` : ''}${cabeloAtras}${corpo}
    <rect x="${256 - 30}" y="${cy + cabeca - 30}" width="60" height="64" rx="26" fill="${p.pele}"/>
    <ellipse cx="${256 - cabeca - 2}" cy="${cy + 12}" rx="14" ry="22" fill="${p.pele}"/><ellipse cx="${256 + cabeca + 2}" cy="${cy + 12}" rx="14" ry="22" fill="${p.pele}"/>
    <ellipse cx="256" cy="${cy}" rx="${cabeca - 8}" ry="${cabeca + 10}" fill="${p.pele}"/>${topete}
    ${olho(212)}${olho(300)}<path d="M256 ${cy + 12} q-12 28 0 34 q10 2 14 -2" stroke="#000" stroke-opacity=".22" stroke-width="5" fill="none" stroke-linecap="round"/>
    <path d="M216 ${cy + 66} q40 ${p.crianca ? 40 : 30} 80 0" fill="#fff" stroke="#9c4a48" stroke-width="5" stroke-linejoin="round"/>
    <ellipse cx="190" cy="${cy + 40}" rx="16" ry="9" fill="#e07a6a" opacity=".22"/><ellipse cx="322" cy="${cy + 40}" rx="16" ry="9" fill="#e07a6a" opacity=".22"/>
    ${rugas}${barba}${oculos}
  </svg>`;
}

/** Perfil para as fotos da harmonização: o rosto virado, desenhado de lado. */
function perfil(p, lado) {
  const espelho = lado === 'D' ? 'transform="translate(512 0) scale(-1 1)"' : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="640" viewBox="0 0 512 640"><rect width="512" height="640" fill="#d9dde2"/><g ${espelho}>
    <path d="M70 640 q14 -120 150 -130 l120 -10 q110 20 130 140 z" fill="${p.roupa}"/>
    <path d="M206 520 l0 -90 l90 -20 l20 110 z" fill="${p.pele}"/>
    <path d="M150 250 q-6 -140 130 -150 q120 -6 130 110 q4 60 -14 110 q-14 44 -30 70 q-22 34 -70 30 l-70 -10 q-30 -6 -24 -40 l-14 -10 q-14 -8 -4 -22 l-6 -12 q-10 -12 -24 -14 q-26 -4 -14 -24 q18 -26 10 -38 z" fill="${p.pele}"/>
    <path d="M150 240 q-10 -160 140 -170 q150 -4 140 170 q-4 90 -46 150 q-10 -90 -40 -120 q-40 -40 -90 -40 q-60 0 -104 10 z" fill="${p.cabelo}"/>
    <path d="M196 262 q20 -10 40 2" stroke="#2b2b2b" stroke-width="6" fill="none"/><ellipse cx="214" cy="282" rx="12" ry="7" fill="#fff"/><circle cx="208" cy="282" r="5" fill="#33261e"/>
    <path d="M150 368 q24 8 40 2" stroke="#9c4a48" stroke-width="6" fill="none"/><ellipse cx="330" cy="318" rx="20" ry="30" fill="${p.pele}" stroke="#000" stroke-opacity=".15" stroke-width="4"/>
  </g></svg>`;
}

const dente = (x, y, l, a, tom, raiz) => `<path d="M${x - l / 2} ${y} q${l / 2} ${raiz * 14} ${l} 0 l${-l * 0.12} ${raiz * a} q${-l * 0.38} ${raiz * a * 0.4} ${-l * 0.76} 0 z" fill="${tom}"/>`;
const cinza = (v) => `rgb(${v},${v},${v})`;

function radiografia(id, panoramica) {
  const s = criarSorteio(semente(id));
  if (!panoramica) {
    const dentes = Array.from({ length: 4 }, (_, i) => {
      const x = 130 + i * 190 + s.int(-10, 10);
      const canal = s.chance(0.35);
      return `${dente(x, 420, 150, 420, cinza(s.int(150, 175)), 1)}<rect x="${x - 62}" y="350" width="124" height="86" rx="26" fill="${cinza(s.int(205, 230))}"/>${s.chance(0.4) ? `<rect x="${x - 40}" y="356" width="70" height="38" rx="8" fill="${cinza(250)}"/>` : ''}${canal ? `<path d="M${x} 440 l-14 330 M${x + 8} 440 l18 320" stroke="${cinza(245)}" stroke-width="9"/>` : `<path d="M${x} 450 l-10 300" stroke="${cinza(95)}" stroke-width="10"/>`}`;
    }).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1100"><rect width="900" height="1100" fill="${cinza(46)}"/><rect y="560" width="900" height="540" fill="${cinza(88)}"/>${dentes}<g filter="url(#g)"><rect width="900" height="1100" fill="#777" opacity=".18"/></g><defs><filter id="g"><feTurbulence type="fractalNoise" baseFrequency=".55" numOctaves="3" seed="${s.int(1, 999)}"/><feColorMatrix type="saturate" values="0"/></filter></defs><text x="28" y="1066" font-family="sans-serif" font-size="28" fill="#cfcfcf">EXEMPLO</text></svg>`;
  }
  const arco = (cx, cy, raio, raiz, n, abertura) => Array.from({ length: n }, (_, i) => {
    const t = (i / (n - 1) - 0.5) * abertura;
    const x = cx + Math.sin(t) * raio * 1.55; const y = cy + (1 - Math.cos(t)) * raio * -raiz * 0.42;
    const l = Math.abs(t) > 0.7 ? 74 : 54;
    if (Math.abs(t) > 1.05 && s.chance(0.45)) return '';
    return `${dente(x, y, l, 118, cinza(s.int(168, 206)), raiz)}<ellipse cx="${x}" cy="${y - raiz * 14}" rx="${l * 0.46}" ry="26" fill="${cinza(s.int(200, 232))}"/>${s.chance(0.14) ? `<ellipse cx="${x}" cy="${y - raiz * 16}" rx="${l * 0.26}" ry="12" fill="#fff"/>` : ''}`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="820"><defs><radialGradient id="f" cx=".5" cy=".45" r=".75"><stop offset="0" stop-color="${cinza(110)}"/><stop offset=".6" stop-color="${cinza(62)}"/><stop offset="1" stop-color="${cinza(14)}"/></radialGradient><filter id="g"><feTurbulence type="fractalNoise" baseFrequency=".6" numOctaves="2" seed="${s.int(1, 999)}"/><feColorMatrix type="saturate" values="0"/></filter></defs>
    <rect width="1600" height="820" fill="url(#f)"/><path d="M180 260 q620 -230 1240 0 l60 220 q-120 260 -680 270 q-560 -10 -680 -270 z" fill="${cinza(96)}"/>
    <path d="M240 610 q560 230 1120 0 l40 90 q-560 210 -1200 0 z" fill="${cinza(132)}"/>${arco(800, 366, 420, -1, 16, 2.3)}${arco(800, 452, 420, 1, 16, 2.3)}
    <ellipse cx="250" cy="250" rx="80" ry="110" fill="${cinza(150)}" opacity=".6"/><ellipse cx="1350" cy="250" rx="80" ry="110" fill="${cinza(150)}" opacity=".6"/>
    <rect width="1600" height="820" filter="url(#g)" opacity=".14"/><text x="30" y="790" font-family="sans-serif" font-size="30" fill="#d5d5d5">EXEMPLO</text></svg>`;
}

function intraoral(id) {
  const s = criarSorteio(semente(id));
  const fila = (y, raiz) => Array.from({ length: 10 }, (_, i) => { const x = 110 + i * 116; const l = i === 4 || i === 5 ? 104 : 92; return `<rect x="${x - l / 2}" y="${raiz > 0 ? y - 96 : y}" width="${l}" height="${s.int(92, 112)}" rx="26" fill="${s.chance(0.12) ? '#d9c08a' : s.um(['#f6f1e4', '#f2ead8', '#f8f4ea'])}"/>`; }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#8e2f34"/><path d="M0 0 h1200 v250 q-600 150 -1200 0 z" fill="#c9666a"/><path d="M0 800 h1200 v-250 q-600 -150 -1200 0 z" fill="#c05a60"/>${fila(400, 1)}${fila(414, -1)}<rect y="392" width="1200" height="26" fill="#3b1416" opacity=".55"/><text x="24" y="776" font-family="sans-serif" font-size="26" fill="#fff" opacity=".8">EXEMPLO</text></svg>`;
}

/** O desenho certo para cada caminho. */
export async function desenhar({ caminho, sexo, idade }) {
  const jpeg = (svg, q = 78) => sharp(Buffer.from(svg)).jpeg({ quality: q, mozjpeg: false }).toBuffer();
  const [raiz, id, pasta, nome = ''] = caminho.split('/');
  if (raiz === 'avatares') return jpeg(rosto(pessoa(id, sexo, idade ?? 38), { jaleco: true }), 84);
  if (pasta === 'avatar.jpg') return jpeg(rosto(pessoa(id, sexo, idade ?? 35)), 84);
  if (pasta === 'hof') {
    const p = pessoa(id, sexo, idade ?? 40);
    const angulo = nome.replace(/^\d+_/, '').replace(/\.jpg$/, '');
    if (/^Perfil/.test(angulo)) return jpeg(perfil(p, angulo.endsWith('D') ? 'D' : 'E'));
    const cabeca = await sharp(Buffer.from(rosto(p, { fundo: false }))).resize(620, 620).png().toBuffer();
    const vira = angulo.startsWith('45') ? { left: angulo.endsWith('D') ? 60 : -60 } : { left: 0 };
    const base = sharp({ create: { width: 620, height: 780, channels: 3, background: '#d9dde2' } });
    const inclinada = vira.left ? await sharp(cabeca).affine([[0.86, 0], [0, 1]], { background: { r: 0, g: 0, b: 0, alpha: 0 } }).toBuffer() : cabeca;
    return base.composite([{ input: inclinada, left: Math.max(0, 40 + vira.left), top: 110 }]).jpeg({ quality: 80 }).toBuffer();
  }
  if (/intraoral/.test(nome)) return jpeg(intraoral(caminho), 76);
  return jpeg(radiografia(caminho, /panoram/.test(nome)), 72);
}

async function gravarImagens() {
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  await db.query('SET ROLE service_role');
  const { rows } = await db.query(`SELECT o.caminho, coalesce(p.sexo, pr.sexo) AS sexo, extract(year FROM age(p.data_nascimento))::int AS idade
    FROM public.armazenamento_objetos o
    LEFT JOIN public.pacientes p ON o.caminho LIKE 'pacientes/%' AND p.id::text = split_part(o.caminho, '/', 2)
    LEFT JOIN public.profissionais pr ON o.caminho LIKE 'avatares/%' AND pr.user_id::text = split_part(o.caminho, '/', 2)
    WHERE NOT o.confirmado AND o.caminho ~ '^(pacientes|avatares)/[0-9a-f-]{36}/'`);
  const feitos = [];
  const fila = [...rows];
  const base = path.resolve(PASTA);
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let linha = fila.pop(); linha; linha = fila.pop()) {
      const destino = path.join(base, linha.caminho);
      if (!destino.startsWith(`${base}${path.sep}`)) throw new Error('caminho fora da pasta');
      const imagem = await desenhar(linha);
      await fs.mkdir(path.dirname(destino), { recursive: true, mode: 0o700 });
      await fs.writeFile(`${destino}.novo`, imagem, { mode: 0o600 });
      await fs.rename(`${destino}.novo`, destino);
      feitos.push({ caminho: linha.caminho, bytes: imagem.length });
    }
  }));
  await db.query(`UPDATE public.armazenamento_objetos o SET bytes = x.bytes, confirmado = true, atualizado_em = now() FROM jsonb_to_recordset($1::jsonb) AS x(caminho text, bytes bigint) WHERE o.caminho = x.caminho`, [JSON.stringify(feitos)]);
  await db.query(`UPDATE public.paciente_documentos d SET meta = d.meta || jsonb_build_object('tamanho', o.bytes) FROM public.armazenamento_objetos o WHERE o.caminho = d.storage_path AND d.legacy_id LIKE 'exemplo-%'`);
  console.log(`imagens de exemplo: ${feitos.length}, ${Math.round(feitos.reduce((t, f) => t + f.bytes, 0) / 1024)} KB`);
} finally {
  await db.end();
}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await gravarImagens();
