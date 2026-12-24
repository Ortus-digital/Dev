'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  AlertTriangle, ArrowLeft, Check, Cloud, Database, Download, Loader2, RefreshCw, ShieldCheck, WifiOff,
} from 'lucide-react';
import Aviso from '@/components/ui/Aviso';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { podeAbrir } from '@/lib/acessoModulos';
import { fraseDeErro } from '@/lib/fraseDeErro';
import {
  desistirDoArquivoUI, estadoSyncUI, listar, listarArquivosUI, listarConflitosUI, modoDados, resolverConflitoUI, sincronizarAgoraUI, tentarArquivoUI,
  type ArquivoNaFila, type ConflitoSyncUI, type EstadoSyncUI,
} from '@/lib/local/cliente';
import { useModulos } from '@/lib/useModulos';
import { camposDoConflito, identificacao, nomeDaTabela, nomeDoArquivo, quando, textoDoAviso, textosDoConflito, type Campo } from './textos';

/**
 * Configurações → Sincronização.
 *
 * Existe só dentro do Ortus Desktop. Mostra o estado do backup na nuvem e o
 * que precisa da pessoa:
 *  - Para decidir: o mesmo campo mudado em dois computadores (vale por ora o
 *    editado por último, pela hora do servidor) e o que a nuvem recusou. A
 *    escolha vale para todos os computadores;
 *  - Avisos: o que já se resolveu sozinho e ela só precisa saber;
 *  - Arquivos: os que o site não aceitou.
 */

const ROTULO: Record<EstadoSyncUI['estado'], string> = {
  iniciando: 'Iniciando',
  sincronizando: 'Sincronizando',
  sincronizado: 'Sincronizado',
  offline: 'Sem internet',
  erro: 'Falha no backup',
  login: 'Entre para sincronizar',
};

const BOTAO = 'inline-flex h-10 items-center gap-1.5 rounded-md border border-neutral-200 px-3 text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 sm:h-9';

const contar = (quantos: number, um: string, varios: string) => `${quantos} ${quantos === 1 ? um : varios}`;

