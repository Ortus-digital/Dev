import { MODULES, buildModuleAccessMap } from '@/lib/modules';
import { moduleForPath } from '@/lib/permissionPresets';
import { ehPaginaPublica, ehTelaSemCasca } from '@/lib/rotasPublicas';
import type { ModuleName } from '@/lib/types/permissions';

/**
 * O que a pessoa pode usar em cada clínica, com a mesma regra do banco
 * (user_tem_modulo): o dono da plataforma e quem administra a clínica podem
 * tudo; os demais, só o que está ligado em permissoes_modulos. Sem linha = não.
 * Conta desligada não pode nada, nem a do dono.
 *
 * Isto esconde menu, tela e botão. Quem recusa de verdade é o banco.
 * Só funções, sem React: o hook das telas fica em lib/useModulos.ts.
 */

export type MapaModulos = Record<ModuleName, boolean>;

type Id = string | number | null | undefined;

export type ClinicaDoAcesso = { id: string | number; convidado?: boolean | null };

export type LinhaPermissao = {
  clinica_id: string | number | null;
  modulo: string | null;
  pode_acessar: boolean | null;
};

/** O que decide quem administra. As linhas de permissão não entram. */
export type NivelDoAcesso = {
  donoPlataforma: boolean;
  nivelAcesso: string | null | undefined;
  /** false = conta desligada. */
  ativo?: boolean | null;
  /** Clínicas em que a pessoa entra (as do ClinicaContext). */
  clinicas: ClinicaDoAcesso[];
};

export type DadosDoAcesso = NivelDoAcesso & {
  /** Todas as linhas de permissoes_modulos da pessoa, de todas as clínicas. */
  permissoes: LinhaPermissao[];
};

const donoAtivo = (nivel: NivelDoAcesso) => nivel.donoPlataforma && nivel.ativo !== false;

function clinicaDaPessoa(nivel: NivelDoAcesso, clinicaId: Id): ClinicaDoAcesso | undefined {
  if (nivel.ativo === false || clinicaId === null || clinicaId === undefined || clinicaId === '') return undefined;
  return nivel.clinicas.find((c) => String(c.id) === String(clinicaId));
}

/** Administra esta clínica? Convidado de outra rede nunca administra. */
export function administraClinica(nivel: NivelDoAcesso, clinicaId: Id): boolean {
  if (donoAtivo(nivel)) return true;
  if (nivel.nivelAcesso !== 'admin') return false;
  const clinica = clinicaDaPessoa(nivel, clinicaId);
  return clinica !== undefined && clinica.convidado !== true;
}

/** Equipe e Assinatura servem a quem administra a unidade ativa ou, em "Todas as clínicas", alguma delas. */
export function administraAlguma(nivel: NivelDoAcesso, clinicaAtiva: string | 'all' | null): boolean {
  if (clinicaAtiva !== 'all') return administraClinica(nivel, clinicaAtiva);
  return nivel.clinicas.some((c) => administraClinica(nivel, c.id));
}

export function modulosNaClinica(dados: DadosDoAcesso, clinicaId: Id): MapaModulos {
  if (administraClinica(dados, clinicaId)) return buildModuleAccessMap(true);
  const mapa = buildModuleAccessMap(false);
  if (!clinicaDaPessoa(dados, clinicaId)) return mapa;
  for (const linha of dados.permissoes) {
    if (!linha.pode_acessar || String(linha.clinica_id) !== String(clinicaId)) continue;
    const modulo = MODULES.find((m) => m.id === linha.modulo);
    if (modulo) mapa[modulo.id] = true;
  }
  return mapa;
}

/** Módulos na clínica ativa. Em "Todas as clínicas", só o que a pessoa pode em todas elas. */
export function modulosDaPessoa(dados: DadosDoAcesso, clinicaAtiva: string | 'all' | null): MapaModulos {
  if (donoAtivo(dados)) return buildModuleAccessMap(true);
  if (clinicaAtiva !== 'all') return modulosNaClinica(dados, clinicaAtiva);
  const mapas = dados.clinicas.map((c) => modulosNaClinica(dados, c.id));
  const juntos = buildModuleAccessMap(false);
  for (const modulo of MODULES) juntos[modulo.id] = mapas.length > 0 && mapas.every((mapa) => mapa[modulo.id]);
  return juntos;
}

export type Acesso = {
  /**
   * A permissão já veio do banco. Antes disso `mapa` é o que o navegador lembrava da última vez.
   * Só diga "você não pode" a alguém com `pronto`.
   */
  pronto: boolean;
  /** Há um mapa em que confiar (do banco ou lembrado). false = ainda não se sabe nada. */
  conhecido: boolean;
  /** Módulos na clínica ativa. */
  mapa: MapaModulos;
  /** Administra a clínica ativa; em "Todas as clínicas", todas elas. */
  admin: boolean;
  /** Pode usar o módulo (ou algum da lista)? Sem clínica informada, vale a ativa. */
  pode: (modulo: ModuleName | ModuleName[], clinicaId?: Id) => boolean;
  /** Administra a clínica informada (ou a ativa)? */
  administra: (clinicaId?: Id) => boolean;
};

