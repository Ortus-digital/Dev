import type { ReactNode } from 'react';

const aVista = (el: HTMLElement | null) => { el?.scrollIntoView({ block: 'nearest' }); };

/**
 * Por que a gravação não foi feita. Fica no fim da parte que rola: num popup comprido nasceria fora da vista, e o botão
 * pareceria não fazer nada. Ao aparecer, rola até ela.
 */
export default function ErroDoPopup({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <p ref={aVista} className={`text-sm text-red-600 ${className}`} role="alert">{children}</p>;
}