export default function SincronizacaoPage() {
  const { showAlert, showConfirm } = useCustomAlert();
  // Cada pessoa decide o que ela fez, tenha ou não o módulo Configurações.
  const abreConfiguracoes = podeAbrir(useModulos(), '/configuracoes');
  const [desktop, setDesktop] = useState<boolean | null>(null);
  const [estado, setEstado] = useState<EstadoSyncUI | null>(null);
  const [conflitos, setConflitos] = useState<ConflitoSyncUI[]>([]);
  const [arquivos, setArquivos] = useState<ArquivoNaFila[]>([]);
  const [profissionais, setProfissionais] = useState<Map<string, string>>(new Map());
  const [carregando, setCarregando] = useState(true);
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  /** As listas já foram lidas ao menos uma vez? Sem isso, vazio não quer dizer "nada para decidir". */
  const [lidas, setLidas] = useState(false);
  const [falha, setFalha] = useState<string | null>(null);
  const avisoTimer = useRef<number | null>(null);

  function avisar(mensagem: string) {
    setAviso(mensagem);
    if (avisoTimer.current) window.clearTimeout(avisoTimer.current);
    avisoTimer.current = window.setTimeout(() => setAviso(null), 2600);
  }

  useEffect(() => () => {
    if (avisoTimer.current) window.clearTimeout(avisoTimer.current);
  }, []);

  const carregar = useCallback(async () => {
    const status = await estadoSyncUI();
    if (status) setEstado(status);
    try {
      const [lista, fila] = await Promise.all([listarConflitosUI(), listarArquivosUI()]);
      setConflitos(lista);
      setArquivos(fila);
      setLidas(true);
      setFalha(null);
    } catch (err) {
      setFalha(fraseDeErro(err, 'Não foi possível ler a lista agora. O Ortus tenta de novo sozinho.'));
    }
  }, []);

  useEffect(() => {
    let vivo = true;
    (async () => {
      const ehDesktop = (await modoDados()) === 'local';
      if (!vivo) return;
      setDesktop(ehDesktop);
      if (ehDesktop) {
        await carregar();
        // Só para escrever o nome de quem está na agenda no lugar do número.
        const equipe = await listar<{ id: number; nome: string }>('profissionais').catch(() => []);
        if (vivo) setProfissionais(new Map(equipe.map((p) => [String(p.id), p.nome])));
      }
      if (vivo) setCarregando(false);
    })();
    return () => {
      vivo = false;
    };
  }, [carregar]);

  useEffect(() => {
    if (!desktop) return;
    const timer = window.setInterval(() => void carregar(), 8_000);
    return () => window.clearInterval(timer);
  }, [desktop, carregar]);

  /** Uma ação por vez: o segundo clique não manda a mesma escolha duas vezes. */
  async function fazer(acao: () => Promise<string | null>, falha: string) {
    if (ocupado) return;
    setOcupado(true);
    try {
      const recado = await acao();
      await carregar();
      if (recado) avisar(recado);
    } catch (err) {
      await showAlert(fraseDeErro(err, falha), { type: 'error' });
    } finally {
      setOcupado(false);
    }
  }

  const forcar = () => fazer(async () => {
    const proximo = await sincronizarAgoraUI();
    if (proximo) setEstado(proximo);
    return null;
  }, 'Não foi possível sincronizar agora. Tente de novo em instantes.');

  async function resolver(conflito: ConflitoSyncUI, escolha: 'local' | 'remoto') {
    const textos = textosDoConflito(conflito);
    const ok = await showConfirm(escolha === 'local' ? textos.confirmarLocal : textos.confirmarRemoto, {
      type: 'warning',
      title: nomeDaTabela(conflito.tabela),
      confirmLabel: escolha === 'local' ? textos.local : textos.remoto,
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;
    await fazer(async () => {
      if (await resolverConflitoUI(conflito.id, escolha)) return 'Alguém mudou isto depois. Veja o valor de agora e escolha de novo.';
      if (conflito.resolucao !== 'recusado') return 'Pronto. A escolha vai para a nuvem.';
      return escolha === 'local' ? 'Voltou para a fila de envio.' : 'Descartado.';
    }, 'Não foi possível guardar a escolha. Tente de novo.');
  }

  const vistos = (lista: ConflitoSyncUI[]) => fazer(async () => {
    for (const conflito of lista) await resolverConflitoUI(conflito.id, 'local');
    return null;
  }, 'Não foi possível tirar o aviso da lista. Tente de novo.');

  const paraDecidir = conflitos.filter((c) => c.resolucao !== 'aviso');
  const avisos = conflitos.filter((c) => c.resolucao === 'aviso');
  // Em modo de consulta cada alteração feita aqui é recusada à parte; depois
  // de regularizar a assinatura, todas voltam para a fila de uma vez.
  const recusadasPorConsulta = paraDecidir.filter((c) => c.resolucao === 'recusado' && c.motivo === 'consulta');
  const parados = arquivos.filter((a) => a.parado);
  const conferir = estado?.estado === 'sincronizado' ? estado.conflitos + estado.avisos + estado.arquivos.parados : 0;

  async function reenviarRecusadas() {
    const ok = await showConfirm(
      `Tentar enviar de novo as ${recusadasPorConsulta.length} alterações recusadas pelo modo de consulta? Faça isso depois de regularizar a assinatura. Se a nuvem recusar outra vez, elas voltam para esta lista.`,
      { type: 'warning', title: 'Tentar enviar de novo', confirmLabel: 'Tentar enviar de novo', cancelLabel: 'Cancelar' },
    );
    if (!ok) return;
    await fazer(async () => {
      // A lista vem da mais nova para a mais velha; voltam na ordem em que foram feitas.
      let deVolta = false;
      for (const conflito of [...recusadasPorConsulta].reverse()) if (await resolverConflitoUI(conflito.id, 'local')) deVolta = true;
      if (deVolta) return 'Alguém mudou parte disto depois. Veja na lista e escolha de novo.';
      return `${contar(recusadasPorConsulta.length, 'alteração voltou', 'alterações voltaram')} para a fila de envio.`;
    }, 'Nem todas voltaram para a fila. Tente de novo em instantes.');
  }

  const tentarArquivo = (caminho?: string) => fazer(async () => {
    await tentarArquivoUI(caminho);
    return 'Tentando enviar de novo.';
  }, 'Não foi possível tentar de novo.');

  async function desistirDoArquivo(arquivo: ArquivoNaFila) {
    const apagaDaqui = arquivo.op === 'enviar';
    const ok = !apagaDaqui || await showConfirm(
      'Apagar este arquivo? Ele só existe neste computador e não volta.',
      { type: 'warning', title: nomeDoArquivo(arquivo), confirmLabel: 'Apagar', cancelLabel: 'Cancelar' },
    );
    if (!ok) return;
    await fazer(async () => {
      await desistirDoArquivoUI(arquivo.caminho);
      return apagaDaqui ? 'Arquivo apagado.' : 'O arquivo continua no site.';
    }, 'Não foi possível tirar o arquivo da lista.');
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-3 py-3 sm:px-5 sm:py-4">
      <Aviso mensagem={aviso} />
      <header className="flex flex-col gap-2">
        <Link
          href={abreConfiguracoes ? '/configuracoes' : '/dashboard'}
          className="inline-flex min-h-10 w-fit items-center gap-1 text-xs font-medium text-neutral-500 hover:text-neutral-900 sm:min-h-0"
        >
          <ArrowLeft size={13} /> {abreConfiguracoes ? 'Configurações' : 'Início'}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 md:text-[2rem]">Sincronização</h1>
        <p className="text-sm text-neutral-500">
          O trabalho do dia fica no banco desta máquina. Com internet, cada alteração sobe para a nuvem
          como backup, e o que for feito em outro computador desce para cá.
        </p>
      </header>

      {carregando && (
        <div className="flex items-center gap-2 rounded-xl border border-neutral-200 bg-white px-4 py-6 text-sm text-neutral-500">
          <Loader2 size={16} className="animate-spin" /> Lendo o estado do backup…
        </div>
      )}

      {!carregando && desktop === false && (
        <div className="rounded-xl border border-neutral-200 bg-white px-4 py-6">
          <p className="flex items-center gap-2 text-sm font-medium text-neutral-800">
            <ShieldCheck size={16} /> Recurso do aplicativo desktop
          </p>
          <p className="mt-1 text-sm text-neutral-500">
            No navegador o Ortus fala direto com a nuvem. O banco local e o backup automático existem
            apenas na versão instalada na clínica.
          </p>
        </div>
      )}

      {!carregando && desktop !== false && (
        <>
          {estado?.atualizacao && <VersaoNova {...estado.atualizacao} />}

          <section className="rounded-xl border border-neutral-200 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-medium uppercase tracking-wide text-neutral-400">Situação</p>
                <p className="mt-1 flex items-center gap-1.5 text-lg font-semibold text-neutral-900">
                  {estado?.estado === 'sincronizado' && !conferir ? <Check size={17} className="text-emerald-600" /> : null}
                  {conferir > 0 ? <AlertTriangle size={17} className="text-amber-600" /> : null}
                  {estado?.estado === 'offline' ? <WifiOff size={17} className="text-amber-600" /> : null}
                  {estado?.estado === 'erro' ? <AlertTriangle size={17} className="text-rose-600" /> : null}
                  {estado?.estado === 'sincronizando' ? <Loader2 size={17} className="animate-spin text-neutral-500" /> : null}
                  {estado ? ROTULO[estado.estado] : '—'}{conferir > 0 ? `, ${conferir} para conferir` : ''}
                </p>
                <p className="mt-1 text-xs text-neutral-500">
                  Último envio bem-sucedido: <span className="tabular-nums">{quando(estado?.ultimoEnvioOk)}</span>
                </p>
                {estado?.versao ? <p className="text-xs text-neutral-500">Versão <span className="tabular-nums">{estado.versao}</span></p> : null}
              </div>
              <button
                type="button"
                onClick={() => void forcar()}
                disabled={ocupado}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
              >
                {ocupado ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                Sincronizar agora
              </button>
            </div>

            <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Numero rotulo="Aguardando envio">{estado?.pendentes ?? 0}</Numero>
              <Numero rotulo="Arquivos aguardando">{estado?.arquivos.esperando ?? 0}</Numero>
              <Numero rotulo="Para decidir" alerta={Boolean(estado?.conflitos)}>{estado?.conflitos ?? 0}</Numero>
              <div className="rounded-lg bg-[#fafaf8] px-3 py-2">
                <dt className="text-[11px] uppercase tracking-wide text-neutral-400">Cópia inicial</dt>
                <dd className="mt-0.5 flex items-center gap-1 text-sm font-medium text-neutral-900">
                  {estado?.bootstrap ? <><Database size={13} /> Baixada</> : <><Cloud size={13} /> Pendente</>}
                </dd>
              </div>
            </dl>

            {estado?.estado === 'offline' && (
              <Recado>
                Sem internet agora. A clínica continua trabalhando normalmente: as alterações ficam
                guardadas nesta máquina e sobem sozinhas quando a conexão voltar.
              </Recado>
            )}
            {estado?.recado ? <Recado>{estado.recado}</Recado> : null}
            {falha ? <Recado>{falha}</Recado> : null}
            {estado?.relogioMinutos ? (
              <Recado>
                O relógio deste computador está {contar(Math.abs(estado.relogioMinutos), 'minuto', 'minutos')}{' '}
                {estado.relogioMinutos > 0 ? 'adiantado' : 'atrasado'}. O Ortus corrige na sincronização, mas acerte a hora do Windows.
              </Recado>
            ) : null}
            {estado?.outros?.map((pessoa, i) => <EsperandoOutraPessoa key={`${pessoa.nome ?? ''}-${i}`} {...pessoa} />)}
          </section>

          {lidas && (
            <Lista
              titulo="Para decidir"
              quantos={paraDecidir.length}
              acao={recusadasPorConsulta.length > 1 && (
                <button type="button" onClick={() => void reenviarRecusadas()} disabled={ocupado} className={BOTAO}>
                  <RefreshCw size={13} /> Tentar enviar as {recusadasPorConsulta.length} de novo
                </button>
              )}
              vazio="Nada para decidir. Quando o mesmo campo for mudado em dois computadores, ou a nuvem recusar uma alteração feita aqui, ela aparece nesta lista."
            >
              {paraDecidir.map((conflito) => (
                <ItemParaDecidir
                  key={conflito.id}
                  conflito={conflito}
                  campos={camposDoConflito(conflito, { profissionais })}
                  ocupado={ocupado}
                  onEscolher={(escolha) => void resolver(conflito, escolha)}
                />
              ))}
            </Lista>
          )}

          {avisos.length > 0 && (
            <Lista
              titulo="Avisos"
              quantos={avisos.length}
              acao={avisos.length > 1 && (
                <button type="button" onClick={() => void vistos(avisos)} disabled={ocupado} className={BOTAO}>
                  <Check size={13} /> Entendi todos
                </button>
              )}
            >
              {avisos.map((conflito) => {
                const { titulo, texto } = textoDoAviso(conflito);
                const nome = conflito.motivo === 'acesso_retirado' ? '' : identificacao(conflito);
                return (
                  <li key={conflito.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1 basis-64">
                      <Cabecalho tabela={conflito.tabela} em={conflito.detectado_em} />
                      <p className="mt-1.5 break-words text-sm font-medium text-neutral-900">{[titulo, nome].filter(Boolean).join(' · ')}</p>
                      <p className="mt-0.5 break-words text-xs text-neutral-600">{texto}</p>
                    </div>
                    <button type="button" onClick={() => void vistos([conflito])} disabled={ocupado} className={BOTAO}>Entendi</button>
                  </li>
                );
              })}
            </Lista>
          )}

          {parados.length > 0 && (
            <Lista
              titulo="Arquivos com problema"
              quantos={parados.length}
              acao={parados.length > 1 && (
                <button type="button" onClick={() => void tentarArquivo()} disabled={ocupado} className={BOTAO}>
                  <RefreshCw size={13} /> Tentar todos de novo
                </button>
              )}
            >
              {parados.map((arquivo) => (
                <li key={arquivo.caminho} className="px-4 py-3">
                  <p className="break-words text-sm font-medium text-neutral-900">{[nomeDoArquivo(arquivo), arquivo.paciente].filter(Boolean).join(' · ')}</p>
                  <p className="mt-0.5 break-words text-xs text-neutral-600">
                    {arquivo.frase || 'O site não aceitou.'}
                    {arquivo.op === 'enviar' ? ' O arquivo continua neste computador.' : ''}
                    {arquivo.op === 'enviar' && !arquivo.sem_paciente ? ' Se não precisar mais dele, exclua na ficha do paciente.' : ''}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" onClick={() => void tentarArquivo(arquivo.caminho)} disabled={ocupado} className={BOTAO}>Tentar de novo</button>
                    {(arquivo.op === 'apagar' || arquivo.sem_paciente) && (
                      <button type="button" onClick={() => void desistirDoArquivo(arquivo)} disabled={ocupado} className={BOTAO}>
                        {arquivo.op === 'apagar' ? 'Deixar no site' : 'Apagar deste computador'}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </Lista>
          )}
        </>
      )}
    </div>
  );
}

function Numero({ rotulo, alerta = false, children }: { rotulo: string; alerta?: boolean; children: ReactNode }) {
  return (
    <div className="rounded-lg bg-[#fafaf8] px-3 py-2">
      <dt className="text-[11px] uppercase tracking-wide text-neutral-400">{rotulo}</dt>
      <dd className={`mt-0.5 text-lg font-semibold tabular-nums ${alerta ? 'text-amber-700' : 'text-neutral-900'}`}>{children}</dd>
    </div>
  );
}

function Recado({ children }: { children: ReactNode }) {
  return <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{children}</p>;
}

/** O que outra pessoa fez neste computador e só o login dela pode enviar ou resolver. */
function EsperandoOutraPessoa({ nome, enviar, conferir }: EstadoSyncUI['outros'][number]) {
  const partes = [
    enviar > 0 && `${contar(enviar, 'alteração', 'alterações')} para enviar`,
    conferir > 0 && `${contar(conferir, 'item', 'itens')} para conferir`,
  ].filter(Boolean).join(' e ');
  return <Recado>{nome || 'Outra pessoa'} tem {partes} neste computador. Isso segue quando ela entrar aqui de novo.</Recado>;
}

function VersaoNova({ versao, baixar, novidades, obrigatoria }: NonNullable<EstadoSyncUI['atualizacao']>) {
  return (
    <section className={`rounded-xl border p-4 ${obrigatoria ? 'border-rose-200 bg-rose-50 text-rose-900' : 'border-neutral-200 bg-white text-neutral-900'}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <p className="text-sm font-semibold">Há uma versão nova do Ortus ({versao})</p>
          <p className="mt-1 text-xs">
            {obrigatoria ? 'Esta versão está desatualizada: atualize para continuar sincronizando com segurança. ' : ''}
            Baixe, feche o Ortus e rode o instalador. Os dados deste computador continuam.
          </p>
          {novidades.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs">
              {novidades.map((novidade) => <li key={novidade}>{novidade}</li>)}
            </ul>
          )}
        </div>
        <a
          href={baixar}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800"
        >
          <Download size={14} /> Baixar
        </a>
      </div>
    </section>
  );
}

function Lista({ titulo, quantos, acao, vazio, children }: { titulo: string; quantos: number; acao?: ReactNode; vazio?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-neutral-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/5 px-4 py-3">
        <h2 className="text-base font-semibold text-neutral-900">{titulo}</h2>
        <div className="flex flex-wrap items-center gap-2">
          {acao}
          <span className="text-xs tabular-nums text-neutral-400">{quantos}</span>
        </div>
      </div>
      {quantos === 0 ? <p className="px-4 py-6 text-sm text-neutral-500">{vazio}</p> : <ul className="divide-y divide-black/5">{children}</ul>}
    </section>
  );
}

function Cabecalho({ tabela, em, children }: { tabela: string; em: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-medium text-neutral-700">{nomeDaTabela(tabela)}</span>
      <span className="text-[11px] text-neutral-400">{quando(em)}</span>
      {children}
    </div>
  );
}

function Lado({ titulo, campos, valor }: { titulo: string; campos: Campo[]; valor: (campo: Campo) => string }) {
  return (
    <div className="min-w-0 rounded-lg border border-neutral-200 px-3 py-2">
      <p className="text-[11px] font-medium uppercase tracking-wide text-neutral-400">{titulo}</p>
      {campos.length === 0 ? <p className="mt-0.5 text-xs text-neutral-700">(sem detalhes)</p> : null}
      {campos.map((campo, i) => (
        <p key={`${campo.rotulo}-${i}`} className="mt-0.5 whitespace-pre-wrap break-words text-xs text-neutral-700">
          <span className="text-neutral-500">{campo.rotulo}:</span> {valor(campo)}
        </p>
      ))}
    </div>
  );
}

function ItemParaDecidir({ conflito, campos, ocupado, onEscolher }: {
  conflito: ConflitoSyncUI; campos: Campo[]; ocupado: boolean; onEscolher: (escolha: 'local' | 'remoto') => void;
}) {
  const textos = textosDoConflito(conflito);
  const nome = identificacao(conflito);
  const recusado = conflito.resolucao === 'recusado';
  return (
    <li className="px-4 py-3">
      <Cabecalho tabela={conflito.tabela} em={conflito.detectado_em}>
        <span className={`ml-auto text-[11px] font-medium ${recusado ? 'text-rose-700' : 'text-neutral-500'}`}>{textos.situacao}</span>
      </Cabecalho>
      {nome ? <p className="mt-1.5 break-words text-sm font-medium text-neutral-900">{nome}</p> : null}
      {textos.explicacao ? <p className="mt-0.5 break-words text-xs text-neutral-600">{textos.explicacao}</p> : null}
      <div className={`mt-2 grid gap-2 ${recusado ? '' : 'sm:grid-cols-2'}`}>
        <Lado titulo={recusado ? 'O que foi feito aqui' : 'Aqui'} campos={campos} valor={(campo) => campo.aqui} />
        {recusado ? null : <Lado titulo="Na nuvem" campos={campos} valor={(campo) => campo.nuvem} />}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={() => onEscolher('local')} disabled={ocupado} className={BOTAO}>{textos.local}</button>
        <button type="button" onClick={() => onEscolher('remoto')} disabled={ocupado} className={BOTAO}>{textos.remoto}</button>
      </div>
    </li>
  );
}
