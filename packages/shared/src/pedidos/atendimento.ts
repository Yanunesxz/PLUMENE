import type { OrderStatus } from '../constants/orderStatus.js';
import { PAPEIS_DA_FABRICA, type AuthRole } from '../constants/userRole.js';
import { mesmoCodigo } from '../cadastro/codigoErp.js';

/**
 * PEDIDO VENDIDO × PEDIDO ATENDIDO (migração 059). Yan, 03/12/2026:
 *
 *   - "preciso criar de uma forma que dê pra ver as duas versões: a que foi
 *     enviada ao Control será como se fosse a versão que nós conseguimos
 *     entregar; já a versão que nós recebemos será como se fosse a original".
 *   - "no Control entra pedido que vai ser faturado e ele vai ser faturado
 *     naquele modelo" — o escritório AJUSTA no app e só lança no modelo final.
 *
 * Por isso:
 *
 *   VENDIDO  = o pedido como a Larissa APROVOU (Yan: "chega pedido de um rep,
 *              ela aprova, vira o vendido"). É a foto de `order_originals`,
 *              tirada na aprovação; o que ela ajusta antes de aprovar entra.
 *   ATENDIDO = o que saiu do Control. Ela lança, volta e digita o número que o
 *              Control gerou (obrigatório desde a 059); depois ainda mexe LÁ
 *              DENTRO, e o que vale é o que volta FATURADO no relatório do mês.
 *              Até lá o Atendido é o lançado e o % fica "em andamento". Num
 *              pedido fracionado, a soma das entregas (PL02727 + PL02728 + …).
 *   % DE ATENDIMENTO = Atendido ÷ Vendido, em peças e em valor.
 *
 * Numeração: nenhuma nova. O Vendido é o número do app (#57); o Atendido mostra
 * os números do Control que saíram dele.
 *
 * Tudo aqui é puro: entram a foto e as entregas, sai a conta. A API usa para o
 * detalhe do pedido e para o painel por representante; a tela só mostra.
 */

/** Como o pedido entrou no app — o "de onde veio" do Vendido. */
export type EntradaDoPedido =
  /** O representante (ou o SAC) montou no próprio app. */
  | 'app'
  /** A loja, pelo login dela. */
  | 'loja'
  /** Quem abriu o link temporário. */
  | 'vitrine'
  /** O escritório digitou o pedido escrito do representante. */
  | 'escritorio'
  /** Veio da planilha do modelo oficial ("Importar pedido"). */
  | 'planilha';

export const ENTRADA_DO_PEDIDO_LABELS: Record<EntradaDoPedido, string> = {
  app: 'Feito no app',
  loja: 'Feito pela loja',
  vitrine: 'Feito pela vitrine',
  escritorio: 'Digitado pelo escritório',
  planilha: 'Importado da planilha',
};

/**
 * De onde veio o pedido, pelo que o pedido já guarda.
 *
 * `source` (014) diz se foi o rep, a loja ou a vitrine; `created_by` diferente
 * de `rep_id` num pedido do rep = alguém lançou EM NOME dele (o escritório);
 * `import_source = 'planilha'` (059) = subiu pelo "Importar pedido". A planilha
 * ganha de "escritório": é o dado mais específico.
 */
export function entradaDoPedido(p: {
  source?: string | null | undefined;
  rep_id?: string | null | undefined;
  created_by?: string | null | undefined;
  import_source?: string | null | undefined;
}): EntradaDoPedido {
  if (p.source === 'store') return 'loja';
  if (p.source === 'showcase') return 'vitrine';
  if (p.import_source === 'planilha') return 'planilha';
  if (p.created_by && p.rep_id && p.created_by !== p.rep_id) return 'escritorio';
  return 'app';
}

/** Peças e valor de um lado da conta. */
export interface LadoDoPedido {
  pecas: number;
  /** R$, já com o desconto do pedido. Nulo quando não se sabe. */
  total: number | null;
}

/** Uma entrega do grupo (ou o próprio pedido, quando não é fracionado). */
export interface EntregaParaAtender {
  id: string;
  order_number: number | null;
  status: OrderStatus;
  invoiced: boolean;
  /** R$ do pedido no app (com desconto). */
  total: number | null;
  /** O valor que a nota fechou (027), quando informado. Ganha do `total`. */
  invoiced_total?: number | null;
  pecas: number;
  erp_order_id: string | null;
}

