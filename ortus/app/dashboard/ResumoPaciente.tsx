import type { ReactNode } from 'react';
import Link from 'next/link';
import { IconAlertTriangle, IconArrowUpRight } from '@tabler/icons-react';
import { useLeitura } from '@/components/financeiro/useLeitura';
import { lerResumo, ultimoOrcamento } from './lerResumoPaciente';
import s from './ResumoPaciente.module.css';

type Props = {
  id: string;
  nome: string;
  foto: ReactNode;
  idade: number | null;
  nascimento?: string | null;
  telefone?: string | null;
  plano: string;
  profissional: string;
  procedimento: string;
  quando: string;
  observacoes?: string | null;
  clinicaFicha: number | null;
  clinicaOrcamento: number | null;
  hoje: string;
  versao: unknown;
  valor?: string;
  saldo?: string;
  erroConta: string | null;
  relerConta: () => void;
  concluir?: () => void;
  receber?: () => void;
  chamar?: ReactNode;
};

function data(valor?: string | null, curta = false) {
  if (!valor) return '';
  const dia = new Date(valor.length === 10 ? valor + 'T12:00:00' : valor);
  if (!Number.isFinite(dia.getTime())) return '';
  return dia.toLocaleDateString('pt-BR', curta ? { day: 'numeric', month: 'short' } : undefined).replace(' de ', ' ');
}

function Linha({ titulo, children }: { titulo: string; children: ReactNode }) {
  if (!children) return null;
  return <div className={s.linha}><span>{titulo}</span><b>{children}</b></div>;
}

function Falha({ texto, repetir }: { texto: string; repetir: () => void }) {
  return <p role="alert" className={s.falha}>{texto} <button type="button" onClick={repetir}>Tentar de novo</button></p>;
}

export default function ResumoPaciente(p: Props) {
  const { clinicaFicha, clinicaOrcamento, id, versao, hoje } = p;
  const leitura = useLeitura(id && clinicaFicha ? `${clinicaFicha}|${id}` : '',
    () => lerResumo(id, Number(clinicaFicha)), 'Não foi possível carregar o prontuário.', versao);
  const orcamento = useLeitura(id && clinicaOrcamento ? `${clinicaOrcamento}|${id}|${hoje}` : '',
    () => ultimoOrcamento(id, Number(clinicaOrcamento), hoje), 'Não foi possível ler o orçamento.', versao);
  const ficha = leitura.dados;
  const ultima = data(ficha?.ultima);

  return (
    <ul className={s.resumo} id="resumo-paciente" aria-label="Paciente selecionado" tabIndex={0}>
      <li className={s.cartao}>
        <header>
          {p.foto}
          <div>
            <small>{clinicaFicha && id ? 'Prontuário ' + id.slice(0, 8).toUpperCase() : 'Consulta'}</small>
            <h2 aria-live="polite">{p.nome}</h2>
            <p>{[p.idade != null && `${p.idade} anos`, p.plano].filter(Boolean).join(' · ')}</p>
          </div>
        </header>
        <div>
          <Linha titulo="Nascimento">{data(p.nascimento)}</Linha>
          <Linha titulo="CPF">{ficha?.cpf}</Linha>
          <Linha titulo="Telefone">{p.telefone}</Linha>
          <Linha titulo="E-mail">{ficha?.email}</Linha>
          <Linha titulo="Profissional">{p.profissional}</Linha>
        </div>
        {leitura.erro && <Falha texto={leitura.erro} repetir={leitura.recarregar} />}
        {!!clinicaFicha && !ficha && !leitura.erro && <p role="status">Carregando prontuário…</p>}
        {ficha && (
          <section>
            <h3>Anamnese {ficha.dataAnamnese && <small>Registro de {data(ficha.dataAnamnese, true)}</small>}</h3>
            <Linha titulo="Alergias">{ficha.alergias ? <><IconAlertTriangle size={15} /> {ficha.alergias}</> : 'Nenhuma registrada'}</Linha>
            <Linha titulo="Condições de saúde">{ficha.condicoes || 'Sem registro'}</Linha>
            <Linha titulo="Medicamentos">{ficha.medicamentos || 'Sem registro'}</Linha>
            <Linha titulo="Queixa principal">{ficha.queixa || 'Sem registro'}</Linha>
          </section>
        )}
        <section>
          <h3>{ficha ? 'Tratamento' : 'Consulta'}
            {!!ficha?.total && <small>{ficha.concluidos} de {ficha.total} {ficha.total === 1 ? 'concluído' : 'concluídos'}</small>}
          </h3>
          {!!ficha?.total && <div className={s.progresso} aria-hidden>
            {ficha.total <= 20
              ? Array.from({ length: ficha.total }, (_, i) => <i key={i} data-feito={i < ficha.concluidos} />)
              : <progress max={ficha.total} value={ficha.concluidos} />}
          </div>}
          <Linha titulo="Odontograma">{ficha && (ficha.odontograma || 'Sem marcações')}</Linha>
          <Linha titulo={p.quando}>{p.procedimento}</Linha>
          <Linha titulo="Próxima etapa">{ficha?.previsto}</Linha>
          <Linha titulo="Observações">{p.observacoes}</Linha>
        </section>
        {ficha && (
          <>
            <section>
              <h3>Evolução {ultima && <small>Última visita em {ultima}</small>}</h3>
              {ficha.evolucoes.length === 0 && <small>Sem evolução registrada</small>}
              {ficha.evolucoes.map((e) => (
                <div key={e.id} className={s.registro}>
                  <span>{data(e.data, true)}</span><p>{e.texto}</p>
                </div>
              ))}
            </section>
            <section>
              <h3>Arquivos e documentos</h3>
              <div className={s.docs}>
                {ficha.arquivos.length === 0 && <small>Sem arquivos</small>}
                {ficha.arquivos.map(([nome, n]) => <span key={nome}><b>{n}</b> {n === 1 ? (nome === 'Imagens' ? 'Imagem' : nome.slice(0, -1)) : nome}</span>)}
              </div>
            </section>
          </>
        )}
        {(p.valor || p.saldo || p.erroConta || orcamento.dados || orcamento.erro) && (
          <section>
            <h3>Financeiro {orcamento.dados && <small>Último orçamento · {orcamento.dados}</small>}</h3>
            <Linha titulo="Valor da consulta">{p.valor}</Linha>
            <Linha titulo="Em aberto">{p.saldo}</Linha>
            {orcamento.erro && <Falha texto={orcamento.erro} repetir={orcamento.recarregar} />}
            {p.erroConta && <Falha texto={p.erroConta} repetir={p.relerConta} />}
          </section>
        )}
        {(p.concluir || p.receber || p.chamar) && (
          <div className={s.acoes}>
            {p.concluir && <button type="button" onClick={p.concluir}>Concluir</button>}
            {p.receber && <button type="button" onClick={p.receber}>Receber</button>}
            {p.chamar}
          </div>
        )}
        {clinicaFicha && id && (
          <footer>
            <Link href={`/pacientes/${id}`}>Prontuário completo <IconArrowUpRight size={19} /></Link>
          </footer>
        )}
      </li>
    </ul>
  );
}
