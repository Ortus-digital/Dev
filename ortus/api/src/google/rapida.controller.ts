import { All, Controller } from '@nestjs/common';
import { BackupService } from '../backup/backup.service';
import { SoAgendador } from '../comum/agendador';
import { RegistroService } from '../comum/registro.service';
import { RotinasService } from '../comum/rotinas.service';
import { AvisoDoSuporteService } from '../suporte/aviso.service';
import { BloqueiosService } from './bloqueios.service';
import { FilaService, type ResultadoFila } from './fila.service';

/**
 * Rotina rápida, a cada 2 minutos:
 * - envia ao Google Agenda o que está na fila (inclusive o que falhou antes);
 * - lê os compromissos marcados direto no Google (bloqueios);
 * - avisa o suporte da Ortus das mensagens que ninguém viu;
 * - termina de guardar a cópia de segurança que parou por falta de tempo.
 */
@Controller('rotinas')
export class RapidaController {
  constructor(
    private readonly rotinas: RotinasService,
    private readonly registro: RegistroService,
    private readonly fila: FilaService,
    private readonly bloqueios: BloqueiosService,
    private readonly avisos: AvisoDoSuporteService,
    private readonly copias: BackupService,
  ) {}

  @SoAgendador()
  @All('rapida')
  rapida() {
    const inicio = Date.now();
    return this.rotinas.executar('rapida', async () => {
      let paradas = 0;
      /** Uma parte que para com erro não segura as outras. */
      const parte = async <T>(etapa: string, fazer: () => Promise<T>, vazio: T): Promise<T> => {
        try {
          return await fazer();
        } catch (erro) {
          paradas += 1;
          await this.registro.falha({ origem: 'rotina/rapida', extra: { etapa } }, erro);
          return vazio;
        }
      };
      const fila = await parte<ResultadoFila>('google_fila', () => this.fila.processar({ limite: 200, prazoMs: 25_000 }), { processados: 0, enviados: 0, removidos: 0, falhas: 0 });
      const bloqueios = await parte('google_bloqueios', () => this.bloqueios.ler({ prazoMs: Math.max(5_000, 45_000 - (Date.now() - inicio)) }), { conexoes: 0, gravados: 0, apagados: 0, falhas: 0 });
      const suporte = await parte('suporte', () => this.avisos.avisarPendentes({ ate: inicio + 48_000 }), { avisadas: 0, olhando: false, falhas: 0 });
      const copias = await parte('copias', () => this.copias.continuarCopias(inicio + 45_000), { terminadas: 0, pendentes: 0 });
      return {
        ok: paradas === 0 && fila.falhas === 0 && bloqueios.falhas === 0 && suporte.falhas === 0,
        resumo: {
          google_processados: fila.processados,
          google_enviados: fila.enviados,
          google_removidos: fila.removidos,
          google_falhas: fila.falhas,
          google_ignorado: fila.ignorado ?? null,
          bloqueios_conexoes: bloqueios.conexoes,
          bloqueios_gravados: bloqueios.gravados,
          bloqueios_apagados: bloqueios.apagados,
          suporte_avisadas: suporte.avisadas,
          suporte_olhando: suporte.olhando,
          copias_terminadas: copias.terminadas,
          copias_pendentes: copias.pendentes,
          partes_paradas: paradas,
        },
      };
    });
  }
}