/**
 * A entrega já ENTROU no Control? Lançada (`sent_erp`), com número ou com o
 * carimbo de faturado. Cancelada não conta, mesmo que tenha passado por lá.
 */
export function entregaLancada(e: Pick<EntregaParaAtender, 'status' | 'invoiced' | 'erp_order_id'>): boolean {
  if (e.status === 'rejected') return false;
  return e.status === 'sent_erp' || e.invoiced || !!e.erp_order_id;
}

/**
 * A entrega já SAIU FATURADA? É isto que fecha o Atendido (Yan, 03/12/2026):
 * depois de lançar, a Larissa ainda mexe no pedido DENTRO do Control, e o que
 * vale é o que volta faturado no relatório do mês.
 */
export function entregaFaturada(e: Pick<EntregaParaAtender, 'status' | 'invoiced'>): boolean {
  return e.status !== 'rejected' && e.invoiced;
}

export type SituacaoDoAtendimento =
  /** Nada do pedido entrou no Control ainda: ainda não há Atendido. */
  | 'aguardando'
  /**
   * Entrou no Control, mas nem tudo voltou faturado. O % é provisório: é o que
   * foi lançado, e ainda pode mudar lá dentro até a nota.
   */
  | 'em_andamento'
  /** Tudo o que restou do pedido voltou faturado: a conta fechou. */
  | 'faturado'
  /** O pedido inteiro foi cancelado: nada foi atendido. */
  | 'cancelado';

export interface AtendimentoDoPedido {
  vendido: LadoDoPedido;
  atendido: LadoDoPedido;
  /** Os números do Control que saíram do pedido, na ordem das entregas. */
  numeros: string[];
  situacao: SituacaoDoAtendimento;
  /** Atendido ÷ Vendido em peças, 0–100 (1 casa). Nulo enquanto aguarda. */
  percentual_pecas: number | null;
  /** Atendido ÷ Vendido em R$. Nulo enquanto aguarda ou sem valor. */
  percentual_valor: number | null;
  /**
   * O Vendido não tem foto: pedido de antes da 059. A conta usa o pedido como
   * está — exato quando ninguém mexeu, o melhor que existe quando mexeram. A
   * tela avisa.
   */
  sem_foto: boolean;
  /** Quantas entregas compõem o pedido (1 = não fracionado). */
  entregas: number;
  /** Quantas ainda não voltaram faturadas. */
  entregas_pendentes: number;
}

const umaCasa = (n: number): number => Math.round(n * 10) / 10;

/** Atendido ÷ Vendido em %, com uma casa. Vendido zero não tem percentual. */
export function percentualDeAtendimento(atendido: number, vendido: number): number | null {
  if (!(vendido > 0)) return null;
  return umaCasa((atendido / vendido) * 100);
}

const somaDinheiro = (valores: Array<number | null>): number | null => {
  if (valores.some((v) => v == null)) return null;
  return Number((valores as number[]).reduce((s, v) => s + Number(v), 0).toFixed(2));
};

/** O R$ que conta no Atendido: o da nota quando voltou faturado, senão o do pedido. */
const valorAtendido = (e: EntregaParaAtender): number | null =>
  e.invoiced && e.invoiced_total != null ? Number(e.invoiced_total) : e.total;

/**
 * O Vendido de um pedido FRACIONADO (057).
 *
 * O Vendido congela na APROVAÇÃO (Yan, 03/12/2026). Fracionar depois de
 * aprovar fotografa o pedido inteiro antes de dividir — a foto da raiz vale
 * para o grupo. Fracionar ANTES de aprovar não fotografa nada (ainda não há
 * Vendido): cada entrega é aprovada e fotografada sozinha, e o Vendido do
 * grupo é a soma delas. A que ainda não tem foto entra como está.
 */
export function vendidoDoGrupo(entrada: {
  raiz: { foto: (LadoDoPedido & { guardado_em: string }) | null; split_at: string | null };
  fotos: ReadonlyMap<string, LadoDoPedido>;
  entregas: readonly EntregaParaAtender[];
}): LadoDoPedido | null {
  const { raiz, fotos, entregas } = entrada;
  if (raiz.foto && (!raiz.split_at || Date.parse(raiz.foto.guardado_em) <= Date.parse(raiz.split_at))) {
    return { pecas: raiz.foto.pecas, total: raiz.foto.total };
  }
  const vivas = entregas.filter((e) => e.status !== 'rejected');
  if (!vivas.some((e) => fotos.has(e.id))) return null;
  const lados = vivas.map((e) => fotos.get(e.id) ?? { pecas: e.pecas, total: e.total });
  return { pecas: lados.reduce((s, l) => s + l.pecas, 0), total: somaDinheiro(lados.map((l) => l.total)) };
}

