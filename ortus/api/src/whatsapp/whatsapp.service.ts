import { HttpException, Injectable } from '@nestjs/common';
import { ERRO_INTERNO } from '@/lib/registro';
import { ligarGatewayNaApi } from '@/lib/whatsappGateway';
import {
  chaveDaClinica, criarRotaWhatsapp, MODULO_DO_WHATSAPP, TUDO,
  type AcessoWhatsapp, type PacienteComTelefone, type PedidoWhatsapp, type RespostaWhatsapp,
} from '@/lib/whatsappRota';
import { BancoService } from '../banco/banco.service';
import { ChamadorService, type Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { EscritaService } from '../comum/escrita.service';
import { RegistroService } from '../comum/registro.service';
import { AgenteWhatsappService } from './agente.service';

/** A metade do site da rota do WhatsApp. O que ela faz está em lib/whatsappRota.ts. */
@Injectable()
export class WhatsappService {
  private readonly rota: ReturnType<typeof criarRotaWhatsapp>;

  constructor(
    banco: BancoService,
    registro: RegistroService,
    escrita: EscritaService,
    private readonly chamadores: ChamadorService,
    private readonly agente: AgenteWhatsappService,
  ) {
    const registrar: RegistroService['falha'] = (contexto, erro) => registro.falha(contexto, erro);
    ligarGatewayNaApi({
      registrar,
      chamarAgente: (clinicaId, caminho, init) => this.agente.comando(clinicaId, caminho, init),
    });
    this.rota = criarRotaWhatsapp({
      registrar,
      lerPacientes: (clinicaId) => banco.linhas<PacienteComTelefone>(
        'SELECT id, nome, telefone FROM pacientes WHERE clinica_id = $1 AND telefone IS NOT NULL ORDER BY id', [clinicaId],
      ),
      // Enviar fala em nome da clínica e é serviço da assinatura, como o lembrete: em modo de consulta não sai. O envio
      // não grava no banco, então o gatilho não o barra. Ler, conectar e desconectar seguem livres.
      conferirEnvio: (clinicaId) => escrita.exigir(clinicaId),
      gerarCodigoAgente: (clinicaId) => this.agente.gerarCodigo(clinicaId),
    });
  }

  async atender(como: 'consultar' | 'executar', chamador: Chamador, pedido: PedidoWhatsapp & { clinicaId?: unknown }): Promise<RespostaWhatsapp> {
    try {
      return await this.rota[como](await this.acesso(chamador, pedido.clinicaId), pedido);
    } catch (erro) {
      if (erro instanceof HttpException) throw erro;
      await this.rota.anotar(`inesperada_${como}`, pedido.clinicaId, erro);
      return { status: 500, corpo: { erro: ERRO_INTERNO } };
    }
  }

  private async acesso(chamador: Chamador, pedida: unknown): Promise<AcessoWhatsapp> {
    const clinicaId = chaveDaClinica(pedida);
    if (!clinicaId) throw new Recusa(400, 'Clínica inválida.');
    // O administrador da clínica enxerga todos os módulos, como na tela.
    if (await this.chamadores.ehAdmin(chamador, clinicaId)) return { clinicaId, ...TUDO };
    const podeConversar = await this.chamadores.temAlgumModulo(chamador, clinicaId, [MODULO_DO_WHATSAPP]);
    if (!podeConversar) await this.chamadores.exigirAcesso(chamador, clinicaId, 'Sem permissão para esta clínica.');
    return { clinicaId, podeConectar: false, podeConversar };
  }
}
