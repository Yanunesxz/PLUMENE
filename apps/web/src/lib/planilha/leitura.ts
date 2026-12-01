import { unzipSync } from 'fflate';

/**
 * O caminho de VOLTA da exportação: ler o formulário oficial de pedido (o mesmo
 * `PEDIDO CS N 2027 OFICIAL.xlsx` que o app preenche para o Control) e devolver
 * o que está escrito nele — cabeçalho, grade e rodapé.
 *
 * Pedido do Yan (01/12/2026): "uma aba de importação de pedidos da planilha
 * para o aplicativo dos representantes, vai ser o mesmo modelo" — "atrelar o
 * cliente e etc". Quem usa é o representante que recebeu a planilha preenchida
 * (do lojista, do escritório, ou exportada do próprio app) e quer o pedido
 * dentro do app sem digitar peça por peça.
 *
 * Aqui só se LÊ. Casar a referência com o catálogo, o CNPJ com a carteira e o
 * COND PGTO com as condições é de `importacao.ts`.
 *
 * Por que ler o XML na mão, e não com a biblioteca de planilhas que o app já
 * tem: o arquivo é o mesmo zip que `modeloOficial.ts` escreve, e o mapa das
 * células (B2, C7, A13…AB44, AB46…) é o mesmo de lá. Ler com o mesmo
 * instrumento mantém os dois lados conferíveis um contra o outro — e não
 * carrega 400 KB de biblioteca no celular do representante.
 */

/** A grade de itens do formulário: linha 13 à 44, como na exportação. */
export const PRIMEIRA_LINHA_DA_GRADE = 13;
export const ULTIMA_LINHA_DA_GRADE = 44;

/**
 * As colunas de quantidade, L→X. Y fica de fora: é o vão entre a grade e o
 * QUANT (Z). Ver `colunas.ts` para o que cada uma é em cada grade.
 */
export const COLUNAS_DE_QUANTIDADE = ['L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X'] as const;
export type ColunaDeQuantidade = (typeof COLUNAS_DE_QUANTIDADE)[number];

/**
 * O que a coluna é, nas três grades empilhadas do formulário (linhas 10, 11 e
 * 12) — para o aviso dizer "coluna M (P/38/2)" e a pessoa achar na planilha.
 * Q→S com o rótulo que a exportação escreve (EG/EGG/EGGG, ver ROTULOS_PLUS).
 */
export const ROTULO_DA_COLUNA: Readonly<Record<ColunaDeQuantidade, string>> = {
  L: 'PP/36',
  M: 'P/38/2',
  N: 'M/40/4',
  O: 'G/42/6',
  P: 'GG/44-46/8',
  Q: 'EG/48',
  R: 'EGG/50',
  S: 'EGGG/52',
  T: 'XG4/54',
  U: '10',
  V: '12',
  W: '14',
  X: '16',
};

/**
 * O cabeçalho do formulário. A célula de cada campo é a PRIMEIRA da área
 * mesclada de valor, ao lado do rótulo impresso — o mesmo mapa de
 * `modeloOficial.ts` (B2, N2, C3, C4, S6, C7, W7, C8, AB2), mais os campos
 * que a exportação deixa em branco mas quem preenche à mão escreve: cidade,
 * bairro, UF, CEP, telefone, contato, inscrição estadual, forma de pagamento,
 * data da entrega e representante. Conferido no modelo da CS (mesclas
 * C5:N5, S5:Z5, C6:G6, L6:P6, AA6:AB6, Q7:T7, Q8:T8, Z8:AB8, D50:AB50).
 */
const CELULAS_DO_CABECALHO = {
  data: 'B2',
  numeroDoPedido: 'AB2',
  nomeFantasia: 'N2',
  razaoSocial: 'C3',
  endereco: 'C4',
  cidade: 'C5',
  bairro: 'S5',
  uf: 'AB5',
  cep: 'C6',
  telefone: 'L6',
  whatsapp: 'S6',
  contato: 'AA6',
  cnpj: 'C7',
  inscricaoEstadual: 'Q7',
  email: 'W7',
  condicaoDePagamento: 'C8',
  formaDePagamento: 'Q8',
  dataDaEntrega: 'Z8',
  representante: 'D50',
} as const;