/**
 * A conta do pedido.
 *
 * `vendido` é a foto da aprovação; nulo = sem foto, e aí o Vendido é a soma
 * das entregas como estão hoje (canceladas fora, a não ser que TUDO tenha
 * sido cancelado). O Atendido soma o que entrou no Control — pelo valor da
 * nota quando já voltou faturado — e só FECHA quando tudo voltou faturado.
 */
export function calcularAtendimento(entrada: {
  vendido: LadoDoPedido | null;
  entregas: readonly EntregaParaAtender[];
}): AtendimentoDoPedido {
  const { entregas } = entrada;
  const vivas = entregas.filter((e) => e.status !== 'rejected');
  const lancadas = vivas.filter(entregaLancada);
  const pendentes = vivas.filter((e) => !entregaFaturada(e));

  const semFoto = entrada.vendido == null;
  const baseSemFoto = vivas.length > 0 ? vivas : entregas;
  const vendido: LadoDoPedido = entrada.vendido ?? {
    pecas: baseSemFoto.reduce((s, e) => s + e.pecas, 0),
    total: somaDinheiro(baseSemFoto.map((e) => e.total)),
  };

  const atendido: LadoDoPedido = {
    pecas: lancadas.reduce((s, e) => s + e.pecas, 0),
    total: lancadas.length > 0 ? somaDinheiro(lancadas.map(valorAtendido)) : 0,
  };

  const situacao: SituacaoDoAtendimento =
    vivas.length === 0
      ? 'cancelado'
      : lancadas.length === 0
        ? 'aguardando'
        : pendentes.length > 0
          ? 'em_andamento'
          : 'faturado';

  const temConta = situacao !== 'aguardando';

  return {
    vendido,
    atendido,
    numeros: lancadas.map((e) => e.erp_order_id).filter((n): n is string => !!n),
    situacao,
    percentual_pecas: temConta ? percentualDeAtendimento(atendido.pecas, vendido.pecas) : null,
    percentual_valor:
      temConta && vendido.total != null && atendido.total != null
        ? percentualDeAtendimento(atendido.total, vendido.total)
        : null,
    sem_foto: semFoto,
    entregas: entregas.length,
    entregas_pendentes: pendentes.length,
  };
}

// ─── O painel: atendimento por representante no mês ──────────────────────────

/** Um pedido já calculado, com o dono — a linha que o painel soma. */
export interface AtendimentoParaSomar {
  rep_id: string;
  atendimento: AtendimentoDoPedido;
}

export interface AtendimentoDoRep {
  rep_id: string;
  rep_nome: string | null;
  /** Pedidos com a conta FECHADA (tudo voltou faturado). São os que entram no %. */
  pedidos: number;
  /** Pedidos que ainda não voltaram faturados (sem lançar ou em andamento): fora do %. */
  aguardando: number;
  /** Pedidos cancelados inteiros: fora do %, contados à parte. */
  cancelados: number;
  vendido: LadoDoPedido;
  atendido: LadoDoPedido;
  percentual_pecas: number | null;
  percentual_valor: number | null;
}

/**
 * Soma o mês por representante.
 *
 * Só entra no % o pedido com a conta FECHADA (`faturado`, Yan 03/12/2026):
 * o que ainda não voltou faturado pode mudar dentro do Control, e o que nem
 * foi lançado puxaria o % para baixo sem que nada tenha sido cortado. Cancelado inteiro fica de fora também —
 * cancelamento tem motivo próprio (053) e não é corte de estoque; ele aparece
 * contado ao lado.
 */
