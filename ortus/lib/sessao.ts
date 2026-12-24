import { supabase } from '@/lib/supabase';
import { modoDados, salvarSessaoCache } from '@/lib/local/cliente';
import { chaveSessaoSupabase, falhaDeRede } from '@/lib/local/sessaoNavegador';
import { clearAuthCookies } from '@/lib/authCookies';
import { clearProfileSession } from '@/lib/profileSession';

/**
 * Chaves de `localStorage` que pertencem à sessão: clínica ativa, lista de
 * clínicas e as cópias de configuração da clínica (modelos de anamnese e as
 * chaves antigas que o carregarConfig ainda migra para o banco). Sem limpar,
 * quem entra depois veria, e gravaria na própria clínica, a configuração de
 * quem saiu.
 */
const CHAVES_DA_SESSAO = [
  'ortus_clinica_id',
  'ortus_clinics_cache',
  'ortus_anamnese_modelos',
  'ortus_preferencias',
  'ortus_categorias_financeiro',
  'ortus_modelos_documentos',
  'ortus_templates_comunicacao',
  'ortus_taxas_maquininha',
  'ortus_lancamentos_meta',
];

/**
 * Tira do navegador tudo que pertence a quem estava logado: marcadores de
 * sessão, clínica ativa, lista de clínicas e os caches de lista por rota
 * (pacientes, agenda, equipe, relatórios...), que vivem em `sessionStorage`.
 *
 * Chamado no logout e sempre que o Supabase avisa que a sessão acabou, para
 * que a próxima pessoa a entrar neste navegador não veja dado da anterior.
 */
export function limparRastrosDaSessao() {
  clearAuthCookies();
  clearProfileSession();
  try {
    for (const chave of CHAVES_DA_SESSAO) localStorage.removeItem(chave);
  } catch {
    /* armazenamento bloqueado pelo navegador */
  }
  try {
    sessionStorage.clear();
  } catch {
    /* armazenamento bloqueado pelo navegador */
  }
}

/** A nuvem não responde agora. Perguntado na hora: o sistema só diz se há rede, não se ela chega à internet. */
async function semInternet(): Promise<boolean> {
  if (navigator.onLine === false) return true;
  const resposta = await Promise.race([
    supabase.auth.getUser(),
    new Promise<null>((seguir) => setTimeout(() => seguir(null), 4_000)),
  ]).catch(() => null);
  return !resposta || Boolean(resposta.error && falhaDeRede(resposta.error));
}

type Perguntar = (mensagem: string, opcoes: {
  title: string; type: 'warning'; confirmLabel: string; cancelLabel: string; focoNoCancelar: boolean;
}) => Promise<boolean>;

/**
 * No aplicativo, sair apaga o login guardado no computador, e entrar de novo depende da nuvem: sem internet, ninguém
 * usa o Ortus ali até a conexão voltar. Antes de sair assim, a pessoa confirma. No site não há o que perguntar.
 */
export async function confirmarSaida(perguntar: Perguntar): Promise<boolean> {
  if ((await modoDados()) !== 'local' || !(await semInternet())) return true;
  return perguntar('Este computador está sem internet. Se você sair agora, só dá para entrar de novo quando a conexão voltar.', {
    title: 'Sair sem internet?',
    type: 'warning',
    confirmLabel: 'Sair assim mesmo',
    cancelLabel: 'Continuar no Ortus',
    focoNoCancelar: true,
  });
}

/** Logout completo: sessão local do desktop, sessão do Supabase e rastros no navegador. */
export async function encerrarSessao() {
  try {
    await salvarSessaoCache(null);
  } catch {
    /* o cache local é melhor-esforço */
  }
  try {
    // Só este aparelho. O padrão encerra a pessoa em todos, e o aplicativo da recepção pararia de sincronizar.
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) {
      // Sem rede a saída é recusada e o login continua guardado. Tirado daqui, a segunda chamada só avisa as telas.
      localStorage.removeItem(chaveSessaoSupabase());
      await supabase.auth.signOut({ scope: 'local' });
    }
  } catch {
    /* a limpeza abaixo tira o resto */
  }
  limparRastrosDaSessao();
}
