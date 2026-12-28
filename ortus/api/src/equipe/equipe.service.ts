import { Injectable } from '@nestjs/common';
import { MODULES } from '@/lib/modules';
import { PERMISSION_PRESETS, presetIdFromCargo } from '@/lib/permissionPresets';
import { BancoService, json } from '../banco/banco.service';
import { ChamadorService, ehSuperAdmin, type Chamador } from '../chamador/chamador.service';
import { ehErroDoBanco, Recusa, statusDoErro } from '../comum/erros';
import { LimitesService } from '../comum/limites.service';
import { origemParaEmail } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import { enviarEmail } from '../email/email';
import { emailAcessoCriado } from '../email/modelos';
import { ContaExiste, ContasService } from '../login/contas.service';
import type { Pessoa } from '../login/pessoa';
import { gerarSenhaTemporaria } from './senhaTemporaria';

/** Sobra para montar uma equipe inteira de uma vez e segura um login tomado. */
const CONTAS_POR_HORA = 20;

/** `P0001` é o código das regras do Ortus: com ele a tela mostra a frase como está. */
const REGRA = { code: 'P0001' };

export type FuncionarioNovo = { nome: string; email: string; cargo: string; clinicas: number[] };
export type MudancaDeAcesso = { modulos: unknown[]; nivel: 'comum' | 'admin' | null; cargo: string | null };
type Retirada = { removido: boolean; clinicas_restantes: number; convites: number };

/** Os módulos com que alguém daquele cargo começa. */
export const modulosDoCargo = (cargo: string | null | undefined): string[] =>
  PERMISSION_PRESETS.find((p) => p.id === presetIdFromCargo(cargo))?.modulos ?? [];

/** E-mail que já tem conta e limite do plano são recusas que a pessoa lê; o resto é defeito e sobe como veio. */
export function recusaDaCriacao(erro: unknown, jaTemConta: string): unknown {
  if (erro instanceof ContaExiste) return new Recusa(409, jaTemConta);
  if (ehErroDoBanco(erro) && erro.code === 'P0001') return new Recusa(409, erro.message);
  return erro;
}

/** Quem trabalha em cada unidade: entrar, o que pode usar e sair. */
@Injectable()
export class EquipeService {
  constructor(
    private readonly banco: BancoService,
    private readonly chamadores: ChamadorService,
    private readonly contas: ContasService,
    private readonly limites: LimitesService,
    private readonly registro: RegistroService,
  ) {}

