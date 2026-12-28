import { Injectable } from '@nestjs/common';
import { administradoresDaRaiz, type RedeDetalheSaaS } from '@/lib/saas';
import { BancoService, json, type Consulta } from '../banco/banco.service';
import type { Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { modulosDoCargo, recusaDaCriacao } from '../equipe/equipe.service';
import { gerarSenhaTemporaria } from '../equipe/senhaTemporaria';
import { ContasService } from '../login/contas.service';
import type { Pessoa } from '../login/pessoa';

export const COBRANCAS = ['automatica', 'manual', 'sem_cobranca'] as const;
export type Cobranca = (typeof COBRANCAS)[number];

export type ClienteNovo = {
  rede: string;
  filial: string | null;
  dono: string;
  email: string;
  telefone: string | null;
  plano: string;
  cobranca: Cobranca;
  valorCentavos: number;
  diaVencimento: number;
};

type Campos = Record<string, unknown>;

/**
 * O painel do dono da plataforma. "Rede" é a clínica que assina o Ortus;
 * "clínica" é cada unidade dela.
 *
 * As funções `saas_*` do banco conferem que quem pede é o dono e deixam na
 * auditoria quem foi: por isso rodam com a identidade da pessoa. Criar cliente
 * e apagar rede quem grava é o servidor, e a rota confere antes (`@SoDono()`).
 */
@Injectable()
export class PainelService {
  constructor(private readonly banco: BancoService, private readonly contas: ContasService) {}

  // ---------------------------------------------------------------- leitura

  /** Todas as redes, os totais e as unidades que não estão em rede nenhuma. */
  visaoGeral(pessoa: Pessoa) {
    return this.banco.comoPessoa(pessoa, (db) => db.valor('SELECT saas_visao_geral()'));
  }

  /** Uma rede por inteiro. As faturas vêm com a origem e a situação do pagamento. */
  rede(pessoa: Pessoa, id: string) {
    return this.banco.comoPessoa(pessoa, (db) => db.valor(
      `SELECT saas_rede_detalhe($1) || jsonb_build_object('faturas', saas_rede_faturas($1))`, [id],
    ));
  }

  /** Os planos que uma clínica nova pode ter. */
  planos(pessoa: Pessoa) {
    return this.banco.comoPessoa(pessoa, (db) => db.linhas(
      'SELECT codigo, nome, valor_centavos, limite_unidades FROM planos_saas WHERE ativo ORDER BY ordem',
    ));
  }

  // ------------------------------------------------------------------ redes

  /** Cadastro, plano e valor. O que não vem no pedido fica como está. */
  mudarRede(pessoa: Pessoa, id: string, dados: Campos) {
    return this.banco.comoPessoa(pessoa, (db) => db.valor('SELECT saas_rede_salvar($1, $2)', [id, json(dados)]));
  }

  /**
   * Cliente novo: o login do dentista, a rede já com a cobrança decidida, a
   * unidade raiz e, se pedida, uma filial. Nasce tudo junto, ou não nasce nada.
   */
  async criarCliente(chamador: Chamador, novo: ClienteNovo) {
    const senha = gerarSenhaTemporaria();
    const unidades = [novo.rede, ...(novo.filial ? [novo.filial] : [])];
    const rede = await this.banco.transacao(async (db) => {
      const plano = await db.valor<string>('SELECT codigo FROM planos_saas WHERE codigo = $1 AND ativo', [novo.plano]);
      if (!plano) throw new Recusa(400, 'Escolha o plano.');

      // O login vem primeiro: e-mail repetido é a recusa mais comum.
      const conta = await this.contas.criar({ email: novo.email, senha, dados: { nome: novo.dono, tenant_owner: true } }, db);
      const id = await db.valor<string>(
        `INSERT INTO redes (nome, plano, valor_mensal_centavos, dia_vencimento, cobranca_automatica, assinatura_inicio,
                            contato_nome, contato_email, contato_telefone)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 THEN hoje_br() END, $6, $7, $8)
         RETURNING id`,
        [novo.rede, plano, novo.valorCentavos, novo.diaVencimento, novo.cobranca === 'automatica', novo.dono, novo.email, novo.telefone],
      );
      const clinicas = await db.linhas<{ id: number }>(
        `INSERT INTO clinicas (nome, rede_id, is_matriz, telefone, email)
         SELECT u.nome, $2::uuid, u.ordem = 1, $3::text, $4::text
           FROM unnest($1::text[]) WITH ORDINALITY AS u(nome, ordem)
          ORDER BY u.ordem
         RETURNING id`,
        [unidades, id, novo.telefone, novo.email],
      );
      const profissional = await db.valor<number>(
        `INSERT INTO profissionais (user_id, nome, cargo, nivel_acesso, precisa_trocar_senha, is_super_admin)
         VALUES ($1, $2, 'Dono(a) da Clínica', 'admin', true, false)
         RETURNING id`,
        [conta.id, novo.dono],
      );
      await db.executar(
        'INSERT INTO profissionais_clinicas (profissional_id, clinica_id) SELECT $1::bigint, unnest($2::bigint[])',
        [profissional, clinicas.map((c) => c.id)],
      );
      await this.auditar(chamador, 'criou', id!, {
        cobranca: novo.cobranca, plano, valor_centavos: novo.valorCentavos, unidades: unidades.length,
      }, db);
      return id;
    }).catch((erro) => { throw recusaDaCriacao(erro, 'Já existe uma conta no Ortus com este e-mail. Use outro e-mail para o login do dentista.'); });
    return { success: true, rede_id: rede, email: novo.email, senha_temporaria: senha };
  }

  /** Apaga a rede que ficou sem unidade nenhuma. Com unidade ou com fatura paga, não: o histórico iria junto. */
  async apagarRede(chamador: Chamador, id: string): Promise<{ success: true }> {
    return this.banco.transacao(async (db) => {
      // Travada antes de contar: uma unidade que esteja chegando espera, e depois não acha mais a rede.
      const nome = await db.valor<string>('SELECT nome FROM redes WHERE id = $1 FOR UPDATE', [id]);
      if (nome === null) throw new Recusa(404, 'Esta clínica já não existe.');
      const tem = (await db.linha<{ unidade: boolean; paga: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM clinicas WHERE rede_id = $1) AS unidade,
                EXISTS (SELECT 1 FROM faturas WHERE rede_id = $1 AND status = 'paga') AS paga`,
        [id],
      ))!;
      if (tem.unidade) throw new Recusa(409, 'Esta clínica ainda tem unidades. Mova ou apague as unidades antes.');
      if (tem.paga) throw new Recusa(409, 'Esta clínica tem faturas pagas. Desligue em Cadastro em vez de apagar.');
      await db.executar('DELETE FROM redes WHERE id = $1', [id]);
      await this.auditar(chamador, 'apagou', id, { nome }, db);
      return { success: true };
    });
  }

  private auditar(chamador: Chamador, acao: 'criou' | 'apagou', rede: string, detalhes: Campos, db: Consulta) {
    // Quem grava é o servidor, e o banco registraria sem autor: aqui fica quem pediu.
    return db.executar(
      `INSERT INTO audit_log (user_id, profissional_nome, acao, entidade, entidade_id, detalhes)
       VALUES ($1, $2, $3, 'rede', $4, $5)`,
      [chamador.userId, chamador.prof.nome || 'Painel SaaS', acao, rede, json({ origem: 'painel_saas', ...detalhes })],
    );
  }

  // --------------------------------------------------------------- unidades

  /** Unidade nova. Quem administra a raiz já passa a entrar nela: `entraram` diz quem. */
  criarUnidade(pessoa: Pessoa, rede: string, dados: Campos) {
    return this.banco.comoPessoa(pessoa, async (db) => {
      const nova = (await db.valor<{ id: number; nome: string }>('SELECT saas_clinica_salvar(NULL, $1, $2)', [rede, json(dados)]))!;
      const admins = administradoresDaRaiz((await db.valor<RedeDetalheSaaS>('SELECT saas_rede_detalhe($1)', [rede]))!);
      for (const admin of admins) {
        const unidades = [...admin.clinicas_rede.map((c) => c.id), nova.id];
        await db.valor('SELECT saas_acesso_definir($1, $2, $3, $4)', [admin.id, rede, unidades, modulosDoCargo(admin.cargo)]);
      }
      return { ...nova, entraram: admins.map((a) => a.nome) };
    });
  }

  /**
   * Nome, contato, endereço e espaço de uma unidade: só o que veio no pedido.
   * `redeJunto`: a rede tem o mesmo nome da raiz, e os dois mudam juntos.
   */
  mudarUnidade(pessoa: Pessoa, id: number, dados: Campos, { redeJunto }: { redeJunto: boolean }) {
    return this.banco.comoPessoa(pessoa, async (db) => {
      // A função do banco exige o nome: sem ele no pedido, vai o de agora.
      const mudada = await db.valor<{ id: number; nome: string; rede_id: string }>(
        `SELECT saas_clinica_salvar(c.id, c.rede_id, jsonb_build_object('nome', c.nome) || $2::jsonb) FROM clinicas c WHERE c.id = $1`,
        [id, json(dados)],
      );
      if (!mudada) throw new Recusa(404, 'Unidade não encontrada.', { code: 'P0002' });
      if (redeJunto) await db.valor('SELECT saas_rede_salvar($1, $2)', [mudada.rede_id, json({ nome: mudada.nome })]);
      return mudada;
    });
  }

  /** Leva a unidade para outra rede, ou faz dela uma rede nova com este nome. */
  moverUnidade(pessoa: Pessoa, id: number, destino: { rede: string | null; nova: string | null }) {
    return this.banco.comoPessoa(pessoa, (db) => db.valor('SELECT saas_clinica_mover($1, $2, $3)', [id, destino.rede, destino.nova]));
  }

  apagarUnidade(pessoa: Pessoa, id: number) {
    return this.banco.comoPessoa(pessoa, (db) => db.valor('SELECT saas_clinica_excluir($1)', [id]));
  }

  // ---------------------------------------------------------------- acessos

  /**
   * Em quais unidades da rede a pessoa entra. As novas ganham os módulos do
   * cargo dela; as que saíram perdem os delas.
   *
   * `antes`: as que a tela mostrava. A clínica também muda acessos, e gravar
   * por cima devolveria a unidade que ela acabou de tirar.
   */
  definirAcesso(pessoa: Pessoa, rede: string, profissional: number, { clinicas, antes }: { clinicas: number[] | null; antes: number[] | null }) {
    return this.banco.comoPessoa(pessoa, async (db) => {
      const agora = await db.linha<{ cargo: string | null; unidades: number[] }>(
        `SELECT p.cargo,
                array(SELECT pc.clinica_id
                        FROM profissionais_clinicas pc
                        JOIN clinicas c ON c.id = pc.clinica_id
                       WHERE pc.profissional_id = p.id AND c.rede_id = $2) AS unidades
           FROM profissionais p
          WHERE p.id = $1`,
        [profissional, rede],
      );
      if (antes && !mesmosNumeros(antes, agora?.unidades ?? [])) {
        throw new Recusa(409, 'O acesso desta pessoa mudou depois que a tela abriu. Confira como ele está e marque de novo.', { code: 'mudou' });
      }
      return db.valor('SELECT saas_acesso_definir($1, $2, $3, $4)', [profissional, rede, clinicas, modulosDoCargo(agora?.cargo)]);
    });
  }
}

const mesmosNumeros = (a: number[], b: number[]): boolean => a.length === b.length && a.every((n) => b.includes(n));
