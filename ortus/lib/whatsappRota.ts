import { conteudoConfere, inicioDoBase64, tipoLimpo, tipoVerificavel } from '@/lib/assinaturaArquivo';
import { moduleForPath } from '@/lib/permissionPresets';
import type { ContextoFalha } from '@/lib/registro';
import type { ModuleName } from '@/lib/types/permissions';
import { AVISOS_WHATSAPP, chamarWhatsappGateway, fraseDoServico, modoWhatsapp, type RespostaGateway } from '@/lib/whatsappGateway';
import { chaveTelefone } from '@/lib/whatsappTelefone';

/**
 * A rota /api/whatsapp, no que ela tem de igual nos dois lugares em que roda: a
 * API do site (api/src/whatsapp) e o servidor do aplicativo de computador
 * (app/api/whatsapp). Quem pode o quê, de onde vêm os pacientes e onde se anota
 * uma falha é cada um que diz.
 *
 * Tudo o que ela devolve em `erro` é frase escrita para a tela. Mensagem de
 * biblioteca, saída de processo e caminho de arquivo ficam no registro de
 * falhas (lib/registro.ts), inclusive quando chegam dentro da resposta do
 * serviço do WhatsApp.
 *
 * Quem pode o quê: o estado da sessão é de todo membro da clínica (outras
 * telas perguntam se está conectado); ler conversas e enviar pedem o módulo
 * da tela /whatsapp; iniciar, ver o QR e desconectar pedem o administrador
 * da clínica que não entrou por convite. Quem pareia o QR decide por qual
 * número saem as mensagens automáticas da clínica.
 */

export type Permissoes = { podeConectar: boolean; podeConversar: boolean };
/** `clinicaId` já no formato de chaveDaClinica: o mesmo id aqui, no cache e no serviço. */
export type AcessoWhatsapp = Permissoes & { clinicaId: string };
export type RespostaWhatsapp = { status: number; corpo: unknown };
export type PacienteComTelefone = { id: string; nome: string; telefone: string | null };
type PacienteResumo = { id: string; nome: string };

type DaCasa = {
  /** Os pacientes da clínica que têm telefone, sempre na mesma ordem. */
  lerPacientes: (clinicaId: string) => Promise<PacienteComTelefone[]>;
  registrar: (contexto: ContextoFalha, erro: unknown) => Promise<void>;
  /** Lança quando a clínica não pode mandar mensagem. */
  conferirEnvio?: (clinicaId: string) => Promise<void>;
  /** Código de uso único para instalar/parear o auxiliar local do WhatsApp. */
  gerarCodigoAgente?: (clinicaId: string) => Promise<{ codigo: string; expiraEm: number }> | { codigo: string; expiraEm: number };
};

/** O que a tela manda, na busca do GET ou no corpo do POST. */
export type PedidoWhatsapp = {
  acao?: unknown;
  chat?: unknown;
  lida?: unknown;
  msg?: unknown;
  chatId?: unknown;
  telefone?: unknown;
  texto?: unknown;
  arquivo?: { mimetype?: unknown; data?: unknown; nome?: unknown } | null;
  /** Id da mensagem citada (responder). */
  citacao?: unknown;
  /** Áudio gravado sai como mensagem de voz. */
  voz?: unknown;
  /** Apagar: para todos (true) ou só nesta tela (false). */
  paraTodos?: unknown;
};

const ARQUIVO_MAXIMO_BASE64 = 14_000_000;
const UM_MINUTO_MS = 60_000;
const ESTADOS_DA_SESSAO = new Set(['desconectado', 'iniciando', 'qr', 'conectado', 'falha']);
/** Por que as mensagens automáticas e agendadas estão esperando (services/whatsapp/lib/agendador.mjs). */
const PAUSAS = new Set(['sem_sinal', 'sem_nuvem', 'login', 'permissao', 'consulta']);
const LEITURAS = new Set(['conversas', 'mensagens', 'midia', 'resolver']);
const SEM_ACESSO_AS_CONVERSAS = 'Você não tem acesso às conversas do WhatsApp desta clínica.';
const SO_O_ADMINISTRADOR = 'Só o administrador da clínica conecta ou desconecta o WhatsApp.';

// O módulo que abre a tela /whatsapp (ROUTE_MODULE_MAP) é o mesmo que libera ler e enviar por esta rota.
export const MODULO_DO_WHATSAPP: ModuleName = moduleForPath('/whatsapp') ?? 'ficha_paciente';
export const TUDO: Permissoes = { podeConectar: true, podeConversar: true };

/**
 * '012' e '12' são a mesma clínica no banco, mas seriam duas sessões (dois
 * navegadores) no serviço: só o id sem zero à esquerda passa. Até 12 dígitos
 * o Number é exato.
 */
export function chaveDaClinica(id: unknown): string | null {
  return /^[1-9]\d{0,11}$/.test(String(id ?? '')) ? String(Number(id)) : null;
}

