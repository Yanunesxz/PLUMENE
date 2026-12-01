import { apenasDigitos, precoDoTamanho, rotuloDaBolinha } from '@csb/shared';
import type { CatalogColor, CustomerListItem, PaymentCondition, ProductWithPrice } from '@csb/shared';
import { celulaDoTamanho, nucleoDaRef, tamanhoIgnorado } from './colunas.js';
import {
  COLUNAS_DE_QUANTIDADE,
  ROTULO_DA_COLUNA,
  type CabecalhoDaPlanilha,
  type ColunaDeQuantidade,
  type FolhaLida,
  type LinhaLida,
} from './leitura.js';

/**
 * Da planilha lida para o pedido do app: casa a referência com o CATÁLOGO, o
 * CNPJ com a CARTEIRA e o COND PGTO com as CONDIÇÕES. O resultado vai para o
 * carrinho e a tela de Novo pedido, onde o representante confere e salva —
 * nada aqui grava no servidor. É o mesmo caminho do "Clonar pedido".
 *
 * Regra que vale para tudo: o que não casa NÃO some calado. Peça fora do
 * catálogo, tamanho que o produto não tem, cor sem bolinha, cliente que não
 * está na carteira — tudo vira aviso na tela da importação.
 */

// ─── Várias planilhas, um pedido ────────────────────────────────────────────

export interface ArquivoLido {
  nome: string;
  folha: FolhaLida;
}

export interface LinhaDoPedido extends LinhaLida {
  /** De qual arquivo veio — o aviso de pedido em várias partes diz qual. */
  arquivo: string;
}

export interface PedidoDaPlanilha {
  arquivos: string[];
  cabecalho: CabecalhoDaPlanilha;
  linhas: LinhaDoPedido[];
  observacao: string;
  descontoPercentual: number | null;
  /** Peças e total que a PLANILHA diz — para conferir com o que o app montou. */
  pecas: number;
  total: number | null;
  avisos: string[];
}

/** Planilhas de clientes diferentes não viram um pedido só. */
export class PlanilhasDeClientesDiferentes extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = 'PlanilhasDeClientesDiferentes';
  }
}

function chaveDoCliente(cabecalho: CabecalhoDaPlanilha): string {
  const documento = apenasDigitos(cabecalho.cnpj).replace(/^0+/, '');
  if (documento) return `doc:${documento}`;
  const nome = chaveDoTexto(cabecalho.razaoSocial ?? cabecalho.nomeFantasia ?? '');
  return nome ? `nome:${nome}` : '';
}

/**
 * O pedido que passou de 32 linhas sai em várias planilhas ("parte 1 de 2" —
 * ver `planilhas-soltas`). Importar as partes juntas remonta o pedido: a grade
 * de todas, o cabeçalho e o rodapé da primeira página. As partes vão na ordem
 * da página declarada no rodapé ("PÁGINA 02."), não na ordem em que o
 * celular entregou os arquivos.
 */
export function juntarPlanilhas(arquivos: readonly ArquivoLido[]): PedidoDaPlanilha {
  const ordenados = [...arquivos].sort(
    (a, b) => (a.folha.pagina ?? Number.MAX_SAFE_INTEGER) - (b.folha.pagina ?? Number.MAX_SAFE_INTEGER),
  );

  const clientes = new Map<string, string>();
  for (const { nome, folha } of ordenados) {
    const chave = chaveDoCliente(folha.cabecalho);
    if (chave && !clientes.has(chave)) clientes.set(chave, nome);
  }
  if (clientes.size > 1) {
    throw new PlanilhasDeClientesDiferentes(
      `As planilhas são de clientes diferentes (${[...clientes.values()].join(', ')}). Importe um pedido por vez.`,
    );
  }

  // O cabeçalho é o da primeira página; campo que só outra parte preencheu
  // também vale (quem preenche à mão às vezes só completa a última).
  const cabecalho: CabecalhoDaPlanilha = {};
  for (const { folha } of ordenados) {
    for (const [campo, valor] of Object.entries(folha.cabecalho) as Array<[keyof CabecalhoDaPlanilha, string]>) {
      if (valor && !cabecalho[campo]) cabecalho[campo] = valor;
    }
  }

  const observacoes = [...new Set(ordenados.map(({ folha }) => folha.observacao).filter(Boolean))];
  const desconto = ordenados.map(({ folha }) => folha.descontoPercentual).find((d) => d != null) ?? null;
  const totais = ordenados.map(({ folha }) => folha.total ?? folha.valorParcial);

  const avisos: string[] = [];
  for (const { nome, folha } of ordenados) {
    for (const aviso of folha.avisos) avisos.push(arquivos.length > 1 ? `${nome}: ${aviso}` : aviso);
  }

  const linhas = ordenados.flatMap(({ nome, folha }) => folha.linhas.map((l) => ({ ...l, arquivo: nome })));
  return {
    arquivos: ordenados.map((a) => a.nome),
    cabecalho,
    linhas,
    observacao: observacoes.join('\n'),
    descontoPercentual: desconto,
    pecas: linhas.reduce((soma, l) => soma + l.pecas, 0),
    total: totais.every((t) => t != null) ? totais.reduce((s: number, t) => s + (t ?? 0), 0) : null,
    avisos,
  };
}

