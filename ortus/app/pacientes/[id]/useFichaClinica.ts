'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConflitoFicha, FichaJson } from '@/lib/fichaMescla';
import { condicoesDaFicha, medicamentosDaFicha } from '@/lib/alertasClinicos';
import { extrairCaminhoArquivo } from '@/lib/caminhosArquivo';
import { mesclarFicha } from '@/lib/db/fichaClinica';
import { modoDadosSincrono, sincronizarAgoraUI, type EstadoSyncUI } from '@/lib/local/cliente';
import type { LegacyToothState } from '@/lib/odontogram/types';
import { aoSairDaConta, perguntarAoFechar } from '@/lib/rascunhos';
import { useOdontogramStore } from '@/store/useOdontogramStore';
import { criarGravador, retomar, type GravadorDaFicha, type Pendente, type SituacaoGravacao } from './gravadorFicha';

export type HofMarcacao = { id: string; x: number; y: number; texto: string; data: string; tipo: string; dosagem: string; unidade: string; produto: string; sessao: string };
/**
 * `dataUrl` é o endereço da imagem nesta aba do navegador; nunca vai para o banco.
 * `embutida` só existe em foto antiga, que guardava a imagem dentro da própria ficha.
 */
export type HofFoto = { id: string; sessao: string; angulo: string; storagePath?: string; criado_em: string; dataUrl: string; embutida?: string };

type Partes = {
  textoLivre: string;
  observacoes: string;
  condicoes: string[];
  medicamentos: string[];
  marcacoesHof: HofMarcacao[];
  fotosHof: HofFoto[];
};

const VAZIAS: Partes = { textoLivre: '', observacoes: '', condicoes: [], medicamentos: [], marcacoesHof: [], fotosHof: [] };
const RELER_APOS_MS = 60_000;
const IDA_A_NUVEM_MS = 3000;
const LEITURAS_AO_CONFERIR = 3;

const abertos = new Set<GravadorDaFicha>();
/** Fichas de que a pessoa já saiu e que ainda estão terminando de gravar. */
const saindo = new Map<string, GravadorDaFicha>();
/** O que não subiu na última saída: volta quando a mesma ficha é aberta de novo. */
const sobras = new Map<string, Pendente[]>();
/** Muda quando a pessoa sai da conta: o que ela deixou sem gravar não volta para quem entrar depois. */
let conta = 0;

const esquecer = () => { conta += 1; saindo.forEach((g) => g.entregar()); saindo.clear(); sobras.clear(); };
const porGravar = () => sobras.size > 0 || [...abertos, ...saindo.values()].some((g) => g.temPendencia());

const objeto = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const itens = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const texto = (v: unknown): string => (typeof v === 'string' ? v : '');
const lerAntigas = (ficha: FichaJson) => ({ condicoes: condicoesDaFicha(ficha), medicamentos: medicamentosDaFicha(ficha) });

/** A ida à nuvem trouxe tudo? Em 'erro' ela respondeu, mas alguma tabela não desceu, e a anamnese pode ser ela. */
export const nuvemTrouxeTudo = (nuvem: Pick<EstadoSyncUI, 'estado' | 'online'> | null): boolean => nuvem?.online === true && nuvem.estado !== 'login' && nuvem.estado !== 'erro';

const codigoDo = (erro: unknown) => String((erro as { code?: unknown } | null)?.code || '');

/** Sem permissão (42501), modo de consulta (PT402) e pedido inválido não mudam sozinhos: esperam a pessoa agir. */
function valeRepetir(erro: unknown): boolean {
  return (erro as { passageiro?: boolean } | null)?.passageiro === true || !['42501', 'PT402', '22023', 'P0001'].includes(codigoDo(erro));
}