const recusar = (status: number, erro: string): RespostaWhatsapp => ({ status, corpo: { erro } });
const naBusca = (valor: unknown) => encodeURIComponent(typeof valor === 'string' ? valor : '');

function responder(resultado: RespostaGateway): RespostaWhatsapp {
  if (!resultado.ok) return recusar(resultado.status, resultado.dados.erro);
  const { dados } = resultado;
  // Resposta que deu certo também pode trazer um campo `erro` (o estado da sessão traz).
  const comErro = dados && typeof dados === 'object' && !Array.isArray(dados) && 'erro' in dados;
  return { status: 200, corpo: comErro ? { ...dados, erro: fraseDoServico(dados.erro) } : dados };
}

/**
 * Só os campos que a tela usa. O texto de erro só passa se for frase escrita
 * para a tela. O QR só vai para quem pode conectar: quem o escaneia pareia o
 * próprio celular com a sessão da clínica.
 */
function resumoDaSessao(dados: unknown, podeConectar: boolean) {
  const d = (dados && typeof dados === 'object' ? dados : {}) as Record<string, unknown>;
  const status = typeof d.status === 'string' && ESTADOS_DA_SESSAO.has(d.status) ? d.status : 'desconectado';
  return {
    status,
    qr: podeConectar && status === 'qr' && typeof d.qr === 'string' && d.qr.startsWith('data:image/') ? d.qr : null,
    numero: typeof d.numero === 'string' ? d.numero.replace(/\D/g, '').slice(0, 20) : null,
    nome: typeof d.nome === 'string' ? d.nome.slice(0, 120) : null,
    erro: fraseDoServico(d.erro) || (d.erro ? AVISOS_WHATSAPP.servico : null),
    agendador: d.agendador !== false,
    religando: d.religando === true,
    pausa: typeof d.pausa === 'string' && PAUSAS.has(d.pausa) ? d.pausa : null,
    outro: d.outro === true,
  };
}

/** Os bytes têm de ser do tipo que o pedido diz. `null` = mensagem sem arquivo. */
function lerArquivo(arquivo: PedidoWhatsapp['arquivo']): { mimetype: string; data: string; nome?: string } | null | RespostaWhatsapp {
  if (typeof arquivo?.data !== 'string' || typeof arquivo.mimetype !== 'string') return null;
  const mimetype = tipoLimpo(arquivo.mimetype);
  if (arquivo.data.length > ARQUIVO_MAXIMO_BASE64) return recusar(413, 'Arquivo grande demais (máximo 10 MB).');
  if (!tipoVerificavel(mimetype) || !conteudoConfere(inicioDoBase64(arquivo.data), mimetype)) {
    return recusar(415, 'Tipo de arquivo não permitido ou conteúdo diferente do tipo informado.');
  }
  return { mimetype, data: arquivo.data, nome: typeof arquivo.nome === 'string' ? arquivo.nome.replace(/[^\w.\- ]/g, '_').slice(0, 120) : undefined };
}