// ─── Texto ───────────────────────────────────────────────────────────────────

/** Sem acento, sem diferença de maiúscula e de espaço — "Orquídea" = "orquidea". */
export function chaveDoTexto(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9/%]+/g, ' ')
    .trim();
}

// ─── Peças ───────────────────────────────────────────────────────────────────

/** Uma linha do carrinho, no formato de `cartStore` (CartItem). */
export interface ItemImportado {
  product_id: string;
  variant_id: string | null;
  size: string;
  product_name: string;
  sku: string;
  quantity: number;
  unit_price: number;
  color_code: string | null;
  color_name: string | null;
}

export interface MontagemDaImportacao {
  itens: ItemImportado[];
  /**
   * Linhas de cor para as OBSERVAÇÕES, no formato das notas do app ("0130 3M
   * azul") — a cor que não casou com nenhuma bolinha da peça. É como o app
   * guarda cor escolhida; a exportação lê de volta e manda na coluna
   * OBSERVAÇÃO da planilha, como sempre.
   */
  linhasDeCor: string[];
  avisos: string[];
  /** Peças da planilha que não entraram no pedido. */
  pecasFora: number;
}

/**
 * O miolo da referência para achar o produto: "0130", "130", "0130E",
 * "0130 PLUS" → "130". A PLUMENE escreve a faixa maior com X ("2201X"): sem
 * casamento pelo miolo, tenta sem o X.
 */
function candidatasDaRef(ref: string): string[] {
  const miolo = nucleoDaRef(ref);
  const semX = ref.trim().toUpperCase().replace(/\s*PLUS$/, '').match(/^0*(\d+)X$/)?.[1];
  return semX && semX !== miolo ? [miolo, semX] : [miolo];
}

function normalizarTamanho(size: string): string {
  const t = size.trim().toUpperCase().replace(/\s+/g, '');
  return /^\d+$/.test(t) ? String(Number(t)) : t;
}

/**
 * "Variado", "Variadas", "sortido", "cores variadas", "Cor única": não há cor
 * a escolher — a peça vai como o catálogo manda. (Se a peça tiver a bolinha
 * com esse nome, ela é escolhida pelo nome antes de chegar aqui.)
 */
function ehSortido(texto: string): boolean {
  return /^((cores? )?(variad[oa]s?|sortid[oa]s?)|(cor )?unic[oa])$/.test(chaveDoTexto(texto));
}

/**
 * A bolinha da peça que a planilha nomeou. "Cor 2" (o número, que é como a
 * exportação escreve desde 22/09/2026) casa pelo código; qualquer outro texto,
 * pelo nome. Dois casamentos = nenhum: escolher seria chutar a cor.
 */
function acharBolinha(texto: string, cores: readonly CatalogColor[] | undefined): CatalogColor | null {
  if (!cores || cores.length === 0) return null;
  const numero = chaveDoTexto(texto).match(/^cor (\d+)$/)?.[1];
  const casadas = numero
    ? cores.filter((c) => rotuloDaBolinha(c) === `Cor ${Number(numero)}`)
    : cores.filter((c) => c.nome != null && chaveDoTexto(c.nome) === chaveDoTexto(texto));
  return casadas.length === 1 ? casadas[0]! : null;
}

interface TrechoDeCor {
  quantidade: number;
  /** O tamanho como o PRODUTO o cadastra ("02", "M", "EG"). */
  size: string;
  cor: string;
}

