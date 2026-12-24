'use client';

/**
 * Ligar e mandar WhatsApp para o paciente a partir do funil.
 * O WhatsApp segue o mesmo caminho dos outros botões do app: a aba
 * WhatsApp do Ortus quando a pessoa a abre; senão, o WhatsApp do aparelho
 * com a mensagem pronta.
 */
import { useRouter } from 'next/navigation';
import { MessageCircle, Phone } from 'lucide-react';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { guardarContato } from '@/components/orcamentos/contatosARegistrar';
import { conversaNoOrtus, enderecoDaConversa } from '@/components/orcamentos/conversa';
import { NO_APLICATIVO } from '@/lib/local/renovacao';
import type { MotivoContato } from '@/lib/orcamentos';
import { useModulos } from '@/lib/useModulos';
import { linkWhatsappDoAparelho } from '@/lib/whatsappTelefone';

type Props = {
  telefone: string | null;
  nome?: string | null;
  pacienteId: string;
  clinicaId: number;
  mensagem: string;
  /**
   * O que registrar depois do contato, e como abrir o registro nesta tela. A conversa que abre na tela do WhatsApp sai
   * daqui: aí o registro fica guardado e abre quando a pessoa voltar (ContatoAoVoltar).
   */
  registro?: { orcamentoId: string | null; motivo: MotivoContato; abrir: (canal: 'ligacao' | 'whatsapp') => void };
  compacto?: boolean;
};

export default function ContatoRapido({ telefone, nome, pacienteId, clinicaId, mensagem, registro, compacto }: Props) {
  const router = useRouter();
  const acesso = useModulos();
  const { showAlert } = useCustomAlert();
  const digitos = (telefone || '').replace(/\D/g, '');

  function ligar(e: React.MouseEvent) {
    e.stopPropagation();
    if (!digitos) {
      void showAlert('Paciente sem telefone cadastrado.', { type: 'warning' });
      return;
    }
    window.location.href = `tel:${digitos}`;
    registro?.abrir('ligacao');
  }

  function whatsapp(e: React.MouseEvent) {
    e.stopPropagation();
    if (!digitos) {
      void showAlert('Paciente sem telefone cadastrado.', { type: 'warning' });
      return;
    }
    if (!conversaNoOrtus(acesso, clinicaId)) {
      const link = linkWhatsappDoAparelho(telefone, mensagem);
      if (!link) {
        void showAlert('O telefone do paciente não parece um número de WhatsApp.', { type: 'warning' });
        return;
      }
      const janela = window.open(link, '_blank');
      if (janela) janela.opener = null;
      // No aplicativo quem abre é o navegador do computador, e não há janela para devolver: abrir de novo daria duas.
      else if (!NO_APLICATIVO) window.location.assign(link);
      registro?.abrir('whatsapp');
      return;
    }
    if (registro) guardarContato({ pacienteId, pacienteNome: nome ?? null, clinicaId, orcamentoId: registro.orcamentoId, motivo: registro.motivo });
    router.push(enderecoDaConversa({ telefone: telefone || '', clinicaId, pacienteId, nome, texto: mensagem }));
  }

  const classe = compacto
    ? 'inline-flex h-11 w-11 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50 sm:h-8 sm:w-8'
    : 'inline-flex h-11 items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-800 hover:bg-neutral-50 sm:h-9';

  return (
    <div className="flex items-center gap-1.5">
      <button type="button" onClick={ligar} className={classe} title="Ligar" aria-label="Ligar">
        <Phone size={14} />
        {!compacto && 'Ligar'}
      </button>
      <button type="button" onClick={whatsapp} className={classe} title="WhatsApp" aria-label="WhatsApp">
        <MessageCircle size={14} />
        {!compacto && 'WhatsApp'}
      </button>
    </div>
  );
}