  /**
   * Funcionário novo: a conta, o perfil, as unidades e os módulos do cargo nascem juntos, ou não nasce nada.
   *
   * Só em clínicas que o chamador administra: nível `admin` e vínculo que não
   * veio de convite. Quem foi convidado por outra rede trabalha nela, mas não
   * contrata gente em nome dela.
   */
  async criarFuncionario(chamador: Chamador, { nome, email, cargo, clinicas }: FuncionarioNovo) {
    if (!ehSuperAdmin(chamador)) {
      const administradas = await this.chamadores.administra(chamador);
      if (!administradas.size) throw new Recusa(403, 'Apenas administradores podem criar funcionários.');
      if (clinicas.some((id) => !administradas.has(String(id)))) throw new Recusa(403, 'Você só pode cadastrar funcionários nas clínicas que administra.');
      if (!(await this.limites.consumir(`equipe:criar:${chamador.prof.id}`, CONTAS_POR_HORA, 3600))) {
        throw new Recusa(429, 'Muitos cadastros em pouco tempo. Tente de novo em uma hora.');
      }
    }

    const senha = gerarSenhaTemporaria();
    const criado = await this.banco.transacao(async (db) => {
      const unidades = await db.linhas<{ nome: string }>('SELECT nome FROM clinicas WHERE id = ANY ($1) ORDER BY nome', [clinicas]);
      if (unidades.length !== clinicas.length) throw new Recusa(400, 'Unidade inválida.');

      const conta = await this.contas.criar({ email, senha, dados: { nome, cargo } }, db);
      const profissional = (await db.valor<number>(
        `INSERT INTO profissionais (user_id, nome, cargo, nivel_acesso, precisa_trocar_senha)
         VALUES ($1, $2, $3, 'comum', true)
         RETURNING id`,
        [conta.id, nome, cargo || null],
      ))!;
      // O gatilho do limite do plano confere aqui: com a equipe completa, a conta também não nasce.
      await db.executar(
        'INSERT INTO profissionais_clinicas (profissional_id, clinica_id) SELECT $1::bigint, unnest($2::bigint[])',
        [profissional, clinicas],
      );
      await db.executar(
        `INSERT INTO permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar)
         SELECT $1::bigint, c.id, m.modulo, m.modulo = ANY ($4)
           FROM unnest($2::bigint[]) AS c(id)
          CROSS JOIN unnest($3::text[]) AS m(modulo)`,
        [profissional, clinicas, MODULES.map((m) => m.id), modulosDoCargo(cargo)],
      );
      // Quem grava é o servidor, e o banco registraria as linhas acima sem autor: aqui fica quem criou.
      await db.executar(
        `INSERT INTO audit_log (user_id, profissional_nome, acao, entidade, entidade_id, detalhes)
         VALUES ($1, $2, 'criou', 'profissional', $3, $4)`,
        [chamador.userId, chamador.prof.nome || 'Sem nome', String(profissional), json({ nome, cargo: cargo || null, clinicas })],
      );
      return { conta: conta.id, profissional, unidades: unidades.map((u) => u.nome) };
    }).catch((erro) => { throw recusaDaCriacao(erro, 'Já existe uma conta com este e-mail. Use o convite de equipe.'); });

    // A senha nunca vai por e-mail: quem entrega é o administrador, em mãos.
    const aviso = await enviarEmail({
      para: email,
      ...emailAcessoCriado({ nome, clinicas: criado.unidades, administradorNome: chamador.prof.nome, origem: origemParaEmail() }),
      categoria: 'acesso_criado',
    });
    if (!aviso.ok) await this.registro.falha({ origem: 'api/admin/criar-usuario', extra: { etapa: 'email' } }, new Error(aviso.erro));

    return {
      success: true,
      email_enviado: aviso.ok,
      ...(aviso.ok ? {} : { email_erro: aviso.erro }),
      email,
      senha_temporaria: senha,
      profissional_id: criado.profissional,
      user_id: criado.conta,
    };
  }

  /** As redes em que a pessoa administra a clínica principal: é nelas que ela abre unidade nova. */
  redesQueAdministra(pessoa: Pessoa): Promise<string[]> {
    return this.banco.comoPessoa(pessoa, async (db) =>
      (await db.linhas<{ rede: string }>('SELECT rede FROM redes_da_pessoa() AS rede ORDER BY rede')).map((l) => l.rede));
  }

  /** O nível, o cargo e os módulos de alguém da equipe, como estão agora. */
  acesso(pessoa: Pessoa, profissional: number) {
    return this.banco.comoPessoa(pessoa, async (db) => ({
      ficha: await db.linha('SELECT nivel_acesso, cargo, ativo FROM profissionais WHERE id = $1', [profissional]),
      modulos: await db.linhas('SELECT clinica_id, modulo, pode_acessar FROM permissoes_modulos WHERE profissional_id = $1', [profissional]),
    }));
  }