function fraseDoConflito(conflitos: ConflitoFicha[]): string {
  const dentes = conflitos.filter((c) => c.caminho[0] === 'odontograma').map((c) => String(c.caminho[1]));
  const frases: string[] = [];
  if (dentes.length === 1) frases.push(`O dente ${dentes[0]} foi mudado por outra pessoa ao mesmo tempo. Ficou a marcação dela: confira e, se precisar, marque de novo.`);
  if (dentes.length > 1) frases.push(`Os dentes ${dentes.join(', ')} foram mudados por outra pessoa ao mesmo tempo. Ficaram as marcações dela: confira e, se precisar, marque de novo.`);
  if (conflitos.some((c) => c.caminho[0] === 'texto_livre' || c.caminho[0] === 'anamnese')) frases.push('Outra pessoa escreveu no mesmo campo ao mesmo tempo. Os dois textos ficaram: confira e ajuste.');
  if (conflitos.some((c) => c.caminho[0] === 'condicoes' || c.caminho[0] === 'medicamentos')) frases.push('Outra pessoa mudou as condições ou os medicamentos ao mesmo tempo. Ficou o que as duas puseram: confira a aba Anamnese.');
  const pontos = conflitos.filter((c) => c.caminho[0] === 'marcacoes_hof').length;
  if (pontos) frases.push(`${pontos === 1 ? 'Um ponto do HOF foi mudado ou excluído' : `${pontos} pontos do HOF foram mudados ou excluídos`} por outra pessoa ao mesmo tempo. Ficou o que ela fez: confira e, se precisar, corrija de novo.`);
  return frases.join('\n\n') || 'Outra pessoa mudou esta ficha ao mesmo tempo. Confira antes de continuar.';
}

type Opcoes = {
  /** Texto pronto para a pessoa: conflito com outra gravação. `jaSaiu` = ela não está mais nesta ficha. */
  aoConflitar: (frase: string, jaSaiu: boolean) => void;
  /** A pessoa saiu e as últimas mudanças não subiram. `guardadas` = voltam quando ela abrir a mesma ficha. */
  aoPerderNaSaida: (erro: unknown, guardadas: boolean) => void;
  /** Lê o paciente de novo (a tela aproveita para atualizar as listas) e devolve a ficha clínica. */
  reler: () => Promise<FichaJson>;
};

/**
 * A ficha clínica do paciente aberto: odontograma (no store, por causa da vista 3D), texto livre,
 * condições, medicamentos, observações, pontos e fotos do HOF.
 *
 * É o único caminho de gravação dessas partes. `inicial` só vem preenchido quando a ficha DESTE
 * paciente chegou do banco; antes disso nada pode ser mudado nem gravado.
 */
