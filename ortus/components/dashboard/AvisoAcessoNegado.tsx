'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useClinica } from '@/app/context/ClinicaContext';
import Aviso from '@/components/ui/Aviso';
import { podeAbrir } from '@/lib/acessoModulos';
import { syncModuleAccessCookie } from '@/lib/authCookies';
import { destinoInterno } from '@/lib/destinoInterno';
import { useModulos } from '@/lib/useModulos';

const NESTA_CLINICA = 'Esta tela não está liberada para você nesta clínica. Quem administra libera em Equipe.';
const EM_TODAS = 'Em Todas as clínicas só abre o que está liberado para você em todas elas. Escolha uma unidade no menu.';
const TEMPO_NA_TELA_MS = 7000;

/**
 * O guarda e o proxy mandam para o Início com ?acesso=negado: aqui a pessoa fica sabendo por quê.
 *
 * O proxy decide pelo que o navegador lembrava e diz em `tela` o que foi pedido. Se quem administra
 * já liberou, o banco sabe: a pessoa segue para a tela em vez de ler que não pode.
 */
export default function AvisoAcessoNegado() {
  const busca = useSearchParams();
  const negado = busca.get('acesso') === 'negado';
  const tela = busca.get('tela');
  const pathname = usePathname();
  const router = useRouter();
  const acesso = useModulos();
  const { activeClinicId } = useClinica();
  const [texto, setTexto] = useState<string | null>(null);
  // Fora do efeito: tirar o parâmetro do endereço roda o efeito de novo, e a limpeza dele deixaria o aviso na tela para sempre.
  const relogio = useRef<number | null>(null);
  const ultimaIda = useRef<{ para: string; em: number } | null>(null);

  useEffect(() => {
    if (!negado) return;
    const destino = destinoInterno(tela, ['/dashboard', '/login', '/selecao']);
    const acabouDeTentar = ultimaIda.current?.para === destino && Date.now() - ultimaIda.current.em < 5000;
    if (destino && !acabouDeTentar) {
      if (!acesso.pronto) return;
      if (podeAbrir(acesso, new URL(destino, window.location.origin).pathname)) {
        ultimaIda.current = { para: destino, em: Date.now() };
        // Outra aba, em outra unidade, pode ter trocado o cookie: volta a ser o desta antes de pedir a tela.
        syncModuleAccessCookie(acesso.mapa);
        router.replace(destino);
        return;
      }
    }
    setTexto(activeClinicId === 'all' ? EM_TODAS : NESTA_CLINICA);
    // Sai do endereço: recarregar a página não repete o aviso.
    window.history.replaceState(null, '', pathname);
    if (relogio.current !== null) window.clearTimeout(relogio.current);
    relogio.current = window.setTimeout(() => setTexto(null), TEMPO_NA_TELA_MS);
  }, [negado, tela, acesso, activeClinicId, pathname, router]);

  useEffect(() => () => { if (relogio.current !== null) window.clearTimeout(relogio.current); }, []);

  return <Aviso mensagem={texto} />;
}
