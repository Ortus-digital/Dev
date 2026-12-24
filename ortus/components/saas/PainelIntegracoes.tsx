'use client';

/**
 * Painel SaaS → Integrações (só a equipe da Ortus): as credenciais que a
 * plataforma precisa para o Google Agenda e para o Mercado Pago (cobrança das
 * assinaturas). Os segredos vão cifrados ao banco e nunca voltam para a tela
 * (aparecem só os 4 últimos caracteres).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, KeyRound, Loader2 } from 'lucide-react';
import Switch from '@/components/ui/Switch';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { chamarApi } from '@/lib/apiAutenticada';
import { formatarDataHora } from '@/lib/saas';

type Estado = {
  google: {
    ativo: boolean;
    clientId: string;
    segredoDefinido: boolean;
    segredoFinal: string;
    modoTeste: boolean;
    atualizadoEm: string | null;
    urlRetorno: string;
  };
  mercadopago: {
    ativo: boolean;
    /** Dá para cobrar agora, com o que está em uso. */
    pronto: boolean;
    origem: 'painel' | 'ambiente' | null;
    tokenDefinido: boolean;
    tokenFinal: string;
    webhookDefinido: boolean;
    webhookFinal: string;
    modoTeste: boolean;
    /** O Mercado Pago não aceita o Access Token em uso (errado ou revogado). */
    tokenRecusado: boolean;
    urlWebhook: string;
    atualizadoEm: string | null;
    painelTokenDefinido: boolean;
    painelTokenFinal: string;
    painelWebhookDefinido: boolean;
    painelWebhookFinal: string;
  };
  cifraDisponivel: boolean;
};

const SEM_ENDERECO = (
  <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
    Este servidor ainda não sabe o próprio endereço, por isso ele não aparece aqui. Peça a quem cuida do servidor para definir e abra esta tela de novo.
  </p>
);

const campo = 'box-border h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none focus:border-neutral-900';

