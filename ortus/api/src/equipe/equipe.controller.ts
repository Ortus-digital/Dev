import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { QuemChama, SoProfissional } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { emailValido } from '../email/email';
import { Quem, type Pessoa } from '../login/pessoa';
import { EquipeService } from './equipe.service';
import { numero, numeros, texto } from './pedido';

/** Fora o cadastro de funcionário, quem confere se a pessoa pode é o banco, com a identidade de quem pede. */
@Controller()
export class EquipeController {
  constructor(private readonly equipe: EquipeService) {}

  /** Funcionário novo. A senha temporária volta uma vez só, para quem administra entregar em mãos. */
  @SoProfissional()
  @Post('admin/criar-usuario')
  @HttpCode(200)
  criarFuncionario(@QuemChama() chamador: Chamador, @Body() corpo: { nome?: unknown; email?: unknown; cargo?: unknown; clinicas?: unknown }) {
    const nome = texto(corpo?.nome, 120);
    const email = texto(corpo?.email, 255).toLowerCase();
    if (!nome || !emailValido(email)) throw new Recusa(400, 'Nome e e-mail válido são obrigatórios.');
    if (!Array.isArray(corpo.clinicas) || !corpo.clinicas.length) throw new Recusa(400, 'Selecione pelo menos uma unidade de acesso.');
    const clinicas = numeros(corpo.clinicas);
    if (!clinicas) throw new Recusa(400, 'Unidade inválida.');
    return this.equipe.criarFuncionario(chamador, { nome, email, cargo: texto(corpo.cargo, 80), clinicas });
  }

  @Get('equipe/redes')
  redes(@Quem() pessoa: Pessoa) {
    return this.equipe.redesQueAdministra(pessoa);
  }

  @Get('equipe/pessoas/:id/acesso')
  acesso(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number) {
    return this.equipe.acesso(pessoa, id);
  }

  @Patch('equipe/pessoas/:id/acesso')
  mudarAcesso(
    @Quem() pessoa: Pessoa,
    @Param('id', ParseIntPipe) id: number,
    @Body() corpo: { modulos?: unknown; nivel_acesso?: unknown; cargo?: unknown },
  ) {
    const nivel = corpo?.nivel_acesso ?? null;
    if (nivel !== null && nivel !== 'comum' && nivel !== 'admin') throw new Recusa(400, 'Nível de acesso inválido.');
    return this.equipe.mudarAcesso(pessoa, id, {
      modulos: Array.isArray(corpo?.modulos) ? corpo.modulos : [],
      nivel,
      cargo: texto(corpo?.cargo, 80) || null,
    });
  }

  @Post('equipe/pessoas/:id/reativar')
  @HttpCode(200)
  reativar(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number) {
    return this.equipe.reativar(pessoa, id);
  }

  @Get('equipe/pessoas/:id/convites')
  convites(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number, @Query('clinica', ParseIntPipe) clinica: number) {
    return this.equipe.convitesPendentesDe(pessoa, id, clinica);
  }

  @Post('equipe/pessoas/:id/retirar')
  @HttpCode(200)
  retirar(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number, @Body() corpo: { clinica?: unknown; tarefas_para?: unknown }) {
    return this.equipe.retirar(pessoa, id, numero(corpo?.clinica), numero(corpo?.tarefas_para));
  }
}