/**
 * "3M Cor 2 / 2G Cor 1" — a observação que a exportação escreve quando os
 * tamanhos da referência têm cores diferentes. Cada trecho é quantidade +
 * tamanho colados, como nas notas do app. Com tamanho de número ("02") a
 * quantidade e o tamanho se confundem ("302" = 3 no 02), então a divisão só
 * vale se o tamanho existir no produto. Qualquer trecho fora desse formato =
 * não é uma observação por tamanho (`null`) e o texto todo é uma cor só.
 */
function lerCoresPorTamanho(texto: string, tamanhos: readonly string[]): TrechoDeCor[] | null {
  const trechos = texto.split('/').map((t) => t.trim()).filter(Boolean);
  if (trechos.length === 0) return null;
  const porNormal = new Map(tamanhos.map((s) => [normalizarTamanho(s), s]));
  const lidos: TrechoDeCor[] = [];
  for (const trecho of trechos) {
    const partes = trecho.match(/^(\d+[A-Z0-9]*)\s+(.+)$/i);
    if (!partes) return null;
    const [, qtdTam = '', cor = ''] = partes;
    let achado: TrechoDeCor | null = null;
    // A divisão que deixa o tamanho mais longo primeiro: "302" tenta 3|02
    // antes de 30|2, e só aceita tamanho que o produto tem.
    for (let corte = 1; corte < qtdTam.length && !achado; corte++) {
      const quantidade = Number(qtdTam.slice(0, corte));
      const tamanho = porNormal.get(normalizarTamanho(qtdTam.slice(corte)));
      if (/^\d+$/.test(qtdTam.slice(0, corte)) && quantidade > 0 && tamanho) {
        achado = { quantidade, size: tamanho, cor: cor.trim() };
      }
    }
    if (!achado) return null;
    lidos.push(achado);
  }
  return lidos;
}

/**
 * Coluna → tamanho do produto. A coluna é a mesma para três grades (M é P, 38
 * e 2), e quem desempata é o produto: a 0130 tem P, a infantil tem 02. Se o
 * produto tiver dois tamanhos na mesma coluna (44 e 46 na "44/46"), vale o
 * primeiro — e vira aviso.
 */
function tamanhoDaColuna(
  produto: ProductWithPrice,
  coluna: ColunaDeQuantidade,
): { size: string; variant_id: string; ambiguo: string[] } | null {
  const candidatas = (produto.variants ?? []).filter(
    (v) => !tamanhoIgnorado(v.size) && celulaDoTamanho(v.size)?.coluna === coluna,
  );
  const primeira = candidatas[0];
  if (!primeira) return null;
  return {
    size: primeira.size,
    variant_id: primeira.id,
    ambiguo: candidatas.length > 1 ? candidatas.map((v) => v.size) : [],
  };
}

/**
 * As linhas da planilha → o carrinho.
 *
 * `produtos` é o catálogo em cache do aparelho. Só entra o que está NO
 * CATÁLOGO (ativo e com foto — a mesma régua da busca do Novo pedido): a peça
 * que saiu da coleção não volta pela planilha. O preço é o do app (tabela do
 * representante; a tela de Novo pedido reprecifica pela do cliente), nunca o
 * da planilha — preço velho em pedido novo é briga na certa.
 */