const algum = (mapa: MapaModulos, modulo: ModuleName | ModuleName[]) =>
  (Array.isArray(modulo) ? modulo : [modulo]).some((m) => mapa[m] === true);

const semClinica = (id: Id) => id === null || id === undefined || id === '';

/** `dados` null = ainda não veio do banco: vale o que o navegador lembrava, se lembrava. */
export function montarAcesso(
  dados: DadosDoAcesso | null,
  clinicaAtiva: string | 'all' | null,
  lembrado: MapaModulos | null,
): Acesso {
  if (!dados) {
    const mapa = lembrado ?? buildModuleAccessMap(false);
    return { pronto: false, conhecido: lembrado !== null, mapa, admin: false, pode: (m) => algum(mapa, m), administra: () => false };
  }
  const mapa = modulosDaPessoa(dados, clinicaAtiva);
  const admin = clinicaAtiva === 'all'
    ? donoAtivo(dados) || (dados.clinicas.length > 0 && dados.clinicas.every((c) => administraClinica(dados, c.id)))
    : administraClinica(dados, clinicaAtiva);
  return {
    pronto: true,
    conhecido: true,
    mapa,
    admin,
    pode: (m, clinicaId) => algum(semClinica(clinicaId) ? mapa : modulosNaClinica(dados, clinicaId), m),
    administra: (clinicaId) => (semClinica(clinicaId) ? admin : administraClinica(dados, clinicaId)),
  };
}

export const ACESSO_DESCONHECIDO: Acesso = montarAcesso(null, null, null);

/**
 * A tela aparece no menu e abre? O Início abre para todos. Enquanto não se sabe
 * a permissão, sim: melhor o banco recusar a leitura do que trancar a pessoa fora.
 */
export function podeAbrir(acesso: Acesso, caminho: string): boolean {
  if (caminho === '/dashboard' || caminho.startsWith('/dashboard/')) return true;
  const modulo = moduleForPath(caminho);
  return !modulo || !acesso.conhecido || acesso.pode(modulo);
}

/** Telas que abrem sem unidade escolhida. É por elas que quem não está em clínica nenhuma responde ao convite. */
const SEM_UNIDADE = ['/perfil', '/convite', '/mensagens', '/ajuda', '/configuracoes/sincronizacao', '/super-admin'];

const dentroDe = (caminho: string, raiz: string) => caminho === raiz || caminho.startsWith(`${raiz}/`);

export type SituacaoNoGuarda = {
  caminho: string;
  /** "?filtro=debito": volta junto depois de escolher a unidade. */
  busca?: string;
  /** O perfil veio do banco (no aplicativo, também do login guardado). */
  perfilLido: boolean;
  trocarSenha: boolean;
  desligada: boolean;
  dono: boolean;
  /** Quantas unidades há na lista, se dá para confiar nela (veio do banco agora) e se está sendo lida. */
  unidades: number;
  listaConfirmada: boolean;
  listaCarregando: boolean;
  unidadeAtiva: string | 'all' | null;
  acesso: Acesso;
};

/**
 * Para onde a pessoa vai quando não pode ficar onde está. null = fica.
 *
 * Uma decisão só, na ordem do que vem primeiro: criar a senha, ter unidade,
 * escolher a unidade, ter o módulo. Dois redirecionamentos calculados em
 * separado podiam mandar a mesma pessoa para dois lugares.
 */
export function destinoDoGuarda(s: SituacaoNoGuarda): string | null {
  const { caminho } = s;
  if (ehPaginaPublica(caminho) || s.desligada) return null;
  if (s.trocarSenha) return caminho === '/primeiro-acesso' ? null : '/primeiro-acesso';
  if (ehTelaSemCasca(caminho)) return null;
  if (dentroDe(caminho, '/super-admin') && s.perfilLido && !s.dono) return '/dashboard';
  if (SEM_UNIDADE.some((raiz) => dentroDe(caminho, raiz))) return null;
  // Lista vazia pode ser só a internet que caiu: "nenhuma unidade" só quando o banco disse.
  if (s.unidades === 0) return s.perfilLido && s.listaConfirmada && !s.listaCarregando && !s.dono ? '/selecao' : null;
  if (!s.unidadeAtiva) {
    if (s.unidades === 1 || s.listaCarregando) return null;
    // O proxy pode ter barrado a tela pelo que lembrava de outra unidade: o destino pedido vem em `tela`.
    const pedida = caminho === '/dashboard' ? new URLSearchParams(s.busca).get('tela') : `${caminho}${s.busca || ''}`;
    return pedida ? `/selecao?redirect=${encodeURIComponent(pedida)}` : '/selecao';
  }
  return s.acesso.pronto && !podeAbrir(s.acesso, caminho) ? '/dashboard?acesso=negado' : null;
}
