'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CalendarClock,
  Check,
  CheckCheck,
  Clock,
  Copy,
  FileText,
  Forward,
  Loader2,
  MessageCircle,
  Mic,
  MoreVertical,
  Paperclip,
  Plus,
  Reply,
  Search,
  Send,
  Smile,
  Square,
  UserRound,
  X,
  Zap,
} from 'lucide-react';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import Modal from '@/components/ui/Modal';
import { montarMensagemTemplate } from '@/lib/comunicacao';
import type { TemplateComunicacao } from '@/lib/configDefaults';
import { useRascunho } from '@/lib/rascunhos';
import { formatarTelefone } from '@/lib/whatsappTelefone';
import { tipoVerificavel } from '@/lib/assinaturaArquivo';
import BuscaPaciente from './BuscaPaciente';
import RespostasRapidas from './RespostasRapidas';
import AgendarNoChat from './AgendarNoChat';
import {
  ErroWhatsapp,
  chamarWhatsapp,
  iniciais,
  mensagemDeErro,
  primeiroNome,
  urlWhatsapp,
  type Conversa,
  type Mensagem,
  type Midia,
  type PacienteBusca,
} from './api';

const ARQUIVO_MAXIMO = 10 * 1024 * 1024;

const EMOJIS = ['😀', '😃', '😄', '😁', '😊', '🙂', '😉', '😍', '🥰', '😘', '😎', '🤝', '👍', '👏', '🙏', '👌', '💪', '❤️', '🎉', '✨', '😅', '😂', '🤣', '😇', '🤗', '🤔', '😢', '😮', '😴', '🤒', '🦷', '🪥', '📅', '⏰', '📌', '✅', '❌', '⚠️', '📍', '💬'];

const TIPOS_DE_AUDIO = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];

function segundosDeGravacao(segundos: number) {
  return `${String(Math.floor(segundos / 60)).padStart(2, '0')}:${String(segundos % 60).padStart(2, '0')}`;
}

type Props = {
  clinicaId: string;
  clinicaNome: string;
  rascunho: { telefone: string; texto: string; nome?: string; pacienteId?: string } | null;
  onRascunhoUsado: () => void;
  /** Avisa a página quando há conversa aberta: no celular ela ocupa a tela toda. */
  onConversaAberta?: (aberta: boolean) => void;
};

type ChatAvulso = { id: string; nome: string; telefone: string | null; paciente: { id: string; nome: string } | null };

/** O que foi escrito e ainda não enviado, por conversa: o texto de um paciente nunca aparece no campo de outro. */
type Textos = Record<string, string>;
const semTextos = (): Textos => ({});
const nadaEscrito = (textos: Textos) => Object.keys(textos).length === 0;

function hora(ms: number) {
  return ms ? new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
}