export function montarItensDaPlanilha(
  linhas: readonly LinhaLida[],
  produtos: readonly ProductWithPrice[],
): MontagemDaImportacao {
  const noCatalogo = new Map<string, ProductWithPrice>();
  const foraDoCatalogo = new Map<string, ProductWithPrice>();
  for (const p of produtos) {
    const miolo = nucleoDaRef(p.sku);
    if (p.active && p.image_url) noCatalogo.set(miolo, p);
    else foraDoCatalogo.set(miolo, p);
  }

  const itens = new Map<string, ItemImportado>();
  const linhasDeCor: string[] = [];
  const avisos: string[] = [];
  const coresSemBolinha = new Set<string>();
  let pecasFora = 0;

  const somar = (item: ItemImportado) => {
    const chave = `${item.product_id}|${item.size}|${item.color_code ?? ''}`;
    const atual = itens.get(chave);
    if (atual) atual.quantity += item.quantity;
    else itens.set(chave, { ...item });
  };

  for (const linha of linhas) {
    const candidatas = candidatasDaRef(linha.ref);
    const produto = candidatas.map((c) => noCatalogo.get(c)).find(Boolean);
    if (!produto) {
      const saiu = candidatas.some((c) => foraDoCatalogo.has(c));
      avisos.push(
        saiu
          ? `${linha.ref} (linha ${linha.linha}): a peça não está mais no catálogo — ${linha.pecas} peça(s) ficaram de fora.`
          : `${linha.ref} (linha ${linha.linha}): referência não encontrada no catálogo — ${linha.pecas} peça(s) ficaram de fora.`,
      );
      pecasFora += linha.pecas;
      continue;
    }

    // Coluna → tamanho do produto, com o que sobra para colorir.
    const porTamanho = new Map<string, { size: string; variant_id: string; quantidade: number }>();
    for (const coluna of COLUNAS_DE_QUANTIDADE) {
      const quantidade = linha.quantidades[coluna];
      if (!quantidade) continue;
      const tamanho = tamanhoDaColuna(produto, coluna);
      if (!tamanho) {
        avisos.push(
          `${linha.ref} (linha ${linha.linha}): o produto não tem o tamanho da coluna ${coluna} (${ROTULO_DA_COLUNA[coluna]}) — ${quantidade} peça(s) ficaram de fora.`,
        );
        pecasFora += quantidade;
        continue;
      }
      if (tamanho.ambiguo.length > 0) {
        avisos.push(
          `${linha.ref} (linha ${linha.linha}): a coluna ${coluna} vale para ${tamanho.ambiguo.join(' e ')} — as ${quantidade} peça(s) entraram no ${tamanho.size}. Confira no pedido.`,
        );
      }
      const atual = porTamanho.get(tamanho.size);
      if (atual) atual.quantidade += quantidade;
      else porTamanho.set(tamanho.size, { ...tamanho, quantidade });
    }
    if (porTamanho.size === 0) continue;

    const base = {
      product_id: produto.id,
      product_name: produto.name,
      sku: produto.sku,
    };
    const preco = (size: string) =>
      precoDoTamanho(size, produto.price, produto.price_larger) ?? linha.unitario ?? 0;
    const pendentes = [...porTamanho.values()];

    // A cor da linha: a bolinha com esse nome/número, se a peça tiver; senão,
    // sortido não pede cor; senão, cores por tamanho ("3M Cor 2 / 2G Cor 1");
    // senão, um nome que a ficha não conhece.
    const observacao = linha.observacao.trim();
    const bolinhaDaLinha = observacao ? acharBolinha(observacao, produto.colors) : null;
    const comCor = !!observacao && !bolinhaDaLinha && !ehSortido(observacao);
    const porTrecho = comCor ? lerCoresPorTamanho(observacao, (produto.variants ?? []).map((v) => v.size)) : null;

    // A cor que não achou bolinha vai para as observações, no formato das
    // notas — uma vez por referência (a linha base e a PLUS trazem a mesma).
    const anotarSemBolinha = (size: string, quantidade: number, cor: string) => {
      linhasDeCor.push(`${produto.sku} ${quantidade}${size} ${cor}`);
      coresSemBolinha.add(`${produto.sku}: ${cor}`);
    };

    if (porTrecho) {
      // Cores por tamanho: cada trecho pega a sua parte do tamanho dele; o que
      // sobrar do tamanho vai sem cor. Trecho de tamanho que não está NESTA
      // linha é da linha irmã (a base e a PLUS levam a mesma observação).
      for (const trecho of porTrecho) {
        const alvo = pendentes.find((p) => normalizarTamanho(p.size) === normalizarTamanho(trecho.size));
        if (!alvo || alvo.quantidade === 0) continue;
        const quantidade = Math.min(trecho.quantidade, alvo.quantidade);
        alvo.quantidade -= quantidade;
        const bolinha = acharBolinha(trecho.cor, produto.colors);
        if (!bolinha && !ehSortido(trecho.cor)) anotarSemBolinha(alvo.size, quantidade, trecho.cor);
        somar({
          ...base,
          variant_id: alvo.variant_id,
          size: alvo.size,
          quantity: quantidade,
          unit_price: preco(alvo.size),
          color_code: bolinha?.codigo ?? null,
          color_name: bolinha ? (bolinha.nome ?? trecho.cor) : null,
        });
      }
    }

    // A linha inteira numa cor só ("Cor 2", "azul") — ou o que sobrou.
    for (const p of pendentes) {
      if (p.quantidade === 0) continue;
      if (comCor && !porTrecho) anotarSemBolinha(p.size, p.quantidade, observacao);
      somar({
        ...base,
        variant_id: p.variant_id,
        size: p.size,
        quantity: p.quantidade,
        unit_price: preco(p.size),
        color_code: bolinhaDaLinha?.codigo ?? null,
        color_name: bolinhaDaLinha ? (bolinhaDaLinha.nome ?? observacao) : null,
      });
    }
  }

  for (const cor of coresSemBolinha) {
    avisos.push(`${cor} — a cor não bate com nenhuma bolinha do catálogo; foi para as observações como está escrita.`);
  }

  return { itens: [...itens.values()], linhasDeCor, avisos, pecasFora };
}

