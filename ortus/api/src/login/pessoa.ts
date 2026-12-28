import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

/** Quem está logado, pelo token do pedido. O que ela pode fazer é o banco que diz. */
export type Pessoa = { id: string; email: string | null; sessao: string };

export type PedidoComPessoa = Request & { pessoa?: Pessoa };

export const ROTA_ABERTA = 'ortus:rota-aberta';

/**
 * Esta rota atende quem não entrou. Toda rota pede login, a não ser as marcadas
 * com `@Aberta()`: esquecer a marca fecha a rota, em vez de abrir.
 */
export const Aberta = () => SetMetadata(ROTA_ABERTA, true);

/** A pessoa logada. Em rota aberta pode ser `null`. */
export const Quem = createParamDecorator((_dado: unknown, contexto: ExecutionContext): Pessoa | null =>
  contexto.switchToHttp().getRequest<PedidoComPessoa>().pessoa ?? null);
