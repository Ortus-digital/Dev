import { Body, Controller, Header, HttpCode, Post } from '@nestjs/common';
import { ehErroDoBanco, Recusa } from '../comum/erros';
import { Quem, type Pessoa } from '../login/pessoa';
import { DadosService } from './dados.service';
import { PedidoInvalido, type Pergunta } from './montar';
import type { Pedido } from '@/lib/dados/pedido';

/** O pedido não combina com a coluna (sim/não numa coluna de texto, chave que não é única): engano de quem pediu, e não defeito. */
const NAO_COMBINA = ['42804', '42883', '42P10'];

/**
 * POST /api/dados — ler e gravar as tabelas da clínica.
 *
 * Sempre POST, com o pedido no corpo: nome, CPF e telefone de paciente nunca
 * aparecem no endereço, que fica nos registros do servidor.
 */
@Controller('dados')
export class DadosController {
  constructor(private readonly dados: DadosService) {}

  @Post()
  @HttpCode(200)
  @Header('Content-Type', 'application/json; charset=utf-8')
  executar(@Quem() pessoa: Pessoa, @Body() pedido: Pedido): Promise<string> {
    if (!pedido || typeof pedido !== 'object' || typeof pedido.tabela !== 'string') throw new Recusa(400, 'Pedido inválido.', { code: 'pedido_invalido' });
    return this.atender(() => this.dados.executar(pessoa, pedido));
  }

  /**
   * POST /api/dados/novidades { pedidos: [{ tabela, filtros }] } → { tem: [true, false, …] }, na mesma ordem.
   *
   * O aplicativo pergunta de todas as tabelas de uma vez se há linha nova, e só lê as que têm: parado, faz um pedido por
   * ciclo no lugar de um por tabela.
   */
  @Post('novidades')
  @HttpCode(200)
  async novidades(@Quem() pessoa: Pessoa, @Body() corpo: { pedidos?: Pergunta[] }): Promise<{ tem: boolean[] }> {
    return { tem: await this.atender(() => this.dados.novidades(pessoa, corpo?.pedidos ?? [])) };
  }

  private async atender<T>(fazer: () => Promise<T>): Promise<T> {
    try {
      return await fazer();
    } catch (erro) {
      if (erro instanceof PedidoInvalido) throw new Recusa(400, 'Pedido inválido.', { code: erro.codigo, message: erro.message });
      if (ehErroDoBanco(erro) && NAO_COMBINA.includes(erro.code)) throw new Recusa(400, 'Pedido inválido.', { code: erro.code, message: erro.message });
      throw erro;
    }
  }
}
