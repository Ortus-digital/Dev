'use client';

import { Environment, Lightformer, useGLTF } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import { Suspense, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { type Group, type Mesh } from 'three';

const ROTACAO_X = 0.10;
const ROTACAO_Y = 0;

interface DenteCenaProps {
  controle: RefObject<HTMLDivElement | null>;
  onPronto: (valor: boolean) => void;
}

function Molar({ controle, onPronto }: DenteCenaProps) {
  const { nodes } = useGLTF('/landing/molar.glb');
  const molar = nodes.Molar as Mesh;
  const grupo = useRef<Group>(null);
  const renderizado = useRef(false);
  const { camera, gl, invalidate, size } = useThree();

  useLayoutEffect(() => {
    camera.zoom = Math.min(size.height / 3.05, size.width / 2.55);
    camera.updateProjectionMatrix();
    invalidate();
  }, [camera, invalidate, size.height, size.width]);

  useEffect(() => {
    const canvas = gl.domElement;
    const area = controle.current;
    const dente = grupo.current;
    if (!area || !dente) return;
    const superficie = area;
    const modelo = dente;
    let gesto: { id: number; x: number; escala: number } | null = null;

    function girar(x: number) {
      modelo.rotation.x = ROTACAO_X;
      modelo.rotation.z = 0;
      modelo.rotation.y += x;
      invalidate();
    }

    function iniciar(event: PointerEvent) {
      if (gesto || event.button !== 0 || !event.isPrimary) return;
      gesto = {
        id: event.pointerId,
        x: event.clientX,
        escala: Math.PI / Math.max(1, superficie.clientWidth),
      };
      superficie.setPointerCapture(event.pointerId);
    }

    function mover(event: PointerEvent) {
      if (!gesto || event.pointerId !== gesto.id) return;
      girar((event.clientX - gesto.x) * gesto.escala);
      gesto.x = event.clientX;
    }

    function parar(event: PointerEvent) {
      if (event.pointerId === gesto?.id) gesto = null;
    }

    function teclado(event: KeyboardEvent) {
      const passo = Math.PI / 12;
      switch (event.key) {
        case 'ArrowLeft': girar(-passo); break;
        case 'ArrowRight': girar(passo); break;
        case 'Home':
          modelo.rotation.set(ROTACAO_X, ROTACAO_Y, 0);
          invalidate();
          break;
        default: return;
      }
      event.preventDefault();
    }

    function contextoPerdido() {
      renderizado.current = false;
      gesto = null;
      onPronto(false);
    }

    function contextoRestaurado() {
      invalidate();
    }

    superficie.addEventListener('pointerdown', iniciar);
    superficie.addEventListener('pointermove', mover);
    superficie.addEventListener('pointerup', parar);
    superficie.addEventListener('pointercancel', parar);
    superficie.addEventListener('lostpointercapture', parar);
    superficie.addEventListener('keydown', teclado);
    canvas.addEventListener('webglcontextlost', contextoPerdido);
    canvas.addEventListener('webglcontextrestored', contextoRestaurado);
    return () => {
      superficie.removeEventListener('pointerdown', iniciar);
      superficie.removeEventListener('pointermove', mover);
      superficie.removeEventListener('pointerup', parar);
      superficie.removeEventListener('pointercancel', parar);
      superficie.removeEventListener('lostpointercapture', parar);
      superficie.removeEventListener('keydown', teclado);
      canvas.removeEventListener('webglcontextlost', contextoPerdido);
      canvas.removeEventListener('webglcontextrestored', contextoRestaurado);
    };
  }, [controle, gl, invalidate, onPronto]);

  return (
    <group ref={grupo} rotation={[ROTACAO_X, ROTACAO_Y, 0]}>
      <mesh
        geometry={molar.geometry}
        onAfterRender={(renderer) => {
          if (renderizado.current || renderer.getContext().isContextLost()) return;
          renderizado.current = true;
          queueMicrotask(() => onPronto(true));
        }}
      >
        <meshPhysicalMaterial
          vertexColors
          roughness={0.31}
          metalness={0}
          ior={1.61}
          clearcoat={0.58}
          clearcoatRoughness={0.17}
          specularIntensity={0.87}
          envMapIntensity={0.85}
        />
      </mesh>
    </group>
  );
}

export default function DenteHeroCena(props: DenteCenaProps) {
  return (
    <Canvas
      orthographic
      camera={{ position: [0, 0, 7], near: 0.1, far: 30 }}
      dpr={[1, 1.75]}
      frameloop="demand"
      gl={{ alpha: true, antialias: true }}
    >
      <hemisphereLight args={['#eff5ff', '#8896ae', 0.58]} />
      <directionalLight position={[-3, 4.5, 3.5]} color="#fff1df" intensity={1.55} />
      <directionalLight position={[3, 1, 4]} color="#e2edff" intensity={0.30} />
      <Environment resolution={128} frames={1}>
        {/* Janela ampla à esquerda e preenchimento frio do lado oposto. */}
        <Lightformer position={[-3.4, 3.5, 4.0]} target={[0, 0, 0]} scale={[2.0, 4.7, 1]} color="#fff6e9" intensity={4.2} />
        <Lightformer position={[-1.85, 3.5, 4.45]} target={[0, 0, 0]} scale={[0.9, 4.7, 1]} color="#fffbf5" intensity={2.6} />
        <Lightformer position={[4.0, 2.0, -2.6]} target={[0, 0, 0]} scale={[2.3, 4.8, 1]} color="#e0edff" intensity={2.7} />
        <Lightformer position={[2.0, 0.0, 4.0]} target={[0, 0, 0]} scale={[3.9, 3.6, 1]} color="#eff5ff" intensity={0.55} />
      </Environment>
      <Suspense fallback={null}>
        <Molar {...props} />
      </Suspense>
    </Canvas>
  );
}