export type CabecalhoDaPlanilha = Partial<Record<keyof typeof CELULAS_DO_CABECALHO, string>>;

/** O rodapé: a mesma conta de `modeloOficial.ts` (Z45, AB45, AB46 em FRAÇÃO, AB47, AB48). */
const CELULA_OBSERVACAO = 'A45';
const CELULA_TOTAL_PECAS = 'Z45';
const CELULA_VALOR_PARCIAL = 'AB45';
const CELULA_DESCONTO_PERCENTUAL = 'AB46';
const CELULA_DESCONTO = 'AB47';
const CELULA_TOTAL = 'AB48';

export interface LinhaLida {
  /** Número da linha na planilha (13 a 44) — para o aviso apontar onde olhar. */
  linha: number;
  /** A referência como está escrita ("0130", "0130 PLUS", "130", "0130E"). */
  ref: string;
  /** A OBSERVAÇÃO da linha (coluna B) — a cor ("Cor 2", "azul", "Variado"…). */
  observacao: string;
  quantidades: Partial<Record<ColunaDeQuantidade, number>>;
  pecas: number;
  /** O UNIT (AA) que veio na planilha. `null` quando não há número ("-"). */
  unitario: number | null;
}

export interface FolhaLida {
  cabecalho: CabecalhoDaPlanilha;
  linhas: LinhaLida[];
  /** O bloco de observações (A45) SEM a marca "PÁGINA 01." nem a de entrega. */
  observacao: string;
  /** O número da página que o rodapé declara ("PÁGINA 02." → 2), quando declara. */
  pagina: number | null;
  /** O DESC % do rodapé, em PERCENTUAL (10 = 10%). `null` = sem desconto. */
  descontoPercentual: number | null;
  totalDePecas: number | null;
  valorParcial: number | null;
  total: number | null;
  /** O que foi lido mas não dá para usar (quantidade sem referência, número quebrado…). */
  avisos: string[];
}

/** O arquivo não é o formulário de pedido — a tela mostra a mensagem como está. */
export class PlanilhaNaoReconhecida extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = 'PlanilhaNaoReconhecida';
  }
}

type Valor = string | number;

const decodificador = new TextDecoder();

/**
 * Entidades do XML e os escapes do próprio Excel (`_x000D_` é o "\r" que ele
 * guarda dentro de texto com quebra de linha).
 */
