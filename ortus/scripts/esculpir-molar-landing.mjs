import { writeFile } from 'node:fs/promises';
import { BufferAttribute, BufferGeometry, Color, Mesh, MeshStandardMaterial } from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

// GLTFExporter usa FileReader para converter o Blob final em ArrayBuffer.
globalThis.FileReader ??= class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((result) => {
      this.result = result;
      this.onloadend?.();
    });
  }
};

const clamp = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
};

// União suave de dois campos: cria uma transição contínua, sem emendas.
function unir(a, b, raio) {
  const h = Math.max(raio - Math.abs(a - b), 0) / raio;
  return Math.min(a, b) - h * h * raio * 0.25;
}

function elipsoide(x, y, z, rx, ry, rz) {
  const a = x / rx;
  const b = y / ry;
  const c = z / rz;
  const k = Math.hypot(a, b, c);
  return k === 0 ? -Math.min(rx, ry, rz) : k * (k - 1) / Math.hypot(a / rx, b / ry, c / rz);
}

function campo(x, y, z) {
  const u = Math.max(Math.abs(x), Math.abs(z));
  const v = Math.min(Math.abs(x), Math.abs(z));

  // Mesmo perfil nos quatro quadrantes; a transição do colo não cria anéis.
  const largura = 0.78 + 0.29 * smooth((y + 0.60) / 1.25);
  const horizontal = (Math.abs(u / largura) ** 1.72 + Math.abs(v / largura) ** 1.72) ** (1 / 1.72);
  const vertical = Math.abs(y - 0.41) / (y >= 0.41 ? 0.67 : 0.96);
  const nucleo = ((horizontal ** 2.85 + vertical ** 2.85) ** (1 / 2.85) - 1) * 0.78;

  const cuspides = quatroLobos(u, y - 0.60, v, 0.63, 0.49, 0.66, 0.55, 0.25);
  const coroa = unir(nucleo, cuspides, 0.29);

  // Quatro raízes de mesma altura, giradas 90° entre si, com eixos paralelos.
  const t = clamp((0.24 - y) / 1.58);
  const raio = 1.14 - 0.39 * t;
  const raizes = quatroLobos(u, y + 0.55, v, 0.66, 0.335 * raio, 0.79, 0.31 * raio, 0.07);
  return unir(coroa, raizes, 0.08 + 0.28 * smooth((y + 0.87) / 0.63));
}

function quatroLobos(x, y, z, eixo, rx, ry, rz, mistura) {
  const parX = unir(elipsoide(x - eixo, y, z, rx, ry, rz), elipsoide(x + eixo, y, z, rx, ry, rz), mistura);
  const parZ = unir(elipsoide(z - eixo, y, x, rx, ry, rz), elipsoide(z + eixo, y, x, rx, ry, rz), mistura);
  return unir(parX, parZ, mistura);
}

// Confere as reflexões e a invariância a giros de 90° antes de gerar o GLB.
for (let x = 0.07; x < 1.4; x += 0.16) {
  for (let z = 0.03; z < 1.4; z += 0.19) {
    for (let y = -1.35; y < 1.4; y += 0.21) {
      const d = campo(x, y, z);
      if (Math.abs(d - campo(-x, y, z)) > 1e-9 || Math.abs(d - campo(z, y, -x)) > 1e-9) {
        throw new Error('O perfil deixou de ser simétrico.');
      }
    }
  }
}

const resolucao = 84;
const extensao = 1.47;
const maxTriangulos = 65000;
const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.3 });
const volume = new MarchingCubes(resolucao, material, false, false, maxTriangulos);
volume.isolation = 0;
const coordenadas = Array.from({ length: resolucao }, (_, i) => (2 * i / resolucao - 1) * extensao);
for (let z = 0; z < resolucao; z++) {
  for (let y = 0; y < resolucao; y++) {
    for (let x = 0; x < resolucao; x++) {
      volume.setCell(x, y, z, -campo(coordenadas[x], coordenadas[y], coordenadas[z]));
    }
  }
}
volume.update();
if (!volume.count || volume.count > maxTriangulos * 3) {
  throw new Error('O volume do molar ficou vazio ou excedeu o limite da malha.');
}

// O volume é uma etapa de geração. O browser recebe apenas a malha indexada.
const raw = new BufferGeometry();
raw.setAttribute('position', new BufferAttribute(volume.positionArray.slice(0, volume.count * 3), 3));
const geometry = mergeVertices(raw, 0.00001);
geometry.scale(extensao, extensao, extensao);

const positions = geometry.getAttribute('position');
// Deriva as normais da superfície contínua, sem vincular os reflexos à triangulação.
const normals = new Float32Array(positions.count * 3);
const passo = 0.003;
for (let i = 0; i < positions.count; i++) {
  const x = positions.getX(i);
  const y = positions.getY(i);
  const z = positions.getZ(i);
  const nx = campo(x + passo, y, z) - campo(x - passo, y, z);
  const ny = campo(x, y + passo, z) - campo(x, y - passo, z);
  const nz = campo(x, y, z + passo) - campo(x, y, z - passo);
  const comprimento = Math.hypot(nx, ny, nz) || 1;
  normals.set([nx / comprimento, ny / comprimento, nz / comprimento], i * 3);
}
geometry.setAttribute('normal', new BufferAttribute(normals, 3));
geometry.center();

const enamel = new Color('#fffdfa');
const root = new Color('#e7decf');
const tint = new Color();
const colors = new Uint8Array(positions.count * 3);
for (let i = 0; i < positions.count; i++) {
  const y = positions.getY(i);
  tint.copy(enamel).lerp(root, smooth((0.08 - y) / 1.4));
  colors[i * 3] = Math.round(tint.r * 255);
  colors[i * 3 + 1] = Math.round(tint.g * 255);
  colors[i * 3 + 2] = Math.round(tint.b * 255);
}
geometry.setAttribute('color', new BufferAttribute(colors, 3, true));

const mesh = new Mesh(geometry, material);
mesh.name = 'Molar';
const glb = await new GLTFExporter().parseAsync(mesh, { binary: true });
await writeFile(new URL('../public/landing/molar.glb', import.meta.url), Buffer.from(glb));
console.log(`molar.glb: ${positions.count} vértices, ${glb.byteLength} bytes`);

// Depois de gerar, o GLB é otimizado (metade dos vértices + quantização):
//   npx @gltf-transform/cli optimize public/landing/molar.glb public/landing/molar.glb \
//     --compress quantize --simplify true --simplify-ratio 0.5 --simplify-error 0.001