  /** Grava o que mudou no acesso de alguém: tudo ou nada. */
  async mudarAcesso(pessoa: Pessoa, profissional: number, { modulos, nivel, cargo }: MudancaDeAcesso): Promise<{ ok: true }> {
    return this.banco.comoPessoa(pessoa, async (db) => {
      // Os módulos vão antes do nível: quem deixa de ser administrador não mexe em mais nada depois.
      const gravados = await db.executar(
        `INSERT INTO permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar)
         SELECT $1::bigint, m.clinica_id, m.modulo, m.pode_acessar
           FROM jsonb_to_recordset($2) AS m(clinica_id bigint, modulo text, pode_acessar boolean)
             ON CONFLICT (profissional_id, clinica_id, modulo) DO UPDATE SET pode_acessar = EXCLUDED.pode_acessar`,
        [profissional, json(modulos)],
      );
      if (gravados !== modulos.length) throw new Recusa(403, 'Nem todos os módulos foram salvos. Confira se você administra a unidade e tente de novo.', REGRA);
      if (nivel === null && cargo === null) return { ok: true };

      // Zero linhas é a recusa das regras de acesso, que não vem como erro: há unidade da pessoa que quem pede não administra.
      const mudou = await db.executar(
        'UPDATE profissionais SET nivel_acesso = coalesce($2, nivel_acesso), cargo = coalesce($3, cargo) WHERE id = $1',
        [profissional, nivel, cargo],
      );
      if (!mudou) {
        throw new Recusa(403, 'Esta pessoa também trabalha em uma unidade que você não administra, então o nível e o cargo dela não mudam por aqui. Peça a quem administra a clínica principal.', { ...REGRA, hint: 'outra_casa' });
      }
      return { ok: true };
    });
  }

  async reativar(pessoa: Pessoa, profissional: number): Promise<{ ok: true }> {
    const mudou = await this.banco.comoPessoa(pessoa, (db) => db.executar('UPDATE profissionais SET ativo = true WHERE id = $1', [profissional]));
    if (!mudou) throw new Recusa(403, 'Só quem administra todas as unidades desta pessoa pode reativar o acesso dela.', REGRA);
    return { ok: true };
  }

  /** Convites que alguém fez para esta unidade e ninguém respondeu: deixam de valer quando a pessoa sai. */
  async convitesPendentesDe(pessoa: Pessoa, profissional: number, clinica: number): Promise<{ total: number }> {
    const total = await this.banco.comoPessoa(pessoa, (db) => db.valor<number>(
      `SELECT count(*) FROM convites_equipe
        WHERE convidante_profissional_id = $1 AND $2 = ANY (clinica_ids) AND status = 'pendente' AND expires_at > now()`,
      [profissional, clinica],
    ));
    return { total: total ?? 0 };
  }

  /** Tira a pessoa da unidade. As tarefas abertas dela ficam com `tarefasPara`, ou sem responsável. */
  async retirar(pessoa: Pessoa, profissional: number, clinica: number | null, tarefasPara: number | null) {
    const feito = (await this.banco.comoPessoa(pessoa, (db) => db.valor<Retirada>('SELECT equipe_remover_acesso($1, $2)', [profissional, clinica])))!;
    // O acesso já saiu, e nada daqui para baixo o devolve.
    const tarefas = await this.passarTarefas(pessoa, profissional, clinica, tarefasPara);
    return { ...feito, tarefas_com_ela: tarefas };
  }

  /** Quantas tarefas abertas da unidade continuam no nome da pessoa. `null` = não deu para passar. */
  private async passarTarefas(pessoa: Pessoa, profissional: number, clinica: number | null, para: number | null): Promise<number | null> {
    try {
      return await this.banco.comoPessoa(pessoa, async (db) => {
        await db.executar(
          `UPDATE tarefas SET responsavel_id = $3 WHERE clinica_id = $2 AND responsavel_id = $1 AND status <> 'concluido'`,
          [profissional, clinica, para],
        );
        return db.valor<number>(
          `SELECT count(*) FROM tarefas WHERE clinica_id = $2 AND responsavel_id = $1 AND status <> 'concluido'`,
          [profissional, clinica],
        );
      });
    } catch (erro) {
      // Modo de consulta, ou quem receberia as tarefas também saiu: a tela diz para passar em Tarefas.
      if (!ehErroDoBanco(erro) || statusDoErro(erro.code) >= 500) {
        await this.registro.falha({ origem: 'api/equipe/retirar', clinicaId: clinica, extra: { etapa: 'tarefas' } }, erro);
      }
      return null;
    }
  }
}