function desescapar(texto: string): string {
  return texto
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => {
      const codigo = Number.parseInt(hex, 16);
      return codigo === 13 ? '' : String.fromCharCode(codigo);
    })
    .replace(/&#x([0-9A-Fa-f]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** O texto de um `<si>` ou `<is>`: todos os `<t>`, menos a fonética (`<rPh>`). */
function textoDosRuns(xml: string): string {
  const semFonetica = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  return (semFonetica.match(/<t\b[^>]*>[\s\S]*?<\/t>|<t\b[^>]*\/>/g) ?? [])
    .map((t) => desescapar(t.replace(/<[^>]+>/g, '')))
    .join('');
}

function lerTextosCompartilhados(xml: string | undefined): string[] {
  if (!xml) return [];
  return (xml.match(/<si\b[^>]*>[\s\S]*?<\/si>|<si\b[^>]*\/>/g) ?? []).map(textoDosRuns);
}

/**
 * Qual parte do zip é a aba do PEDIDO. O formulário oficial tem a Plan1 (o
 * pedido) e a Plan2 (referências e preços); quem salva de novo no Excel pode
 * renumerar os arquivos internos, então a aba é achada pelo NOME (Plan1) e,
 * sem ele, pela primeira aba do livro — não por "sheet1.xml".
 */
function caminhoDaAbaDoPedido(partes: Record<string, Uint8Array>): string {
  const padrao = 'xl/worksheets/sheet1.xml';
  const livro = partes['xl/workbook.xml'];
  const relacoes = partes['xl/_rels/workbook.xml.rels'];
  if (!livro || !relacoes) return padrao;

  const abas = [...decodificador.decode(livro).matchAll(/<sheet\b([^>]*)\/?>/g)].map(([, atributos = '']) => ({
    nome: desescapar(atributos.match(/\bname="([^"]*)"/)?.[1] ?? ''),
    rid: atributos.match(/\br:id="([^"]*)"/)?.[1] ?? atributos.match(/\bid="([^"]*)"/)?.[1] ?? '',
  }));
  const aba = abas.find((a) => /^plan\s*1$/i.test(a.nome.trim())) ?? abas[0];
  if (!aba?.rid) return padrao;

  const alvos = decodificador.decode(relacoes);
  for (const [, atributos = ''] of alvos.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    if (atributos.match(/\bId="([^"]*)"/)?.[1] !== aba.rid) continue;
    const alvo = atributos.match(/\bTarget="([^"]*)"/)?.[1];
    if (!alvo) break;
    const caminho = alvo.startsWith('/') ? alvo.slice(1) : `xl/${alvo.replace(/^\.\//, '')}`;
    return partes[caminho] ? caminho : padrao;
  }
  return padrao;
}

/**
 * Toda célula da aba com valor: texto como texto, número como número. Fórmula
 * vale pelo resultado GUARDADO (é o que a exportação escreve no QUANT/UNIT/
 * TOTAL e é o que o Control lê). Erro (`#N/D`) vira ausência.
 */
function lerCelulas(xml: string, textos: readonly string[]): Map<string, Valor> {
  const celulas = new Map<string, Valor>();
  for (const [, atributos = '', interno = ''] of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const referencia = atributos.match(/\br="([A-Z]+\d+)"/)?.[1];
    if (!referencia) continue;
    const tipo = atributos.match(/\bt="([^"]*)"/)?.[1] ?? 'n';
    const bruto = interno.match(/<v>([\s\S]*?)<\/v>/)?.[1];

    let valor: Valor | undefined;
    if (tipo === 's') {
      valor = bruto == null ? undefined : textos[Number(bruto)];
    } else if (tipo === 'inlineStr') {
      const is = interno.match(/<is>([\s\S]*?)<\/is>/)?.[1];
      valor = is == null ? undefined : textoDosRuns(is);
    } else if (tipo === 'str') {
      valor = bruto == null ? undefined : desescapar(bruto);
    } else if (tipo === 'n') {
      const numero = bruto == null || bruto.trim() === '' ? Number.NaN : Number(bruto);
      valor = Number.isFinite(numero) ? numero : undefined;
    }
    // 'b' (booleano) e 'e' (erro) não são dado de pedido.
    if (valor === undefined || valor === '') continue;
    celulas.set(referencia, valor);
  }
  return celulas;
}

/** Número de série do Excel → "13/08/2026". Só para o que parece data. */
function dataDoExcel(serie: number): string {
  const dia = new Date(Date.UTC(1899, 11, 30) + Math.round(serie) * 86_400_000);
  return dia.toLocaleDateString('pt-BR', { timeZone: 'UTC' });
}

function comoTexto(valor: Valor | undefined): string {
  if (valor === undefined) return '';
  if (typeof valor === 'number') {
    return Number.isInteger(valor) ? String(valor) : String(Number(valor.toFixed(6)));
  }
  return valor.replace(/\s+/g, ' ').trim();
}

