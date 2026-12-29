import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  IconAlertTriangle, IconArrowUpRight, IconBrandWhatsapp, IconCalendarEvent,
  IconCalendarOff, IconCalendarPlus, IconCheck, IconChevronDown, IconChevronLeft,
  IconChevronRight, IconChevronUp, IconListDetails, IconRefresh,
} from '@tabler/icons-react';
import s from './AgendaPainel.module.css';

export function isoLocal(d: Date) {
  const mes = String(d.getMonth() + 1).padStart(2, '0');
  const dia = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mes}-${dia}`;
}

type CalendarioProps = {
  dia: string;
  hoje: string;
  marcados: Set<string>;
  escolherDia: (iso: string) => void;
};

function Calendario({ dia, hoje, marcados, escolherDia }: CalendarioProps) {
  const [semana, setSemana] = useState(false);
  const data = new Date(dia + 'T12:00:00');
  const ano = data.getFullYear();
  const mes = data.getMonth();
  const mesExtenso = data.toLocaleDateString('pt-BR', { month: 'long' });
  const primeiro = new Date(ano, mes, 1, 12);
  const ultimoDia = new Date(ano, mes + 1, 0).getDate();
  const recuo = ((semana ? data : primeiro).getDay() + 6) % 7;
  const inicio = (semana ? data.getDate() : 1) - recuo;
  const dias = semana ? 7 : Math.ceil((ultimoDia + recuo) / 7) * 7;

  function avancar(passo: number) {
    if (semana) {
      escolherDia(isoLocal(new Date(ano, mes, data.getDate() + passo * 7, 12)));
    } else {
      const limite = new Date(ano, mes + passo + 1, 0).getDate();
      escolherDia(isoLocal(new Date(ano, mes + passo, Math.min(limite, data.getDate()), 12)));
    }
  }

  return (
    <section className={s.calendario} aria-label="Calendário">
      <div className={s.cabecalho}>
        <button
          type="button"
          className={s.mes}
          aria-expanded={!semana}
          aria-controls="dias-painel"
          title={semana ? 'Mostrar o mês' : 'Mostrar só a semana'}
          onClick={() => setSemana(!semana)}
        >
          <span aria-live="polite">{mesExtenso} <span>{ano}</span></span>
          {semana ? <IconChevronDown size={16} /> : <IconChevronUp size={16} />}
        </button>
        <button type="button" className={s.hoje} onClick={() => escolherDia(hoje)}>Hoje</button>
        <div className={s.setas}>
          <button type="button" aria-label={semana ? 'Semana anterior' : 'Mês anterior'} onClick={() => avancar(-1)}><IconChevronLeft /></button>
          <button type="button" aria-label={semana ? 'Próxima semana' : 'Próximo mês'} onClick={() => avancar(1)}><IconChevronRight /></button>
        </div>
      </div>
      <div className={s.dias} id="dias-painel">
        {['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map((nome) => <span key={nome}>{nome}</span>)}
        {Array.from({ length: dias }, (_, i) => {
          const item = new Date(ano, mes, inicio + i, 12);
          const iso = isoLocal(item);
          const temConsulta = marcados.has(iso);
          const completo = item.toLocaleDateString('pt-BR', { dateStyle: 'full' });
          return (
            <button
              key={iso}
              type="button"
              data-fora={item.getMonth() !== mes}
              data-marcado={temConsulta}
              aria-pressed={iso === dia}
              aria-current={iso === hoje ? 'date' : undefined}
              aria-description={completo + (temConsulta ? ', com consulta' : '')}
              title={completo}
              onClick={() => escolherDia(iso)}
            >
              <span>{item.getDate()}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

type AgendaProps = CalendarioProps & {
  ids: string[];
  selecionado?: string;
  selecionar: (id: string | null) => void;
  carregando: boolean;
  erro: string | null;
  temDados: boolean;
  falhaMes: boolean;
  atualizar: () => void;
  agendar?: () => void;
  verAgenda: boolean;
  children: (irPara: (id: string) => void) => ReactNode;
};

export default function AgendaPainel({
  dia, hoje, marcados, escolherDia, ids, selecionado, selecionar, carregando,
  erro, temDados, falhaMes, atualizar, agendar, verAgenda, children,
}: AgendaProps) {
  const lista = useRef<HTMLUListElement>(null);
  const navegar = useRef(false);
  const data = new Date(dia + 'T12:00:00');
  const diaSemana = data.toLocaleDateString('pt-BR', { weekday: 'long' }).replace('-feira', '');
  const indice = selecionado == null ? -1 : ids.indexOf(selecionado);
  const total = ids.length;

  function irPara(id: string | null) {
    navegar.current = true;
    selecionar(id);
  }

  // No celular, só deslocamos a página quando a pessoa pede outro horário.
  useLayoutEffect(() => {
    const el = lista.current;
    const porClique = navegar.current;
    navegar.current = false;
    if (!el) return;
    const aberto = el.querySelector<HTMLElement>('li[data-aberto="1"]');
    const desktop = window.matchMedia('(min-width: 1024px)');
    if (!desktop.matches && porClique) {
      (aberto ?? el.firstElementChild)?.scrollIntoView({ block: 'nearest' });
    }
    if (!aberto) {
      if (desktop.matches && porClique) el.scrollTop = 0;
      return;
    }
    // A área disponível muda ao abrir o mês, redimensionar ou expandir o menu.
    const alinhar = () => {
      if (desktop.matches) el.scrollTop = aberto.offsetTop;
    };
    alinhar();
    const observador = new ResizeObserver(alinhar);
    observador.observe(el);
    return () => observador.disconnect();
  }, [dia, selecionado, indice]);

  return (
    <aside className={s.agenda} aria-label="Agenda de consultas">
      <Calendario dia={dia} hoje={hoje} marcados={marcados} escolherDia={escolherDia} />
      <div className={s.barra}>
        <h2 aria-live="polite">{diaSemana}, {data.getDate()}</h2>
        {total > 0 && (
          <>
            <button
              type="button"
              className={s.modo}
              onClick={() => irPara(indice < 0 ? null : '')}
              title={indice < 0 ? 'Abrir consulta' : 'Mostrar todos os horários'}
              aria-label={indice < 0 ? 'Abrir consulta' : 'Mostrar todos os horários'}
            >
              {indice < 0 ? <IconCalendarEvent /> : <IconListDetails />}
            </button>
            <div className={s.navegacao}>
              <button type="button" disabled={indice <= 0} aria-label="Consulta anterior" onClick={() => irPara(ids[indice - 1])}><IconChevronLeft /></button>
              <span aria-live="polite">{indice < 0 ? `${total} ${total === 1 ? 'consulta' : 'consultas'}` : `${indice + 1} de ${total}`}</span>
              <button type="button" disabled={indice === total - 1} aria-label="Próxima consulta" onClick={() => irPara(ids[indice + 1])}><IconChevronRight /></button>
            </div>
          </>
        )}
      </div>
      {(erro || falhaMes) && (
        <div className={s.aviso} role="alert">
          <p>{erro ? erro + (temDados ? ' Exibindo a última leitura.' : '') : 'Não foi possível marcar os dias com consulta.'}</p>
          <button type="button" onClick={atualizar}>Tentar de novo</button>
        </div>
      )}
      {carregando ? (
        <div className={s.espera} role="status" aria-label="Carregando consultas" />
      ) : total > 0 ? (
        <ul ref={lista} className={s.lista} aria-label="Consultas do dia">
          {children(irPara)}
        </ul>
      ) : temDados && (
        <div className={s.vazio}>
          <IconCalendarOff size={28} aria-hidden />
          <p>Nenhuma consulta neste dia.</p>
        </div>
      )}
      <div className={s.rodape}>
        {agendar && <button type="button" onClick={agendar}><IconCalendarPlus />Novo agendamento</button>}
        {verAgenda && <Link href="/agenda">Ver agenda <IconArrowUpRight /></Link>}
        <button type="button" onClick={atualizar} aria-label="Atualizar" title="Atualizar"><IconRefresh /></button>
      </div>
    </aside>
  );
}

type CartaoProps = {
  aberto: boolean;
  alternar: () => void;
  avatar: ReactNode;
  nome: string;
  horario: string;
  contexto: string;
  procedimento: string;
  detalhes?: {
    idade: number | null;
    plano: string;
    telefone?: string | null;
    ultima?: string | null;
    alergias: string | null;
    observacoes?: string | null;
    valor?: string;
    saldo?: string;
    emDebito: boolean;
    erro: string | null;
    recarregar: () => void;
  };
  concluir?: () => void;
  ficha?: () => void;
  receber?: () => void;
  whatsapp?: string | null;
  interno: boolean;
};

export function CartaoConsulta({
  aberto, alternar, avatar, nome, horario, contexto, procedimento, detalhes,
  concluir, ficha, receber, whatsapp, interno,
}: CartaoProps) {
  const alerta = detalhes?.alergias;
  return (
    <li className={s.horario} data-aberto={aberto ? '1' : '0'}>
      <button
        type="button"
        aria-expanded={aberto}
        className={s.consulta}
        onClick={alternar}
      >
        {aberto ? (
          <>
            <Image className={s.retrato} src="/dashboard/proxima-consulta.webp" alt="" width={1122} height={1402} unoptimized />
            <span className={s.contexto}>{contexto}</span>
            <span className={s.hora}>{horario}</span>
          </>
        ) : (
          <>
            <span className={s.hora}>{horario}</span>
            {avatar}
          </>
        )}
        <span className={s.pessoa}>
          <strong>{nome}</strong>
          <span>{procedimento}</span>
        </span>
        {aberto ? <IconChevronUp className={s.fechar} /> : <IconChevronDown className={s.abrir} />}
      </button>
      {!aberto && concluir && (
        <button type="button" className={s.rapido} onClick={concluir} aria-label="Concluir" title="Concluir atendimento"><IconCheck /></button>
      )}
      {aberto && detalhes && (
        <div className={s.detalhes}>
          <dl>
            <div><dt>Idade</dt><dd>{detalhes.idade == null ? '—' : `${detalhes.idade} anos`}</dd></div>
            <div><dt>Convênio</dt><dd>{detalhes.plano}</dd></div>
            <div><dt>Última visita</dt><dd>{detalhes.ultima || '—'}</dd></div>
            <div><dt>Telefone</dt><dd>{detalhes.telefone || '—'}</dd></div>
            {detalhes.valor && <div><dt>Valor</dt><dd>{detalhes.valor}</dd></div>}
            {detalhes.saldo && <div><dt>Em aberto</dt><dd className={detalhes.emDebito ? s.debito : undefined}>{detalhes.saldo}</dd></div>}
          </dl>
          <p className={alerta ? s.alerta : s.alergias}>
            {alerta && <IconAlertTriangle size={16} />}
            <strong>Alergias</strong> {detalhes.alergias === null ? '—' : alerta || 'Nenhuma registrada'}
          </p>
          {detalhes.erro && (
            <div className={s.aviso} role="alert">
              <p>{detalhes.erro}</p>
              <button type="button" onClick={detalhes.recarregar}>Tentar de novo</button>
            </div>
          )}
          <div className={s.acoes}>
            {ficha && (
              <button type="button" onClick={ficha} className={s.ficha}>
                Abrir ficha <span><IconArrowUpRight /></span>
              </button>
            )}
            {concluir && <button type="button" onClick={concluir}>Concluir</button>}
            {receber && <button type="button" onClick={receber}>Receber</button>}
            {whatsapp && (
              <Link href={whatsapp} target={interno ? undefined : '_blank'} rel="noreferrer" prefetch={false} title="WhatsApp">
                <IconBrandWhatsapp size={19} aria-hidden />
                <span className="sr-only">WhatsApp</span>
              </Link>
            )}
          </div>
          {detalhes.observacoes && <p className={s.obs}><strong>Observações</strong> {detalhes.observacoes}</p>}
        </div>
      )}
    </li>
  );
}
