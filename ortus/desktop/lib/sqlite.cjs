'use strict';

const Database = require('better-sqlite3');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { TABELAS, ORDEM_SYNC, APONTAM, AO_EXCLUIR, def, sqlCriacao } = require('./esquema.cjs');
const { desfazerSoIsto, diferenca, dividir, escrever, igual, juntar, ler: lerCaminho, mesclar, mudancasDe, soOQueContinua } = require('./mescla.cjs');
const log = require('./log.cjs');

/**
 * Banco local (SQLite) do Ortus Desktop.
 *
 * Regras que este módulo garante:
 *  - toda escrita grava na tabela de domínio E na outbox de sincronização,
 *    na mesma transação (nenhum dado fica sem backup);
 *  - a outbox guarda o que cada edição mudou (de quanto para quanto), de que
 *    versão da nuvem ela partiu e quem escreveu: é o que deixa duas edições em
 *    computadores diferentes ficarem as duas;
 *  - `updated_at` é sempre carimbado aqui, em ISO-8601 UTC, para o motor de
 *    sincronização resolver disputa por "quem é mais novo";
 *  - ids gerados localmente nunca colidem com os do Postgres: uuid v4 para
 *    chaves uuid e inteiros NEGATIVOS para chaves bigint (a sequence do
 *    Postgres só ocupa positivos). Dois computadores podem, raramente, fazer
 *    o mesmo número negativo: quem chega depois troca o dele (`renumerar`).
 */

const TIPOS_SQL = {
  texto: 'TEXT',
  inteiro: 'INTEGER',
  real: 'REAL',
  data: 'TEXT',
  dia: 'TEXT',
  json: 'TEXT',
  bool: 'INTEGER',
};

/** Colunas que dizem quando a linha foi criada. */
const CRIACAO = ['created_at', 'criado_em'];
/** Marcas de `na_hora_da_nuvem` na fila (ver `migrar`). */
const JA_SAIU = 1;
const VEIO_DE_LA = 2;

const OPS_FILTRO = new Set(['eq', 'neq', 'in', 'is', 'notnull', 'gte', 'lte', 'gt', 'lt', 'like', 'ilike', 'or']);
/** Acima disto a lista de um `in` vai num parâmetro só (o SQLite limita os parâmetros de um comando). */
const LISTA_LONGA = 500;

/** Erro que a tela sabe explicar: `codigo` no formato do Postgres. */
const recusa = (mensagem, status, codigo) => Object.assign(new Error(mensagem), { status, codigo });

function agoraISO() {
  return new Date().toISOString();
}

function hojeISO() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Carimbo em milissegundos, ou `null`. Os carimbos chegam em dois formatos —
 * `…sssZ` (gravado aqui) e `…ssssss+00:00` (vindo do Postgres) — e comparar
 * os textos entre si erra dentro do mesmo milissegundo.
 */