function quando(ms: number) {
  if (!ms) return '';
  const data = new Date(ms);
  const hoje = new Date();
  if (data.toDateString() === hoje.toDateString()) return hora(ms);
  const ontem = new Date(hoje);
  ontem.setDate(hoje.getDate() - 1);
  if (data.toDateString() === ontem.toDateString()) return 'Ontem';
  return data.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

function rotuloDia(ms: number) {
  const data = new Date(ms);
  const hoje = new Date();
  if (data.toDateString() === hoje.toDateString()) return 'Hoje';
  const ontem = new Date(hoje);
  ontem.setDate(hoje.getDate() - 1);
  if (data.toDateString() === ontem.toDateString()) return 'Ontem';
  return data.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long' });
}

function rotuloMidia(tipo: string) {
  if (tipo === 'image' || tipo === 'sticker') return 'Ver imagem';
  if (tipo === 'audio' || tipo === 'ptt') return 'Ouvir áudio';
  if (tipo === 'video') return 'Ver vídeo';
  return 'Abrir arquivo';
}


function lerBase64(arquivo: File) {
  return new Promise<string>((resolve, reject) => {
    const leitor = new FileReader();
    leitor.onload = () => resolve(String(leitor.result).split(',')[1] || '');
    leitor.onerror = () => reject(new ErroWhatsapp('Não foi possível ler o arquivo.'));
    leitor.readAsDataURL(arquivo);
  });
}

function Confirmacao({ ack }: { ack: number | null }) {
  if (ack == null || ack < 1) return <Clock size={12} className="text-white/45" />;
  if (ack === 1) return <Check size={14} className="text-white/55" />;
  return <CheckCheck size={15} className={ack >= 3 ? 'text-[#c8f053]' : 'text-white/55'} />;
}

export default function Conversas({ clinicaId, clinicaNome, rascunho, onRascunhoUsado, onConversaAberta }: Props) {
  const { showAlert, showConfirm } = useCustomAlert();
  const [conversas, setConversas] = useState<Conversa[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroLista, setErroLista] = useState('');
  const [filtro, setFiltro] = useState('');
  const [soNaoLidas, setSoNaoLidas] = useState(false);
  const [chatId, setChatId] = useState<string | null>(null);
  const [avulso, setAvulso] = useState<ChatAvulso | null>(null);
  const [mensagens, setMensagens] = useState<Mensagem[]>([]);
  const [carregandoChat, setCarregandoChat] = useState(false);
  const [textos, guardarTextos] = useRascunho<Textos>(`whatsapp:conversas:${clinicaId}`, semTextos, nadaEscrito);
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState('');
  const [midias, setMidias] = useState<Record<string, Midia | 'carregando' | 'erro'>>({});
  const [novaAberta, setNovaAberta] = useState(false);
  const [telefoneNovo, setTelefoneNovo] = useState('');
  const [abrindoNova, setAbrindoNova] = useState(false);
  const [erroNova, setErroNova] = useState('');
  const [respostasAbertas, setRespostasAbertas] = useState(false);
  const [emojiAberto, setEmojiAberto] = useState(false);
  const [menuMsg, setMenuMsg] = useState<string | null>(null);
  const [respondendo, setRespondendo] = useState<Mensagem | null>(null);
  const [encaminhando, setEncaminhando] = useState<Mensagem | null>(null);
  const [encaminhandoFiltro, setEncaminhandoFiltro] = useState('');
  const [encaminhandoEnviando, setEncaminhandoEnviando] = useState<string | null>(null);
  const [agendarAberto, setAgendarAberto] = useState(false);
  const [buscaAberta, setBuscaAberta] = useState(false);
  const [buscaMsg, setBuscaMsg] = useState('');
  const [gravando, setGravando] = useState(false);
  const [segGravacao, setSegGravacao] = useState(0);
  const gravadorRef = useRef<MediaRecorder | null>(null);
  const pedacosRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const relogioGravacao = useRef<number | null>(null);
  const gravacaoCancelada = useRef(false);
  const listaRef = useRef<HTMLDivElement>(null);
  const campoRef = useRef<HTMLTextAreaElement>(null);
  const arquivoRef = useRef<HTMLInputElement>(null);
  const chatAberto = useRef<string | null>(null);
  const ultimoTotal = useRef(0);
  const versaoMensagens = useRef(0);
  const textosAtuais = useRef(textos);
  chatAberto.current = chatId;
  const texto = (chatId && textos[chatId]) || '';

  const escrever = useCallback((id: string, novo: string) => {
    const { [id]: _anterior, ...outros } = textosAtuais.current;
    textosAtuais.current = novo ? { ...outros, [id]: novo } : outros;
    guardarTextos(textosAtuais.current);
  }, [guardarTextos]);

  const aplicarMensagens = useCallback((id: string, lista: Mensagem[], versao: number) => {
    if (versao !== versaoMensagens.current || chatAberto.current !== id) return;
    setMensagens((atual) => {
      const locais = atual.filter((item) => item.id.startsWith('local-') && !lista.some((outra) => outra.deMim && outra.texto === item.texto && Math.abs(outra.em - item.em) < 60000));
      const ids = new Set(lista.map((item) => item.id));
      return [...lista, ...locais.filter((item) => !ids.has(item.id))].sort((a, b) => a.em - b.em);
    });
  }, []);

  const carregarConversas = useCallback(async () => {
    const lista = await chamarWhatsapp<Conversa[]>(urlWhatsapp(clinicaId, { acao: 'conversas' }));
    if (Array.isArray(lista)) setConversas(lista);
    setCarregando(false);
  }, [clinicaId]);

  const carregarMensagens = useCallback(async (id: string) => {
    const versao = ++versaoMensagens.current;
    const lida = typeof document !== 'undefined' && document.visibilityState === 'visible' ? '1' : '0';
    const lista = await chamarWhatsapp<Mensagem[]>(urlWhatsapp(clinicaId, { acao: 'mensagens', chat: id, lida }));
    if (Array.isArray(lista)) aplicarMensagens(id, lista, versao);
  }, [aplicarMensagens, clinicaId]);

  useEffect(() => {
    let ativo = true;
    let ocupado = false;
    let falhas = 0;
    const ciclo = async () => {
      // Internet lenta: sem esperar a volta anterior, os pedidos se empilhariam. Janela escondida não precisa atualizar.
      if (ocupado || document.visibilityState === 'hidden') return;
      ocupado = true;
      try {
        await carregarConversas();
        const aberto = chatAberto.current;
        if (aberto) await carregarMensagens(aberto);
        falhas = 0;
        if (ativo) setErroLista('');
      } catch (err) {
        falhas += 1;
        // Uma falha solta passa sozinha na volta seguinte.
        if (ativo && falhas >= 2) {
          setCarregando(false);
          setErroLista(mensagemDeErro(err, 'Não foi possível atualizar as conversas.'));
        }
      } finally {
        ocupado = false;
      }
    };
    void ciclo();
    const id = window.setInterval(ciclo, 2000);
    return () => {
      ativo = false;
      window.clearInterval(id);
    };
  }, [carregarConversas, carregarMensagens]);

  useEffect(() => {
    onConversaAberta?.(chatId !== null);
  }, [chatId, onConversaAberta]);

  // Ao sair da aba, a página volta a mostrar título e abas no celular.
  useEffect(() => () => onConversaAberta?.(false), [onConversaAberta]);

  // Sair da tela no meio de uma gravação não pode deixar o microfone ligado.
  useEffect(() => () => {
    if (relogioGravacao.current !== null) window.clearInterval(relogioGravacao.current);
    const gravador = gravadorRef.current;
    if (gravador && gravador.state !== 'inactive') {
      gravacaoCancelada.current = true;
      gravador.onstop = null;
      try { gravador.stop(); } catch { /* já parado */ }
    }
    streamRef.current?.getTracks().forEach((faixa) => faixa.stop());
  }, []);

  const abrirConversa = useCallback(async (id: string, extra?: ChatAvulso | null) => {
    setChatId(id);
    setAvulso(extra || null);
    setMensagens([]);
    setErro('');
    setArquivo(null);
    setRespostasAbertas(false);
    setEmojiAberto(false);
    setMenuMsg(null);
    setRespondendo(null);
    setBuscaAberta(false);
    setBuscaMsg('');
    setAgendarAberto(false);
    cancelarGravacao();
    ultimoTotal.current = 0;
    setCarregandoChat(true);
    let falha = '';
    try {
      await carregarMensagens(id);
    } catch (err) {
      falha = mensagemDeErro(err, 'Não foi possível abrir a conversa.');
    }
    // Já foi para outra conversa: o resultado desta não diz nada sobre ela.
    if (chatAberto.current !== id) return;
    if (falha) setErro(falha);
    setCarregandoChat(false);
  }, [carregarMensagens]);

  const abrirPorTelefone = useCallback(async (telefone: string, paciente: PacienteBusca | null) => {
    const { chatId: id } = await chamarWhatsapp<{ chatId: string }>(urlWhatsapp(clinicaId, { acao: 'resolver', telefone }));
    await abrirConversa(id, {
      id,
      nome: paciente?.nome || formatarTelefone(telefone),
      telefone,
      paciente: paciente?.id ? { id: paciente.id, nome: paciente.nome } : null,
    });
    return id;
  }, [abrirConversa, clinicaId]);

  useEffect(() => {
    if (!rascunho) return;
    onRascunhoUsado();
    abrirPorTelefone(
      rascunho.telefone,
      rascunho.nome
        ? { id: rascunho.pacienteId || '', nome: rascunho.nome, telefone: rascunho.telefone }
        : null,
    )
      .then((id) => {
        // O que já estava escrito para esta pessoa continua, com a mensagem pronta embaixo.
        const escrito = textosAtuais.current[id] || '';
        if (rascunho.texto && !escrito.includes(rascunho.texto)) escrever(id, escrito ? `${escrito}\n${rascunho.texto}` : rascunho.texto);
        window.setTimeout(() => campoRef.current?.focus(), 50);
      })
      .catch((err) => setErro(mensagemDeErro(err, 'Não foi possível abrir a conversa.')));
  }, [rascunho, onRascunhoUsado, abrirPorTelefone, escrever]);

  useEffect(() => {
    const el = listaRef.current;
    if (!el || mensagens.length === ultimoTotal.current) return;
    const pertoDoFim = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (ultimoTotal.current === 0 || pertoDoFim) el.scrollTop = el.scrollHeight;
    ultimoTotal.current = mensagens.length;
  }, [mensagens]);

  async function escolherNovo(paciente: PacienteBusca | null) {
    const telefone = paciente?.telefone || telefoneNovo;
    if (!telefone.replace(/\D/g, '')) return;
    setAbrindoNova(true);
    setErroNova('');
    try {
      await abrirPorTelefone(telefone, paciente);
      setNovaAberta(false);
      setTelefoneNovo('');
    } catch (err) {
      setErroNova(mensagemDeErro(err, 'Não foi possível abrir a conversa.'));
    } finally {
      setAbrindoNova(false);
    }
  }

  async function carregarMidia(msg: Mensagem) {
    setMidias((atual) => ({ ...atual, [msg.id]: 'carregando' }));
    try {
      const midia = await chamarWhatsapp<Midia>(urlWhatsapp(clinicaId, { acao: 'midia', msg: msg.id }));
      setMidias((atual) => ({ ...atual, [msg.id]: midia }));
      if (!/^(image|audio|video)\//.test(midia.mimetype)) {
        const bytes = Uint8Array.from(atob(midia.data), (c) => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: midia.mimetype }));
        const link = document.createElement('a');
        link.href = url;
        link.download = midia.nome || msg.arquivo || 'arquivo';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    } catch {
      setMidias((atual) => ({ ...atual, [msg.id]: 'erro' }));
    }
  }

  type EnvioConteudo = {
    corpo: string;
    arquivo?: File | null;
    voz?: boolean;
    citacao?: Mensagem | null;
    /** false = o texto digitado continua no campo (áudio mandado no meio de uma frase). */
    limparTexto?: boolean;
    limparAnexo?: boolean;
  };

  async function enviarConteudo({ corpo, arquivo: anexoArquivo, voz, citacao, limparTexto = true, limparAnexo = false }: EnvioConteudo) {
    const textoEnviado = corpo.trim();
    const temArquivo = Boolean(anexoArquivo);
    if ((!textoEnviado && !temArquivo) || !chatId || enviando) return;
    setEnviando(true);
    setErro('');
    const inicio = Date.now();
    const idConversa = chatId;
    // Saiu: o campo esvazia, a não ser que a pessoa já tenha escrito outra coisa.
    const esvaziar = () => {
      if (!limparTexto) return;
      if ((textosAtuais.current[idConversa] || '').trim() === textoEnviado) escrever(idConversa, '');
    };
    const citacaoOtimista = citacao
      ? { texto: citacao.texto, autor: citacao.autor || null, deMim: citacao.deMim, tipo: citacao.tipo }
      : null;
    const otimista: Mensagem = {
      id: `local-${Date.now()}`,
      chatId: idConversa,
      deMim: true,
      texto: textoEnviado,
      tipo: voz ? 'ptt' : temArquivo ? 'image' : 'chat',
      temMidia: temArquivo,
      arquivo: anexoArquivo?.name || null,
      em: Date.now(),
      ack: 0,
      citacao: citacaoOtimista,
    };
    setMensagens((atual) => [...atual, otimista]);
    try {
      const anexo = anexoArquivo
        ? { mimetype: anexoArquivo.type || 'application/octet-stream', data: await lerBase64(anexoArquivo), nome: anexoArquivo.name }
        : null;
      const resposta = await chamarWhatsapp<{ ok?: boolean; chatId?: string }>('/api/whatsapp', {
        clinicaId,
        acao: 'enviar',
        chatId: idConversa,
        // O número da lista já vem com o código do país; o digitado, não.
        telefone: conversa?.telefone ? `+${conversa.telefone}` : avulso?.telefone || null,
        texto: textoEnviado,
        arquivo: anexo,
        ...(citacao?.id ? { citacao: citacao.id } : {}),
        ...(voz ? { voz: true } : {}),
      });
      const aberto = resposta.chatId || idConversa;
      esvaziar();
      // A pessoa pode ter ido para outra conversa enquanto esta mensagem saía.
      if (chatAberto.current === idConversa) {
        if (aberto !== idConversa) {
          chatAberto.current = aberto;
          setChatId(aberto);
          setAvulso((item) => (item ? { ...item, id: aberto } : item));
        }
        if (limparAnexo) setArquivo(null);
        if (citacao && respondendo?.id === citacao.id) setRespondendo(null);
        // Já saiu: se a releitura falhar, a próxima volta traz. Tratar como erro de envio faria a pessoa mandar de novo.
        await carregarMensagens(aberto).catch(() => {});
      }
      void carregarConversas().catch(() => {});
    } catch (err) {
      const mensagem = mensagemDeErro(err, 'Não foi possível enviar.');
      let apareceu = false;
      try {
        const lida = document.visibilityState === 'visible' ? '1' : '0';
        const lista = await chamarWhatsapp<Mensagem[]>(urlWhatsapp(clinicaId, { acao: 'mensagens', chat: idConversa, lida }));
        if (Array.isArray(lista)) {
          aplicarMensagens(idConversa, lista, versaoMensagens.current);
          apareceu = lista.some((item) => item.deMim && item.texto === textoEnviado && item.temMidia === temArquivo && item.em > inicio - 20_000);
        }
      } catch {
        // Mantém a conversa que já estava na tela.
      }
      const aindaAqui = chatAberto.current === idConversa;
      if (apareceu) {
        esvaziar();
        if (aindaAqui) {
          if (limparAnexo) setArquivo(null);
          setErro('');
        }
      } else if (aindaAqui) {
        setMensagens((atual) => atual.filter((item) => item.id !== otimista.id));
        setErro(mensagem);
      } else {
        // O texto continua na conversa dela, esperando.
        void showAlert(`A mensagem para ${nomeAtual} não saiu. ${mensagem}`, { type: 'warning' });
      }
    } finally {
      setEnviando(false);
    }
  }

  function enviar(evento?: React.FormEvent) {
    evento?.preventDefault();
    void enviarConteudo({ corpo: texto, arquivo, citacao: respondendo, limparAnexo: true });
  }

  async function apagarMensagem(msg: Mensagem, paraTodos: boolean) {
    const pergunta = paraTodos
      ? 'Apagar esta mensagem para todos na conversa?'
      : 'Apagar esta mensagem só para você?';
    const ok = await showConfirm(pergunta, { title: 'Apagar mensagem', type: 'warning', confirmLabel: 'Apagar', cancelLabel: 'Manter' });
    if (!ok) return;
    setMenuMsg(null);
    try {
      await chamarWhatsapp('/api/whatsapp', { clinicaId, acao: 'excluir', chatId: msg.chatId, msg: msg.id, paraTodos });
      setMensagens((atual) => (paraTodos
        ? atual.map((item) => (item.id === msg.id ? { ...item, texto: '', tipo: 'chat', temMidia: false, arquivo: null, citacao: null, apagada: true } : item))
        : atual.filter((item) => item.id !== msg.id)));
      if (respondendo?.id === msg.id) setRespondendo(null);
      void carregarConversas().catch(() => {});
    } catch (err) {
      await showAlert(mensagemDeErro(err, 'Não foi possível apagar a mensagem.'), { type: 'warning' });
    }
  }

  async function copiarMensagem(msg: Mensagem) {
    setMenuMsg(null);
    try {
      await navigator.clipboard.writeText(msg.texto);
    } catch {
      await showAlert('Não foi possível copiar. Selecione o texto na mensagem.', { type: 'warning' });
    }
  }

  async function encaminharPara(destino: Conversa) {
    if (!encaminhando || encaminhandoEnviando) return;
    setEncaminhandoEnviando(destino.id);
    try {
      let anexo: { mimetype: string; data: string; nome?: string } | null = null;
      if (encaminhando.temMidia) {
        let midia = midias[encaminhando.id];
        if (!midia || midia === 'carregando' || midia === 'erro') {
          midia = await chamarWhatsapp<Midia>(urlWhatsapp(clinicaId, { acao: 'midia', msg: encaminhando.id }));
          setMidias((atual) => ({ ...atual, [encaminhando.id]: midia as Midia }));
        }
        anexo = { mimetype: (midia as Midia).mimetype, data: (midia as Midia).data, nome: (midia as Midia).nome || undefined };
      }
      await chamarWhatsapp('/api/whatsapp', {
        clinicaId,
        acao: 'enviar',
        chatId: destino.id,
        telefone: destino.telefone ? `+${destino.telefone}` : null,
        texto: encaminhando.texto,
        arquivo: anexo,
      });
      const nomeDestino = destino.paciente?.nome || destino.nome;
      setEncaminhando(null);
      void carregarConversas().catch(() => {});
      await showAlert(`Mensagem encaminhada para ${nomeDestino}.`, { type: 'success' });
    } catch (err) {
      await showAlert(mensagemDeErro(err, 'Não foi possível encaminhar a mensagem.'), { type: 'warning' });
    } finally {
      setEncaminhandoEnviando(null);
    }
  }

  function tipoDeGravacao() {
    if (typeof MediaRecorder === 'undefined') return '';
    return TIPOS_DE_AUDIO.find((tipo) => MediaRecorder.isTypeSupported(tipo)) || '';
  }

  function limparRelogioDeGravacao() {
    if (relogioGravacao.current !== null) {
      window.clearInterval(relogioGravacao.current);
      relogioGravacao.current = null;
    }
  }

  function cancelarGravacao() {
    const gravador = gravadorRef.current;
    gravadorRef.current = null;
    if (gravador && gravador.state !== 'inactive') {
      gravador.onstop = null;
      try { gravador.stop(); } catch { /* já parado */ }
    }
    pedacosRef.current = [];
    limparRelogioDeGravacao();
    streamRef.current?.getTracks().forEach((faixa) => faixa.stop());
    streamRef.current = null;
    setGravando(false);
    setSegGravacao(0);
  }

  async function iniciarGravacao() {
    if (gravando || enviando) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setErro('Este navegador não grava áudio. Anexe um arquivo de áudio.');
      return;
    }
    setErro('');
    setRespostasAbertas(false);
    setEmojiAberto(false);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setErro('Não foi possível usar o microfone. Confira a permissão do navegador.');
      return;
    }
    const tipo = tipoDeGravacao();
    let gravador: MediaRecorder;
    try {
      gravador = tipo ? new MediaRecorder(stream, { mimeType: tipo }) : new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((faixa) => faixa.stop());
      setErro('Não foi possível iniciar a gravação de áudio.');
      return;
    }
    streamRef.current = stream;
    gravadorRef.current = gravador;
    pedacosRef.current = [];
    gravador.ondataavailable = (evento) => { if (evento.data.size > 0) pedacosRef.current.push(evento.data); };
    gravador.onstop = () => {
      limparRelogioDeGravacao();
      stream.getTracks().forEach((faixa) => faixa.stop());
      if (streamRef.current === stream) streamRef.current = null;
      gravadorRef.current = null;
      setGravando(false);
      setSegGravacao(0);
      const pedacos = pedacosRef.current;
      pedacosRef.current = [];
      if (gravacaoCancelada.current || !pedacos.length) return;
      const mimetype = gravador.mimeType || tipo || 'audio/webm';
      const extensao = mimetype.includes('ogg') ? 'ogg' : mimetype.includes('mp4') ? 'm4a' : mimetype.includes('wav') ? 'wav' : 'webm';
      const arquivoAudio = new File([new Blob(pedacos, { type: mimetype })], `audio-${Date.now()}.${extensao}`, { type: mimetype });
      void enviarConteudo({ corpo: '', arquivo: arquivoAudio, voz: true, citacao: respondendo, limparTexto: false });
    };
    gravacaoCancelada.current = false;
    gravador.start();
    setGravando(true);
    setSegGravacao(0);
    limparRelogioDeGravacao();
    relogioGravacao.current = window.setInterval(() => setSegGravacao((s) => s + 1), 1000);
  }

  function pararGravacao(cancelar: boolean) {
    const gravador = gravadorRef.current;
    if (!gravador) return;
    if (gravador.state === 'inactive') {
      cancelarGravacao();
      return;
    }
    gravacaoCancelada.current = cancelar;
    if (cancelar) {
      // O onstop some; parar tudo por aqui tira a barra de gravação na hora.
      limparRelogioDeGravacao();
      streamRef.current?.getTracks().forEach((faixa) => faixa.stop());
      gravadorRef.current = null;
      pedacosRef.current = [];
      gravador.onstop = null;
      try { gravador.stop(); } catch { /* já parado */ }
      setGravando(false);
      setSegGravacao(0);
      return;
    }
    gravador.stop();
  }

  function inserirNoCampo(adicional: string) {
    if (!chatId) return;
    const campo = campoRef.current;
    const inicio = campo?.selectionStart ?? texto.length;
    const fim = campo?.selectionEnd ?? texto.length;
    escrever(chatId, `${texto.slice(0, inicio)}${adicional}${texto.slice(fim)}`);
    setEmojiAberto(false);
    window.setTimeout(() => {
      campoRef.current?.focus();
      const ponto = inicio + adicional.length;
      campoRef.current?.setSelectionRange(ponto, ponto);
    }, 0);
  }

  function escolherArquivo(lista: FileList | null) {
    const escolhido = lista?.[0];
    if (!escolhido) return;
    if (escolhido.size > ARQUIVO_MAXIMO) {
      setErro('Arquivo grande demais (máximo 10 MB).');
      return;
    }
    if (!tipoVerificavel(escolhido.type)) {
      setErro('Envie imagem, PDF, Word, Excel, áudio ou vídeo.');
      return;
    }
    setErro('');
    setArquivo(escolhido);
  }

  const conversa = conversas.find((item) => item.id === chatId) || null;
  const atual = conversa || avulso;
  const nomeAtual = atual?.paciente?.nome || atual?.nome || 'Conversa';

  function usarResposta(item: { nome: string; corpo: string }) {
    const template: TemplateComunicacao = { id: 'rapida', canal: 'whatsapp', nome: item.nome, corpo: item.corpo, ativo: true };
    const textoPronto = montarMensagemTemplate(template, {
      paciente_nome: primeiroNome(atual?.paciente?.nome || atual?.nome),
      clinica_nome: clinicaNome,
    }).replace(/\{\{[^}]+\}\}/g, '').replace(/[ ]{2,}/g, ' ').replace(/\s+([,!.?])/g, '$1').trim();
    if (chatId) escrever(chatId, texto.trim() ? `${texto}\n${textoPronto}` : textoPronto);
    setRespostasAbertas(false);
    window.setTimeout(() => campoRef.current?.focus(), 30);
  }

  const mensagensVisiveis = useMemo(() => {
    const termo = buscaMsg.trim().toLowerCase();
    if (!termo) return mensagens;
    return mensagens.filter((msg) => [msg.texto, msg.arquivo, msg.autor].some((valor) => valor && valor.toLowerCase().includes(termo)));
  }, [mensagens, buscaMsg]);

  const encaminhaveis = useMemo(() => {
    const termo = encaminhandoFiltro.trim().toLowerCase();
    return conversas.filter((item) => {
      if (item.id === chatId) return false;
      if (!termo) return true;
      return [item.nome, item.paciente?.nome, item.telefone].some((valor) => valor && valor.toLowerCase().includes(termo));
    });
  }, [conversas, chatId, encaminhandoFiltro]);

  const telefoneDoChat = conversa?.telefone || avulso?.telefone || null;
  const podeAgendar = Boolean(telefoneDoChat) && !conversa?.grupo;

  const visiveis = useMemo(() => {
    const termo = filtro.trim().toLowerCase();
    return conversas.filter((item) => {
      if (soNaoLidas && item.naoLidas === 0) return false;
      if (!termo) return true;
      return [item.nome, item.paciente?.nome, item.telefone].some((v) => v && v.toLowerCase().includes(termo));
    });
  }, [conversas, filtro, soNaoLidas]);

  const totalNaoLidas = conversas.reduce((soma, item) => soma + (item.naoLidas > 0 ? 1 : 0), 0);

  // Celular: a lista e a conversa são duas telas. Com a conversa aberta o quadro
  // perde a moldura e encosta nas bordas; no computador os dois painéis ficam lado a lado.
  const moldura = chatId
    ? 'lg:rounded-[1.5rem] lg:border lg:border-black/[0.06] lg:shadow-[0_8px_30px_rgba(17,27,33,0.06)]'
    : 'rounded-[1.5rem] border border-black/[0.06] shadow-[0_8px_30px_rgba(17,27,33,0.06)]';
  const filtroLista = 'inline-flex h-10 items-center rounded-full px-4 lg:h-auto lg:px-3 lg:py-1';

  return (
    <div className={`grid min-h-0 flex-1 grid-cols-1 overflow-hidden bg-white lg:grid-cols-[22rem_1fr] ${moldura}`}>
      <aside className={`min-h-0 flex-col border-black/[0.06] lg:flex lg:border-r ${chatId ? 'hidden' : 'flex'}`}>
        <div className="shrink-0 space-y-2 p-3">
          <div className="flex gap-2">
            <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg bg-[#f3f4f1] px-3">
              <Search size={14} className="shrink-0 text-neutral-400" />
              <input
                value={filtro}
                onChange={(e) => setFiltro(e.target.value)}
                placeholder="Buscar conversa"
                className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-neutral-400"
              />
            </div>
            <button
              type="button"
              onClick={() => { setNovaAberta(true); setErroNova(''); }}
              aria-label="Nova conversa"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-white hover:bg-neutral-800"
            >
              <Plus size={16} />
            </button>
          </div>
          <div className="flex gap-1.5 text-[13px] lg:text-xs">
            <button
              type="button"
              onClick={() => setSoNaoLidas(false)}
              aria-pressed={!soNaoLidas}
              className={`${filtroLista} ${!soNaoLidas ? 'bg-neutral-900 text-white' : 'text-neutral-500 hover:bg-[#f3f4f1]'}`}
            >
              Todas
            </button>
            <button
              type="button"
              onClick={() => setSoNaoLidas(true)}
              aria-pressed={soNaoLidas}
              className={`${filtroLista} ${soNaoLidas ? 'bg-neutral-900 text-white' : 'text-neutral-500 hover:bg-[#f3f4f1]'}`}
            >
              Não lidas{totalNaoLidas ? ` · ${totalNaoLidas}` : ''}
            </button>
          </div>
          {/* Conversa pedida pela URL (ficha do paciente, Ajuda) que não abriu: o aviso aparece aqui, não só dentro do chat. */}
          {erro && !chatId && <p role="alert" className="px-1 text-xs text-rose-600">{erro}</p>}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2">
          {carregando && <div className="flex justify-center py-8 text-neutral-400"><Loader2 size={18} className="animate-spin" /></div>}
          {erroLista && <p role="alert" className="px-4 py-3 text-xs text-rose-600">{erroLista} O Ortus tenta de novo sozinho.</p>}
          {!carregando && !erroLista && visiveis.length === 0 && (
            <p className="px-4 py-6 text-sm text-neutral-400">{filtro || soNaoLidas ? 'Nenhuma conversa encontrada.' : 'Nenhuma conversa ainda.'}</p>
          )}
          {visiveis.map((item) => {
            const nome = item.paciente?.nome || item.nome;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => abrirConversa(item.id)}
                className={`flex w-full items-center gap-3 border-l-[3px] px-3 py-3 text-left ${item.id === chatId ? 'border-neutral-900 bg-[#f3f4f1]' : 'border-transparent hover:bg-neutral-50'}`}
              >
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-[13px] font-semibold text-white">
                  {iniciais(nome)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-start justify-between gap-2 lg:items-center">
                    {/* No celular o nome quebra em vez de cortar; a lista do computador tem largura fixa. */}
                    <span className="min-w-0 break-words text-[15px] font-medium text-neutral-900 lg:truncate">{nome}</span>
                    <span className={`shrink-0 pt-0.5 text-[11px] lg:pt-0 ${item.naoLidas ? 'font-semibold text-neutral-900' : 'text-neutral-400'}`}>{quando(item.em)}</span>
                  </span>
                  <span className="mt-0.5 flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] text-neutral-500">
                      {textos[item.id] && item.id !== chatId
                        ? <><span className="font-medium text-amber-700">Não enviada: </span>{textos[item.id]}</>
                        : <>{item.ultimaDeMim ? 'Você: ' : ''}{item.ultima || (item.grupo ? 'Grupo' : 'Conversa')}</>}
                    </span>
                    {item.naoLidas > 0 && (
                      <span className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[#c8f053] px-1 text-[10px] font-bold text-neutral-900">
                        {item.naoLidas}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </aside>

      <section className={`min-h-0 min-w-0 flex-col bg-[#f3f4f1] ${chatId ? 'flex' : 'hidden lg:flex'}`}>
        {chatId ? (
          <>
            <div className="flex shrink-0 items-center gap-2 border-b border-black/[0.06] bg-white px-2 py-2 sm:gap-3 sm:px-4 sm:py-2.5">
              <button
                type="button"
                onClick={() => { setChatId(null); setErro(''); }}
                aria-label="Voltar para a lista de conversas"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-700 hover:bg-black/[0.05] active:bg-black/[0.08] lg:hidden"
              >
                <ArrowLeft size={20} />
              </button>
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-xs font-semibold text-white">
                {iniciais(nomeAtual)}
              </span>
              <div className="min-w-0 flex-1">
                <p className="break-words text-[15px] font-medium leading-5 text-neutral-900 lg:truncate">{nomeAtual}</p>
                <p className="truncate text-xs text-neutral-500">
                  {conversa?.grupo ? 'Grupo' : atual?.telefone ? formatarTelefone(atual.telefone) : 'WhatsApp'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => { setBuscaAberta((v) => !v); setBuscaMsg(''); }}
                aria-label="Buscar nesta conversa"
                aria-expanded={buscaAberta}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full hover:bg-black/[0.05] ${buscaAberta ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-500'}`}
              >
                <Search size={17} />
              </button>
              <button
                type="button"
                onClick={() => setAgendarAberto(true)}
                disabled={!podeAgendar}
                aria-label="Agendar mensagem"
                title={podeAgendar ? 'Agendar mensagem para esta conversa' : 'Agendamento disponível em conversas individuais'}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-500 hover:bg-black/[0.05] disabled:opacity-35"
              >
                <CalendarClock size={17} />
              </button>
              {atual?.paciente && (
                <Link
                  href={`/pacientes/${atual.paciente.id}`}
                  aria-label="Ficha do paciente"
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center gap-1.5 rounded-md border border-neutral-200 text-xs font-medium text-neutral-700 hover:bg-neutral-50 sm:h-8 sm:w-auto sm:px-2.5"
                >
                  <UserRound size={16} className="sm:h-3.5 sm:w-3.5" />
                  <span className="max-sm:hidden">Ficha do paciente</span>
                </Link>
              )}
            </div>

            {buscaAberta && (
              <div className="flex shrink-0 items-center gap-2 border-b border-black/[0.06] bg-white px-3 py-2">
                <Search size={15} className="shrink-0 text-neutral-400" />
                <input
                  value={buscaMsg}
                  onChange={(e) => setBuscaMsg(e.target.value)}
                  autoFocus
                  aria-label="Buscar nesta conversa"
                  placeholder="Buscar nesta conversa"
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-neutral-400"
                />
                {buscaMsg.trim() && <span className="shrink-0 text-xs text-neutral-400">{mensagensVisiveis.length} de {mensagens.length}</span>}
                <button type="button" onClick={() => { setBuscaAberta(false); setBuscaMsg(''); }} aria-label="Fechar busca" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100">
                  <X size={16} />
                </button>
              </div>
            )}

            <div
              ref={listaRef}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-5"
              style={{
                backgroundColor: '#f3f4f1',
                backgroundImage: 'radial-gradient(rgba(23,23,23,0.14) 0.7px, transparent 0.7px)',
                backgroundSize: '16px 16px',
              }}
            >
              {carregandoChat && mensagens.length === 0 && (
                <div className="flex justify-center py-8 text-neutral-500"><Loader2 size={18} className="animate-spin" /></div>
              )}
              {!carregandoChat && !erro && mensagens.length === 0 && (
                <p className="mx-auto mt-8 max-w-xs rounded-lg bg-white/80 px-4 py-3 text-center text-sm text-neutral-500 shadow-sm">Nenhuma mensagem ainda. Escreva a primeira abaixo.</p>
              )}
              <div className="mx-auto flex max-w-3xl flex-col gap-1">
                {mensagensVisiveis.map((msg, i) => {
                  const novoDia = i === 0 || new Date(mensagensVisiveis[i - 1].em).toDateString() !== new Date(msg.em).toDateString();
                  const midia = midias[msg.id];
                  const autor = !msg.deMim && conversa?.grupo ? msg.autor : '';
                  const apagada = Boolean(msg.apagada);
                  const botoesAcao = 'inline-flex h-10 items-center gap-1 rounded-full border border-black/[0.06] bg-white px-3 text-xs font-medium text-neutral-700 shadow-sm hover:bg-neutral-50';
                  return (
                    <div key={msg.id}>
                      {novoDia && (
                        <div className="my-3 flex justify-center">
                          <span className="rounded-lg bg-white/90 px-3 py-1 text-[12px] font-medium text-neutral-500 shadow-sm">{rotuloDia(msg.em)}</span>
                        </div>
                      )}
                      <div className={`flex ${msg.deMim ? 'justify-end' : 'justify-start'}`}>
                        <div className="max-w-[min(82%,32rem)]">
                          <div className={`px-2.5 py-1.5 text-[14.5px] leading-5 shadow-[0_1px_0.5px_rgba(0,0,0,0.08)] ${msg.deMim ? 'rounded-lg rounded-br-none bg-neutral-900 text-white' : 'rounded-lg rounded-bl-none bg-white text-neutral-900'}`}>
                            {autor && <p className="mb-0.5 text-[12.5px] font-semibold text-neutral-900">{autor}</p>}
                            {msg.citacao && !apagada && (
                              <div className={`mb-1 rounded-md border-l-[3px] px-2 py-1 text-xs ${msg.deMim ? 'border-white/70 bg-white/10 text-white/80' : 'border-neutral-900/50 bg-black/[0.05] text-neutral-600'}`}>
                                <p className="font-medium">{msg.citacao.deMim ? 'Você' : (msg.citacao.autor || nomeAtual)}</p>
                                <p className="line-clamp-2 whitespace-pre-wrap break-words">{msg.citacao.texto || rotuloMidia(msg.citacao.tipo || 'chat')}</p>
                              </div>
                            )}
                            {!apagada && msg.temMidia && (
                              <div className="mb-1">
                                {midia && midia !== 'carregando' && midia !== 'erro' && /^image\//.test(midia.mimetype) ? (
                                  <img src={`data:${midia.mimetype};base64,${midia.data}`} alt="" className="max-h-72 rounded-lg" />
                                ) : midia && midia !== 'carregando' && midia !== 'erro' && /^audio\//.test(midia.mimetype) ? (
                                  <audio controls src={`data:${midia.mimetype};base64,${midia.data}`} className="max-w-full" />
                                ) : midia && midia !== 'carregando' && midia !== 'erro' && /^video\//.test(midia.mimetype) ? (
                                  <video controls src={`data:${midia.mimetype};base64,${midia.data}`} className="max-h-72 rounded-lg" />
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => carregarMidia(msg)}
                                    disabled={midia === 'carregando'}
                                    className={`inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium sm:min-h-0 sm:px-2.5 ${msg.deMim ? 'bg-white/10 text-white hover:bg-white/15' : 'bg-black/[0.05] text-neutral-900 hover:bg-black/[0.08]'}`}
                                  >
                                    {midia === 'carregando' ? <Loader2 size={13} className="animate-spin" /> : <FileText size={13} />}
                                    {midia === 'erro' ? 'Mídia indisponível' : msg.arquivo || rotuloMidia(msg.tipo)}
                                  </button>
                                )}
                              </div>
                            )}
                            {apagada
                              ? <p className={`italic ${msg.deMim ? 'text-white/70' : 'text-neutral-500'}`}>Mensagem apagada</p>
                              : msg.texto && <p className="whitespace-pre-wrap break-words">{msg.texto}</p>}
                            <div className={`mt-0.5 flex items-center justify-end gap-1 text-[11px] ${msg.deMim ? 'text-white/55' : 'text-neutral-400'}`}>
                              <span className="flex items-center gap-1">{hora(msg.em)}{msg.deMim && <Confirmacao ack={msg.ack} />}</span>
                              {!apagada && (
                                <button
                                  type="button"
                                  onClick={() => setMenuMsg(menuMsg === msg.id ? null : msg.id)}
                                  aria-label="Opções da mensagem"
                                  aria-expanded={menuMsg === msg.id}
                                  className={`flex h-6 w-6 items-center justify-center rounded-full ${msg.deMim ? 'text-white/65 hover:bg-white/10' : 'text-neutral-400 hover:bg-black/[0.06]'}`}
                                >
                                  <MoreVertical size={13} />
                                </button>
                              )}
                            </div>
                          </div>
                          {menuMsg === msg.id && !apagada && (
                            <div className={`mt-1.5 flex flex-wrap gap-1 ${msg.deMim ? 'justify-end' : 'justify-start'}`}>
                              <button type="button" onClick={() => { setRespondendo(msg); setMenuMsg(null); setEmojiAberto(false); setRespostasAbertas(false); window.setTimeout(() => campoRef.current?.focus(), 30); }} className={botoesAcao}>
                                <Reply size={13} /> Responder
                              </button>
                              <button type="button" onClick={() => { setEncaminhando(msg); setEncaminhandoFiltro(''); setMenuMsg(null); }} className={botoesAcao}>
                                <Forward size={13} /> Encaminhar
                              </button>
                              {msg.texto && (
                                <button type="button" onClick={() => void copiarMensagem(msg)} className={botoesAcao}>
                                  <Copy size={13} /> Copiar
                                </button>
                              )}
                              {msg.deMim && (
                                <button type="button" onClick={() => void apagarMensagem(msg, true)} className={`${botoesAcao} hover:text-rose-600`}>
                                  Apagar para todos
                                </button>
                              )}
                              <button type="button" onClick={() => void apagarMensagem(msg, false)} className={`${botoesAcao} hover:text-rose-600`}>
                                Apagar para mim
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* O campo de escrever encosta no fim da área: a casca do celular já reserva o espaço da barra flutuante. */}
            <form onSubmit={enviar} className="relative shrink-0 bg-[#f3f4f1] px-2 pb-2 pt-2 sm:px-3 lg:pb-3">
              {respostasAbertas && (
                <div className="absolute bottom-full left-2 right-2 mb-2 max-h-[min(28rem,62vh)] overflow-y-auto overscroll-contain rounded-xl border border-neutral-200 bg-white p-1 shadow-[0_8px_24px_rgba(0,0,0,0.08)] sm:left-3 sm:right-auto sm:w-96">
                  <RespostasRapidas clinicaId={clinicaId} onUsar={usarResposta} />
                </div>
              )}
              {emojiAberto && (
                <div className="absolute bottom-full right-2 mb-2 w-[min(19rem,calc(100%-1rem))] rounded-xl border border-neutral-200 bg-white p-2 shadow-[0_8px_24px_rgba(0,0,0,0.08)] sm:right-3">
                  <div className="grid grid-cols-8 gap-0.5">
                    {EMOJIS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => inserirNoCampo(emoji)}
                        aria-label={`Inserir ${emoji}`}
                        className="flex h-10 items-center justify-center rounded-lg text-xl hover:bg-neutral-100 active:bg-neutral-200"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {respondendo && (
                <div className="mb-2 flex items-center gap-2 rounded-lg border-l-[3px] border-neutral-900 bg-white px-3 py-1.5 text-xs shadow-sm">
                  <Reply size={14} className="shrink-0 text-neutral-500" />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-neutral-800">Respondendo a {respondendo.deMim ? 'você' : nomeAtual}</p>
                    <p className="line-clamp-1 text-neutral-500">{respondendo.texto || rotuloMidia(respondendo.tipo)}</p>
                  </div>
                  <button type="button" onClick={() => setRespondendo(null)} aria-label="Cancelar resposta" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700">
                    <X size={14} />
                  </button>
                </div>
              )}
              {gravando && (
                <div className="mb-2 flex items-center gap-2 rounded-lg bg-white px-3 py-1.5 text-sm shadow-sm">
                  <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-rose-500" />
                  <span className="min-w-0 flex-1 font-medium text-neutral-800">Gravando áudio… {segundosDeGravacao(segGravacao)}</span>
                  <button type="button" onClick={() => pararGravacao(true)} className="h-10 rounded-md px-3 text-xs font-medium text-neutral-600 hover:bg-neutral-100">Cancelar</button>
                  <button type="button" onClick={() => pararGravacao(false)} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-xs font-medium text-white hover:bg-neutral-800">
                    <Square size={12} /> Enviar áudio
                  </button>
                </div>
              )}
              {arquivo && (
                <div className="mb-2 flex items-center gap-2 rounded-lg bg-neutral-50 py-0.5 pl-2.5 pr-0.5 text-xs text-neutral-700 sm:px-2.5 sm:py-1.5">
                  <Paperclip size={13} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{arquivo.name}</span>
                  <button type="button" onClick={() => setArquivo(null)} aria-label="Remover arquivo" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-400 hover:text-neutral-700 sm:h-auto sm:w-auto">
                    <X size={14} />
                  </button>
                </div>
              )}
              <div className="flex items-end gap-1">
                <button
                  type="button"
                  onClick={() => { setRespostasAbertas((v) => !v); setEmojiAberto(false); }}
                  aria-label="Respostas prontas"
                  aria-expanded={respostasAbertas}
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${respostasAbertas ? 'bg-neutral-900 text-white' : 'text-neutral-500 hover:bg-white'}`}
                >
                  <Zap size={17} />
                </button>
                <button
                  type="button"
                  onClick={() => arquivoRef.current?.click()}
                  disabled={gravando}
                  aria-label="Anexar arquivo"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-500 hover:bg-white disabled:opacity-40"
                >
                  <Paperclip size={17} />
                </button>
                <button
                  type="button"
                  onClick={() => { setEmojiAberto((v) => !v); setRespostasAbertas(false); }}
                  disabled={gravando}
                  aria-label="Emojis"
                  aria-expanded={emojiAberto}
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full disabled:opacity-40 ${emojiAberto ? 'bg-neutral-900 text-white' : 'text-neutral-500 hover:bg-white'}`}
                >
                  <Smile size={17} />
                </button>
                <button
                  type="button"
                  onClick={() => { if (gravando) pararGravacao(false); else void iniciarGravacao(); }}
                  disabled={enviando}
                  aria-label={gravando ? 'Parar e enviar áudio' : 'Gravar áudio'}
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full disabled:opacity-40 ${gravando ? 'bg-rose-600 text-white' : 'text-neutral-500 hover:bg-white'}`}
                >
                  {gravando ? <Square size={15} /> : <Mic size={17} />}
                </button>
                <input
                  ref={arquivoRef}
                  type="file"
                  className="hidden"
                  accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx,audio/*,video/*"
                  onChange={(e) => {
                    escolherArquivo(e.target.files);
                    e.target.value = '';
                  }}
                />
                <textarea
                  ref={campoRef}
                  value={texto}
                  onChange={(e) => escrever(chatId, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(pointer: fine)').matches) {
                      e.preventDefault();
                      void enviar();
                    }
                  }}
                  disabled={gravando}
                  rows={Math.min(5, Math.max(1, texto.split('\n').length))}
                  placeholder={arquivo ? 'Legenda (opcional)' : 'Escreva uma mensagem'}
                  className="min-h-10 min-w-0 flex-1 resize-none rounded-lg border-0 bg-white px-3 py-2.5 text-sm leading-5 text-neutral-900 shadow-sm outline-none placeholder:text-neutral-400 disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={enviando || gravando || (!texto.trim() && !arquivo)}
                  aria-label="Enviar"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-white hover:bg-neutral-800 disabled:opacity-40"
                >
                  {enviando ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                </button>
              </div>
              {erro && <p className="mt-1.5 text-xs text-rose-600">{erro}</p>}
            </form>
          </>
        ) : (
          <div className="hidden flex-1 flex-col items-center justify-center gap-2 px-6 text-center lg:flex">
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[#c8f053] text-neutral-900 shadow-sm">
              <MessageCircle size={28} />
            </span>
            <p className="text-lg font-medium text-neutral-900">Suas conversas</p>
            <p className="max-w-sm text-sm text-neutral-500">Escolha um contato na lista ou comece uma conversa nova pelo botão +.</p>
          </div>
        )}
      </section>

      <Modal open={novaAberta} onClose={() => setNovaAberta(false)} perguntarAoFechar={Boolean(telefoneNovo.trim())} maxWidth="md" panelClassName="rounded-2xl bg-white">
        <div className="min-h-0 space-y-4 overflow-y-auto p-5">
          <div className="pr-8">
            <h2 className="text-base font-semibold text-neutral-900">Nova conversa</h2>
            <p className="mt-0.5 text-xs text-neutral-500">Escolha um paciente ou digite um número.</p>
          </div>
          <BuscaPaciente clinicaId={clinicaId} onEscolher={(p) => escolherNovo(p)} autoFocus />
          <div className="flex gap-2">
            <input
              value={telefoneNovo}
              onChange={(e) => setTelefoneNovo(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                if (!abrindoNova) void escolherNovo(null);
              }}
              inputMode="tel"
              aria-label="Número com DDD"
              placeholder="(11) 99999-0000"
              className="h-10 min-w-0 flex-1 rounded-md border border-neutral-200 bg-white px-3 text-sm outline-none focus:border-neutral-400"
            />
            <button
              type="button"
              onClick={() => escolherNovo(null)}
              disabled={abrindoNova || !telefoneNovo.replace(/\D/g, '')}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-40"
            >
              {abrindoNova && <Loader2 size={14} className="animate-spin" />}
              Abrir
            </button>
          </div>
          {erroNova && <p className="text-xs text-rose-600">{erroNova}</p>}
        </div>
      </Modal>

      <Modal open={Boolean(encaminhando)} onClose={() => { if (!encaminhandoEnviando) setEncaminhando(null); }} maxWidth="md" panelClassName="rounded-2xl bg-white">
        <div className="min-h-0 space-y-3 overflow-y-auto p-5">
          <div className="pr-8">
            <h2 className="text-base font-semibold text-neutral-900">Encaminhar mensagem</h2>
            <p className="mt-0.5 line-clamp-2 text-xs text-neutral-500">{encaminhando?.texto || 'Arquivo'}</p>
          </div>
          <div className="flex h-10 items-center gap-2 rounded-md border border-neutral-200 bg-white px-3">
            <Search size={14} className="shrink-0 text-neutral-400" />
            <input
              value={encaminhandoFiltro}
              onChange={(e) => setEncaminhandoFiltro(e.target.value)}
              aria-label="Buscar conversa para encaminhar"
              placeholder="Buscar conversa"
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-neutral-400"
            />
          </div>
          <div className="max-h-72 overflow-y-auto overscroll-contain rounded-md border border-neutral-200">
            {encaminhaveis.length === 0 && <p className="px-3 py-4 text-sm text-neutral-400">Nenhuma outra conversa encontrada.</p>}
            {encaminhaveis.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={Boolean(encaminhandoEnviando)}
                onClick={() => void encaminharPara(item)}
                className="flex min-h-12 w-full items-center gap-3 border-b border-neutral-100 px-3 py-2.5 text-left last:border-b-0 hover:bg-neutral-50 disabled:opacity-60"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-[11px] font-semibold text-white">
                  {iniciais(item.paciente?.nome || item.nome)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-sm font-medium text-neutral-900">{item.paciente?.nome || item.nome}</span>
                  <span className="block truncate text-xs text-neutral-400">{item.grupo ? 'Grupo' : formatarTelefone(item.telefone)}</span>
                </span>
                {encaminhandoEnviando === item.id ? <Loader2 size={15} className="animate-spin text-neutral-400" /> : <Forward size={15} className="text-neutral-400" />}
              </button>
            ))}
          </div>
        </div>
      </Modal>

      <AgendarNoChat
        open={agendarAberto}
        onClose={() => setAgendarAberto(false)}
        clinicaId={clinicaId}
        telefone={telefoneDoChat}
        nome={nomeAtual}
        pacienteId={conversa?.paciente?.id || avulso?.paciente?.id || null}
        textoInicial={texto}
        onAgendado={(quando) => {
          void showAlert(`Mensagem agendada para ${quando.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}.`, { type: 'success' });
        }}
      />
    </div>
  );
}
