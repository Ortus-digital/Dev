import { useCallback, useEffect, useRef } from 'react';

/** Sem a janela perder o foco neste tempo, a outra página abriu atrás ou não abriu: a tela se solta assim mesmo. */
const SOLTAR_MS = 8000;

/**
 * Para a tela que manda a pessoa a outro site (pagamento, Google): devolve `sair(url)` e roda `aoVoltar`
 * quando ela volta, para o botão parar de girar e a tela conferir o que mudou. Ela volta de três jeitos:
 *   - pelo botão do navegador, que devolve a página congelada como estava;
 *   - no aplicativo de computador, em que o outro site abre no navegador e esta janela continua aqui;
 *   - no celular, quando o endereço abre o aplicativo do provedor por cima do navegador.
 * Nos dois últimos a página nunca saiu do lugar: o sinal é a janela voltar a ter foco.
 */
export function useVoltaDaPagina(aoVoltar: () => void): (url: string) => void {
  const funcao = useRef(aoVoltar);
  useEffect(() => { funcao.current = aoVoltar; });
  const saiu = useRef(false);
  const longe = useRef(false);
  const ultima = useRef(0);

  const voltar = useCallback(() => {
    longe.current = false;
    // Página congelada, foco e visibilidade avisam juntos da mesma volta.
    if (Date.now() - ultima.current < 1000) return;
    ultima.current = Date.now();
    funcao.current();
  }, []);

  useEffect(() => {
    const congelada = (e: PageTransitionEvent) => { if (e.persisted) voltar(); };
    const perdeuFoco = () => { if (saiu.current) longe.current = true; };
    const ganhouFoco = () => { if (longe.current && document.visibilityState === 'visible') voltar(); };
    const visibilidade = () => (document.visibilityState === 'visible' ? ganhouFoco() : perdeuFoco());
    window.addEventListener('pageshow', congelada);
    window.addEventListener('blur', perdeuFoco);
    window.addEventListener('focus', ganhouFoco);
    document.addEventListener('visibilitychange', visibilidade);
    return () => {
      window.removeEventListener('pageshow', congelada);
      window.removeEventListener('blur', perdeuFoco);
      window.removeEventListener('focus', ganhouFoco);
      document.removeEventListener('visibilitychange', visibilidade);
    };
  }, [voltar]);

  const relogio = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (relogio.current) clearTimeout(relogio.current); }, []);

  return useCallback((url: string) => {
    saiu.current = true;
    longe.current = false;
    if (relogio.current) clearTimeout(relogio.current);
    relogio.current = setTimeout(() => { if (!longe.current) voltar(); }, SOLTAR_MS);
    window.location.assign(url);
  }, [voltar]);
}