function instante(valor) {
  if (valor === null || valor === undefined || valor === '') return null;
  const ms = Date.parse(String(valor));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * ids de tabelas bigint criados neste computador.
 *
 * Precisam ser únicos entre MÁQUINAS diferentes que trabalham sem internet e
 * entre uma abertura do programa e a seguinte.
 * Layout: segundos desde 2020 × 2^20 + tag da máquina (12 bits) × 2^8 +
 * contador (8 bits), sempre negativo — a sequência do Postgres só ocupa
 * positivos.
 *
 * A conta é feita com multiplicação, não com `<<` e `|`: os operadores de bit
 * do JavaScript trabalham em 32 bits e cortavam os segundos, de modo que os
 * ids se repetiam a cada 68 minutos e, em metade do tempo, recomeçavam em -1 a
 * cada abertura do programa. O número cabe com folga no inteiro seguro do
 * JavaScript (2^53) e no bigint do Postgres.
 */
const EPOCA_DOS_IDS = Date.UTC(2020, 0, 1) / 1000;
let ultimoSegundo = 0;
let contadorNoSegundo = 0;
function novoId(tabela, tagMaquina = 0) {
  const t = def(tabela);
  if (t.pkTipo === 'uuid') return crypto.randomUUID();
  const agora = Math.floor(Date.now() / 1000) - EPOCA_DOS_IDS;
  if (agora > ultimoSegundo) {
    ultimoSegundo = agora;
    contadorNoSegundo = 0;
  } else {
    // Mesmo segundo, ou relógio do PC que voltou atrás: segue do último valor.
    contadorNoSegundo += 1;
    if (contadorNoSegundo > 0xff) {
      // Mais de 256 ids no mesmo segundo: adianta o relógio lógico em vez de
      // invadir os bits da tag da máquina.
      ultimoSegundo += 1;
      contadorNoSegundo = 0;
    }
  }
  return -(ultimoSegundo * 2 ** 20 + (tagMaquina & 0xfff) * 2 ** 8 + contadorNoSegundo);
}

/** Transforma o id da instalação em um número curto (12 bits). */
function tagDeInstalacao(instalacaoId) {
  let hash = 0;
  for (const caractere of String(instalacaoId || '')) {
    hash = ((hash << 5) - hash + caractere.charCodeAt(0)) | 0;
  }
  return Math.abs(hash) % 4096;
}

/** Converte um valor da API para o tipo físico do SQLite. */
function paraBanco(tipo, valor) {
  if (valor === undefined) return undefined;
  if (valor === null) return null;
  switch (tipo) {
    case 'json':
      if (typeof valor === 'string') return valor;
      return JSON.stringify(valor);
    case 'bool':
      return valor === true || valor === 1 || valor === 'true' || valor === '1' ? 1 : 0;
    case 'inteiro': {
      const n = Number(valor);
      return Number.isFinite(n) ? Math.trunc(n) : null;
    }
    case 'real': {
      const n = Number(valor);
      return Number.isFinite(n) ? n : null;
    }
    case 'data': {
      const d = valor instanceof Date ? valor : new Date(String(valor));
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    case 'dia':
      return String(valor).slice(0, 10) || null;
    default:
      return String(valor);
  }
}

/** Converte um valor do SQLite para o tipo que a interface espera. */
function doBanco(tipo, valor) {
  if (valor === null || valor === undefined) return null;
  switch (tipo) {
    case 'json':
      try {
        return JSON.parse(valor);
      } catch {
        return null;
      }
    case 'bool':
      return valor === 1 || valor === '1' || valor === true;
    case 'inteiro':
      return Number(valor);
    case 'real':
      return Number(valor);
    default:
      return valor;
  }
}

function criarBanco(arquivo, opcoes = {}) {
  /** Quem está usando o computador agora. Vazio nos testes e enquanto ninguém entrou. */
  const usuarioAtual = () => opcoes.usuarioAtual?.() || null;
  const tagMaquina = Number.isInteger(opcoes.maquinaTag)
    ? opcoes.maquinaTag
    : tagDeInstalacao(opcoes.instalacaoId);
  const db = new Database(arquivo);
  const cacheComando = new Map();
  const preparados = new Map();
  const colunasAvisadas = new Set();
  try {
    db.pragma('journal_mode = WAL');
    // FULL: quando a tela diz "salvo", a gravação já está no disco. Com NORMAL, faltar
    // energia podia levar embora os últimos segundos de trabalho.
    db.pragma('synchronous = FULL');
    // O que se apaga é zerado de verdade: o nome do paciente não fica no arquivo depois que ele sai daqui.
    db.pragma('secure_delete = ON');
    db.pragma('busy_timeout = 5000');
    db.pragma('foreign_keys = OFF');
    if (opcoes.conferir && db.pragma('quick_check(1)', { simple: true }) !== 'ok') {
      throw Object.assign(new Error('banco local danificado'), { code: 'SQLITE_CORRUPT' });
    }
    // LOWER() do SQLite só converte letras ASCII, e o LIKE dele não ignora acento: "joao" não achava
    // "João" nem "Érica" vinha perto de "Elisa". A busca (ilike) e a ordem dos nomes usam esta versão.
    db.function('ortus_minusculas', { deterministic: true }, (valor) => (
      valor == null ? null : String(valor).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    ));
    // Tudo ou nada: se faltar energia no meio de uma atualização do programa, a próxima abertura refaz.
    db.transaction(migrar)();
  } catch (err) {
    db.close();
    throw err;
  }

  // ---------------------------------------------------------------- schema
  /**
   * `CREATE TABLE IF NOT EXISTS` não mexe em tabela que já existe. Num banco
   * criado por uma versão anterior do programa, a coluna nova precisa entrar
   * por `ALTER TABLE` — senão a primeira linha que a traz derruba o pull.
   */
  function garantirColunas(tabela, colunas) {
    const existentes = new Set(db.prepare(`PRAGMA table_info("${tabela}")`).all().map((c) => c.name));
    let acrescentou = false;
    for (const [coluna, tipoSql] of colunas) {
      if (existentes.has(coluna)) continue;
      db.exec(`ALTER TABLE "${tabela}" ADD COLUMN "${coluna}" ${tipoSql}`);
      acrescentou = true;
    }
    return acrescentou;
  }

  /** Dado pessoal que deixou de descer: o que uma versão anterior guardou também sai do arquivo. */
  function tirarColunasDeMais(tabela, colunas) {
    for (const { name } of db.prepare(`PRAGMA table_info("${tabela}")`).all()) {
      if (!(name in colunas)) db.exec(`ALTER TABLE "${tabela}" DROP COLUMN "${name}"`);
    }
  }

  function migrar() {
    db.exec(`
      CREATE TABLE IF NOT EXISTS sync_outbox (
        seq         INTEGER PRIMARY KEY AUTOINCREMENT,
        tabela      TEXT NOT NULL,
        linha_id    TEXT NOT NULL,
        clinica_id  TEXT,
        op          TEXT NOT NULL,
        payload     TEXT,
        updated_at  TEXT NOT NULL,
        criado_em   TEXT NOT NULL,
        tentativas  INTEGER NOT NULL DEFAULT 0,
        ultimo_erro TEXT,
        base        TEXT
      );
      CREATE INDEX IF NOT EXISTS sync_outbox_ordem ON sync_outbox(seq);
      CREATE INDEX IF NOT EXISTS sync_outbox_linha ON sync_outbox(tabela, linha_id);

      CREATE TABLE IF NOT EXISTS sync_conflitos (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        tabela       TEXT NOT NULL,
        linha_id     TEXT NOT NULL,
        clinica_id   TEXT,
        versao_local TEXT,
        versao_remota TEXT,
        escolhido    TEXT NOT NULL,
        resolucao    TEXT NOT NULL DEFAULT 'auto',
        motivo       TEXT,
        detectado_em TEXT NOT NULL,
        resolvido_em TEXT
      );
      CREATE INDEX IF NOT EXISTS sync_conflitos_pendentes ON sync_conflitos(resolvido_em);

      -- Até onde cada pessoa já leu cada tabela: o que a nuvem mostra depende de quem lê. A sync_cursor
      -- das versões anteriores (uma posição só para o computador) fica no arquivo, sem uso: na primeira
      -- abertura desta versão a clínica desce inteira de novo.
      CREATE TABLE IF NOT EXISTS sync_posicoes (
        usuario TEXT NOT NULL,
        tabela  TEXT NOT NULL,
        cursor  TEXT,
        posicao TEXT,
        PRIMARY KEY (usuario, tabela)
      );

      CREATE TABLE IF NOT EXISTS sync_tombstones (
        tabela      TEXT NOT NULL,
        linha_id    TEXT NOT NULL,
        excluido_em TEXT NOT NULL,
        PRIMARY KEY (tabela, linha_id)
      );

      CREATE TABLE IF NOT EXISTS sync_meta (
        chave TEXT PRIMARY KEY,
        valor TEXT
      );

      -- Arquivos que esperam a internet para ir ao site (desktop/lib/arquivos.cjs).
      CREATE TABLE IF NOT EXISTS arquivos_fila (
        caminho     TEXT PRIMARY KEY,
        op          TEXT NOT NULL,
        tipo        TEXT,
        usuario_id  TEXT,
        clinica_id  TEXT,
        criado_em   TEXT NOT NULL,
        tentativas  INTEGER NOT NULL DEFAULT 0,
        proxima_em  TEXT,
        parado      INTEGER NOT NULL DEFAULT 0,
        espera_autor INTEGER NOT NULL DEFAULT 0,
        frase       TEXT
      );
      CREATE TABLE IF NOT EXISTS arquivos_versao (caminho TEXT PRIMARY KEY, versao TEXT);
    `);

    // Colunas de controle que versões anteriores não tinham.
    // `mudancas`: o que a edição mudou (desktop/lib/mescla.cjs). `usuario_id`: quem escreveu.
    // `espera_autor`: já se tentou com outro login e a nuvem não deixou. `enviado`: a inclusão saiu
    // daqui e a resposta ainda não voltou, então a linha pode já existir lá.
    garantirColunas('sync_outbox', [['base', 'TEXT'], ['mudancas', 'TEXT'], ['usuario_id', 'TEXT'], ['espera_autor', 'INTEGER'], ['enviado', 'INTEGER']]);
    // `na_hora_da_nuvem`: a data de criação desta inclusão já está na hora de lá, e é por ela que se reconhece a própria
    // linha. JA_SAIU = saiu daqui alguma vez; VEIO_DE_LA = a linha já existiu na nuvem. A fila de versão anterior não
    // dizia se tinha saído: conta como se tivesse.
    if (garantirColunas('sync_outbox', [['na_hora_da_nuvem', 'INTEGER']])) db.exec(`UPDATE sync_outbox SET na_hora_da_nuvem = ${JA_SAIU} WHERE op = 'insert'`);
    // `nunca_saiu`: exclusão de uma linha criada aqui que não chegou a sair. `vez`: o `seq` da primeira das escritas que
    // esta somou. É ele que diz quem sobe antes, senão a conta em que a pessoa mexeu de novo iria para trás da parte paga
    // que depende dela.
    garantirColunas('sync_outbox', [['nunca_saiu', 'INTEGER'], ['vez', 'INTEGER']]);
    // `motivo`: por que a nuvem recusou. `frase`: o que o banco disse, quando é frase para pessoa.
    // `campos`: o que está em disputa (o resto da linha já foi mesclado). `operacao`: o que foi
    // recusado, para desfazer ou reenviar só aquilo. `usuario_id`: quem escreveu.
    garantirColunas('sync_conflitos', [['motivo', 'TEXT'], ['campos', 'TEXT'], ['frase', 'TEXT'], ['operacao', 'TEXT'], ['usuario_id', 'TEXT']]);

    for (const tabela of ORDEM_SYNC) {
      db.exec(sqlCriacao(tabela));
      const t = def(tabela);
      const ganhouColuna = garantirColunas(
        tabela,
        Object.entries(t.colunas).map(([coluna, tipo]) => [coluna, TIPOS_SQL[tipo]]),
      );
      // As linhas já baixadas ficaram com a coluna nova vazia, e o pull
      // incremental só traz o que mudou depois: zera a posição para a tabela
      // descer inteira de novo no próximo ciclo.
      if (ganhouColuna) db.prepare('DELETE FROM sync_posicoes WHERE tabela = ?').run(tabela);
      if (t.pedePeloNome) tirarColunasDeMais(tabela, t.colunas);
      db.exec(`CREATE INDEX IF NOT EXISTS "${tabela}_updated" ON "${tabela}"(updated_at);`);
      if (t.clinicaCol) {
        db.exec(`CREATE INDEX IF NOT EXISTS "${tabela}_clinica" ON "${tabela}"(${t.clinicaCol});`);
      }
      const pai = t.pai;
      if (pai) {
        db.exec(`CREATE INDEX IF NOT EXISTS "${tabela}_pai" ON "${tabela}"(${pai.fk});`);
      }
    }
  }

  // ----------------------------------------------------------- conversões
  function paraLinha(tabela, objeto) {
    const t = def(tabela);
    const linha = {};
    for (const [coluna, tipo] of Object.entries(t.colunas)) {
      if (objeto[coluna] === undefined) continue;
      linha[coluna] = paraBanco(tipo, objeto[coluna]);
    }
    return linha;
  }

  function paraApi(tabela, linha) {
    if (!linha) return null;
    const t = def(tabela);
    const objeto = {};
    for (const [coluna, tipo] of Object.entries(t.colunas)) {
      objeto[coluna] = doBanco(tipo, linha[coluna]);
    }
    return objeto;
  }

  /** O valor como o banco daqui o devolveria (data cortada em milissegundos, número, JSON). */
  const comoLido = (t, coluna, valor) => (valor == null ? null : doBanco(t.colunas[coluna], paraBanco(t.colunas[coluna], valor)));

  /** A tela mandou uma coluna que este programa não guarda: o valor se perde, e isso precisa aparecer em algum lugar. */
  function avisarColunaDesconhecida(tabela, dados) {
    for (const coluna of Object.keys(dados)) {
      if (coluna in def(tabela).colunas || colunasAvisadas.has(`${tabela}.${coluna}`)) continue;
      colunasAvisadas.add(`${tabela}.${coluna}`);
      log.aviso(`sqlite: a coluna ${tabela}.${coluna} não existe neste computador e não foi gravada`);
    }
  }

  // --------------------------------------------------------------- queries
  function colunaValida(tabela, coluna) {
    if (!(coluna in def(tabela).colunas)) throw recusa(`Coluna inválida em ${tabela}: ${coluna}`, 400, '42703');
    return true;
  }

  function montarFiltros(tabela, filtros = []) {
    const partes = [];
    const valores = [];
    for (const filtro of filtros) {
      const { col, op, valor } = filtro || {};
      // Filtro que não se entende não pode ser pulado: a consulta (ou a exclusão) pegaria linhas a mais.
      if (!OPS_FILTRO.has(op) || (op !== 'or' && !col)) throw recusa(`Filtro inválido em ${tabela}: ${col} ${op}`, 400, '42601');
      if (op === 'or') {
        const pedacos = [];
        for (const item of Array.isArray(valor) ? valor : []) {
          const sub = montarFiltros(tabela, [item]);
          pedacos.push(sub.sql.replace(/^ WHERE /, ''));
          valores.push(...sub.valores);
        }
        partes.push(pedacos.length ? `(${pedacos.join(' OR ')})` : '0 = 1');
        continue;
      }
      colunaValida(tabela, col);
      const coluna = `"${col}"`;
      const tipo = def(tabela).colunas[col];
      switch (op) {
        case 'eq': {
          if (valor === null) {
            partes.push(`${coluna} IS NULL`);
          } else {
            partes.push(`${coluna} = ?`);
            valores.push(paraBanco(tipo, valor));
          }
          break;
        }
        case 'neq': {
          if (valor === null) {
            partes.push(`${coluna} IS NOT NULL`);
          } else {
            partes.push(`${coluna} <> ?`);
            valores.push(paraBanco(tipo, valor));
          }
          break;
        }
        case 'in': {
          const lista = (Array.isArray(valor) ? valor : []).map((item) => paraBanco(tipo, item));
          if (lista.length === 0) {
            partes.push('0 = 1');
          } else if (lista.length > LISTA_LONGA) {
            partes.push(`${coluna} IN (SELECT value FROM json_each(?))`);
            valores.push(JSON.stringify(lista));
          } else {
            partes.push(`${coluna} IN (${lista.map(() => '?').join(', ')})`);
            valores.push(...lista);
          }
          break;
        }
        case 'is':
          partes.push(valor === null ? `${coluna} IS NULL` : `${coluna} = ?`);
          if (valor !== null) valores.push(paraBanco(tipo, valor));
          break;
        case 'notnull':
          partes.push(`${coluna} IS NOT NULL`);
          break;
        case 'gte':
          partes.push(`${coluna} >= ?`);
          valores.push(paraBanco(tipo, valor));
          break;
        case 'lte':
          partes.push(`${coluna} <= ?`);
          valores.push(paraBanco(tipo, valor));
          break;
        case 'gt':
          partes.push(`${coluna} > ?`);
          valores.push(paraBanco(tipo, valor));
          break;
        case 'lt':
          partes.push(`${coluna} < ?`);
          valores.push(paraBanco(tipo, valor));
          break;
        case 'like':
          partes.push(`${coluna} LIKE ?`);
          valores.push(String(valor));
          break;
        case 'ilike':
          partes.push(`ortus_minusculas(${coluna}) LIKE ortus_minusculas(?)`);
          valores.push(String(valor));
          break;
        default:
          break;
      }
    }
    return { sql: partes.length ? ` WHERE ${partes.join(' AND ')}` : '', valores };
  }

  /**
   * A mesma ordem do site. Sem `nulosPrimeiro`, vazio fica onde o Postgres põe (no fim quando cresce,
   * no começo quando diminui), e texto ordena sem separar letra com acento.
   */
  function montarOrdem(tabela, ordem = []) {
    if (!ordem.length) return '';
    const t = def(tabela);
    const partes = ordem.flatMap((item) => {
      colunaValida(tabela, item.col);
      const desce = item.asc === false;
      const sentido = `${desce ? 'DESC' : 'ASC'} NULLS ${(item.nulosPrimeiro ?? desce) ? 'FIRST' : 'LAST'}`;
      const coluna = `"${item.col}"`;
      return t.colunas[item.col] === 'texto' && item.col !== t.pk
        ? [`ortus_minusculas(${coluna}) ${sentido}`, `${coluna} ${sentido}`]
        : [`${coluna} ${sentido}`];
    });
    return ` ORDER BY ${partes.join(', ')}`;
  }

  /**
   * Computador dividido: o banco daqui guarda o que cada pessoa baixou, e quem está nele agora lê só o que leria no site
   * (`le`, em esquema.cjs). Vazio = a tabela não tem recorte, ou ainda não se sabe o acesso desta pessoa.
   */
  function recorteDoAcesso(tabela) {
    const { le, clinicaCol, colunas } = def(tabela);
    const minhas = le && clinicasDaPessoa();
    if (!minhas) return { sql: '', valores: [] };
    const clinicasCom = (modulos) => JSON.stringify(Object.entries(minhas)
      .filter(([, tem]) => !modulos.length || tem.includes('*') || modulos.some((m) => tem.includes(m))).map(([id]) => Number(id)));
    const em = (coluna) => `${coluna} IN (SELECT value FROM json_each(?))`;
    const daLinha = colunas[clinicaCol] === 'texto' ? `CAST("${clinicaCol}" AS INTEGER)` : `"${clinicaCol}"`;
    const partes = [];
    const valores = [];
    const ou = (sql, ...daParte) => {
      partes.push(sql);
      valores.push(...daParte);
    };
    if (le.clinica) ou(em(daLinha), clinicasCom(le.clinica));
    if (le.paciente) ou(`EXISTS (SELECT 1 FROM pacientes AS dono WHERE dono.id = "${tabela}".paciente_id AND ${em('dono.clinica_id')})`, clinicasCom(le.paciente));
    if (le.minhas) ou(`("${le.minhas}" = (SELECT id FROM profissionais WHERE user_id = ?) AND ${em(daLinha)})`, usuarioAtual(), clinicasCom([]));
    return { sql: `(${partes.join(' OR ')})`, valores };
  }

  /** O filtro da tela mais o recorte de quem está aqui (`daPessoa`: quem pede é a tela, e não o programa). */
  function comRecorte(tabela, { sql, valores }, daPessoa) {
    const corte = daPessoa ? recorteDoAcesso(tabela) : { sql: '', valores: [] };
    return { onde: corte.sql ? `${sql ? `${sql} AND` : ' WHERE'} ${corte.sql}` : sql, valores: [...valores, ...corte.valores] };
  }

  function consultar(tabela, { daPessoa = false, ...opcoesDaConsulta } = {}) {
    def(tabela);
    const { filtros, ordem, limite, offset } = opcoesDaConsulta;
    const chave = JSON.stringify(['s', tabela, opcoesDaConsulta]);
    let comando = cacheComando.get(chave);
    if (!comando) {
      let corte = '';
      if (Number.isInteger(limite) && limite > 0) {
        corte = ` LIMIT ${limite}`;
        if (Number.isInteger(offset) && offset > 0) corte += ` OFFSET ${offset}`;
      }
      comando = { filtro: montarFiltros(tabela, filtros), fim: `${montarOrdem(tabela, ordem)}${corte}` };
      // Pedido com milhares de ids não se repete igual, e a chave guardaria a lista inteira.
      if (chave.length <= 4_000) {
        if (cacheComando.size > 300) cacheComando.clear();
        cacheComando.set(chave, comando);
      }
    }
    const { onde, valores } = comRecorte(tabela, comando.filtro, daPessoa);
    const linhas = db.prepare(`SELECT * FROM "${tabela}"${onde}${comando.fim}`).all(...valores);
    return linhas.map((linha) => paraApi(tabela, linha));
  }

  function contar(tabela, { filtros, daPessoa = false } = {}) {
    def(tabela);
    const { onde, valores } = comRecorte(tabela, montarFiltros(tabela, filtros), daPessoa);
    const linha = db.prepare(`SELECT COUNT(*) AS total FROM "${tabela}"${onde}`).get(...valores);
    return Number(linha?.total || 0);
  }

  /** O carimbo da linha que está aqui, ou `null` se ela não está. */
  function versaoDe(tabela, id) {
    const t = def(tabela);
    return db.prepare(`SELECT updated_at FROM "${tabela}" WHERE "${t.pk}" = ?`).get(paraBanco(t.colunas[t.pk], id))?.updated_at ?? null;
  }

  function obter(tabela, id) {
    const t = def(tabela);
    const linha = db.prepare(`SELECT * FROM "${tabela}" WHERE "${t.pk}" = ?`).get(paraBanco(t.colunas[t.pk], id));
    return paraApi(tabela, linha);
  }

  // ---------------------------------------------------------------- escrita
  /** Onde a pessoa que está aqui entra (`{ clinica: módulos }`), ou `null` enquanto não se sabe. */
  function clinicasDaPessoa() {
    const acesso = JSON.parse(obterMeta('acesso') || 'null');
    return acesso?.usuario === usuarioAtual() ? acesso.clinicas ?? null : null;
  }

  /** A clínica de uma escrita: por ela se sabe quem a envia e quem a vê na lista. */
  function clinicDa(tabela, linhaApi) {
    const t = def(tabela);
    const daLinha = t.clinicaCol ? linhaApi[t.clinicaCol] : null;
    // O que acompanha o paciente vale pela clínica de hoje dele: quem o recebeu de outra unidade é quem cuida disto.
    // O que também continua na unidade antiga (a cobrança) vale por aquela em que esta pessoa entra.
    const doPaciente = t.le?.paciente && linhaApi.paciente_id != null
      ? db.prepare('SELECT clinica_id FROM pacientes WHERE id = ?').get(String(linhaApi.paciente_id))?.clinica_id : null;
    const servem = (t.le?.paciente && !t.le.clinica ? [doPaciente ?? daLinha] : [doPaciente, daLinha]).filter((id) => id != null);
    if (servem.length) {
      const minhas = clinicasDaPessoa() ?? {};
      return String(servem.find((id) => Number(id) in minhas) ?? servem[0]);
    }
    if (t.pai) {
      const paiApi = obter(t.pai.tabela, linhaApi[t.pai.fk]);
      const defPai = def(t.pai.tabela);
      if (paiApi && defPai.clinicaCol && paiApi[defPai.clinicaCol] != null) {
        return String(paiApi[defPai.clinicaCol]);
      }
    }
    return null;
  }

  /**
   * `base` é o carimbo da versão da nuvem sobre a qual a escrita foi feita.
   * É o que deixa o pull distinguir "a nuvem continua como eu a vi" (segue a
   * edição local) de "outro computador mexeu nesse meio tempo" (mescla).
   */
  function enfileirar({ tabela, linhaId, clinicaId, op, payload, updatedAt, base, mudancas = null, autor = autorDe(clinicaId), naHoraDaNuvem = null }) {
    db.prepare(`
      INSERT INTO sync_outbox (tabela, linha_id, clinica_id, op, payload, updated_at, criado_em, base, mudancas, usuario_id, na_hora_da_nuvem)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      tabela,
      String(linhaId),
      clinicaId == null ? null : String(clinicaId),
      op,
      payload ?? null,
      updatedAt,
      agoraISO(),
      base ?? null,
      mudancas ? JSON.stringify(mudancas) : null,
      autor,
      naHoraDaNuvem,
    );
  }

  /** A pessoa está decidindo um item da lista. */
  let decidindo = false;

  /**
   * Quem escreveu. O WhatsApp de uma clínica continua recebendo com alguém de outra no computador: isso
   * não é dessa pessoa, fica sem dono e sobe com quem for da clínica. O que ela decide na lista é dela, mesmo que o
   * registro já tenha passado para outra unidade: sem dono, ficaria na fila de um computador em que ninguém pode enviá-lo.
   */
  function autorDe(clinicaId) {
    const minhas = decidindo ? null : clinicasDaPessoa();
    return clinicaId != null && minhas && !(Number(clinicaId) in minhas) ? null : usuarioAtual();
  }

  /** `autor`: de quem é a escrita, quando não é de quem está aqui agora. `recriada`: a linha já existiu na nuvem e volta para lá. */
  const enfileirarInclusao = (tabela, linha, { autor, recriada = false } = {}) => enfileirar({
    tabela, linhaId: linha[def(tabela).pk], clinicaId: clinicDa(tabela, linha), op: 'insert', payload: JSON.stringify(linha), updatedAt: agoraISO(), base: null, autor,
    naHoraDaNuvem: recriada ? VEIO_DE_LA : null,
  });

  /**
   * Base da próxima escrita na linha. Com edição já na fila, a base é a dela
   * (o `updated_at` local, nesse caso, é a hora do PC e não uma versão da
   * nuvem). Sem nada na fila, o `updated_at` local é o que o servidor carimbou.
   */
  function baseDaEscrita(tabela, linhaId, anterior) {
    const pendente = db
      .prepare('SELECT base FROM sync_outbox WHERE tabela = ? AND linha_id = ? ORDER BY seq DESC LIMIT 1')
      .get(tabela, String(linhaId));
    if (pendente) return pendente.base ?? null;
    return anterior?.updated_at ?? null;
  }

  /** O id já pertence a uma linha (ou a uma linha excluída) desta tabela? */
  function idEmUso(tabela, id) {
    const t = def(tabela);
    if (db.prepare(`SELECT 1 FROM "${tabela}" WHERE "${t.pk}" = ?`).get(paraBanco(t.colunas[t.pk], id))) return true;
    return Boolean(
      db.prepare('SELECT 1 FROM sync_tombstones WHERE tabela = ? AND linha_id = ?').get(tabela, String(id)),
    );
  }

  /** Põe a linha física na tabela, nova ou por cima da que houver. */
  function porLinha(tabela, fisica) {
    const t = def(tabela);
    const colunas = Object.keys(fisica);
    const chave = `${tabela}:${colunas.join(',')}`;
    // A cópia inicial passa aqui dezenas de milhares de vezes com as mesmas colunas.
    if (!preparados.has(chave)) {
      preparados.set(chave, db.prepare(`
        INSERT INTO "${tabela}" (${colunas.map((c) => `"${c}"`).join(', ')})
        VALUES (${colunas.map(() => '?').join(', ')})
        ON CONFLICT("${t.pk}") DO UPDATE SET ${colunas.filter((c) => c !== t.pk).map((c) => `"${c}" = excluded."${c}"`).join(', ')}
      `));
    }
    preparados.get(chave).run(...colunas.map((c) => fisica[c]));
  }

  /**
   * O que foi excluído aqui sai da nuvem quando a exclusão subir, e até lá quem apontava para ele continua apontando
   * (`soltar`). A linha nova copiada de uma dessas, como a parte de um débito, já nasce sem o vínculo.
   */
  function semOQueFoiExcluido(tabela, dados) {
    const saida = { ...dados };
    for (const [mae, { ficam = [] }] of Object.entries(AO_EXCLUIR)) {
      for (const [filha, coluna] of ficam) {
        if (filha !== tabela || saida[coluna] == null) continue;
        // Criado de novo com o mesmo número (a aprovação refeita recria o tratamento), ele existe: vale a última escrita.
        const ultima = db.prepare('SELECT op FROM sync_outbox WHERE tabela = ? AND linha_id = ? ORDER BY seq DESC LIMIT 1').get(mae, String(saida[coluna]));
        if (ultima?.op === 'delete') saida[coluna] = null;
      }
    }
    return saida;
  }

  const criarLinha = (tabela, dados) => {
    const t = def(tabela);
    const agora = agoraISO();
    const entrada = semOQueFoiExcluido(tabela, dados);
    let id = entrada[t.pk];
    if (id == null) {
      id = novoId(tabela, tagMaquina);
      // Relógio que voltou atrás ou programa reaberto no mesmo segundo: um id
      // já usado nunca é reaproveitado (a linha nova tomaria o lugar da antiga).
      while (t.pkTipo !== 'uuid' && idEmUso(tabela, id)) id = novoId(tabela, tagMaquina);
    } else if (obter(tabela, id)) {
      // Como no site: incluir de novo o que já existe é erro, não uma segunda gravação.
      throw recusa(`Já existe em ${tabela}: ${id}`, 409, '23505');
    }
    entrada[t.pk] = id;
    if ('created_at' in t.colunas && entrada.created_at == null) entrada.created_at = agora;
    if ('updated_at' in t.colunas) entrada.updated_at = agora;
    if ('criado_em' in t.colunas && entrada.criado_em == null) entrada.criado_em = agora;
    porLinha(tabela, paraLinha(tabela, entrada));
    return obter(tabela, id);
  };

  const atualizarLinha = (tabela, id, dados) => {
    const t = def(tabela);
    const linha = paraLinha(tabela, dados);
    if ('updated_at' in t.colunas) linha.updated_at = agoraISO();
    const colunas = Object.keys(linha).filter((c) => c !== t.pk);
    db.prepare(`UPDATE "${tabela}" SET ${colunas.map((c) => `"${c}" = ?`).join(', ')} WHERE "${t.pk}" = ?`)
      .run(...colunas.map((c) => linha[c]), paraBanco(t.colunas[t.pk], id));
    // Relê a linha inteira. Montar a resposta a partir de `paraApi(linha)`
    // devolvia `null` em toda coluna que não estava sendo alterada — inclusive
    // o id —, e era esse objeto que ia para a tela e para a fila de envio.
    return obter(tabela, id);
  };

  const removerLinha = (tabela, id) => {
    const t = def(tabela);
    const atual = obter(tabela, id);
    if (!atual) return null;
    db.prepare(`DELETE FROM "${tabela}" WHERE "${t.pk}" = ?`).run(paraBanco(t.colunas[t.pk], id));
    return atual;
  };

  /**
   * Ponto único de escrita. Sempre dentro de uma transação que grava a linha
   * e a entrada da outbox juntas.
   */
  const gravar = db.transaction((tabela, operacao, dadosDaTela, id) => {
    const t = def(tabela);
    const dados = dadosDaTela || {};
    let linhaId = id ?? dados[t.pk];
    // Antes de gravar: depois, o `updated_at` da linha já é a hora deste PC.
    const anterior = linhaId != null ? obter(tabela, linhaId) : null;
    const base = linhaId != null ? baseDaEscrita(tabela, linhaId, anterior) : null;

    if (operacao === 'delete') {
      if (linhaId == null) throw new Error('Excluir exige id.');
      if (!anterior) return null;
      removerLinha(tabela, linhaId);
      linhaId = anterior[t.pk];
      const agora = agoraISO();
      // Túmulo local: impede que esta máquina "ressuscite" a linha ao aplicar
      // um pull antigo de outra máquina.
      registrarTumulo(tabela, linhaId, agora);
      // A linha vai junto: se a nuvem recusar, a pessoa precisa saber o que voltou.
      enfileirar({ tabela, linhaId, clinicaId: clinicDa(tabela, anterior), op: 'delete', payload: JSON.stringify(anterior), updatedAt: agora, base });
      soltar(tabela, linhaId);
      return anterior;
    }

    avisarColunaDesconhecida(tabela, dados);
    if (operacao === 'update' || (operacao === 'upsert' && anterior)) {
      if (linhaId == null) throw new Error('Atualizar exige id.');
      if (!anterior) return null;
      // Gravar o que já estava lá não é edição: não carimba, não enfileira e não disputa com ninguém.
      const depois = paraApi(tabela, { ...paraLinha(tabela, anterior), ...paraLinha(tabela, dados) });
      const mudancas = mudancasDe(t, anterior, depois, Object.keys(dados));
      if (!Object.keys(mudancas).length) return anterior;
      const linha = atualizarLinha(tabela, linhaId, Object.fromEntries(Object.keys(mudancas).map((c) => [c, depois[c]])));
      const recusada = refazerInclusaoRecusada(tabela, linhaId);
      if (recusada) enfileirarInclusao(tabela, linha, recusada);
      else {
        const clinicaId = clinicDa(tabela, linha);
        const autor = autorDe(clinicaId);
        enfileirar({
          tabela, linhaId, clinicaId, op: 'update', payload: JSON.stringify(linha), updatedAt: linha.updated_at || agoraISO(), base, autor,
          mudancas: somarAoRecusado(tabela, linhaId, autor, mudancas, base),
        });
      }
      opcoes.aoGravar?.(tabela, mudancas);
      return linha;
    }
    if (operacao !== 'insert' && operacao !== 'upsert') throw new Error(`Operação inválida: ${operacao}`);

    const linha = criarLinha(tabela, linhaId == null ? dados : { ...dados, [t.pk]: linhaId });
    enfileirarInclusao(tabela, linha);
    return linha;
  });

  /**
   * A inclusão desta linha foi recusada pela nuvem e a pessoa acabou de corrigi-la: a recusa sai da
   * lista e a linha vai de novo, inteira. Mandar só a correção não acharia o que corrigir.
   */
  function refazerInclusaoRecusada(tabela, linhaId) {
    const recusadas = db.prepare(`SELECT id, operacao FROM sync_conflitos
      WHERE tabela = ? AND linha_id = ? AND resolucao = 'recusado' AND resolvido_em IS NULL AND operacao IS NOT NULL`)
      .all(tabela, String(linhaId)).filter((c) => JSON.parse(c.operacao).op === 'insert');
    for (const { id } of recusadas) encerrarConflito(id, 'corrigido');
    return recusadas.length ? { recriada: recusadas.some((c) => JSON.parse(c.operacao).recriada) } : null;
  }

  /** O que a nuvem recusou neste registro e espera decisão, do mais novo para o mais velho. */
  const recusasDe = (tabela, linhaId) => db.prepare(`SELECT id, motivo, operacao, usuario_id FROM sync_conflitos
    WHERE tabela = ? AND linha_id = ? AND resolucao = 'recusado' AND resolvido_em IS NULL AND operacao IS NOT NULL ORDER BY id DESC`)
    .all(tabela, String(linhaId)).map((c) => ({ ...c, operacao: JSON.parse(c.operacao) }));
  const edicoesRecusadas = (tabela, linhaId, usuarioId) => recusasDe(tabela, linhaId).filter((c) => c.usuario_id === (usuarioId ?? null));

  /**
   * O que foi recusado ainda está na linha daqui? Só enquanto ela for a versão da nuvem de que a edição partiu (`base`).
   * Chegou outra, a linha é a de lá: valor igual ao recusado foi outra pessoa que escreveu, e não se desfaz.
   */
  const aindaNaLinha = (operacao, base) => operacao.base == null || instante(operacao.base) === instante(base);

  /**
   * A linha sem o que foi recusado e espera decisão, nas colunas JSON. Elas sobem inteiras, e o que a pessoa ainda pode
   * descartar não vai de carona na edição seguinte (que parte da versão `base`).
   */
  function semOQueFoiRecusado(tabela, linhaId, linha, base) {
    const saida = { ...linha };
    for (const { operacao } of recusasDe(tabela, linhaId)) {
      if (!aindaNaLinha(operacao, base)) continue;
      for (const [coluna, m] of Object.entries(operacao.mudancas ?? {})) if (m.json && saida[coluna] != null) saida[coluna] = desfazerSoIsto(saida[coluna], m.json);
    }
    return saida;
  }

  /**
   * Uma edição recusada e outra, mais nova, no mesmo pedaço do registro: valem como uma só, de como estava na nuvem até
   * como ficou agora. Devolve a nova já somada e o `resto` da recusada; `null` quando não se tocam. Em tabela que decide
   * a edição inteira (receber um débito muda situação, data e forma), ela vai toda. Com a recusada já fora da linha
   * (`naLinha`), a nova partiu do que a nuvem tem: vale só ela.
   */
  function somarEdicao(tabela, recusada, nova, naLinha = true) {
    const { juntas, resto } = dividir(recusada, nova);
    if (!Object.keys(juntas).length) return null;
    const { porCampo } = def(tabela);
    return { mudancas: naLinha ? juntar(soOQueContinua(porCampo ? juntas : recusada, nova), nova) : nova, resto: porCampo ? resto : {} };
  }

  /** O item da lista fica só com o que a pessoa não refez; sem nada, sai dela. */
  function deixarNaLista(c, mudancas) {
    if (Object.keys(mudancas).length) db.prepare('UPDATE sync_conflitos SET operacao = ? WHERE id = ?').run(JSON.stringify({ ...c.operacao, mudancas }), c.id);
    else encerrarConflito(c.id, 'superado');
  }

  /**
   * A pessoa mexeu de novo no campo que a nuvem tinha recusado: a recusa dele sai da lista, e a edição passa a partir do
   * que a nuvem tem. Dois itens do mesmo campo deixariam a ordem da lista escolher o valor que fica.
   */
  function somarAoRecusado(tabela, linhaId, autor, novas, base) {
    let mudancas = novas;
    for (const c of edicoesRecusadas(tabela, linhaId, autor)) {
      const soma = c.operacao.op === 'update' && c.operacao.mudancas && somarEdicao(tabela, c.operacao.mudancas, mudancas, aindaNaLinha(c.operacao, base));
      if (!soma) continue;
      mudancas = soma.mudancas;
      deixarNaLista(c, soma.resto);
    }
    return mudancas;
  }

  /** A nuvem aceitaria isto de quem está aqui (`grava`, em esquema.cjs)? Sem saber o acesso da pessoa, quem diz é ela, depois. */
  function conferirQuemGrava(tabela, op, linha) {
    const { grava, clinicaCol } = def(tabela);
    const minhas = grava && op !== 'delete' && clinicasDaPessoa();
    if (!minhas) return;
    const pode = (clinica, modulos) => clinica != null && Boolean(minhas[clinica]?.some((m) => m === '*' || modulos.includes(m)));
    const doPaciente = obter('pacientes', linha.paciente_id ?? null)?.clinica_id;
    if (pode(linha[clinicaCol], grava.clinica) || pode(doPaciente, grava.paciente)) return;
    throw recusa('Seu acesso não permite lançar nem mudar cobrança deste paciente. Peça a quem cuida da ficha ou do Financeiro.', 403, 'P0001');
  }

  /**
   * Um pedido da tela, inteiro ou nada: uma linha, uma lista, ou todas as que batem com o filtro.
   * A busca e a gravação correm juntas, então "só se ainda estiver pendente" vale de verdade: nem a
   * sincronização consegue mudar a linha no meio.
   */
  const gravarPedido = db.transaction(({ tabela, op, dados, id = null, filtros = [], chaves = [], ignorarRepetidos = false, daPessoa = false }) => {
    const t = def(tabela);
    const lista = Array.isArray(dados) ? dados : [dados || {}];
    if (op === 'update' || op === 'delete') {
      if (id == null && !filtros.length) throw recusa(`Mudança sem filtro em ${tabela}`, 400, '21000');
      const alvo = id == null ? filtros : [{ col: t.pk, op: 'eq', valor: id }];
      const feitas = consultar(tabela, { filtros: alvo, daPessoa }).map((linha) => {
        if (daPessoa) conferirQuemGrava(tabela, op, linha);
        return gravar(tabela, op, lista[0], linha[t.pk]);
      });
      return id == null ? feitas : feitas[0] ?? null;
    }
    const feitas = lista.map((item) => {
      if (daPessoa) conferirQuemGrava(tabela, op, item);
      if (op === 'insert') return gravar(tabela, 'insert', item);
      const busca = chaves.length ? chaves.map((col) => ({ col, op: 'eq', valor: item[col] ?? null })) : null;
      const existente = busca ? consultar(tabela, { filtros: busca, limite: 1 })[0] : item[t.pk] != null && obter(tabela, item[t.pk]);
      if (!existente) return gravar(tabela, 'insert', item);
      return ignorarRepetidos ? null : gravar(tabela, 'update', item, existente[t.pk]);
    }).filter(Boolean);
    return Array.isArray(dados) ? feitas : feitas[0] ?? null;
  });

  /**
   * Várias gravações, tudo ou nada. `esperado`: colunas que a linha ainda precisa ter; se alguém
   * mexeu no meio, nada é gravado.
   */
  const gravarLote = db.transaction((operacoes) => operacoes.map(({ tabela, op, id, dados, esperado }) => {
    // Editar o que já saiu daqui deixaria o lote pela metade sem ninguém saber.
    const atual = esperado || op === 'update' ? obter(tabela, id) : null;
    const mudou = (esperado || op === 'update') && (!atual
      || Object.entries(esperado || {}).some(([coluna, valor]) => !igual(atual[coluna] ?? null, comoLido(def(tabela), coluna, valor))));
    if (mudou) throw recusa('Isto mudou em outra tela. Atualize e confira.', 409, 'P0001');
    conferirQuemGrava(tabela, op, { ...dados, ...atual });
    return gravar(tabela, op || 'insert', dados, id);
  }));

  // ------------------------------------------------------------- túmulos
  const registrarTumulo = (tabela, linhaId, quando) => {
    db.prepare(`
      INSERT INTO sync_tombstones (tabela, linha_id, excluido_em) VALUES (?, ?, ?)
      ON CONFLICT(tabela, linha_id) DO UPDATE SET excluido_em = MAX(excluido_em, excluded.excluido_em)
    `).run(String(tabela), String(linhaId), String(quando || agoraISO()));
  };

  const tumuloDe = (tabela, linhaId) => db
    .prepare('SELECT excluido_em FROM sync_tombstones WHERE tabela = ? AND linha_id = ?')
    .get(String(tabela), String(linhaId))?.excluido_em || null;

  const removerTumulo = (tabela, linhaId) => {
    db.prepare('DELETE FROM sync_tombstones WHERE tabela = ? AND linha_id = ?').run(String(tabela), String(linhaId));
  };

  /**
   * Uma edição não traz estes de volta. A exclusão do paciente e do orçamento leva o que eles têm dentro (o prontuário, os
   * procedimentos). O débito ninguém exclui: ele foi para outra unidade com o paciente, ou saiu com ele.
   */
  const NAO_RENASCE = new Set(['pacientes', 'orcamentos', 'paciente_debitos']);

  /** O que uma parte paga leva da cobrança de onde saiu, como em receberDebitoPorId (lib/recebimentoAgendamento.ts). */
  const DA_PARTE_PAGA = [
    'paciente_id', 'clinica_id', 'descricao', 'valor', 'data_pagamento', 'valor_liquido', 'taxa_id', 'taxa_nome', 'taxa_percentual', 'formas', 'forma_pagamento',
    'orcamento_id', 'tratamento_id', 'agendamento_id', 'profissional_id', 'vencimento', 'parcela', 'parcelas',
  ];

  /**
   * O que se recebeu aqui de uma cobrança que, sem ninguém deste computador saber, já estava em outro lugar. O dinheiro entrou
   * nesta unidade: segue como parte paga dela, como quando se recebe só um pedaço, e o banco abate do que falta lá. Sem isto o
   * paciente pagaria duas vezes. O que não couber ele recusa com a frase, e a pessoa vê na lista.
   */
  function recebidoViraParte(conta, origem, autor) {
    const parte = criarLinha('paciente_debitos', { ...Object.fromEntries(DA_PARTE_PAGA.map((c) => [c, conta[c] ?? null])), status: 'pago', origem_debito_id: origem });
    enfileirarInclusao('paciente_debitos', parte, { autor });
  }

  /** O que esperava subir de um débito que saiu daqui já tem para onde ir? A conta do que falta é do banco, e o recebimento segue à parte. */
  function debitoResolvido(debito, itens) {
    const recebeu = debito.status === 'pago' && itens.findLast((i) => i.mudancas?.status?.para === 'pago');
    if (recebeu) recebidoViraParte(debito, debito.id, recebeu.usuario_id);
    return Boolean(recebeu) || itens.every((i) => i.op === 'update' && i.mudancas && Object.keys(i.mudancas).every((c) => c === 'valor' || c === 'valor_original'));
  }

  /**
   * Exclusão vinda de outra máquina. Se a linha local foi editada DEPOIS dela, a
   * edição é mais nova e prevalece (a disputa aparece na tela). Caso contrário, apaga.
   * Nas de NAO_RENASCE a exclusão vale, e a edição fica na lista para a pessoa decidir.
   */
  const aplicarTumulo = db.transaction((tabela, linhaId, quando, { horaDaEdicao = instante } = {}) => {
    const t = def(tabela);
    const itens = juntarFila(tabela, linhaId);
    // A daqui ainda não nasceu na nuvem: o que foi excluído lá é outro registro, que teve o mesmo número.
    if (t.pkTipo === 'inteiro' && itens[0]?.op === 'insert' && !itens[0].na_hora_da_nuvem) return { apagou: false, motivo: 'outro-registro' };
    // Só é disputa quando havia trabalho local ainda não enviado. Exclusão
    // feita em outro computador sobre uma linha intocada aqui é o caso normal
    // e não pede decisão de ninguém.
    const editada = itens.length > 0;
    const naTabela = obter(tabela, linhaId);
    // A linha pode ter saído daqui com quem usou o computador no meio: a edição que ficou na fila tem o texto.
    const escrita = itens.findLast((i) => i.op !== 'delete' && i.payload);
    const local = naTabela ?? (escrita ? JSON.parse(escrita.payload) : null);
    const quandoMs = instante(quando);
    // Exclusão de antes da versão que este computador conhece: a linha voltou depois dela (o paciente mudou de unidade).
    // Se a pessoa a excluiu de novo aqui, a exclusão que espera na fila é outra e ainda precisa subir.
    const conhecidaMs = instante(editada ? itens[0].base : local?.updated_at);
    if (conhecidaMs != null && quandoMs != null && conhecidaMs > quandoMs) return { apagou: false, motivo: 'exclusao-antiga' };

    const disputa = (escolhido) => registrarConflito({
      tabela,
      linhaId,
      clinicaId: local[t.clinicaCol || 'clinica_id'] ?? itens[0].clinica_id,
      versaoLocal: local,
      versaoRemota: null,
      escolhido,
      usuarioId: itens.at(-1).usuario_id,
    });

    // O `updated_at` da linha é o do servidor; a hora de uma edição daqui é a que a fila guardou.
    const localMs = editada ? Math.max(...itens.map((i) => horaDaEdicao(i.updated_at) ?? 0)) : instante(local?.updated_at);
    if (local && localMs != null && quandoMs != null && localMs > quandoMs && !(editada && NAO_RENASCE.has(tabela) && itens[0].op !== 'insert')) {
      // Quem já ia nascer de novo (a pessoa escolheu manter) segue o caminho dela.
      if (editada && itens[0].op !== 'insert') {
        disputa('local');
        // Lá a linha não existe mais: a edição sozinha não acharia o que mudar.
        descartarPendencias(tabela, linhaId);
        if (!naTabela) porLinha(tabela, paraLinha(tabela, local));
        enfileirarInclusao(tabela, local, { autor: itens.at(-1).usuario_id, recriada: true });
      }
      return { apagou: false, motivo: 'edicao-local-mais-nova' };
    }
    if (local && editada && !(tabela === 'paciente_debitos' && debitoResolvido(local, itens))) disputa('remoto');
    removerLinha(tabela, linhaId);
    apagarFilhas(tabela, linhaId, { guardar: true });
    soltar(tabela, linhaId);
    // Fica a hora da nuvem. A que uma exclusão daqui tinha posto é a deste computador: adiantado, ele esconderia o
    // registro que alguém trouxe de volta.
    removerTumulo(tabela, linhaId);
    registrarTumulo(tabela, linhaId, quando);
    // Escrita local pendente para essa linha perdeu: sai da fila, mas a
    // versão ficou guardada na disputa.
    descartarPendencias(tabela, linhaId);
    return { apagou: Boolean(naTabela), motivo: 'excluido' };
  });

  /**
   * O que ainda vai subir (ou foi recusado e espera decisão) e apontava para a linha excluída segue sem ela. As outras
   * linhas não mudam aqui: é a nuvem que as solta quando aceita a exclusão, e a versão nova delas desce.
   */
  function soltar(tabela, linhaId) {
    for (const [filha, coluna] of AO_EXCLUIR[tabela]?.ficam || []) {
      const { pk } = def(filha);
      for (const id of trocarNoQueEspera(filha, coluna, linhaId, null)) db.prepare(`UPDATE "${filha}" SET "${coluna}" = NULL WHERE "${pk}" = ? AND "${coluna}" = ?`).run(id, linhaId);
    }
  }

  /**
   * O aviso de exclusão das linhas que só existem dentro de outra nem sempre chega
   * aos outros computadores: elas saem junto com a linha-mãe (`saem`, em esquema.cjs).
   *
   * `sai`: quais das escritas delas que ainda não subiram também saem. `guardar`: o que
   * sai da fila vai para a lista da pessoa, com o texto, em vez de sumir.
   */
  function apagarFilhas(tabela, linhaId, { sai = () => true, guardar = false } = {}) {
    const descartadas = [];
    for (const [filha, fk] of AO_EXCLUIR[tabela]?.saem || []) {
      const { pk, colunas } = def(filha);
      const ids = db.prepare(`SELECT "${pk}" AS id FROM "${filha}" WHERE "${fk}" = ?`).all(paraBanco(colunas[fk], linhaId)).map((l) => l.id);
      for (const id of ids) {
        for (const item of juntarFila(filha, id).filter(sai)) {
          descartadas.push(filha);
          if (guardar && item.op !== 'delete') {
            registrarConflito({
              tabela: filha, linhaId: id, clinicaId: item.clinica_id, versaoLocal: JSON.parse(item.payload), versaoRemota: null, escolhido: 'local',
              resolucao: 'recusado', motivo: 'vinculo', operacao: { op: 'insert' }, usuarioId: item.usuario_id,
            });
          }
          removerOutbox([item.seq]);
        }
        removerRemoto(filha, id);
      }
    }
    return descartadas;
  }

  /** Aplicar uma linha vinda da nuvem (não gera outbox). */
  const aplicarRemoto = db.transaction((tabela, linha) => {
    const t = def(tabela);
    const copia = { ...linha };
    if (copia[t.pk] == null) return null;

    // Nunca ressuscita o que já foi excluído (aqui ou em outra máquina).
    const tumulo = tumuloDe(tabela, copia[t.pk]);
    if (tumulo) {
      const linhaMs = instante(copia.updated_at);
      const tumuloMs = instante(tumulo);
      if (linhaMs == null || tumuloMs == null || linhaMs <= tumuloMs) return null;
    }
    if ('updated_at' in t.colunas && copia.updated_at == null) copia.updated_at = agoraISO();
    const fisica = paraLinha(tabela, copia);
    porLinha(tabela, fisica);
    return paraApi(tabela, fisica);
  });

  const removerRemoto = (tabela, id) => {
    const t = def(tabela);
    db.prepare(`DELETE FROM "${tabela}" WHERE "${t.pk}" = ?`).run(paraBanco(t.colunas[t.pk], id));
  };

  // ------------------------------------------------------------------ meta
  const obterMeta = (chave) => {
    const linha = db.prepare('SELECT valor FROM sync_meta WHERE chave = ?').get(String(chave));
    return linha ? linha.valor : null;
  };
  const definirMeta = (chave, valor) => {
    if (valor === null || valor === undefined) {
      db.prepare('DELETE FROM sync_meta WHERE chave = ?').run(String(chave));
      return;
    }
    db.prepare(`
      INSERT INTO sync_meta (chave, valor) VALUES (?, ?)
      ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor
    `).run(String(chave), String(valor));
  };

  /**
   * Posição do pull: carimbo E chave da última linha lida.
   *
   * Só o carimbo não basta, porque muitas linhas podem ter o mesmo (todas as
   * que já existiam quando a coluna `updated_at` foi criada, por exemplo).
   *
   * Cada pessoa tem a sua: a dentista não pode pular a evolução que desceu
   * enquanto a recepção, que não a enxerga, usava este computador.
   */
  const obterPosicao = (tabela) => {
    const linha = db.prepare('SELECT cursor, posicao FROM sync_posicoes WHERE usuario = ? AND tabela = ?').get(usuarioAtual() || '', String(tabela));
    if (!linha || !linha.cursor) return null;
    try {
      const posicao = linha.posicao ? JSON.parse(linha.posicao) : null;
      if (posicao && posicao.t === linha.cursor && posicao.id != null) return { t: posicao.t, id: posicao.id };
    } catch {
      /* posição ilegível: vale o cursor */
    }
    return { t: linha.cursor, id: null };
  };
  const definirPosicao = (tabela, posicao) => {
    db.prepare(`
      INSERT INTO sync_posicoes (usuario, tabela, cursor, posicao) VALUES (?, ?, ?, ?)
      ON CONFLICT(usuario, tabela) DO UPDATE SET cursor = excluded.cursor, posicao = excluded.posicao
    `).run(usuarioAtual() || '', String(tabela), String(posicao.t), JSON.stringify({ t: String(posicao.t), id: posicao.id }));
  };
  /** A pessoa que está aqui volta a ler do começo: todas as tabelas, ou só as informadas. */
  const limparPosicoes = (tabelas = null) => {
    if (!tabelas) db.prepare('DELETE FROM sync_posicoes WHERE usuario = ?').run(usuarioAtual() || '');
    else for (const tabela of tabelas) db.prepare('DELETE FROM sync_posicoes WHERE usuario = ? AND tabela = ?').run(usuarioAtual() || '', tabela);
  };
  const esquecerPosicoesDosOutros = (tabelas) => {
    for (const tabela of tabelas) db.prepare('DELETE FROM sync_posicoes WHERE usuario <> ? AND tabela = ?').run(usuarioAtual() || '', tabela);
  };

  // --------------------------------------------------------------- outbox
  const removerOutbox = (seqs) => {
    if (!seqs.length) return;
    const stmt = db.prepare('DELETE FROM sync_outbox WHERE seq = ?');
    const remover = db.transaction((lista) => lista.forEach((seq) => stmt.run(seq)));
    remover(seqs);
  };

  const marcarErroOutbox = (seq, erro) => {
    db.prepare('UPDATE sync_outbox SET tentativas = tentativas + 1, ultimo_erro = ? WHERE seq = ?')
      .run(String(erro || '').slice(0, 500), seq);
  };

  /**
   * A inclusão está saindo daqui: a resposta pode se perder, e a linha já existir lá. A data de criação fica guardada
   * como foi, na hora da nuvem: é por ela que se reconhece a própria linha.
   */
  const marcarSaida = (item, payload) => db.prepare('UPDATE sync_outbox SET enviado = 1, payload = ?, na_hora_da_nuvem = COALESCE(na_hora_da_nuvem, ?) WHERE seq = ?')
    .run(JSON.stringify(payload), JA_SAIU, item.seq);
  /** O banco da nuvem respondeu que não a aceitou: nada nasceu lá. */
  const marcarNaoNasceu = (seq) => db.prepare('UPDATE sync_outbox SET enviado = NULL WHERE seq = ?').run(seq);
  /** Só quem escreveu consegue enviar isto. */
  const esperarAutor = (seq) => db.prepare('UPDATE sync_outbox SET espera_autor = 1 WHERE seq = ?').run(seq);
  /** Algum destes registros foi criado aqui e ainda não está na nuvem (na fila, ou recusado à espera de decisão)? */
  const esperaNascer = (ids) => Boolean(db.prepare(`
    SELECT 1 FROM sync_outbox WHERE op = 'insert' AND linha_id IN (SELECT value FROM json_each(@ids))
    UNION ALL
    SELECT 1 FROM sync_conflitos WHERE resolucao = 'recusado' AND resolvido_em IS NULL AND json_extract(operacao, '$.op') = 'insert' AND linha_id IN (SELECT value FROM json_each(@ids))
    LIMIT 1
  `).get({ ids: JSON.stringify(ids.map(String)) }));

  /** As inclusões desta tabela que a nuvem recusou e esperam decisão, como se ainda estivessem na fila: a linha continua na tela. */
  const inclusoesRecusadas = (tabela) => db.prepare(`SELECT linha_id, versao_local, operacao FROM sync_conflitos
    WHERE tabela = ? AND resolucao = 'recusado' AND resolvido_em IS NULL AND json_extract(operacao, '$.op') = 'insert'`).all(tabela)
    .map((c) => ({ linha_id: c.linha_id, op: 'insert', payload: c.versao_local, na_hora_da_nuvem: JSON.parse(c.operacao).recriada ? VEIO_DE_LA : null }));

  const contarOutbox = () => Number(db.prepare('SELECT COUNT(*) AS total FROM sync_outbox').get()?.total || 0);

  /** A fila sem o conteúdo das linhas (`arquivo`: o que a linha do documento espera subir antes; `aprova`: põe o orçamento em aprovado). */
  const listarOutbox = () => db.prepare(`
    SELECT seq, COALESCE(vez, seq) AS vez, tabela, linha_id, clinica_id, usuario_id, espera_autor, op,
           CASE WHEN tabela = 'paciente_documentos' AND op = 'insert' THEN json_extract(payload, '$.storage_path') END AS arquivo,
           CASE WHEN tabela = 'orcamentos' AND op = 'update' THEN json_extract(mudancas, '$.status.para') = 'aprovado' END AS aprova
    FROM sync_outbox ORDER BY seq ASC
  `).all();

  /** Há na fila algo desta tabela que aponta para esta linha? */
  const filaApontaPara = (tabela, coluna, linhaId) => Boolean(
    db.prepare("SELECT 1 FROM sync_outbox WHERE tabela = ? AND CAST(json_extract(payload, '$.' || ?) AS TEXT) = ? LIMIT 1").get(tabela, coluna, String(linhaId)),
  );

  /** Existe alteração local pendente para esta linha? */
  const temPendencia = (tabela, linhaId) => Boolean(
    db.prepare('SELECT 1 FROM sync_outbox WHERE tabela = ? AND linha_id = ? LIMIT 1')
      .get(tabela, String(linhaId)),
  );

  /** As escritas da linha que ainda não subiram, da mais antiga para a mais nova. */
  const pendenciasDe = (tabela, linhaId) => db
    .prepare('SELECT seq, op, payload, updated_at, base FROM sync_outbox WHERE tabela = ? AND linha_id = ? ORDER BY seq ASC')
    .all(tabela, String(linhaId));

  /**
   * As escritas feitas depois de `depoisDe` passam a se apoiar nesta versão da nuvem. As de antes
   * continuam na delas: partiram de outra, e só a mescla sabe pôr uma por cima da outra.
   */
  const definirBaseDaPendencia = (tabela, linhaId, base, depoisDe = 0) => {
    db.prepare('UPDATE sync_outbox SET base = ? WHERE tabela = ? AND linha_id = ? AND seq > ?')
      .run(base == null ? null : String(base), tabela, String(linhaId), depoisDe);
  };

  const descartarPendencias = (tabela, linhaId) => {
    db.prepare('DELETE FROM sync_outbox WHERE tabela = ? AND linha_id = ?').run(tabela, String(linhaId));
  };

  /** O que esta escrita fez com a situação de um registro desta tabela, ou `null`. */
  const situacaoEm = (tabela, e) => (e.tabela === tabela && e.op === 'update' && e.mudancas ? JSON.parse(e.mudancas).status : null);

  /** A escrita `e` sobe à parte das que vieram antes dela? */
  function sobeAParte(antes, e) {
    // Cada pessoa sobe com o que o banco deixa ela fazer.
    if (antes[0].usuario_id !== e.usuario_id) return true;
    // A inclusão que já saiu daqui sem resposta pode ter chegado, e o que veio depois continua sendo edição.
    if (antes[0].op === 'insert' && antes[0].enviado && e.op === 'update') return true;
    // Excluída e criada de novo com a mesma chave: somadas, a nuvem ficaria com a linha velha.
    if (antes.at(-1).op === 'delete' && e.op === 'insert') return true;
    // Débito recebido não se divide nem se parcela, e a parte de um débito não nasce com um parcelamento que não é o dele: o
    // recebimento que a nuvem já tem, desfeito aqui, e a parte criada aqui sobem antes da divisão. O que foi recebido e
    // desfeito sem ter subido se anula e vai junto: a divisão sozinha chegaria antes das partes dela.
    const divisao = e.tabela === 'paciente_debitos' && e.mudancas ? JSON.parse(e.mudancas) : {};
    const recebidoLa = antes[0].op === 'update' && antes.map((a) => situacaoEm('paciente_debitos', a)).find(Boolean)?.de === 'pago';
    if (recebidoLa && ('valor_original' in divisao || 'parcelas' in divisao)) return true;
    if ('parcelas' in divisao && antes[0].op === 'insert' && JSON.parse(antes[0].payload).origem_debito_id != null) return true;
    // Do orçamento aprovado o banco só aceita que a aprovação seja desfeita, e aprovar vem depois de gravar os itens.
    return situacaoEm('orcamentos', antes.at(-1))?.de === 'aprovado' || situacaoEm('orcamentos', e)?.para === 'aprovado';
  }

  /** As escritas de uma linha que ainda não subiram, já somadas, da mais antiga para a mais nova. Quase sempre é uma só. */
  const juntarFila = db.transaction((tabela, linhaId) => {
    const grupos = [];
    for (const e of db.prepare('SELECT * FROM sync_outbox WHERE tabela = ? AND linha_id = ? ORDER BY seq ASC').all(tabela, String(linhaId))) {
      const ultimo = grupos.at(-1);
      if (!ultimo || sobeAParte(ultimo, e)) grupos.push([e]);
      else ultimo.push(e);
    }
    return grupos.map(somarEscritas);
  });

  /** Várias escritas seguidas viram uma: fica a entrada mais nova, com a base da mais antiga. */
  function somarEscritas(entradas) {
    const ultima = entradas.at(-1);
    const ler = (e) => (e.mudancas ? JSON.parse(e.mudancas) : null);
    if (entradas.length === 1) return { ...ultima, mudancas: ler(ultima) };
    let op = null;
    let mudancas = null;
    for (const e of entradas) {
      if (e.op !== 'update') {
        op = e.op;
        mudancas = null;
        continue;
      }
      // Edição de linha que ainda vai nascer: a inclusão já leva o estado final.
      if (op === 'insert') continue;
      // Entrada de versão antiga do programa (sem a lista do que mudou): a linha inteira vai.
      const desta = ler(e);
      if (op === null) mudancas = desta;
      else mudancas = desta && mudancas ? juntar(mudancas, desta) : null;
      op = 'update';
    }
    const [primeira] = entradas;
    // Criada e excluída aqui antes de sair: a nuvem nunca soube dela.
    const nuncaSaiu = op === 'delete' && (primeira.nunca_saiu || (primeira.op === 'insert' && !primeira.na_hora_da_nuvem)) ? 1 : null;
    // A inclusão já tinha saído (ou a linha veio de lá): é pela data com que ela foi que se reconhece a linha na nuvem.
    const saiu = op !== 'update' && primeira.op === 'insert' && primeira.na_hora_da_nuvem;
    const criacao = Object.entries(saiu ? JSON.parse(primeira.payload) : {}).filter(([coluna]) => CRIACAO.includes(coluna));
    const payload = criacao.length ? JSON.stringify({ ...JSON.parse(ultima.payload), ...Object.fromEntries(criacao) }) : ultima.payload;
    const soma = {
      op, base: primeira.base, payload, nunca_saiu: nuncaSaiu, na_hora_da_nuvem: saiu ? primeira.na_hora_da_nuvem : ultima.na_hora_da_nuvem, vez: primeira.vez ?? primeira.seq,
    };
    db.prepare('UPDATE sync_outbox SET op = @op, mudancas = @mudancas, base = @base, payload = @payload, nunca_saiu = @nunca_saiu, na_hora_da_nuvem = @na_hora_da_nuvem, vez = @vez WHERE seq = @seq')
      .run({ ...soma, mudancas: mudancas ? JSON.stringify(mudancas) : null, seq: ultima.seq });
    removerOutbox(entradas.slice(0, -1).map((e) => e.seq));
    return { ...ultima, ...soma, mudancas };
  }

  /**
   * Orçamento aprovado de um lado só. A aprovação criou a cobrança e os tratamentos: contra outra situação vale ela por ora
   * (`aprovou`), seja daqui ou de lá, e quem escolhe a recusa é a pessoa, na lista (`tirarAprovacao`). `outroValor`: aprovado
   * aqui por um valor que a nuvem já tinha mudado. A cobrança nasceu com o de antes, e quem aprova precisa ver o de agora.
   */
  function aprovacaoNaMescla(item, atual) {
    const situacao = item.mudancas.status;
    const daqui = situacao?.para === 'aprovado' && atual.status !== 'aprovado';
    const deLa = Boolean(situacao) && situacao.de !== 'aprovado' && situacao.para !== 'aprovado' && atual.status === 'aprovado';
    return { situacao, aprovou: daqui || deLa, outroValor: daqui && !igual(JSON.parse(item.payload).valor_total, atual.valor_total) };
  }

  /** A aprovação feita aqui não vale para o orçamento de agora. Aprovar cria a cobrança e os tratamentos: quem faz isso é a tela dele, e não esta lista. */
  const avisarQueNaoAprovou = (daqui, atual, usuarioId) => registrarConflito({
    tabela: 'orcamentos', linhaId: atual.id, clinicaId: atual.clinica_id, versaoLocal: daqui, versaoRemota: atual, escolhido: 'remoto', resolucao: 'aviso', motivo: 'orcamento_mudou', usuarioId,
  });

  /** As colunas em que a consulta guarda o próprio dinheiro. */
  const PAGAMENTO = ['status', 'data_pagamento', 'valor_bruto', 'valor_liquido', 'taxa_id', 'taxa_nome', 'taxa_percentual', 'formas'];

  /**
   * O que resta desta edição quando, na nuvem, o valor da consulta já mora em Débitos (recebida em parte, parcelada, cobrança que
   * foi para outra unidade): lá ela não guarda mais dinheiro. O que entrou inteiro aqui segue como parte paga daquela cobrança,
   * que o banco acha pela consulta. "Ficou em aberto" não muda nada: em Débitos já está.
   */
  function semOPagamentoDaConsulta(item, atual) {
    const { status, valor_liquido: liquido } = item.mudancas;
    const emDebitos = atual.status === 'concluido' && atual.valor_liquido === 0 && Number(atual.valor_final ?? atual.valor) > 0;
    const recebeu = status?.para === 'concluido' && Number(liquido?.para) > 0;
    // Partiu de lá (líquido zero): quem reabriu cancelou a cobrança antes, e o que ela pôs na consulta é o que vale.
    if (!emDebitos || liquido?.de === 0 || !(recebeu || status?.para === 'fiado')) return item.mudancas;
    if (recebeu) {
      const consulta = JSON.parse(item.payload);
      const conta = { ...consulta, agendamento_id: consulta.id, descricao: consulta.procedimento || 'Atendimento', valor: consulta.valor_final ?? consulta.valor, forma_pagamento: consulta.taxa_nome };
      recebidoViraParte(conta, novoId('paciente_debitos', tagMaquina), item.usuario_id);
    }
    return Object.fromEntries(Object.entries(item.mudancas).filter(([coluna]) => !PAGAMENTO.includes(coluna)));
  }

  /**
   * A aprovação não vale mais: o que ninguém pagou e o que não começou saem junto, como em desfazerAprovacao
   * (lib/db/orcamentos.ts). `serve(tabela, id)`: em quais linhas mexer.
   */
  function tirarAprovacao(orcamentoId, serve = () => true) {
    const doOrcamento = (tabela) => consultar(tabela, { filtros: [{ col: 'orcamento_id', op: 'eq', valor: orcamentoId }] }).filter((l) => serve(tabela, l.id));
    const agora = agoraISO();
    for (const d of doOrcamento('paciente_debitos')) {
      if (d.status === 'pendente') gravar('paciente_debitos', 'update', { status: 'cancelado', cancelado_em: agora, cancelado_motivo: 'Orçamento recusado.' }, d.id);
    }
    const sairam = new Set();
    for (const { id, status } of doOrcamento('paciente_tratamentos')) {
      if (status !== 'planejado') continue;
      const atendido = contar('agendamentos', { filtros: [{ col: 'tratamento_id', op: 'eq', valor: id }, { col: 'status', op: 'in', valor: ['concluido', 'fiado'] }] }) > 0;
      if (!atendido) sairam.add(id);
      gravar('paciente_tratamentos', 'update', { status: atendido ? 'andamento' : 'cancelado' }, id);
    }
    for (const { id, status, tratamento_id: tratamento } of doOrcamento('agendamentos')) {
      if (['concluido', 'fiado', 'faltou', 'falta', 'cancelado'].includes(status)) continue;
      gravar('agendamentos', 'update', { orcamento_id: null, ...(sairam.has(tratamento) ? { tratamento_id: null } : {}) }, id);
    }
  }

  /**
   * Aprovação desfeita aqui e ainda por subir: o que a nuvem trouxe dela nesse meio tempo (as parcelas feitas em outro
   * computador) também sai, como sairia no site. O que a pessoa mexeu depois de desfazer fica como ela deixou.
   */
  const completarAprovacoesDesfeitas = db.transaction(() => {
    const desfeitas = db.prepare(`SELECT DISTINCT linha_id FROM sync_outbox
      WHERE tabela = 'orcamentos' AND op = 'update' AND usuario_id IS ? AND json_extract(mudancas, '$.status.de') = 'aprovado'`).all(usuarioAtual());
    for (const { linha_id: id } of desfeitas) {
      const situacao = obter('orcamentos', id)?.status;
      if (situacao && situacao !== 'aprovado') tirarAprovacao(id, (tabela, linhaId) => !temPendencia(tabela, linhaId));
    }
  });

  /**
   * Põe as edições daqui, que ainda não subiram, por cima da linha nova da nuvem. A linha local passa a
   * ser a soma das duas e a fila passa a se apoiar na versão que acabou de chegar.
   * `oNossoVale(item)` decide quem fica quando os dois mudaram a mesma coisa. `naTela: false`: só acerta a fila (a
   * pessoa excluiu a linha aqui, e ela não volta para a tela).
   */
  const mesclarRemota = db.transaction((tabela, linha, itens, oNossoVale, { naTela = true, soNossa = false } = {}) => {
    const t = def(tabela);
    let atual = paraApi(tabela, paraLinha(tabela, linha));
    const saida = [];
    for (const item of itens) {
      const { situacao, aprovou, outroValor } = tabela === 'orcamentos' ? aprovacaoNaMescla(item, atual) : {};
      if (outroValor) {
        removerOutbox([item.seq]);
        avisarQueNaoAprovou(JSON.parse(item.payload), atual, item.usuario_id);
        if (atual.status === 'recusado') tirarAprovacao(linha[t.pk]);
        continue;
      }
      const vale = aprovou ? situacao.para === 'aprovado' : oNossoVale(item);
      let { mudancas } = item;
      if (aprovou && atual.status === 'recusado') mudancas = { ...mudancas, recusado_em: { de: atual.recusado_em, para: null }, motivo_recusa: { de: atual.motivo_recusa, para: null } };
      if (tabela === 'agendamentos') mudancas = semOPagamentoDaConsulta(item, atual);
      const r = mesclar(t, atual, mudancas, { oNossoVale: vale, decidirJunto: !t.porCampo, soNossa });
      atual = r.linha;
      const resta = Object.keys(r.ficam).length > 0;
      if (resta) {
        db.prepare("UPDATE sync_outbox SET op = 'update', mudancas = ?, base = ?, payload = ? WHERE seq = ?")
          .run(JSON.stringify(r.ficam), String(linha.updated_at), JSON.stringify(atual), item.seq);
      } else {
        removerOutbox([item.seq]);
      }
      saida.push({ item, vale, resta, disputas: r.disputas });
    }
    if (naTela) porLinha(tabela, paraLinha(tabela, atual));
    return saida;
  });

  /**
   * Outro computador já tinha criado este mesmo registro (mesma chave no banco). A linha de lá toma o lugar da daqui.
   * Com `nossa`, o que foi preenchido aqui (como está na tela agora, e não como saiu) entra nela: o que lá estava vazio
   * fica preenchido, e o que é diferente vira disputa, com `oNossoVale` dizendo quem fica por ora.
   */
  const adotar = db.transaction((tabela, idDaqui, deLa, { nossa: daFila = null, oNossoVale = true, autor = null } = {}) => {
    const t = def(tabela);
    const nossa = daFila && (obter(tabela, idDaqui) ?? daFila);
    removerRemoto(tabela, idDaqui);
    descartarPendencias(tabela, idDaqui);
    aplicarRemoto(tabela, deLa);
    apontarTodos(tabela, idDaqui, deLa[t.pk]);
    if (!nossa) return;
    const deFora = new Set([t.pk, 'updated_at', 'created_at', 'criado_em', 'ordem', ...t.unica.colunas]);
    const mudancas = Object.fromEntries(Object.entries(nossa).filter(([coluna, valor]) => valor !== null && !deFora.has(coluna))
      .map(([coluna, valor]) => [coluna, t.colunas[coluna] === 'json' ? { json: diferenca(undefined, valor) } : { de: null, para: valor }]));
    const { linha, ficam, disputas } = mesclar(t, obter(tabela, deLa[t.pk]), mudancas, { oNossoVale });
    if (disputas.length) {
      registrarConflito({
        tabela, linhaId: deLa[t.pk], clinicaId: clinicDa(tabela, linha), versaoLocal: { ...nossa, [t.pk]: deLa[t.pk] }, versaoRemota: deLa,
        escolhido: oNossoVale ? 'local' : 'remoto', campos: disputas, usuarioId: autor,
      });
    }
    gravar(tabela, 'update', Object.fromEntries(Object.keys(ficam).map((coluna) => [coluna, linha[coluna]])), deLa[t.pk]);
  });

  /**
   * O número desta linha, que ainda não nasceu na nuvem, lá é de outro registro: a daqui ganha outro, e tudo o que
   * apontava para ela vai junto. Devolve o número novo.
   */
  const renumerar = db.transaction((tabela, de) => {
    const { pk } = def(tabela);
    let para = novoId(tabela, tagMaquina);
    while (idEmUso(tabela, para)) para = novoId(tabela, tagMaquina);
    db.prepare(`UPDATE "${tabela}" SET "${pk}" = ? WHERE "${pk}" = ?`).run(para, Number(de));
    const comNumeroNovo = (texto) => JSON.stringify({ ...JSON.parse(texto), [pk]: para });
    for (const e of db.prepare('SELECT seq, payload FROM sync_outbox WHERE tabela = ? AND linha_id = ?').all(tabela, String(de))) {
      db.prepare('UPDATE sync_outbox SET linha_id = ?, payload = ? WHERE seq = ?').run(String(para), comNumeroNovo(e.payload), e.seq);
    }
    for (const c of db.prepare("SELECT id, versao_local FROM sync_conflitos WHERE tabela = ? AND linha_id = ? AND resolucao = 'recusado' AND resolvido_em IS NULL").all(tabela, String(de))) {
      db.prepare('UPDATE sync_conflitos SET linha_id = ?, versao_local = ? WHERE id = ?').run(String(para), comNumeroNovo(c.versao_local), c.id);
    }
    apontarTodos(tabela, de, para);
    return para;
  });

  function apontarTodos(tabela, de, para) {
    for (const [filha, coluna] of APONTAM[tabela] || []) apontarPara(filha, coluna, de, para);
  }

  /** O que apontava para a linha `de` passa a apontar para a `para`. */
  function apontarPara(tabela, coluna, de, para) {
    db.prepare(`UPDATE "${tabela}" SET "${coluna}" = ? WHERE "${coluna}" = ?`).run(para, de);
    trocarNoQueEspera(tabela, coluna, de, para);
  }

  /** O mesmo no que ainda vai subir e no que espera decisão (`para` nulo = para nenhuma). Devolve as linhas em que mexeu. */
  function trocarNoQueEspera(tabela, coluna, de, para) {
    const mexidas = new Set();
    const eEla = (valor) => valor != null && String(valor) === String(de);
    const trocar = (mudancas) => {
      const m = mudancas?.[coluna];
      if (!m) return mudancas;
      const { [coluna]: _antes, ...resto } = mudancas;
      const nova = { de: eEla(m.de) ? para : m.de ?? null, para: eEla(m.para) ? para : m.para ?? null };
      return igual(nova.de, nova.para) ? resto : { ...resto, [coluna]: nova };
    };
    for (const e of db.prepare('SELECT seq, linha_id, payload, mudancas FROM sync_outbox WHERE tabela = ? AND payload IS NOT NULL').all(tabela)) {
      const payload = JSON.parse(e.payload);
      if (!eEla(payload[coluna])) continue;
      mexidas.add(e.linha_id);
      const mudancas = e.mudancas ? trocar(JSON.parse(e.mudancas)) : null;
      db.prepare('UPDATE sync_outbox SET payload = ?, mudancas = ? WHERE seq = ?').run(JSON.stringify({ ...payload, [coluna]: para }), mudancas ? JSON.stringify(mudancas) : null, e.seq);
    }
    for (const c of db.prepare("SELECT id, linha_id, versao_local, operacao FROM sync_conflitos WHERE tabela = ? AND resolucao = 'recusado' AND resolvido_em IS NULL").all(tabela)) {
      const versao = lerJson(c.versao_local);
      if (!eEla(versao?.[coluna])) continue;
      mexidas.add(c.linha_id);
      const operacao = lerJson(c.operacao);
      db.prepare('UPDATE sync_conflitos SET versao_local = ?, operacao = ? WHERE id = ?')
        .run(JSON.stringify({ ...versao, [coluna]: para }), operacao ? JSON.stringify({ ...operacao, mudancas: trocar(operacao.mudancas) ?? null }) : null, c.id);
    }
    return mexidas;
  }

  /** A linha local volta a dizer de que versão da nuvem ela partiu (depois de uma recusa). */
  const definirVersao = (tabela, linhaId, versao) => {
    const t = def(tabela);
    db.prepare(`UPDATE "${tabela}" SET updated_at = ? WHERE "${t.pk}" = ?`).run(new Date(versao).toISOString(), paraBanco(t.colunas[t.pk], linhaId));
  };

  // ------------------------------------------------------------- acesso
  /** Clínicas que têm alguma linha neste computador. O que acompanha o paciente conta pela clínica de hoje dele (ver `clinicDa`). */
  const clinicasComDados = () => {
    const ids = new Set(db.prepare('SELECT id FROM clinicas').all().map((l) => Number(l.id)));
    for (const [tabela, d] of Object.entries(TABELAS)) {
      if (!d.clinicaCol) continue;
      const [clinica, comPaciente] = d.le?.paciente
        ? [`COALESCE(dono.clinica_id, linha."${d.clinicaCol}")`, ' LEFT JOIN pacientes AS dono ON dono.id = linha.paciente_id'] : [`linha."${d.clinicaCol}"`, ''];
      for (const { id } of db.prepare(`SELECT DISTINCT ${clinica} AS id FROM "${tabela}" AS linha${comPaciente}`).all()) if (id != null) ids.add(Number(id));
    }
    return [...ids].filter(Number.isFinite);
  };

  /**
   * Tira deste computador tudo de uma clínica em que a pessoa não entra mais.
   *
   * `manterFila`: só trocou quem está no computador. O que a pessoa anterior escreveu e não subiu
   * espera por ela. Sem isso, o que a própria pessoa não chegou a enviar é descartado (com `semDono`,
   * também o que não diz de quem é), e quem chama recebe a conta (`descartadas`) para dizer a ela.
   */
  function esquecerClinica(clinicaId, { manterFila = false, semDono = false } = {}) {
    try {
      return apagarClinica(Number(clinicaId), manterFila, semDono);
    } finally {
      // O diário (-wal) ainda tem as páginas de antes.
      db.pragma('wal_checkpoint(TRUNCATE)');
    }
  }

  const apagarClinica = db.transaction((clinica, manterFila, semDono) => {
    const sai = (item) => !manterFila && (item.usuario_id == null ? semDono : item.usuario_id === usuarioAtual());
    const pacientes = db.prepare('SELECT id FROM pacientes WHERE clinica_id = ?').all(clinica).map((l) => l.id);
    const descartadas = pacientes.flatMap((id) => apagarFilhas('pacientes', id, { sai }));
    for (const [tabela, d] of Object.entries(TABELAS)) {
      if (!d.clinicaCol || tabela === 'pacientes') continue;
      const daLinha = `CAST("${d.clinicaCol}" AS INTEGER)`;
      // O tratamento de quem mudou de unidade diz a clínica antiga, e quem o lê é a de hoje. A cobrança e a prótese, as duas:
      // só saem quando nenhuma outra clínica as mostra.
      const doPaciente = `(SELECT dono.clinica_id FROM pacientes AS dono WHERE dono.id = "${tabela}".paciente_id)`;
      let soDela = `${daLinha} = @clinica`;
      if (d.le?.paciente && !d.le.clinica) soDela = `COALESCE(${doPaciente}, ${daLinha}) = @clinica`;
      else if (d.le?.paciente) soDela = `COALESCE(${daLinha}, ${doPaciente}) = @clinica AND COALESCE(${doPaciente}, @clinica) = @clinica`;
      db.prepare(`DELETE FROM "${tabela}" WHERE ${soDela}`).run({ clinica });
    }
    db.prepare('DELETE FROM pacientes WHERE clinica_id = ?').run(clinica);
    db.prepare('DELETE FROM clinicas WHERE id = ?').run(clinica);
    // Disputa já resolvida não espera ninguém, e guarda o texto das duas versões.
    db.prepare('DELETE FROM sync_conflitos WHERE CAST(clinica_id AS INTEGER) = ? AND resolvido_em IS NOT NULL').run(clinica);
    relerQuemEntraEm(clinica);
    const perdidas = new Map();
    for (const item of db.prepare('SELECT seq, tabela, linha_id, op, usuario_id FROM sync_outbox WHERE CAST(clinica_id AS INTEGER) = ?').all(clinica).filter(sai)) {
      perdidas.set(`${item.tabela} ${item.linha_id}`, item.tabela);
      removerOutbox([item.seq]);
      // Exclusão que não subiu: se o acesso voltar, o registro continua na nuvem e tem de aparecer aqui.
      if (item.op === 'delete') removerTumulo(item.tabela, item.linha_id);
    }
    for (const item of db.prepare('SELECT id, tabela, linha_id, usuario_id, resolucao, escolhido, versao_local FROM sync_conflitos WHERE CAST(clinica_id AS INTEGER) = ?').all(clinica).filter(sai)) {
      // O que a nuvem recusou, ou trocou pelo de outra pessoa, e esperava decisão também é trabalho que não ficou lá.
      const esperava = item.resolucao === 'recusado' || (item.resolucao === 'auto' && item.escolhido === 'remoto' && lerJson(item.versao_local));
      if (esperava) perdidas.set(`${item.tabela} ${item.linha_id}`, item.tabela);
      db.prepare('DELETE FROM sync_conflitos WHERE id = ?').run(item.id);
    }
    descartadas.push(...perdidas.values());
    return { pacientes, descartadas };
  });

  /**
   * Os dados desta clínica saíram do computador. Quem entra nela, ou entrava da última vez que esteve aqui, volta a ler
   * tudo do começo, na mesma gravação: a internet pode cair agora, e o acesso voltar antes da próxima conferência.
   */
  function relerQuemEntraEm(clinica) {
    for (const { usuario } of db.prepare('SELECT DISTINCT usuario FROM sync_posicoes').all()) {
      const conhecido = lerJson(obterMeta(`acesso:${usuario}`));
      if (!conhecido || clinica in conhecido) db.prepare('DELETE FROM sync_posicoes WHERE usuario = ?').run(usuario);
    }
  }

  /** O que foi criado aqui, não subiu e não está na tela volta para ela (a pessoa entrou de novo, ou o banco foi refeito). */
  const reporDaFila = db.transaction((usuario = null) => {
    const filtro = usuario ? ' AND usuario_id = ?' : '';
    for (const { tabela, linha_id: linhaId } of db.prepare(`SELECT DISTINCT tabela, linha_id FROM sync_outbox WHERE op = 'insert'${filtro}`).all(...(usuario ? [usuario] : []))) {
      const ultima = juntarFila(tabela, linhaId).at(-1);
      if (ultima.op !== 'delete' && !obter(tabela, linhaId)) aplicarRemoto(tabela, JSON.parse(ultima.payload));
    }
  });

  // ------------------------------------------------------------ conflitos
  /**
   * `resolucao`: 'auto' (os dois lados mudaram a mesma coisa; vale por ora `escolhido`), 'recusado' (a
   * nuvem não aceitou) ou 'aviso' (não há o que decidir). `usuarioId`: de quem é a escrita; vazio = de
   * qualquer pessoa daquela clínica.
   */
  const registrarConflito = ({
    tabela, linhaId, clinicaId, versaoLocal, versaoRemota, escolhido, resolucao = 'auto', motivo = null, campos = null, frase = null, operacao = null, usuarioId = null,
  }) => {
    let recusada = operacao;
    if (resolucao === 'recusado' && operacao?.op === 'update' && operacao.mudancas) {
      recusada = { ...operacao, mudancas: juntarRecusas(tabela, linhaId, usuarioId, motivo, passarParaAFila(tabela, linhaId, usuarioId, operacao.mudancas), operacao.base) };
      encerrarDisputasDe(tabela, linhaId, usuarioId, recusada.mudancas);
      // Voltou ao que era, ou a pessoa já mudou de novo e é essa edição que vai subir: não ficou nada para decidir.
      if (!Object.keys(recusada.mudancas).length) return;
    }
    db.prepare(`
      INSERT INTO sync_conflitos (tabela, linha_id, clinica_id, versao_local, versao_remota, escolhido, resolucao, motivo, detectado_em, campos, frase, operacao, usuario_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      tabela,
      String(linhaId),
      clinicaId == null ? null : String(clinicaId),
      JSON.stringify(versaoLocal ?? null),
      JSON.stringify(versaoRemota ?? null),
      escolhido,
      resolucao,
      motivo ?? null,
      agoraISO(),
      campos ? JSON.stringify(campos) : null,
      frase ?? null,
      recusada ? JSON.stringify(recusada) : null,
      usuarioId ?? null,
    );
  };

  /** A pessoa mudou o mesmo campo outra vez enquanto a primeira edição ia e era recusada: vale a que ainda vai subir. Devolve o que não está nela. */
  function passarParaAFila(tabela, linhaId, usuarioId, recusadas) {
    let resto = recusadas;
    const naFila = db.prepare("SELECT seq, mudancas FROM sync_outbox WHERE tabela = ? AND linha_id = ? AND usuario_id IS ? AND op = 'update' AND mudancas IS NOT NULL ORDER BY seq ASC");
    for (const e of naFila.all(tabela, String(linhaId), usuarioId ?? null)) {
      const soma = somarEdicao(tabela, resto, JSON.parse(e.mudancas));
      if (!soma) continue;
      db.prepare('UPDATE sync_outbox SET mudancas = ? WHERE seq = ?').run(JSON.stringify(soma.mudancas), e.seq);
      resto = soma.resto;
    }
    return resto;
  }

  /** A disputa dizia "por ora vale este computador", e a nuvem não aceitou: a recusa já mostra os dois valores. */
  function encerrarDisputasDe(tabela, linhaId, usuarioId, mudancas) {
    const naRecusa = ({ coluna, caminho }) => Boolean(mudancas[coluna]) && (!mudancas[coluna].json || !caminho || mudancas[coluna].json.some((m) => igual(m.caminho, caminho)));
    for (const { id, campos } of db.prepare(`SELECT id, campos FROM sync_conflitos WHERE tabela = ? AND linha_id = ? AND usuario_id IS ?
      AND resolucao = 'auto' AND escolhido = 'local' AND campos IS NOT NULL AND resolvido_em IS NULL`).all(tabela, String(linhaId), usuarioId ?? null)) {
      if (JSON.parse(campos).every(naRecusa)) encerrarConflito(id, 'superado');
    }
  }

  /** Cada registro tem um item só na lista enquanto a clínica está em modo de consulta, por mais que a pessoa mexa nele. */
  function juntarRecusas(tabela, linhaId, usuarioId, motivo, recusadas, base) {
    let mudancas = recusadas;
    for (const c of edicoesRecusadas(tabela, linhaId, usuarioId)) {
      // A exclusão foi recusada, o registro voltou e a pessoa seguiu trabalhando nele: não quer mais excluir.
      if (c.operacao.op === 'delete') encerrarConflito(c.id, 'superado');
      if (c.operacao.op !== 'update' || !c.operacao.mudancas) continue;
      const soma = somarEdicao(tabela, c.operacao.mudancas, mudancas);
      if (!aindaNaLinha(c.operacao, base)) {
        // Uma está na linha e a outra não: um item só não saberia o que desfazer. Do mesmo campo, vale a de agora.
        if (soma) deixarNaLista(c, soma.resto);
        continue;
      }
      // Campos que não se tocam, recusados por motivos diferentes, continuam separados: um pode servir sem o outro.
      const mesmoMotivo = c.motivo === motivo && ['consulta', 'sumiu'].includes(motivo);
      if (!mesmoMotivo && !soma) continue;
      mudancas = juntar(soOQueContinua(c.operacao.mudancas, mudancas), mudancas);
      db.prepare('DELETE FROM sync_conflitos WHERE id = ?').run(c.id);
    }
    return mudancas;
  }

  const encerrarConflito = (id, resolucao = 'manual') => {
    db.prepare('UPDATE sync_conflitos SET resolvido_em = ?, resolucao = ? WHERE id = ?').run(agoraISO(), resolucao, Number(id));
    return true;
  };

  /**
   * Computador compartilhado: a pessoa vê o que ela escreveu e, nas clínicas que administra, o de
   * todos. O que não tem dono (versões anteriores do programa, encaixe) é de quem entra na clínica.
   */
  function conflitosVisiveis() {
    const eu = usuarioAtual();
    const acesso = JSON.parse(obterMeta('acesso') || 'null');
    if (!eu || !acesso?.clinicas) return { filtro: '1 = 1', valores: [] };
    const lista = (so) => JSON.stringify(Object.entries(acesso.clinicas).filter(([, modulos]) => so(modulos)).map(([id]) => Number(id)));
    const na = 'CAST(clinica_id AS INTEGER) IN (SELECT value FROM json_each(?))';
    return {
      filtro: `COALESCE(usuario_id = ? OR (usuario_id IS NULL AND (clinica_id IS NULL OR ${na})) OR ${na}, 0)`,
      valores: [eu, lista(() => true), lista((modulos) => modulos.includes('*'))],
    };
  }

  const lerJson = (texto) => {
    try {
      return texto ? JSON.parse(texto) : null;
    } catch {
      return null;
    }
  };

  const listarConflitos = ({ pendentes = true, limite = 200 } = {}) => {
    const { filtro, valores } = conflitosVisiveis();
    const sql = `SELECT * FROM sync_conflitos WHERE ${filtro}${pendentes ? ' AND resolvido_em IS NULL' : ''} ORDER BY detectado_em DESC, id DESC LIMIT ?`;
    return db.prepare(sql).all(...valores, limite).map((linha) => {
      const versao = lerJson(linha.versao_local) || lerJson(linha.versao_remota);
      return {
        ...linha,
        versao_local: lerJson(linha.versao_local),
        versao_remota: lerJson(linha.versao_remota),
        campos: lerJson(linha.campos),
        operacao: lerJson(linha.operacao),
        // "Evolução" sozinho não diz de quem é.
        paciente: versao?.paciente_id ? db.prepare('SELECT nome FROM pacientes WHERE id = ?').get(String(versao.paciente_id))?.nome ?? null : null,
      };
    });
  };

  /** O que a pessoa tem para decidir, os avisos, e quantos esperam outra pessoa que usa este computador. */
  const contarConflitos = () => {
    const { filtro, valores } = conflitosVisiveis();
    const vistos = db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(resolucao = 'aviso'), 0) AS avisos FROM sync_conflitos WHERE resolvido_em IS NULL AND ${filtro}`).get(...valores);
    const deOutros = db.prepare(`SELECT usuario_id AS usuario, COUNT(*) AS quantos FROM sync_conflitos WHERE resolvido_em IS NULL AND NOT ${filtro} AND usuario_id IS NOT NULL GROUP BY 1`).all(...valores);
    return { decidir: vistos.total - vistos.avisos, avisos: vistos.avisos, deOutros };
  };
  const contarConflitosPendentes = () => contarConflitos().decidir;

  /**
   * A pessoa escolheu qual versão fica. A escolha é gravada aqui e sobe para
   * a nuvem, qualquer que tenha sido o vencedor automático — é assim que os
   * outros computadores recebem a decisão. Um lado sem versão significa
   * "excluído": escolhê-lo exclui o registro. Devolve 'voltou' quando alguém
   * mudou o mesmo depois e a pergunta voltou para a lista, com o valor de agora.
   */
  function resolverConflito(id, escolha) {
    decidindo = true;
    try {
      return decidirConflito(id, escolha);
    } finally {
      decidindo = false;
    }
  }

  const decidirConflito = db.transaction((id, escolha) => {
    const conflito = db.prepare('SELECT * FROM sync_conflitos WHERE id = ?').get(Number(id));
    if (!conflito) throw new Error('Conflito não encontrado.');
    if (conflito.resolvido_em) return true;
    encerrarConflito(id);

    const { tabela } = conflito;
    const t = def(tabela);
    const local = lerJson(conflito.versao_local);
    const remota = lerJson(conflito.versao_remota);
    const linhaId = (local || remota)?.[t.pk] ?? conflito.linha_id;
    const campos = lerJson(conflito.campos);
    const operacao = lerJson(conflito.operacao);
    if (conflito.resolucao === 'aviso') return true;
    if (campos?.length) return decidirCampos(tabela, linhaId, campos, escolha, conflito.usuario_id);
    if (conflito.resolucao === 'recusado') return decidirRecusa({ tabela, linhaId, operacao, local, motivo: conflito.motivo, autor: conflito.usuario_id, clinicaId: conflito.clinica_id }, escolha);

    // Exclusão de um lado, edição do outro (ou disputa guardada por uma versão anterior do programa, com as duas linhas).
    const escolhida = escolha === 'local' ? local : remota;
    const aqui = obter(tabela, linhaId);
    if (escolhida && aqui) {
      // O registro já está de volta, e pode ter mudado depois da disputa: gravar por cima a versão que ela guardou
      // desfaria o trabalho de outra pessoa. Entre duas linhas, só o que estava diferente é que se decide.
      const campos = local && remota ? Object.keys(t.colunas).filter((c) => c !== 'updated_at' && !igual(local[c] ?? null, remota[c] ?? null)) : [];
      return decidirCampos(tabela, linhaId, campos.map((coluna) => ({ coluna, nosso: local[coluna] ?? null, deles: remota[coluna] ?? null })), escolha, conflito.usuario_id);
    }
    // A decisão se apoia na versão da nuvem que este computador conhece AGORA (pode ser mais nova que a
    // da disputa, se a linha já foi enviada ou recebida depois dela).
    const base = baseDaEscrita(tabela, linhaId, aqui);
    descartarPendencias(tabela, linhaId);
    if (escolhida) {
      // A decisão de quem resolve vale mais que uma exclusão anterior. Se o registro ainda está na nuvem, vale o de lá.
      removerTumulo(tabela, linhaId);
      enfileirarInclusao(tabela, criarLinha(tabela, escolhida), { recriada: true });
      return true;
    }
    removerLinha(tabela, linhaId);
    const agora = agoraISO();
    registrarTumulo(tabela, linhaId, agora);
    enfileirar({ tabela, linhaId, clinicaId: conflito.clinica_id, op: 'delete', payload: JSON.stringify(local || remota), updatedAt: agora, base });
    return true;
  });

  /**
   * Do orçamento aprovado o banco só aceita a recusa, sem mexer no valor: ela sobe primeiro, e o resto da escolha vai atrás (`sobeAParte`).
   */
  function recusarAntes(tabela, linhaId, linha, mudar) {
    if (tabela !== 'orcamentos' || linha.status !== 'aprovado' || !mudar.status || mudar.status === 'aprovado') return;
    const { valor_total: _valor, desconto: _desconto, ...recusa } = mudar;
    const quando = agoraISO();
    const desfeita = recusa.status === 'recusado' ? recusa : { status: 'recusado', status_desde: quando, recusado_em: quando, motivo_recusa: 'Aprovação desfeita.' };
    gravar(tabela, 'update', { ...desfeita, aprovado_em: null }, linhaId);
    if (recusa.status !== 'recusado') Object.assign(mudar, { recusado_em: null, motivo_recusa: null });
  }

  /** Só estes campos estavam em disputa; o resto da linha já foi mesclado e não volta atrás. */
  function decidirCampos(tabela, linhaId, campos, escolha, usuarioId) {
    const linha = obter(tabela, linhaId);
    if (!linha) return true;
    const situacao = tabela === 'orcamentos' && campos.find((c) => c.coluna === 'status');
    if (situacao && linha.status !== 'aprovado' && (escolha === 'local' ? situacao.nosso : situacao.deles) === 'aprovado') {
      // Alguém desfez a aprovação depois da pergunta, e a cobrança dela saiu junto.
      avisarQueNaoAprovou({ ...linha, status: 'aprovado' }, linha, usuarioId);
      return true;
    }
    const agora = ({ coluna, caminho }) => (caminho ? lerCaminho(linha[coluna], caminho) : linha[coluna]);
    const mudar = {};
    let deNovo = [];
    if (escolha === 'local') {
      // Alguém escreveu outra coisa depois da disputa, e a pessoa escolheu sem ver: o mais novo fica, e a pergunta volta
      // com ele. Em tabela que decide a edição inteira, volta inteira.
      deNovo = campos.filter((c) => !igual(agora(c), c.nosso) && !igual(agora(c), c.deles));
      if (deNovo.length && !def(tabela).porCampo) deNovo = campos.filter((c) => !igual(agora(c), c.nosso));
    }
    for (const c of campos.filter((c) => !deNovo.includes(c))) {
      const coluna = c.coluna in mudar ? mudar[c.coluna] : linha[c.coluna];
      const atual = c.caminho ? lerCaminho(coluna, c.caminho) : coluna;
      // Ficar com a da nuvem é desfazer a daqui. Se alguém já mudou de novo depois da disputa, vale o mais novo.
      if (escolha !== 'local' && !igual(atual, c.nosso)) continue;
      const valor = escolha === 'local' ? c.nosso : c.deles;
      mudar[c.coluna] = (c.caminho ? escrever(coluna ?? {}, c.caminho, valor) : valor) ?? null;
    }
    recusarAntes(tabela, linhaId, linha, mudar);
    if (Object.keys(mudar).length) gravar(tabela, 'update', mudar, linhaId);
    if (situacao && [situacao.nosso, situacao.deles].includes('aprovado') && !deNovo.length && obter(tabela, linhaId).status !== 'aprovado') tirarAprovacao(linhaId);
    if (deNovo.length) {
      registrarConflito({
        tabela, linhaId, clinicaId: clinicDa(tabela, linha), versaoLocal: linha, versaoRemota: linha, escolhido: 'remoto', usuarioId,
        campos: deNovo.map((c) => ({ ...c, deles: agora(c) })),
      });
    }
    return deNovo.length ? 'voltou' : true;
  }

  /** Recusa: sabemos exatamente o que não entrou. Desfaz só aquilo ou refaz só aquilo. */
  function decidirRecusa({ tabela, linhaId, operacao, local, motivo, autor, clinicaId }, escolha) {
    const tentar = escolha === 'local';
    const linha = obter(tabela, linhaId);
    if (operacao?.op === 'delete') {
      if (tentar) gravar(tabela, 'delete', null, linhaId);
      return true;
    }
    if (operacao?.op === 'insert' || (tentar && motivo === 'sumiu')) {
      descartarPendencias(tabela, linhaId);
      if (tentar && tabela === 'paciente_debitos' && operacao?.mudancas?.status?.para === 'pago') {
        // Ninguém exclui débito: ele está em outra unidade, e o dinheiro segue como parte paga dele.
        recebidoViraParte(local, local.id, usuarioAtual());
        removerLinha(tabela, linhaId);
      } else if (tentar) {
        removerTumulo(tabela, linhaId);
        if (!linha) porLinha(tabela, paraLinha(tabela, local));
        enfileirarInclusao(tabela, obter(tabela, linhaId), { recriada: operacao?.recriada || motivo === 'sumiu' });
      } else {
        aceitarQueSaiu(tabela, linhaId);
      }
      return true;
    }
    if (operacao?.op === 'update') {
      if (motivo === 'sumiu') {
        // O registro não existe mais lá: descartar a edição é aceitar isso.
        aceitarQueSaiu(tabela, linhaId);
      } else if (linha) {
        return refazerEdicao(tabela, linhaId, linha, operacao, tentar, autor, local);
      } else if (tentar && tabela === 'paciente_debitos' && operacao.mudancas?.status?.para === 'pago') {
        recebidoViraParte(local, local.id, usuarioAtual());
      } else if (tentar) {
        // Saiu daqui depois da recusa: não há onde refazer. Volta para a lista dizendo isso, em vez de sumir como se tivesse ido.
        registrarConflito({ tabela, linhaId, clinicaId, versaoLocal: local, versaoRemota: null, escolhido: 'local', resolucao: 'recusado', motivo: 'sumiu', operacao, usuarioId: autor });
        return 'voltou';
      }
      return true;
    }
    // Recusa anotada por uma versão anterior do programa: só há a linha inteira.
    descartarPendencias(tabela, linhaId);
    if (tentar && local) {
      if (!linha) porLinha(tabela, paraLinha(tabela, local));
      enfileirar({
        tabela, linhaId, clinicaId: clinicDa(tabela, linha || local), op: 'update', payload: JSON.stringify(linha || local), updatedAt: agoraISO(), base: null,
      });
    } else if (tentar) {
      enfileirar({ tabela, linhaId, clinicaId: null, op: 'delete', payload: null, updatedAt: agoraISO(), base: null });
    } else {
      // Desiste do que foi recusado: tira a linha daqui e baixa a tabela de
      // novo, para ficar igual ao que a nuvem tiver.
      removerTumulo(tabela, linhaId);
      removerLinha(tabela, linhaId);
      db.prepare('DELETE FROM sync_posicoes WHERE tabela = ?').run(tabela);
    }
    return true;
  }

  /** O registro não existe na nuvem, e a pessoa não quer criá-lo: sai daqui com o que é dele, e o que apontava para ele segue sem ele. */
  function aceitarQueSaiu(tabela, linhaId) {
    removerLinha(tabela, linhaId);
    apagarFilhas(tabela, linhaId);
    soltar(tabela, linhaId);
  }

  /**
   * Volta a linha ao que era antes da edição recusada (só o que ainda está como ela deixou) e, se for para tentar de novo,
   * edita outra vez. O que outra pessoa mudou depois da recusa é mais novo: fica, e a escolha vai para a lista.
   */
  function refazerEdicao(tabela, linhaId, linha, operacao, tentar, autor, local) {
    const t = def(tabela);
    const { mudancas } = operacao;
    const antes = { ...linha };
    for (const [coluna, m] of aindaNaLinha(operacao, baseDaEscrita(tabela, linhaId, linha)) ? Object.entries(mudancas) : []) {
      if (m.json) antes[coluna] = desfazerSoIsto(linha[coluna], m.json);
      else if (igual(linha[coluna], m.para)) antes[coluna] = m.de ?? null;
    }
    porLinha(tabela, paraLinha(tabela, antes));
    if (!tentar) return true;
    if (tabela === 'orcamentos' && mudancas.status?.para === 'aprovado' && local && !igual(local.valor_total, antes.valor_total)) {
      avisarQueNaoAprovou(local, antes, autor);
      return true;
    }
    const { linha: depois, ficam, disputas } = mesclar(t, antes, mudancas, { oNossoVale: false, decidirJunto: !t.porCampo });
    if (disputas.length) {
      registrarConflito({
        tabela, linhaId, clinicaId: clinicDa(tabela, linha), versaoLocal: { ...linha, ...Object.fromEntries(Object.entries(mudancas).filter(([, m]) => !m.json).map(([coluna, m]) => [coluna, m.para])) },
        versaoRemota: antes, escolhido: 'remoto', campos: disputas.map(({ fica: _fica, ...campo }) => campo), usuarioId: autor,
      });
    }
    const mudar = Object.fromEntries(Object.keys(ficam).map((coluna) => [coluna, depois[coluna]]));
    recusarAntes(tabela, linhaId, antes, mudar);
    gravar(tabela, 'update', mudar, linhaId);
    return disputas.length ? 'voltou' : true;
  }

  // ------------------------------------------------------------- utilidades
  const estatisticas = () => ({
    tabelas: Object.fromEntries(ORDEM_SYNC.map((tabela) => [tabela, contar(tabela)])),
    outbox: contarOutbox(),
    conflitos: contarConflitosPendentes(),
    caminho: arquivo,
  });

  const fechar = () => {
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      /* ignora */
    }
    db.close();
  };

  /** Roda `trabalho` numa transação só (tudo ou nada). Pode ser aninhada. */
  const emTransacao = (trabalho) => db.transaction(trabalho)();

  return {
    bruto: db,
    arquivo,
    emTransacao,
    usuarioAtual,
    // leitura
    consultar,
    contar,
    obter,
    versaoDe,
    // escrita
    gravar,
    gravarPedido,
    gravarLote,
    aplicarRemoto,
    removerRemoto,
    // meta / posição
    obterMeta,
    definirMeta,
    obterPosicao,
    definirPosicao,
    limparPosicoes,
    esquecerPosicoesDosOutros,
    // outbox
    removerOutbox,
    marcarErroOutbox,
    marcarSaida,
    marcarNaoNasceu,
    inclusoesRecusadas,
    semOQueFoiRecusado,
    esperarAutor,
    esperaNascer,
    filaApontaPara,
    contarOutbox,
    listarOutbox,
    temPendencia,
    pendenciasDe,
    definirBaseDaPendencia,
    descartarPendencias,
    enfileirar,
    juntarFila,
    mesclarRemota,
    completarAprovacoesDesfeitas,
    adotar,
    renumerar,
    definirVersao,
    reporDaFila,
    // acesso
    clinicasComDados,
    esquecerClinica,
    apagarFilhas,
    // túmulos (exclusões compartilhadas)
    registrarTumulo,
    tumuloDe,
    removerTumulo,
    aplicarTumulo,
    // conflitos
    registrarConflito,
    listarConflitos,
    resolverConflito,
    contarConflitos,
    contarConflitosPendentes,
    // utilidades
    estatisticas,
    fechar,
    paraApi,
    paraLinha,
    tagMaquina,
    agoraISO,
    hojeISO,
    novoId,
  };
}

// ------------------------------------------------------- banco danificado
const DANIFICADO = /^SQLITE_(CORRUPT|NOTADB)/;
/** A cópia do banco danificado tem dados da clínica: fica o tempo de o suporte precisar dela. */
const GUARDAR_DANIFICADO_MS = 30 * 86_400_000;

function apagarCopiasAntigas(arquivo) {
  const marca = `${path.basename(arquivo)}.danificado-`;
  const pasta = path.dirname(arquivo);
  const antiga = (nome) => nome.startsWith(marca) && Date.now() - parseInt(nome.slice(marca.length), 10) > GUARDAR_DANIFICADO_MS;
  for (const nome of fs.existsSync(pasta) ? fs.readdirSync(pasta).filter(antiga) : []) {
    try {
      fs.rmSync(path.join(pasta, nome), { force: true });
    } catch (err) {
      // Presa por outro programa: fica para a próxima. O Ortus abre do mesmo jeito.
      log.aviso('sqlite: cópia antiga do banco não pôde ser apagada', err);
    }
  }
}

/** O que vale a pena trazer do arquivo danificado: só o que ainda não estava na nuvem. */
const SO_DAQUI = ['sync_outbox', 'sync_conflitos', 'arquivos_fila', 'sync_meta'];

function trazerDoDanificado(banco, guardado) {
  let velho;
  try {
    velho = new Database(guardado, { readonly: true, fileMustExist: true });
  } catch (err) {
    log.aviso('sqlite: nada pôde ser lido do banco danificado', err);
    return 0;
  }
  try {
    for (const tabela of SO_DAQUI) {
      const existentes = new Set(banco.bruto.prepare(`PRAGMA table_info("${tabela}")`).all().map((c) => c.name));
      try {
        // Linha a linha: uma página estragada interrompe esta tabela, não as outras.
        for (const linha of velho.prepare(`SELECT * FROM "${tabela}"`).iterate()) {
          if (tabela === 'sync_meta' && !/^(recusas_antigas:.*|arquivos_de_antes|desvio_ms)$/.test(linha.chave)) continue;
          const colunas = Object.keys(linha).filter((c) => existentes.has(c));
          banco.bruto.prepare(`INSERT OR IGNORE INTO "${tabela}" (${colunas.map((c) => `"${c}"`).join(', ')}) VALUES (${colunas.map(() => '?').join(', ')})`)
            .run(...colunas.map((c) => linha[c]));
        }
      } catch (err) {
        log.aviso(`sqlite: ${tabela} não pôde ser lida inteira do banco danificado`, err);
      }
    }
  } finally {
    velho.close();
  }
  banco.reporDaFila();
  return banco.contarOutbox();
}

/**
 * Abre o banco. Se o arquivo está danificado (energia que caiu durante a escrita, disco com defeito),
 * guarda-o ao lado, começa outro e traz dele o que ainda não tinha subido: o resto desce da nuvem.
 * @returns {{ banco: object, refeito: null | { guardado: string, recuperadas: number } }}
 */
function abrirBanco(arquivo, opcoes = {}) {
  apagarCopiasAntigas(arquivo);
  try {
    return { banco: criarBanco(arquivo, opcoes), refeito: null };
  } catch (err) {
    if (!DANIFICADO.test(String(err?.code || ''))) throw err;
    log.erro('sqlite: banco danificado', err);
    const guardado = `${arquivo}.danificado-${Date.now()}`;
    for (const fim of ['', '-wal', '-shm']) if (fs.existsSync(arquivo + fim)) fs.renameSync(arquivo + fim, guardado + fim);
    const banco = criarBanco(arquivo, { ...opcoes, conferir: false });
    return { banco, refeito: { guardado, recuperadas: trazerDoDanificado(banco, guardado) } };
  }
}

module.exports = { criarBanco, abrirBanco, paraBanco, doBanco, agoraISO, hojeISO, novoId, instante, CRIACAO, VEIO_DE_LA, TIPOS_SQL, TABELAS };