export default function PainelIntegracoes() {
  const { showAlert } = useCustomAlert();
  const [estado, setEstado] = useState<Estado | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  const [ativo, setAtivo] = useState(false);
  const [clientId, setClientId] = useState('');
  const [segredo, setSegredo] = useState('');
  const [salvando, setSalvando] = useState(false);

  const [mpAtivo, setMpAtivo] = useState(false);
  const [mpToken, setMpToken] = useState('');
  const [mpSegredo, setMpSegredo] = useState('');
  const [mpSalvando, setMpSalvando] = useState(false);

  const [copiado, setCopiado] = useState<string | null>(null);

  const cartaoRelido = useRef<'google' | 'mercadopago' | undefined>(undefined);

  /** Depois de salvar um cartão só os campos dele voltam ao que está no banco: o outro pode estar pela metade. */
  const carregar = useCallback(async (qual?: 'google' | 'mercadopago') => {
    cartaoRelido.current = qual;
    const r = await chamarApi<Estado>('/api/super-admin/integracoes');
    if (!r.ok) { setErro(r.dados.error || 'Não foi possível carregar as integrações.'); return; }
    setEstado(r.dados);
    if (qual !== 'mercadopago') {
      setAtivo(r.dados.google.ativo);
      setClientId(r.dados.google.clientId);
      setSegredo('');
    }
    if (qual !== 'google') {
      setMpAtivo(r.dados.mercadopago.ativo);
      setMpToken('');
      setMpSegredo('');
    }
    setErro(null);
  }, []);

  useEffect(() => { void carregar(); }, [carregar]);

  async function salvarGoogle() {
    setSalvando(true);
    const r = await chamarApi('/api/super-admin/integracoes', { metodo: 'POST', corpo: { ativo, clientId, clientSecret: segredo } });
    setSalvando(false);
    if (!r.ok) { void showAlert(r.dados.error || 'Não foi possível salvar.', { type: 'error' }); return; }
    void showAlert('Integração do Google Agenda salva.', { type: 'success' });
    void carregar('google');
  }

  async function salvarMercadoPago() {
    setMpSalvando(true);
    const r = await chamarApi('/api/super-admin/integracoes', {
      metodo: 'POST',
      corpo: { chave: 'mercadopago', ativo: mpAtivo, accessToken: mpToken, webhookSecret: mpSegredo },
    });
    setMpSalvando(false);
    if (!r.ok) { void showAlert(r.dados.error || 'Não foi possível salvar.', { type: 'error' }); return; }
    void showAlert('Integração do Mercado Pago salva.', { type: 'success' });
    void carregar('mercadopago');
  }

  async function copiar(qual: string, texto: string) {
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(qual);
      window.setTimeout(() => setCopiado((atual) => (atual === qual ? null : atual)), 2000);
    } catch {
      void showAlert(`Copie à mão: ${texto}`, { type: 'warning' });
    }
  }

  const avisoDeErro = erro && (
    <div role="alert" className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2">
      <p className="text-sm text-rose-700">{erro}</p>
      <button type="button" onClick={() => void carregar(cartaoRelido.current)} className="inline-flex h-10 items-center rounded-md border border-rose-200 bg-white px-3 text-sm font-medium text-rose-700 hover:bg-rose-50">Tentar de novo</button>
    </div>
  );
  if (!estado) return avisoDeErro || <div className="h-40 animate-pulse rounded-xl bg-white" />;
  const g = estado.google;
  const mp = estado.mercadopago;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      {avisoDeErro}
      {!estado.cifraDisponivel && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Este servidor ainda não tem a chave que protege os segredos. Sem ela as credenciais não podem ser guardadas. Peça a quem cuida do servidor para definir a chave; o passo a passo está em docs/SEGURANCA.md.
        </p>
      )}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section className="flex flex-col gap-4 rounded-xl border border-neutral-200 bg-white p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-neutral-900">Google Agenda</h2>
              <p className="mt-0.5 text-sm text-neutral-500">Cada profissional liga a própria agenda no perfil. Aqui vão as credenciais do app OAuth da Ortus.</p>
            </div>
            <KeyRound size={18} className="mt-1 shrink-0 text-neutral-400" />
          </div>

          {g.modoTeste && (
            <p className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
              Client ID de teste: este ambiente fala com o Google falso da homologação. Cole as credenciais reais para usar o Google de verdade.
            </p>
          )}

          <Switch checked={ativo} onChange={setAtivo}>
            <span className="text-sm text-neutral-700">Integração ligada</span>
          </Switch>
          <label>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Client ID {ativo && <span className="text-red-500">*</span>}</span>
            <input value={clientId} onChange={(e) => setClientId(e.target.value.trim())} className={campo} placeholder="123456789-abc.apps.googleusercontent.com" autoComplete="off" spellCheck={false} />
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Client Secret</span>
            <input
              type="password"
              value={segredo}
              onChange={(e) => setSegredo(e.target.value)}
              className={campo}
              placeholder={g.segredoDefinido ? `Guardado (termina em ${g.segredoFinal}). Deixe vazio para manter.` : 'GOCSPX-…'}
              autoComplete="new-password"
            />
            <span className="mt-1 block text-xs text-neutral-400">Vai cifrado para o banco e não aparece de novo.</span>
          </label>
          <div>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">URI de redirecionamento (cadastre no Google Cloud)</span>
            {g.urlRetorno ? (
              <div className="flex gap-2">
                <code className="flex min-h-10 flex-1 items-center break-all rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 font-mono text-xs text-neutral-800">{g.urlRetorno}</code>
                <button type="button" onClick={() => void copiar('google', g.urlRetorno)} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50" aria-label="Copiar URI">
                  {copiado === 'google' ? <Check size={14} /> : <Copy size={14} />}
                </button>
              </div>
            ) : SEM_ENDERECO}
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-neutral-400">{g.atualizadoEm ? `Alterado em ${formatarDataHora(g.atualizadoEm)}` : 'Ainda não configurado'}</span>
            <button type="button" onClick={salvarGoogle} disabled={salvando} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40">
              {salvando && <Loader2 size={14} className="animate-spin" />} Salvar
            </button>
          </div>
        </section>

        <section className="flex flex-col gap-3 rounded-xl border border-neutral-200 bg-white p-4 text-sm text-neutral-700">
          <h2 className="text-base font-semibold text-neutral-900">Como criar as credenciais</h2>
          <ol className="flex list-decimal flex-col gap-2 pl-5">
            <li>No <a className="inline-flex items-center gap-1 font-medium underline underline-offset-2" href="https://console.cloud.google.com/" target="_blank" rel="noopener noreferrer">Google Cloud Console <ExternalLink size={12} /></a>, crie (ou escolha) um projeto da Ortus.</li>
            <li>Em <strong>APIs e serviços → Biblioteca</strong>, ative a <strong>Google Calendar API</strong>.</li>
            <li>Em <strong>Tela de consentimento OAuth</strong>, escolha o tipo <strong>Externo</strong>, preencha nome e e-mail de suporte e inclua os escopos <code className="font-mono text-xs">calendar.events</code>, <code className="font-mono text-xs">openid</code> e <code className="font-mono text-xs">email</code>.</li>
            <li>Enquanto o app não for verificado pelo Google, só as contas em <strong>Usuários de teste</strong> (até 100) conseguem conectar. Para liberar a todos, peça a verificação do app (o escopo de agenda é “sensível”).</li>
            <li>Em <strong>Credenciais → Criar credenciais → ID do cliente OAuth</strong>, escolha <strong>Aplicativo da Web</strong> e cole a <strong>URI de redirecionamento</strong> ao lado em “URIs de redirecionamento autorizados”.</li>
            <li>Copie o <strong>ID do cliente</strong> e a <strong>Chave secreta do cliente</strong> para os campos ao lado, ligue a integração e salve.</li>
          </ol>
          <p className="text-xs text-neutral-500">O evento no Google leva só o primeiro nome do paciente e o tipo da consulta. Se o Google falhar, a consulta continua salva no Ortus e a agenda avisa.</p>
        </section>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section className="flex flex-col gap-4 rounded-xl border border-neutral-200 bg-white p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-neutral-900">Mercado Pago</h2>
              <p className="mt-0.5 text-sm text-neutral-500">Cobrança das assinaturas do Ortus (Checkout Pro, Pix ou cartão). Credenciais da conta da Ortus no Mercado Pago.</p>
            </div>
            <KeyRound size={18} className="mt-1 shrink-0 text-neutral-400" />
          </div>

          {mp.origem === 'painel' && (
            <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
              Em uso agora: as credenciais guardadas aqui (terminam em <code className="font-mono text-xs">{mp.tokenFinal}</code>).
            </p>
          )}
          {mp.origem === 'ambiente' && (
            <p className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
              Em uso agora: as credenciais definidas no próprio servidor (terminam em <code className="font-mono text-xs">{mp.tokenFinal || mp.webhookFinal || '—'}</code>). Preencha abaixo e ligue para as do painel passarem a valer.
            </p>
          )}
          {mp.origem === null && (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Ainda não configurado. Sem as credenciais, a página de planos não oferece assinatura, e a fatura é criada mas o e-mail dela só sai depois.
            </p>
          )}
          {mp.origem !== null && !mp.pronto && (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {mp.tokenRecusado
                ? 'Não dá para cobrar pela internet: o Mercado Pago não aceita o Access Token em uso. Copie o das credenciais de produção, cole abaixo e salve. Até lá a venda fica fechada e ninguém entra em modo de consulta por atraso.'
                : <>Ainda não dá para cobrar pela internet: {!mp.tokenDefinido ? 'falta o Access Token.' : !mp.webhookDefinido ? 'falta o segredo do webhook.' : !mp.urlWebhook ? 'o servidor não sabe o próprio endereço.' : mp.modoTeste ? 'o Access Token é de teste, e este é o Ortus de verdade.' : 'peça a quem cuida do servidor para conferir.'}</>}
            </p>
          )}
          {mp.modoTeste && (
            <p className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
              Access Token de teste (TEST-…): serve só para o ambiente de teste. No Ortus de verdade, use o de produção.
            </p>
          )}

          <Switch checked={mpAtivo} onChange={setMpAtivo}>
            <span className="text-sm text-neutral-700">Usar as credenciais do painel (valem mais que as do servidor)</span>
          </Switch>
          <label>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Access Token {mpAtivo && <span className="text-red-500">*</span>}</span>
            <input
              type="password"
              value={mpToken}
              onChange={(e) => setMpToken(e.target.value.trim())}
              className={campo}
              placeholder={mp.painelTokenDefinido ? `Guardado (termina em ${mp.painelTokenFinal}). Deixe vazio para manter.` : 'APP_USR-… (produção) ou TEST-… (teste)'}
              autoComplete="new-password"
              spellCheck={false}
            />
            <span className="mt-1 block text-xs text-neutral-400">Vai cifrado para o banco e não aparece de novo.</span>
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Segredo do webhook {mpAtivo && <span className="text-red-500">*</span>}</span>
            <input
              type="password"
              value={mpSegredo}
              onChange={(e) => setMpSegredo(e.target.value.trim())}
              className={campo}
              placeholder={mp.painelWebhookDefinido ? `Guardado (termina em ${mp.painelWebhookFinal}). Deixe vazio para manter.` : 'Assinatura secreta de Suas integrações → Webhooks'}
              autoComplete="new-password"
              spellCheck={false}
            />
            <span className="mt-1 block text-xs text-neutral-400">Confere se cada aviso de pagamento veio mesmo do Mercado Pago.</span>
          </label>
          <div>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">URL do webhook (cadastre no Mercado Pago, evento “Pagamentos”)</span>
            {mp.urlWebhook ? (
              <div className="flex gap-2">
                <code className="flex min-h-10 flex-1 items-center break-all rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 font-mono text-xs text-neutral-800">{mp.urlWebhook}</code>
                <button type="button" onClick={() => void copiar('mp', mp.urlWebhook)} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50" aria-label="Copiar URL do webhook">
                  {copiado === 'mp' ? <Check size={14} /> : <Copy size={14} />}
                </button>
              </div>
            ) : SEM_ENDERECO}
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-neutral-400">{mp.atualizadoEm ? `Alterado em ${formatarDataHora(mp.atualizadoEm)}` : 'Ainda não configurado no painel'}</span>
            <button type="button" onClick={salvarMercadoPago} disabled={mpSalvando} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40">
              {mpSalvando && <Loader2 size={14} className="animate-spin" />} Salvar
            </button>
          </div>
        </section>

        <section className="flex flex-col gap-3 rounded-xl border border-neutral-200 bg-white p-4 text-sm text-neutral-700">
          <h2 className="text-base font-semibold text-neutral-900">Como criar as credenciais</h2>
          <ol className="flex list-decimal flex-col gap-2 pl-5">
            <li>No <a className="inline-flex items-center gap-1 font-medium underline underline-offset-2" href="https://www.mercadopago.com.br/developers/panel/app" target="_blank" rel="noopener noreferrer">Mercado Pago Developers <ExternalLink size={12} /></a>, entre na conta da Ortus e abra a aplicação (ou crie uma).</li>
            <li>Em <strong>Credenciais de produção</strong> (ou <strong>Credenciais de teste</strong>, para homologação), copie o <strong>Access Token</strong>.</li>
            <li>Em <strong>Suas integrações → Webhooks</strong> (ou na seção <strong>Webhooks</strong> da aplicação), cadastre a URL ao lado, marque o evento <strong>Pagamentos</strong> e copie a <strong>assinatura secreta</strong>.</li>
            <li>Cole o Access Token e o segredo nos campos ao lado, ligue “Usar as credenciais do painel” e salve.</li>
          </ol>
          <p className="text-xs text-neutral-500">Com as do painel ligadas, as que foram definidas no servidor deixam de ser necessárias. Sem credenciais, a página de planos mostra o contato do suporte em vez de “Assinar”.</p>
        </section>
      </div>
    </div>
  );
}
