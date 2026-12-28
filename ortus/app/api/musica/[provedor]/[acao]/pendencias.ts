import type { ProvedorMusica } from '@/lib/musicaServidor';

/**
 * No aplicativo a volta da conexão abre no navegador do sistema (ou na janela do
 * YouTube Music), que não tem os cookies da janela do Ortus. O programa atende uma
 * pessoa só, na própria máquina: o que ela começou fica aqui até a volta.
 */
type Pendencia = { provedor: ProvedorMusica; verifier: string; expira: number; refresh?: string };

const DEZ_MINUTOS_MS = 10 * 60 * 1000;
/** `spotify:<state>` → o que começou. */
const pendencias = new Map<string, Pendencia>();

function emDia() {
  const agora = Date.now();
  for (const [chave, item] of pendencias) if (item.expira < agora) pendencias.delete(chave);
  return pendencias;
}

export function guardarPendencia(provedor: ProvedorMusica, estado: string, verifier: string): void {
  emDia().set(`${provedor}:${estado}`, { provedor, verifier, expira: Date.now() + DEZ_MINUTOS_MS });
}

export function verifierDaPendencia(provedor: ProvedorMusica, estado: string): string | undefined {
  return emDia().get(`${provedor}:${estado}`)?.verifier;
}

export function guardarRefreshPendente(provedor: ProvedorMusica, estado: string, refresh: string): void {
  const item = pendencias.get(`${provedor}:${estado}`);
  if (item) item.refresh = refresh;
}

/** Entrega o refresh uma vez, para a janela do aplicativo gravar o cookie dela. */
export function recolherRefresh(provedor: ProvedorMusica): string | null {
  for (const [chave, item] of emDia()) {
    if (item.provedor !== provedor || !item.refresh) continue;
    pendencias.delete(chave);
    return item.refresh;
  }
  return null;
}
