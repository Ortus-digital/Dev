import Image from 'next/image';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import s from './ProximaConsulta.module.css';

type Props = {
  horario?: string;
  paciente?: string;
  carregando: boolean;
  erro: boolean;
  abrirFicha?: () => void;
  agendar?: () => void;
  verAgenda: boolean;
  atualizar: () => void;
  buscar: () => void;
};

export default function ProximaConsulta({
  horario, paciente, carregando, erro, abrirFicha, agendar, verAgenda, atualizar, buscar,
}: Props) {
  function acao() {
    const seta = <span><ArrowUpRight size={17} strokeWidth={1.7} aria-hidden /></span>;
    if (erro) return <button type="button" onClick={atualizar}>Tentar de novo{seta}</button>;
    if (carregando) return <div className={s.espera} aria-hidden />;
    if (abrirFicha) return <button type="button" onClick={abrirFicha}>Abrir ficha{seta}</button>;
    if (!horario && agendar) return <button type="button" onClick={agendar}>Agendar consulta{seta}</button>;
    if (verAgenda) return <Link href="/agenda">Ver agenda{seta}</Link>;
    return <button type="button" onClick={buscar}>Buscar paciente{seta}</button>;
  }

  return (
    <section className={s.card} aria-labelledby="titulo-proxima">
      <div className={s.retrato}>
        <Image src="/dashboard/proxima-consulta.webp" alt="" fill unoptimized />
      </div>
      <div className={s.conteudo}>
        <h2 id="titulo-proxima">Próxima consulta</h2>
        <p>
          {erro ? 'Não foi possível consultar a agenda.' : carregando ? 'Consultando a agenda…'
            : horario ? <>Hoje às {horario}{paciente && <> · {paciente}</>}</>
            : 'Sem novos horários marcados para hoje.'}
        </p>
        {acao()}
      </div>
    </section>
  );
}
