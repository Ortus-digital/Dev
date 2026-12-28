import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { negarForaDoDesktop } from '@/lib/local/rota';
import {
  biscoitosDaConta, comecarConexao, comecoGuardado, concluirConexao, darPlaylists, darToken, lerEstado, provedorDe, sairDaConta, usarConta,
  type LerBiscoito, type RespostaMusica,
} from '@/lib/musicaServidor';
import { guardarPendencia, guardarRefreshPendente, recolherRefresh, verifierDaPendencia } from './pendencias';

/**
 * Som da clínica no aplicativo de computador. No site quem atende este endereço
 * é a API (api/src/musica); aqui, fora do aplicativo, ele não existe.
 */

type Contexto = { params: Promise<{ provedor: string; acao: string }> };

const NOMES = { spotify: 'Spotify', youtube: 'YouTube Music' };
const NAO_ENCONTRADO: RespostaMusica = { status: 404, corpo: { error: 'Não encontrado.' } };

/** O aplicativo fala com o próprio servidor em http://127.0.0.1. Cookie `Secure` nesse endereço o Chromium não guarda, e a conta se perde na volta. */
function comBiscoitos(resposta: NextResponse, biscoitos: RespostaMusica['biscoitos'] = []) {
  for (const { nome, valor, maxAge } of biscoitos) {
    resposta.cookies.set(nome, valor, { httpOnly: true, secure: false, sameSite: 'lax', path: '/', maxAge });
  }
  return resposta;
}

const responder = ({ status, corpo, biscoitos }: RespostaMusica) => comBiscoitos(NextResponse.json(corpo, { status }), biscoitos);

const recusar = (status: number, frase: string) => responder({ status, corpo: { error: frase, erro: frase, message: frase } });

function paginaNoNavegador(titulo: string, texto: string) {
  const html = `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Ortus</title><body style="margin:0;background:#f3f4f1;color:#171717;font-family:sans-serif"><main style="max-width:28rem;margin:4rem auto;padding:0 1.5rem"><h1 style="font-size:1.25rem">${titulo}</h1><p>${texto}</p></main></body></html>`;
  return new NextResponse(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

const origemDaJanela = (req: Request) => `http://${req.headers.get('host') || new URL(req.url).host}`;

async function lerBiscoitos(): Promise<LerBiscoito> {
  const pote = await cookies();
  return (nome) => pote.get(nome)?.value;
}

export async function GET(req: Request, { params }: Contexto) {
  const fora = negarForaDoDesktop();
  if (fora) return fora;
  const { provedor: nome, acao } = await params;
  const provedor = provedorDe(nome);
  if (!provedor) return responder(NAO_ENCONTRADO);
  const ler = await lerBiscoitos();

  switch (acao) {
    case 'estado':
      return responder({ status: 200, corpo: lerEstado(ler) });
    case 'token':
      return responder(await darToken(provedor, ler));
    case 'playlists':
      return responder(await darPlaylists(provedor, ler));

    case 'iniciar': {
      // O Spotify e o Google só devolvem para o endereço cadastrado neles, que é o da porta 3000.
      const porta = process.env.ORTUS_LOCAL_PORTA;
      if (porta && porta !== '3000') {
        return recusar(409, 'Outro programa está usando a porta 3000 deste computador. Feche-o e abra o Ortus de novo para conectar a música.');
      }
      const inicio = comecarConexao(provedor, origemDaJanela(req));
      if (!inicio) return recusar(400, `O ${NOMES[provedor]} ainda não está ligado neste aplicativo.`);
      guardarPendencia(provedor, inicio.estado, inicio.verifier);
      return responder({ status: 200, corpo: { url: inicio.url }, biscoitos: inicio.biscoitos });
    }

    case 'retorno': {
      const busca = new URL(req.url).searchParams;
      const codigo = busca.get('code');
      if (busca.get('error') || !codigo) return paginaNoNavegador('Conexão cancelada', 'Feche esta aba e tente de novo na janela do Ortus.');
      const estado = busca.get('state') || '';
      const guardado = comecoGuardado(provedor, ler);
      const lembrado = verifierDaPendencia(provedor, estado);
      const resultado = await concluirConexao(provedor, origemDaJanela(req), estado, codigo, {
        estado: guardado.estado || (lembrado ? estado : undefined),
        verifier: guardado.verifier || lembrado,
      });
      if ('motivo' in resultado) {
        console.error('[musica]', provedor, resultado.motivo, resultado.detalhe);
        return paginaNoNavegador('Não foi possível conectar', 'Feche esta aba e tente de novo na janela do Ortus.');
      }
      guardarRefreshPendente(provedor, estado, resultado.refresh);
      return comBiscoitos(
        paginaNoNavegador(`${NOMES[provedor]} conectado`, 'Pode voltar para a janela do Ortus. A conta já entra no som da clínica.'),
        resultado.biscoitos,
      );
    }

    // A janela pergunta se a volta, que abriu fora dela, já trouxe a conta.
    case 'recolher': {
      const refresh = recolherRefresh(provedor);
      if (!refresh) return responder({ status: 200, corpo: { ok: false } });
      const biscoitos = biscoitosDaConta(provedor, refresh);
      return responder({ status: 200, corpo: lerEstado(ler, biscoitos), biscoitos });
    }
    default:
      return responder(NAO_ENCONTRADO);
  }
}

export async function POST(_req: Request, { params }: Contexto) {
  const { provedor: nome, acao } = await params;
  const provedor = provedorDe(nome);
  return negarForaDoDesktop() ?? responder(provedor && acao === 'usar' ? usarConta(provedor, await lerBiscoitos()) : NAO_ENCONTRADO);
}

export async function DELETE(_req: Request, { params }: Contexto) {
  const { provedor: nome, acao } = await params;
  const provedor = provedorDe(nome);
  return negarForaDoDesktop() ?? responder(provedor && acao === 'sair' ? sairDaConta(provedor, await lerBiscoitos()) : NAO_ENCONTRADO);
}
