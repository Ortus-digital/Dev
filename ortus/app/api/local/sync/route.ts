import { NextResponse } from 'next/server';
import { estadoSync, sincronizarAgora, type EstadoSync } from '@/lib/local/ponte';
import { exigirSessaoLocal, falhaLocal } from '@/lib/local/rota';
import { ERRO_INTERNO } from '@/lib/registro';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const FALTA_ATUALIZACAO =
  'O servidor do Ortus ainda não recebeu a atualização que este aplicativo usa. O que foi feito aqui está guardado e sobe sozinho quando ela chegar.';
/** Diferença pequena de relógio é normal; o aviso só aparece quando ela atrapalha a pessoa. */
const RELOGIO_ERRADO_MS = 5 * 60_000;

/**
 * O que a tela mostra. O erro do sincronizador traz a resposta crua da nuvem: fica
 * no log, e a tela recebe uma frase escolhida aqui.
 */
function paraTela({ ultimoErro, faltaAtualizacao, relogioMs, ...estado }: EstadoSync) {
  return {
    ...estado,
    ultimoErro: ultimoErro ? ERRO_INTERNO : null,
    recado: faltaAtualizacao ? FALTA_ATUALIZACAO : ultimoErro ? ERRO_INTERNO : null,
    relogioMinutos: Math.abs(relogioMs || 0) > RELOGIO_ERRADO_MS ? Math.round(-relogioMs / 60_000) : 0,
  };
}

/** Estado do backup na nuvem (usado pelo indicador fixo do shell). */
export async function GET(req: Request) {
  const sessao = await exigirSessaoLocal(req, { semDados: true });
  if ('resposta' in sessao) return sessao.resposta;

  try {
    return NextResponse.json(paraTela(await estadoSync()));
  } catch (err) {
    return falhaLocal('api/local/sync', err);
  }
}

/** Força um ciclo de envio/recebimento agora. */
export async function POST(req: Request) {
  const sessao = await exigirSessaoLocal(req, { semDados: true });
  if ('resposta' in sessao) return sessao.resposta;

  try {
    return NextResponse.json(paraTela(await sincronizarAgora()));
  } catch (err) {
    return falhaLocal('api/local/sync', err);
  }
}