export function somarAtendimentoPorRep(
  linhas: readonly AtendimentoParaSomar[],
  nomes: ReadonlyMap<string, string> = new Map(),
): AtendimentoDoRep[] {
  const porRep = new Map<string, AtendimentoDoRep>();
  for (const { rep_id, atendimento: a } of linhas) {
    let r = porRep.get(rep_id);
    if (!r) {
      r = {
        rep_id,
        rep_nome: nomes.get(rep_id) ?? null,
        pedidos: 0,
        aguardando: 0,
        cancelados: 0,
        vendido: { pecas: 0, total: 0 },
        atendido: { pecas: 0, total: 0 },
        percentual_pecas: null,
        percentual_valor: null,
      };
      porRep.set(rep_id, r);
    }
    if (a.situacao === 'cancelado') {
      r.cancelados += 1;
      continue;
    }
    if (a.situacao !== 'faturado') {
      r.aguardando += 1;
      continue;
    }
    r.pedidos += 1;
    r.vendido.pecas += a.vendido.pecas;
    r.atendido.pecas += a.atendido.pecas;
    r.vendido.total = r.vendido.total == null || a.vendido.total == null ? null : r.vendido.total + a.vendido.total;
    r.atendido.total =
      r.atendido.total == null || a.atendido.total == null ? null : r.atendido.total + a.atendido.total;
  }
  const lista = [...porRep.values()];
  for (const r of lista) {
    if (r.vendido.total != null) r.vendido.total = Number(r.vendido.total.toFixed(2));
    if (r.atendido.total != null) r.atendido.total = Number(r.atendido.total.toFixed(2));
    r.percentual_pecas = percentualDeAtendimento(r.atendido.pecas, r.vendido.pecas);
    r.percentual_valor =
      r.vendido.total != null && r.atendido.total != null
        ? percentualDeAtendimento(r.atendido.total, r.vendido.total)
        : null;
  }
  // Quem atendeu pior primeiro: é para isso que a tela existe. Sem % no fim.
  return lista.sort((a, b) => (a.percentual_pecas ?? 101) - (b.percentual_pecas ?? 101));
}

// ─── Lançar em nome do representante ─────────────────────────────────────────

/**
 * Quem é o DONO do pedido que está sendo criado, e se o desconto vale.
 *
 * Yan (03/12/2026): "tem representante que manda o pedido pra gente em forma
 * escrita… a Larissa teria que passar o pedido primeiro no app"; "tem rep que
 * não vai usar o app e já bateu o pé". O escritório lança EM NOME do rep: o
 * pedido nasce dele (meta, bônus, carteira, % de atendimento) e com o desconto
 * que ELE deu — o desconto continua sendo palavra do representante, o
 * escritório só transcreve.
 *
 * - Representante: sempre o próprio; o campo `em_nome_de` é ignorado.
 * - Escritório (admin, gerente, financeiro) com `em_nome_de`: o rep indicado.
 * - Escritório sem `em_nome_de`: como sempre foi — o pedido é de quem digitou
 *   e sem desconto.
 * - Qualquer outro papel: o campo é ignorado (loja e vitrine têm o dono no
 *   token; o SAC vende em nome próprio).
 */
export function donoDoPedidoNovo(entrada: {
  papel: AuthRole;
  quem: string;
  em_nome_de?: string | null | undefined;
}): { rep_id: string; em_nome_de_rep: boolean; desconto_vale: boolean } {
  const { papel, quem, em_nome_de } = entrada;
  if (papel === 'rep') return { rep_id: quem, em_nome_de_rep: false, desconto_vale: true };
  const escritorio = PAPEIS_DA_FABRICA.includes(papel);
  if (escritorio && em_nome_de && em_nome_de !== quem) {
    return { rep_id: em_nome_de, em_nome_de_rep: true, desconto_vale: true };
  }
  return { rep_id: quem, em_nome_de_rep: false, desconto_vale: false };
}

/**
 * O representante que a tela já deixa escolhido quando o escritório lança em
 * nome de alguém: o DONO do cliente pelo código do Control (o mesmo casamento
 * pelo miolo da ficha do cliente) e, sem ele, quem cadastrou o cliente no app.
 * Nulo = a carteira não diz; a pessoa escolhe.
 */
export function repSugeridoParaOCliente(
  cliente: { rep_erp_id?: string | null | undefined; rep_id?: string | null | undefined } | null | undefined,
  reps: ReadonlyArray<{ id: string; erp_rep_id?: string | null | undefined; active?: boolean | undefined }>,
): string | null {
  if (!cliente) return null;
  const ativos = reps.filter((r) => r.active !== false);
  if (cliente.rep_erp_id) {
    const peloCodigo = ativos.find((r) => r.erp_rep_id && mesmoCodigo(r.erp_rep_id, cliente.rep_erp_id));
    if (peloCodigo) return peloCodigo.id;
  }
  if (cliente.rep_id && ativos.some((r) => r.id === cliente.rep_id)) return cliente.rep_id;
  return null;
}
