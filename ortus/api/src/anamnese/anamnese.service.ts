import { Injectable } from '@nestjs/common';
import { MODELOS_PADRAO, type ModeloAnamnese } from '@/lib/anamneseModelos';
import { CONFIG_KEYS } from '@/lib/configKeys';
import { fusoValido, hojeNoFuso } from '@/lib/fuso';
import { BancoService, json } from '../banco/banco.service';
import { ChamadorService, type Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { EscritaService } from '../comum/escrita.service';
import { SEM_ENDERECO } from '../comum/origemApp';
import { novoSegredo, resumir } from '../login/token';
import { algoRespondido, soRespostas } from './respostas';

const VALIDADE_HORAS = 72;
const MAXIMO_DE_TEXTO = 64_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const jaPreenchido = () => new Recusa(410, 'Este formulário já foi preenchido.', { ja_preenchido: true });

type Link = {
  id: string;
  paciente_id: string;
  modelo_id: string;
  expires_at: string;
  usado: boolean;
  vencido: boolean;
  paciente: string | null;
  fuso: string | null;
  modelos: ModeloAnamnese[] | null;
};

@Injectable()
export class AnamneseService {
  constructor(private readonly banco: BancoService, private readonly chamadores: ChamadorService, private readonly escrita: EscritaService) {}

  async gerarLink(chamador: Chamador, pacienteId: string, modeloId: string, origem: string): Promise<{ url: string; expires_at: string }> {
    // A clínica do link é a do paciente, lida no banco. Paciente que não existe e paciente de outra clínica respondem igual.
    const clinicaId = UUID.test(pacienteId) ? await this.banco.valor<number>('SELECT clinica_id FROM pacientes WHERE id = $1', [pacienteId]) : null;
    if (!clinicaId || !(await this.chamadores.temAcesso(chamador, clinicaId))) throw new Recusa(404, 'Paciente não encontrado.');
    // O link grava na ficha: pede o mesmo módulo que o banco pede para `anamnese_links`.
    if (!(await this.chamadores.temAlgumModulo(chamador, clinicaId, ['ficha_paciente']))) {
      throw new Recusa(403, 'Seu acesso não inclui a ficha do paciente nesta clínica.');
    }
    // Sem o endereço do site o link não abriria: diz antes de criar.
    if (!origem) throw new Recusa(503, SEM_ENDERECO);
    await this.escrita.exigir(clinicaId);

    // O segredo só existe no endereço que sai daqui; o banco guarda o resumo.
    const segredo = novoSegredo();
    const venceEm = await this.banco.valor<string>(
      `INSERT INTO anamnese_links (paciente_id, clinica_id, modelo_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5))
       RETURNING expires_at`,
      [pacienteId, clinicaId, modeloId.slice(0, 80), resumir(segredo), VALIDADE_HORAS],
    );
    return { url: `${origem}/anamnese/${segredo}`, expires_at: venceEm! };
  }

  /** O que o paciente vê: o nome dele e as perguntas. */
  async abrir(token: string) {
    const link = await this.lerLink(token);
    const { id, nome, perguntas } = this.modeloDo(link);
    return { paciente_nome: link.paciente || 'Paciente', modelo: { id, nome, perguntas }, expires_at: link.expires_at };
  }

  async responder(token: string, vindas: unknown): Promise<{ ok: true }> {
    const link = await this.lerLink(token);
    if (!vindas || typeof vindas !== 'object' || Array.isArray(vindas)) throw new Recusa(400, 'Respostas inválidas.');
    if (JSON.stringify(vindas).length > MAXIMO_DE_TEXTO) {
      throw new Recusa(413, 'As respostas estão longas demais. Encurte os textos e envie de novo.');
    }
    const respostas = soRespostas(vindas);
    if (!algoRespondido(respostas)) throw new Recusa(400, 'Responda às perguntas antes de enviar.');
    const modelo = this.modeloDo(link);
    // O dia é o da clínica: às 22h de Brasília o servidor já está no dia seguinte.
    const hoje = hojeNoFuso(fusoValido(link.fuso));

    // Gastar o link e gravar a resposta é uma coisa só: se a resposta não entra, o link continua valendo.
    await this.banco.transacao(async (db) => {
      const gastou = await db.executar('UPDATE anamnese_links SET usado_em = now() WHERE id = $1 AND usado_em IS NULL', [link.id]);
      if (!gastou) throw jaPreenchido();
      await db.executar(
        `INSERT INTO paciente_anamneses
                (paciente_id, legacy_id, modelo_id, modelo_nome, data, preenchido_por, respostas, perguntas_snapshot)
         VALUES ($1, $2, $3, $4, $5, 'paciente', $6, $7)`,
        [link.paciente_id, `link-${Date.now()}`, modelo.id, modelo.nome, hoje, json(respostas), json(modelo.perguntas)],
      );
    });
    return { ok: true };
  }

  /** O link, se ainda vale. O modelo e o fuso são os da clínica do paciente, e não os da coluna do link. */
  private async lerLink(token: string): Promise<Link> {
    const link = await this.banco.linha<Link>(
      `SELECT l.id, l.paciente_id, l.modelo_id, l.expires_at,
              l.usado_em IS NOT NULL AS usado,
              l.expires_at < now() AS vencido,
              p.nome AS paciente,
              c.fuso_horario AS fuso,
              g.valor AS modelos
         FROM anamnese_links l
         JOIN pacientes p ON p.id = l.paciente_id
         LEFT JOIN clinicas c ON c.id = p.clinica_id
         LEFT JOIN configuracoes_clinica g ON g.clinica_id = p.clinica_id AND g.chave = $2
        WHERE l.token_hash = $1`,
      [resumir(token), CONFIG_KEYS.anamnese_modelos],
    );
    if (!link) throw new Recusa(404, 'Este link não vale mais. Peça um novo à clínica.');
    if (link.usado) throw jaPreenchido();
    if (link.vencido) throw new Recusa(410, 'Este link venceu. Peça um novo à clínica.');
    return link;
  }

  private modeloDo(link: Link): ModeloAnamnese {
    const daClinica = Array.isArray(link.modelos) ? link.modelos : [];
    const modelo = [...daClinica, ...MODELOS_PADRAO].find((m) => m.id === link.modelo_id);
    if (!modelo) throw new Recusa(404, 'A clínica mudou este formulário. Peça um link novo a ela.');
    return modelo;
  }
}