/** Texto com as quebras de linha preservadas — o bloco de observações tem várias. */
function comoTextoLongo(valor: Valor | undefined): string {
  if (valor === undefined) return '';
  if (typeof valor === 'number') return comoTexto(valor);
  return valor
    .split(/\r?\n/)
    .map((linha) => linha.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .trim();
}

/** "1.234,50", "R$ 43,90", "10%" e 43.9 viram número; "-" e texto, `null`. */
function comoNumero(valor: Valor | undefined): number | null {
  if (valor === undefined) return null;
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : null;
  const limpo = valor.replace(/R\$|%/gi, '').replace(/\s+/g, '').trim();
  if (!limpo || !/^-?[\d.,]+$/.test(limpo)) return null;
  // Com vírgula, a vírgula é o decimal e o ponto é milhar (1.234,50).
  const normalizado = limpo.includes(',') ? limpo.replace(/\./g, '').replace(',', '.') : limpo;
  const numero = Number(normalizado);
  return Number.isFinite(numero) ? numero : null;
}

/**
 * A referência como está na célula. Número (130) vira texto sem casas; texto
 * passa limpo e em maiúsculas ("0130 plus" → "0130 PLUS").
 */
function comoReferencia(valor: Valor | undefined): string {
  return comoTexto(valor).toUpperCase();
}

/**
 * "PÁGINA 01." e "ENTREGA 2/3 - ENVIO 23/10/2026." são marcas que a
 * exportação escreve no começo do rodapé — não são recado de ninguém. Saem
 * daqui; o número da página volta à parte (é o que ordena as partes de um
 * pedido grande).
 */
function separarMarcas(texto: string): { pagina: number | null; resto: string } {
  let resto = texto.trim();
  let pagina: number | null = null;
  const marcaDaPagina = resto.match(/^P[ÁA]GINA\s*0*(\d+)\s*\.?\s*/i);
  if (marcaDaPagina) {
    pagina = Number(marcaDaPagina[1]);
    resto = resto.slice(marcaDaPagina[0].length);
  }
  const marcaDaEntrega = resto.match(/^ENTREGA\s*\d+\s*\/\s*\d+(?:\s*-\s*ENVIO\s*[\d/]+)?\s*\.?\s*/i);
  if (marcaDaEntrega) resto = resto.slice(marcaDaEntrega[0].length);
  return { pagina, resto: resto.trim() };
}

/**
 * O DESC % do rodapé. O formulário guarda FRAÇÃO (0,1 = 10%) — é o que a
 * exportação escreve e o que a fórmula `AB45*AB46` pede. Quem preenche à mão
 * às vezes digita 10 querendo dizer 10%: de 1 para cima é lido como
 * percentual (desconto de 100% ou mais não existe). Sem a taxa, mas com o
 * desconto em reais (AB47) e o parcial (AB45), a taxa sai da conta.
 */
function lerDesconto(celulas: Map<string, Valor>): number | null {
  const taxa = comoNumero(celulas.get(CELULA_DESCONTO_PERCENTUAL));
  let percentual: number | null = null;
  if (taxa != null && taxa > 0) {
    percentual = taxa < 1 ? taxa * 100 : taxa;
  } else {
    const emReais = comoNumero(celulas.get(CELULA_DESCONTO));
    const parcial = comoNumero(celulas.get(CELULA_VALOR_PARCIAL));
    if (emReais != null && emReais > 0 && parcial != null && parcial > 0) {
      percentual = (emReais / parcial) * 100;
    }
  }
  if (percentual == null || percentual <= 0 || percentual >= 100) return null;
  return Number(percentual.toFixed(4));
}

/**
 * Lê um arquivo .xlsx no formulário oficial. Lança `PlanilhaNaoReconhecida`
 * quando o arquivo não é um .xlsx ou não tem a grade do pedido — a mensagem
 * vai direto para a tela.
 */
export function lerPlanilhaDoPedido(arquivo: Uint8Array): FolhaLida {
  let partes: Record<string, Uint8Array>;
  try {
    partes = unzipSync(arquivo);
  } catch {
    throw new PlanilhaNaoReconhecida(
      'Não deu para abrir o arquivo. Ele precisa ser a planilha do pedido em .xlsx (Excel) — .xls antigo, PDF ou foto não servem.',
    );
  }

  const aba = partes[caminhoDaAbaDoPedido(partes)];
  if (!aba) {
    throw new PlanilhaNaoReconhecida('O arquivo não tem nenhuma aba de planilha que dê para ler.');
  }

  const textos = lerTextosCompartilhados(
    partes['xl/sharedStrings.xml'] ? decodificador.decode(partes['xl/sharedStrings.xml']) : undefined,
  );
  const celulas = lerCelulas(decodificador.decode(aba), textos);

  // O formulário se reconhece pelo cabeçalho da grade: "REF" em A12 e
  // "QUANT" em Z12. Sem os dois, não é a planilha de pedido — e ler uma grade
  // que não existe inventaria peça.
  const ehOFormulario =
    /^REF\b/i.test(comoTexto(celulas.get('A12'))) && /^QUANT/i.test(comoTexto(celulas.get('Z12')));
  if (!ehOFormulario) {
    throw new PlanilhaNaoReconhecida(
      'Esta planilha não está no formulário de pedido da fábrica (o mesmo que o app exporta para o Control). Confira se é o arquivo certo.',
    );
  }

  const cabecalho: CabecalhoDaPlanilha = {};
  for (const [campo, celula] of Object.entries(CELULAS_DO_CABECALHO) as Array<
    [keyof typeof CELULAS_DO_CABECALHO, string]
  >) {
    const valor = celulas.get(celula);
    // A DATA digitada no Excel chega como número de série.
    const texto =
      (campo === 'data' || campo === 'dataDaEntrega') && typeof valor === 'number' && valor > 20_000 && valor < 80_000
        ? dataDoExcel(valor)
        : comoTexto(valor);
    if (texto) cabecalho[campo] = texto;
  }

  const avisos: string[] = [];
  const linhas: LinhaLida[] = [];
  for (let linha = PRIMEIRA_LINHA_DA_GRADE; linha <= ULTIMA_LINHA_DA_GRADE; linha++) {
    const ref = comoReferencia(celulas.get(`A${linha}`));
    const quantidades: Partial<Record<ColunaDeQuantidade, number>> = {};
    let pecas = 0;
    for (const coluna of COLUNAS_DE_QUANTIDADE) {
      const valor = celulas.get(`${coluna}${linha}`);
      if (valor === undefined) continue;
      const quantidade = comoNumero(valor);
      if (quantidade == null || quantidade === 0) continue;
      if (quantidade < 0 || !Number.isInteger(quantidade)) {
        avisos.push(
          `Linha ${linha}${ref ? ` (${ref})` : ''}: a quantidade "${comoTexto(valor)}" na coluna ${coluna} (${ROTULO_DA_COLUNA[coluna]}) não é um número inteiro de peças — ficou de fora.`,
        );
        continue;
      }
      quantidades[coluna] = quantidade;
      pecas += quantidade;
    }

    if (!ref) {
      if (pecas > 0) {
        avisos.push(`Linha ${linha}: tem ${pecas} peça(s) mas não tem referência na coluna A — ficou de fora.`);
      }
      continue;
    }
    // Referência sem quantidade é linha de rascunho (a peça que o lojista
    // anotou e não pediu): não é pedido, e não vira aviso.
    if (pecas === 0) continue;

    linhas.push({
      linha,
      ref,
      observacao: comoTexto(celulas.get(`B${linha}`)),
      quantidades,
      pecas,
      unitario: comoNumero(celulas.get(`AA${linha}`)),
    });
  }

  const { pagina, resto } = separarMarcas(comoTextoLongo(celulas.get(CELULA_OBSERVACAO)));

  return {
    cabecalho,
    linhas,
    observacao: resto,
    pagina,
    descontoPercentual: lerDesconto(celulas),
    totalDePecas: comoNumero(celulas.get(CELULA_TOTAL_PECAS)),
    valorParcial: comoNumero(celulas.get(CELULA_VALOR_PARCIAL)),
    total: comoNumero(celulas.get(CELULA_TOTAL)),
    avisos,
  };
}