export function criarRotaWhatsapp({ lerPacientes, registrar, conferirEnvio, gerarCodigoAgente }: DaCasa) {
  const pacientesDe = new Map<string, { em: number; mapa: Map<string, PacienteResumo> }>();
  const ultimaFalha = new Map<string, number>();

  /** A tela consulta esta rota a cada poucos segundos: a mesma falha entra no registro uma vez por minuto. */
  async function anotar(etapa: string, clinicaId: unknown, erro: unknown): Promise<void> {
    const agora = Date.now();
    if (agora - (ultimaFalha.get(etapa) ?? 0) < UM_MINUTO_MS) return;
    ultimaFalha.set(etapa, agora);
    await registrar({ origem: 'api/whatsapp', clinicaId: chaveDaClinica(clinicaId), extra: { etapa } }, erro);
  }

  /** De quem é cada telefone. A lista de conversas abre mesmo sem o vínculo com a ficha; a consulta só é refeita daqui a um minuto. */
  async function pacientesPorTelefone(clinicaId: string): Promise<Map<string, PacienteResumo>> {
    const guardado = pacientesDe.get(clinicaId);
    if (guardado && Date.now() - guardado.em < UM_MINUTO_MS) return guardado.mapa;
    const mapa = new Map<string, PacienteResumo>();
    try {
      for (const { id, nome, telefone } of await lerPacientes(clinicaId)) {
        const chave = chaveTelefone(telefone);
        if (chave && !mapa.has(chave)) mapa.set(chave, { id, nome });
      }
    } catch (erro) {
      await anotar('pacientes_por_telefone', clinicaId, erro);
    }
    pacientesDe.set(clinicaId, { em: Date.now(), mapa });
    return mapa;
  }

  async function consultar({ clinicaId, ...permissoes }: AcessoWhatsapp, pedido: PedidoWhatsapp): Promise<RespostaWhatsapp> {
    const acao = typeof pedido.acao === 'string' && pedido.acao ? pedido.acao : 'status';
    if (LEITURAS.has(acao) && !permissoes.podeConversar) return recusar(403, SEM_ACESSO_AS_CONVERSAS);
    const modo = modoWhatsapp();
    if (modo === 'indisponivel') {
      // Sem aplicativo de computador e sem processo sempre ligado não existe WhatsApp
      // neste endereço. A tela recebe isso como estado e explica, em vez de tentar conectar.
      if (acao === 'status') return { status: 200, corpo: { configurado: false, modo, status: 'desconectado', ...permissoes } };
      return recusar(503, AVISOS_WHATSAPP.nao_configurado);
    }

    const base = `/sessoes/${clinicaId}`;
    if (acao === 'conversas') {
      const resultado = await chamarWhatsappGateway(`${base}/conversas`);
      if (!resultado.ok || !Array.isArray(resultado.dados)) return responder(resultado);
      const pacientes = await pacientesPorTelefone(clinicaId);
      const conversas = (resultado.dados as { telefone?: string | null }[])
        .map((c) => ({ ...c, paciente: (c.telefone && pacientes.get(chaveTelefone(c.telefone) || '')) || null }));
      return { status: 200, corpo: conversas };
    }
    if (acao === 'mensagens') {
      return responder(await chamarWhatsappGateway(`${base}/mensagens?chat=${naBusca(pedido.chat)}${pedido.lida === '1' ? '&lida=1' : ''}`));
    }
    if (acao === 'midia') return responder(await chamarWhatsappGateway(`${base}/midia?msg=${naBusca(pedido.msg)}`));
    if (acao === 'resolver') return responder(await chamarWhatsappGateway(`${base}/resolver?telefone=${naBusca(pedido.telefone)}`));

    // A tela consulta o estado sem parar: serviço fora do ar chega como estado, com a frase pronta.
    const resultado = await chamarWhatsappGateway(base, { tempoLimiteMs: 8_000 });
    const sessao = resultado.ok ? resumoDaSessao(resultado.dados, permissoes.podeConectar) : { status: 'offline', erro: resultado.dados.erro };
    const agente = modo === 'agente' ? { agenteConectado: resultado.ok || resultado.motivo !== 'sem_agente' } : {};
    return { status: 200, corpo: { configurado: true, modo, ...sessao, ...permissoes, ...agente } };
  }

  async function executar({ clinicaId, ...permissoes }: AcessoWhatsapp, pedido: PedidoWhatsapp): Promise<RespostaWhatsapp> {
    const { acao, chatId, telefone, texto, msg, citacao, voz, paraTodos } = pedido;
    if (acao !== 'iniciar' && acao !== 'desconectar' && acao !== 'enviar' && acao !== 'excluir' && acao !== 'codigo_agente') return recusar(400, 'Ação inválida.');
    if ((acao === 'enviar' || acao === 'excluir') && !permissoes.podeConversar) return recusar(403, SEM_ACESSO_AS_CONVERSAS);
    if (acao !== 'enviar' && acao !== 'excluir' && !permissoes.podeConectar) return recusar(403, SO_O_ADMINISTRADOR);
    if (acao === 'codigo_agente') {
      if (!gerarCodigoAgente) return recusar(400, 'Ação inválida.');
      return { status: 200, corpo: await gerarCodigoAgente(clinicaId) };
    }
    const modo = modoWhatsapp();
    if (modo === 'indisponivel') return recusar(503, AVISOS_WHATSAPP.nao_configurado);

    const base = `/sessoes/${clinicaId}`;
    if (acao === 'iniciar') {
      const resultado = await chamarWhatsappGateway(`${base}/iniciar`, { method: 'POST', body: {} });
      if (!resultado.ok) return responder(resultado);
      return { status: 200, corpo: { configurado: true, modo, ...resumoDaSessao(resultado.dados, true), ...permissoes } };
    }
    if (acao === 'desconectar') return responder(await chamarWhatsappGateway(base, { method: 'DELETE' }));

    if (acao === 'excluir') {
      return responder(await chamarWhatsappGateway(`${base}/excluir`, {
        method: 'POST',
        body: { chatId: typeof chatId === 'string' ? chatId : '', msg, paraTodos: paraTodos === true },
      }));
    }
    await conferirEnvio?.(clinicaId);
    const arquivo = lerArquivo(pedido.arquivo);
    if (arquivo && 'status' in arquivo) return arquivo;
    return responder(await chamarWhatsappGateway(`${base}/enviar`, {
      method: 'POST',
      body: {
        chatId, telefone, texto, arquivo,
        ...(typeof citacao === 'string' && citacao ? { citacao } : {}),
        ...(voz === true ? { voz: true } : {}),
      },
    }));
  }

  return { consultar, executar, anotar };
}