// ─── Cliente ─────────────────────────────────────────────────────────────────

export interface ClienteDaPlanilha {
  cliente: CustomerListItem | null;
  /** Como foi achado — a tela diz "pelo CNPJ" ou "pelo nome". */
  por: 'documento' | 'nome' | null;
  /** O CNPJ/CPF da planilha, só dígitos ('' quando não veio). */
  documento: string;
}

/**
 * O cliente da planilha na CARTEIRA do aparelho (a mesma lista do Novo
 * pedido). Primeiro pelo CNPJ/CPF — sem os zeros da frente dos dois lados,
 * porque o Excel come o zero de quem digita o documento como número. Sem
 * documento (ou sem casamento), pela razão social ou pelo nome fantasia, só
 * quando um cliente só bate. Nada achado = a pessoa escolhe na tela.
 */
export function acharClienteDaPlanilha(
  cabecalho: CabecalhoDaPlanilha,
  clientes: readonly CustomerListItem[],
): ClienteDaPlanilha {
  const documento = apenasDigitos(cabecalho.cnpj);
  const semZeros = documento.replace(/^0+/, '');
  if (semZeros.length >= 8) {
    const doDocumento = clientes.filter((c) => apenasDigitos(c.cnpj).replace(/^0+/, '') === semZeros);
    // Dois cadastros com o mesmo documento: o que não está inativo.
    const escolhido = doDocumento.find((c) => !c.inativo) ?? doDocumento[0];
    if (escolhido) return { cliente: escolhido, por: 'documento', documento };
  }

  const nomes = [cabecalho.razaoSocial, cabecalho.nomeFantasia].map((n) => chaveDoTexto(n ?? '')).filter(Boolean);
  if (nomes.length > 0) {
    const doNome = clientes.filter((c) =>
      [c.name, c.trade_name].some((n) => n && nomes.includes(chaveDoTexto(n))),
    );
    if (doNome.length === 1) return { cliente: doNome[0]!, por: 'nome', documento };
  }
  return { cliente: null, por: null, documento };
}

// ─── Condição de pagamento ───────────────────────────────────────────────────

/** "30/60/90 DIAS" → "30/60/90"; "30 60 90 dd" → "30/60/90". */
function prazos(texto: string): string {
  return (texto.match(/\d+/g) ?? []).map((n) => String(Number(n))).join('/');
}

/**
 * O COND PGTO da planilha numa condição do Control. A exportação escreve a
 * descrição exata; quem preenche à mão escreve do jeito dele ("30/60/90",
 * "30 60 90 DIAS"), então: a descrição igual; o código (só número e sem
 * barra); e os prazos iguais — este só quando UMA condição tem esses prazos,
 * porque "À VISTA" e "ANTECIPADO" não têm número nenhum para comparar.
 */
export function acharCondicaoDaPlanilha(
  texto: string | undefined,
  condicoes: readonly PaymentCondition[],
): PaymentCondition | null {
  const escrito = (texto ?? '').trim();
  if (!escrito) return null;
  const ativas = condicoes.filter((c) => c.active !== false);
  const chave = chaveDoTexto(escrito);

  const pelaDescricao = ativas.filter(
    (c) => chaveDoTexto(c.description) === chave || (c.erp_description && chaveDoTexto(c.erp_description) === chave),
  );
  if (pelaDescricao.length === 1) return pelaDescricao[0]!;

  // Os prazos ANTES do código: quem escreve "30" à mão quer dizer 30 dias, não
  // a condição de código 30 do Control.
  const meus = prazos(escrito);
  if (meus) {
    const dosPrazos = ativas.filter((c) => prazos(c.description) === meus);
    if (dosPrazos.length === 1) return dosPrazos[0]!;
  }

  if (/^\d+$/.test(escrito)) {
    const doCodigo = ativas.filter((c) => c.code === Number(escrito));
    if (doCodigo.length === 1) return doCodigo[0]!;
  }
  return null;
}