export function useFichaClinica(inicial: { pacienteId: string; ficha: FichaJson } | null, opcoes: Opcoes) {
  const [partes, setPartes] = useState<Partes>(VAZIAS);
  const [pronta, setPronta] = useState(false);
  const [situacao, setSituacao] = useState<{ estado: SituacaoGravacao; erro: unknown; em: Date | null }>({ estado: 'salvo', erro: null, em: null });
  // O gravador lê a tela fora da pintura (pausa, saída da ficha): o valor mais novo mora aqui.
  const atual = useRef<Partes>(VAZIAS);
  /** Cada foto como está no banco. Foto que ninguém mexeu volta igual, inclusive a de formato antigo. */
  const fotosDoBanco = useRef(new Map<string, Record<string, unknown>>());
  const carregandoArcada = useRef(false);
  const gravador = useRef<GravadorDaFicha | null>(null);
  const avisos = useRef(opcoes);
  useEffect(() => { avisos.current = opcoes; });

  const trocar = useCallback((novas: Partes) => {
    atual.current = novas;
    setPartes(novas);
  }, []);

  useEffect(() => {
    if (!inicial) return;
    const { pacienteId, ficha } = inicial;
    let vivo = true;

    const lerTela = (): FichaJson => ({
      odontograma: useOdontogramStore.getState().getLegacySnapshot(),
      texto_livre: atual.current.textoLivre,
      anamnese: atual.current.observacoes,
      condicoes: atual.current.condicoes,
      medicamentos: atual.current.medicamentos,
      marcacoes_hof: atual.current.marcacoesHof,
      hof_fotos: atual.current.fotosHof.map((f) => fotosDoBanco.current.get(f.id)
        ?? { id: f.id, sessao: f.sessao, angulo: f.angulo, storagePath: f.storagePath, criado_em: f.criado_em }),
    });

    const mostrar = (nova: FichaJson) => {
      const previas = new Map(atual.current.fotosHof.map((f) => [f.id, f.dataUrl]));
      const fotos = itens(nova.hof_fotos).map((f, i) => ({ ...f, id: String(f.id ?? `antiga-${i}`) }));
      fotosDoBanco.current = new Map(fotos.map((f) => [f.id, f]));
      carregandoArcada.current = true;
      useOdontogramStore.getState().loadFromLegacy(objeto(nova.odontograma) as unknown as Record<string, LegacyToothState>);
      carregandoArcada.current = false;
      trocar({
        textoLivre: texto(nova.texto_livre),
        observacoes: texto(nova.anamnese),
        ...lerAntigas(nova),
        marcacoesHof: itens(nova.marcacoes_hof).map((m, i) => ({ ...m, id: String(m.id ?? `antiga-${i}`) }) as unknown as HofMarcacao),
        fotosHof: fotos.map((f: Record<string, unknown> & { id: string }) => {
          const antiga = texto(f.dataUrl);
          return {
            ...f,
            storagePath: extrairCaminhoArquivo(antiga, texto(f.storagePath)) || undefined,
            embutida: antiga.startsWith('data:') ? antiga : undefined,
            dataUrl: previas.get(f.id) || '',
          } as unknown as HofFoto;
        }),
      });
    };

    const daConta = conta;
    const herdadas = saindo.get(pacienteId)?.entregar() ?? sobras.get(pacienteId) ?? [];
    saindo.delete(pacienteId);
    sobras.delete(pacienteId);
    const retomada = retomar(ficha, herdadas);

    const g = criarGravador({
      base: ficha,
      lerTela,
      lerAntigas,
      mostrar,
      valeRepetir,
      enviados: herdadas.flatMap((a) => a.enviados ?? []),
      gravar: (alteracoes) => mesclarFicha(pacienteId, alteracoes),
      aoMudarSituacao: (estado, erro) => {
        if (!vivo) return;
        setSituacao((antes) => ({
          estado,
          // O erro fica até salvar de verdade: some só no sucesso, e não pisca a cada nova tentativa.
          erro: estado === 'falhou' ? erro ?? new Error('Falha ao salvar.') : estado === 'salvo' ? null : antes.erro,
          em: estado === 'salvo' ? new Date() : antes.em,
        }));
      },
      aoConflitar: (conflitos) => avisos.current.aoConflitar(fraseDoConflito(conflitos), !vivo),
      // No aplicativo a gravação é no próprio computador: não vale a pena esperar.
      espera: modoDadosSincrono() === 'local' ? 250 : 800,
    });
    aoSairDaConta(esquecer);
    perguntarAoFechar(porGravar);

    trocar(VAZIAS);
    mostrar(retomada.ficha);
    gravador.current = g;
    abertos.add(g);
    setSituacao({ estado: 'salvo', erro: null, em: null });
    setPronta(true);
    if (herdadas.length) g.mudou();
    if (retomada.conflitos.length) avisos.current.aoConflitar(fraseDoConflito(retomada.conflitos), false);
    const soltarArcada = useOdontogramStore.subscribe((s, antes) => {
      if (s.teeth !== antes.teeth && !carregandoArcada.current) g.mudou();
    });

    return () => {
      vivo = false;
      soltarArcada();
      gravador.current = null;
      setPronta(false);
      // Fotografa a tela antes de o odontograma ser limpo, na linha de baixo.
      const saida = g.encerrar();
      abertos.delete(g);
      saindo.set(pacienteId, g);
      useOdontogramStore.getState().resetAll();
      void saida.then((sobra) => {
        if (saindo.get(pacienteId) === g) saindo.delete(pacienteId);
        if (!sobra.length || conta !== daConta) return;
        // Sem permissão não há por que guardar: abrir de novo daria a mesma recusa.
        const guardadas = codigoDo(g.erro()) !== '42501';
        if (guardadas) sobras.set(pacienteId, sobra);
        avisos.current.aoPerderNaSaida(g.erro(), guardadas);
      });
    };
  }, [inicial, trocar]);

  // Aba escondida: grava já. De volta depois de um tempo: confere se outra pessoa mudou a ficha.
  useEffect(() => {
    if (!pronta) return;
    let lidaEm = Date.now();
    const aoTrocarDeAba = () => {
      const g = gravador.current;
      if (!g) return;
      if (document.visibilityState === 'hidden') { void g.descarregar(); return; }
      if (Date.now() - lidaEm < RELER_APOS_MS) return;
      lidaEm = Date.now();
      // Se não der para ler agora, a tela continua com o que tinha; a próxima volta tenta de novo.
      g.conferir(() => avisos.current.reler()).catch(() => undefined);
    };
    const aoVoltarAInternet = () => { void gravador.current?.descarregar(); };
    document.addEventListener('visibilitychange', aoTrocarDeAba);
    window.addEventListener('online', aoVoltarAInternet);
    return () => {
      document.removeEventListener('visibilitychange', aoTrocarDeAba);
      window.removeEventListener('online', aoVoltarAInternet);
    };
  }, [pronta]);

  const mudar = useCallback((fazer: (p: Partes) => Partial<Partes>) => {
    if (!gravador.current) return;
    trocar({ ...atual.current, ...fazer(atual.current) });
    gravador.current.mudou();
  }, [trocar]);

  /**
   * Lê agora o que outras pessoas (e o paciente, pelo link) gravaram. Quem chama recebe a falha. `false` = no aplicativo,
   * a leitura deu certo, mas só com o que já estava neste computador.
   */
  const conferirAgora = useCallback(async (): Promise<boolean> => {
    const g = gravador.current;
    if (!g) throw new Error('A ficha ainda não carregou.');
    // No aplicativo a leitura é deste computador: antes, uma ida à nuvem, com hora para desistir.
    const nuvem = await Promise.race([sincronizarAgoraUI(), new Promise<null>((seguir) => setTimeout(() => seguir(null), IDA_A_NUVEM_MS))]);
    // O que está por gravar sobe antes: leitura que volta no meio de uma gravação não muda a ficha médica na tela, e é pedida de novo.
    let vez = 0;
    do {
      vez += 1;
      if (vez > LEITURAS_AO_CONFERIR) throw new Error('A ficha não parou de gravar.');
      await g.descarregar();
    } while (!(await g.conferir(() => avisos.current.reler())));
    return modoDadosSincrono() !== 'local' || nuvemTrouxeTudo(nuvem);
  }, []);

  /** Grava já o que estiver pendente. `false` = não salvou (a situação diz por quê). */
  const salvarAgora = useCallback(async () => (gravador.current ? gravador.current.descarregar() : false), []);

  return {
    /** A ficha deste paciente está na tela: antes disso, nada de marcar nem de dizer que está vazia. */
    pronta,
    ...partes,
    situacao,
    salvarAgora,
    conferirAgora,
    mudarTextoLivre: useCallback((v: string) => mudar(() => ({ textoLivre: v })), [mudar]),
    mudarObservacoes: useCallback((v: string) => mudar(() => ({ observacoes: v })), [mudar]),
    mudarCondicoes: useCallback((v: string[]) => mudar(() => ({ condicoes: v })), [mudar]),
    mudarMedicamentos: useCallback((v: string[]) => mudar(() => ({ medicamentos: v })), [mudar]),
    mudarMarcacoesHof: useCallback((f: (m: HofMarcacao[]) => HofMarcacao[]) => mudar((p) => ({ marcacoesHof: f(p.marcacoesHof) })), [mudar]),
    acrescentarFoto: useCallback((foto: HofFoto) => mudar((p) => ({ fotosHof: [...p.fotosHof, foto] })), [mudar]),
    tirarFoto: useCallback((id: string) => mudar((p) => ({ fotosHof: p.fotosHof.filter((f) => f.id !== id) })), [mudar]),
    /** Imagem baixada para esta aba: não é mudança da ficha, não grava. */
    mostrarPrevia: useCallback((id: string, dataUrl: string) => {
      trocar({ ...atual.current, fotosHof: atual.current.fotosHof.map((f) => (f.id === id ? { ...f, dataUrl } : f)) });
    }, [trocar]),
  };
}
