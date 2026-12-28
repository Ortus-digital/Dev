import { Module } from '@nestjs/common';
import { PagamentoService } from './pagamento.service';

/** O provedor de pagamento, sozinho: o vigia também pergunta se dá para cobrar, sem precisar do resto das assinaturas. */
@Module({ providers: [PagamentoService], exports: [PagamentoService] })
export class PagamentoModule {}
