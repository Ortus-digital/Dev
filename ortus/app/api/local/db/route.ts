import { NextResponse } from 'next/server';
import {
  consultarLocal,
  contarLocal,
  gravarLoteLocal,
  gravarVariasLocal,
  type FiltroLocal,
  type OperacaoLocal,
  type OrdemLocal,
} from '@/lib/local/ponte';
import { exigirJanelaLocal, exigirSessaoLocal, falhaLocal } from '@/lib/local/rota';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Corpo = {
  tabela?: string;
  op?: 'select' | 'count' | 'insert' | 'update' | 'upsert' | 'delete' | 'lote';
  filtros?: FiltroLocal[];
  ordem?: OrdemLocal[];
  limite?: number;
  offset?: number;
  dados?: Record<string, unknown> | Record<string, unknown>[];
  id?: string | number | null;
  chaves?: string[];
  ignorarRepetidos?: boolean;
  operacoes?: (OperacaoLocal & { esperado?: Record<string, unknown> })[];
};

/**
 * Porta de dados do renderer para o SQLite.
 *
 * É o mesmo contrato para todas as telas migradas: select/count/insert/
 * update/delete, e `lote` para várias gravações que valem juntas ou não valem.
 * O processo principal cuida de carimbar `updated_at`, de enfileirar a escrita
 * para a nuvem, de fazer cada pedido inteiro numa transação e de mostrar só o
 * que a pessoa que está no computador veria no site (`daPessoa`).
 */
export async function POST(req: Request) {
  const sessao = await exigirSessaoLocal(req, { json: true });
  if ('resposta' in sessao) return sessao.resposta;

  const corpo = (await req.json().catch(() => ({}))) as Corpo;
  try {
    if (corpo.op === 'lote') {
      if (!Array.isArray(corpo.operacoes)) return NextResponse.json({ erro: 'Informe as operações.' }, { status: 400 });
      return NextResponse.json({ dados: await gravarLoteLocal(corpo.operacoes) });
    }
    if (!corpo.tabela) return NextResponse.json({ erro: 'Informe a tabela.' }, { status: 400 });

    switch (corpo.op || 'select') {
      case 'count': {
        const total = await contarLocal(corpo.tabela, { filtros: corpo.filtros || [], daPessoa: true });
        return NextResponse.json({ total });
      }
      case 'select': {
        const dados = await consultarLocal(corpo.tabela, {
          filtros: corpo.filtros || [],
          ordem: corpo.ordem || [],
          limite: corpo.limite,
          offset: corpo.offset,
          daPessoa: true,
        });
        return NextResponse.json({ dados });
      }
      case 'insert':
      case 'update':
      case 'upsert':
      case 'delete': {
        const dados = await gravarVariasLocal({
          tabela: corpo.tabela,
          op: corpo.op as 'insert' | 'update' | 'upsert' | 'delete',
          dados: corpo.dados,
          id: corpo.id,
          filtros: corpo.filtros || [],
          chaves: corpo.chaves || [],
          ignorarRepetidos: corpo.ignorarRepetidos === true,
          daPessoa: true,
        });
        return NextResponse.json({ dados });
      }
      default:
        return NextResponse.json({ erro: 'Operação inválida.' }, { status: 400 });
    }
  } catch (err) {
    return falhaLocal('api/local/db', err);
  }
}

export async function GET(req: Request) {
  const fora = exigirJanelaLocal(req);
  if (fora) return fora;
  return NextResponse.json({ ok: true, tabelas: 'use POST' });
}
