import type { OrderStatus } from '../constants/orderStatus.js';
import type { OrderSource } from './access.js';
import type { PedidoOriginal } from '../pedidos/pedidoOriginal.js';
import type { SincroniaComOErp } from '../pedidos/sincroniaErp.js';
import type { AtendimentoDoPedido, EntradaDoPedido } from '../pedidos/atendimento.js';
import type { SolicitacaoErp } from './control.js';
import type { FracionamentoDoPedido } from '../pedidos/fracionamento.js';

export interface OrderItem {
  id: string;
  order_id: string;
  product_id: string;
  /** Referência à variante (tamanho+cor) escolhida */
  variant_id: string | null;
  quantity: number;
  unit_price: number;
  total: number;
}

export interface Order {
  id: string;
  company_id: string;
  /** Número sequencial legível do pedido (ex.: 14534). */
  order_number?: number | null;
  rep_id: string;
  /** Nulo em pedido de vitrine: não há cliente cadastrado por trás. */
  customer_id: string | null;
  /**
   * O nome do cliente pelo CADASTRO, resolvido pela API na lista e no detalhe
   * (08/10/2026). A tela prefere este ao da carteira em cache: o financeiro
   * pode trocar o cliente do pedido para um de fora da carteira do rep.
   * Ausente no pedido feito offline que ainda não subiu.
   */
  customer_name?: string;
  /**
   * Tabela que precificou ESTE pedido (migração 025). Nulo nos anteriores a ela
   * — aí quem lê deduz pelo cadastro do cliente, como era antes.
   */
  price_table_id?: string | null;
  /**
   * Condição de pagamento escolhida (migração 028). NULL = ninguém escolheu —
   * a planilha do Control sai com COND PGTO em branco e a fábrica preenche,
   * como sempre foi.
   */
  payment_condition_id?: string | null;
  /**
   * A condição já resolvida (código + descrição), embutida pela API quando a
   * migração 028 está aplicada. É o que as telas mostram e o que a planilha
   * escreve — ninguém precisa refazer a busca.
   */
  payment_condition?: { code: number; description: string } | null;
  status: OrderStatus;
  /** Quem montou: representante, loja logada ou vitrine. */
  source?: OrderSource;
  /**
   * Subiu pelo "Importar pedido" (migração 059): 'planilha'. Nulo = montado
   * à mão. Ausente antes da 059.
   */
  import_source?: string | null;
  /** Vitrine: contato informado no fechamento, já que não há cadastro. */
  guest_name?: string | null;
  guest_whatsapp?: string | null;
  total: number | null;
  /**
   * Desconto que o representante deu no pedido inteiro, em % (migração 029).
   * Já está aplicado no `total`; os `unit_price` dos itens seguem sendo o preço
   * de tabela, porque é assim que o formulário do Control espera — ele tem
   * campo próprio para o desconto (DESC %).
   */
  discount_percent?: number | null;
  notes: string | null;
  /** Faturado (boleto/NF emitido). */
  invoiced?: boolean;
  /** Quando foi faturado — é o que põe o pedido no mês certo dos relatórios. */
  invoiced_at?: string | null;
  /**
   * O valor que a nota fechou, informado pelo ERP (migração 027). Costuma ser
   * MENOR que `total`: o que faltou no estoque não é faturado. `null` = o ERP
   * ainda não informou; nesse caso vale o `total`. Use `valorDaVenda`.
   */
  invoiced_total?: number | null;
  /**
   * Entrega confirmada. Sem fonte ainda — nem o gerente marca, nem o ERP
   * informa. Está no contrato para o degrau "Entregue" acender no dia em que
   * existir, sem mexer nas telas de novo.
   */
  delivered?: boolean | null;
  local_id: string | null;
  synced_at: string | null;
  erp_order_id: string | null;
  /**
   * Pedido SOLICITADO ao Control (migração 049): quando o financeiro apertou
   * "Lançar no ERP" com o canal em 'api', e quem. Nulo = não solicitado, ou
   * lançado à mão. Solicitado e com `erp_order_id` nulo = esperando o Control.
   */
  erp_requested_at?: string | null;
  erp_requested_by?: string | null;
  /**
   * Pedido CANCELADO com motivo (migração 053). O status vai a 'rejected'; aqui
   * ficam o porquê (texto do motivo na hora), a observação, quem e quando.
   */
  cancel_reason_id?: string | null;
  cancel_reason_label?: string | null;
  cancel_note?: string | null;
  cancelled_at?: string | null;
  cancelled_by?: string | null;
  /** Nome de quem cancelou — resolvido pela API no detalhe do pedido. */
  cancelled_by_name?: string | null;
  /**
   * Pedido INATIVO (migração 055): aprovado pelo financeiro e depois inativado
   * no Control. NÃO é status — o pedido continua na lista, no status que
   * tinha — mas sai da bonificação do mês do envio. Marcado à mão pelo
   * financeiro/admin (PATCH /orders/:id/inativo), reativável. Ausente antes da
   * 055 e no cache offline antigo: ninguém está inativo.
   */
  inactive?: boolean;
  inactive_at?: string | null;
  inactive_by?: string | null;
  /** Nome de quem inativou — resolvido pela API no detalhe do pedido. */
  inactive_by_name?: string | null;
  /** A observação de quem inativou (opcional, até 500 letras). */
  inactive_note?: string | null;
  /**
   * Pedido FRACIONADO em entregas (migração 057). Cada entrega é um pedido
   * próprio; todas levam o mesmo `split_group_id` (o id do pedido que foi
   * fracionado, que vira a entrega 1). `split_index` é a posição (1…N) e
   * `split_count` em quantas entregas o pedido foi fracionado. `ship_date` é
   * a data de envio da entrega ("AAAA-MM-DD"). Ausentes antes da 057 e no
   * cache offline antigo: ninguém é fracionado.
   */
  split_group_id?: string | null;
  split_index?: number | null;
  split_count?: number | null;
  ship_date?: string | null;
  split_at?: string | null;
  split_by?: string | null;
  created_by: string;
  approved_by: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Uma peça que a nota fiscal levou, como o Control informou (migração 048).
 * `produto` e `tamanho` são os mesmos códigos que o GET /partner/v1/pedidos
 * manda; `variant_id` é a variante do catálogo que o app achou para eles
 * (null quando não achou — o item continua guardado).
 */
export interface ItemDaNota {
  produto: string;
  tamanho: string;
  variant_id: string | null;
  quantidade: number;
  preco_unitario: number | null;
}

/** Uma nota fiscal do pedido (migração 048). Série vazia = o Control não mandou. */
export interface NotaDoPedido {
  numero: string;
  serie: string;
  emitida_em: string | null;
  valor: number | null;
  /** Preenchida quando a nota foi cancelada: os itens dela deixam de contar. */
  cancelada_em: string | null;
  /**
   * Nota substituída (migração 049): a nota nova que subiu por cima desta
   * (id em order_invoices) e quando. Ausentes antes da 049; nulos na nota
   * ativa. A tela usa só a nota ativa — ver `NotaSubstituida` para o rastro.
   */
  substituida_por?: string | null;
  substituida_em?: string | null;
  itens: ItemDaNota[];
}

export interface OrderWithItems extends Order {
  items: OrderItem[];
  /**
   * A cópia do pedido como o representante fechou, quando alguém já cortou
   * peça depois disso (migração 044). Ausente = o pedido nunca encolheu, ou
   * a 044 ainda não rodou. O tipo mora em pedidos/pedidoOriginal.ts.
   */
  original?: PedidoOriginal | null;
  /**
   * O que o Control CONHECE deste pedido (migração 046). Presente só em
   * pedido já lançado. Quando as peças de hoje divergem do snapshot, a
   * fábrica está com a versão velha e alguém tem de atualizar lá.
   */
  erp_sync?: SincroniaComOErp | null;
  /**
   * PEDIDO VENDIDO × PEDIDO ATENDIDO (059): o que chegou, o que foi lançado no
   * Control e o %. Num pedido fracionado, é a conta do GRUPO inteiro. Ausente
   * para a loja, no cache offline e quando a leitura falha.
   */
  atendimento?: AtendimentoDoPedido | null;
  /** De onde o pedido veio (app, loja, vitrine, escritório, planilha). */
  entrada?: EntradaDoPedido;
  /**
   * As notas fiscais que o Control informou para este pedido (migração 048),
   * com os itens que cada uma faturou de verdade. Nota cancelada continua na
   * lista, com `cancelada_em`. Lista vazia = nenhuma nota chegou ainda, ou a
   * 048 ainda não rodou. Ausente no cache offline.
   */
  notas?: NotaDoPedido[];
  /**
   * O pedido foi solicitado ao Control (migração 049). Presente só com o canal
   * em 'api' e depois do clique do financeiro; é o que a tela usa para ficar
   * consultando até `erp_order_id` chegar. Nulo = nunca solicitado. Ausente no
   * cache offline e antes da 049.
   */
  solicitacao_erp?: SolicitacaoErp | null;
  /**
   * Os canais da empresa que a tela do pedido precisa conhecer (migração 048),
   * lidos pela API no GET /orders/:id: com `pedido_erp = 'api'` o "Lançar"
   * SOLICITA ao Control em vez de pedir número; com `faturamento = 'api'` o
   * botão manual de faturado some para todos. `null` = o banco não respondeu;
   * ausente no cache offline. Nos dois casos a tela é a de sempre (manual).
   */
  canais?: { pedido_erp: string; faturamento: string } | null;
  /**
   * O link público do pedido (o mesmo do e-mail), montado pela API no
   * GET /orders/:id — o token é assinado no servidor. É o que o representante
   * manda no WhatsApp quando o cliente pede. Ausente no cache offline.
   */
  public_link?: string;
  /**
   * Quem vendeu, já resolvido pela API no GET /orders/:id — nome e o código
   * do representante no Control. É o que o financeiro confere antes de lançar
   * no ERP. Ausente no cache offline.
   */
  rep_info?: {
    name: string;
    erp_rep_id: string | null;
    /**
     * O telefone do representante — para o escritório mandar a cópia do
     * pedido no WhatsApp dele (22/09/2026). Não vai para o login da loja.
     */
    phone?: string | null;
  } | null;
  /**
   * O WhatsApp do cliente, lido do CADASTRO no GET /orders/:id (22/09/2026).
   * Antes o botão "Enviar pedido para o cliente" lia a cópia da carteira no
   * aparelho: quando o cliente não estava nela, o link saía sem número e o
   * WhatsApp pedia para escolher o contato. `null` = o cadastro não tem
   * WhatsApp; ausente = cache offline ou API antiga (a tela usa a cópia local).
   */
  customer_whatsapp?: string | null;
  /**
   * As entregas do pedido fracionado (migração 057), montadas pela API no
   * GET /orders/:id: em que entrega este pedido está, quem fracionou e as
   * outras entregas do grupo — é o que dá os botões para ir de uma à outra.
   * Ausente em pedido que não foi fracionado e no cache offline.
   */
  fracionamento?: FracionamentoDoPedido | null;
}

// ─── Pedido excluído (aba do admin) ──────────────────────────────────────────
/**
 * A cópia que a API guarda um instante antes de apagar um pedido (migração
 * 040). O pedido em si some de `orders`; o que fica é isto — o cabeçalho, as
 * peças já com referência e tamanho, o cliente e o representante —, mais quem
 * apagou e quando. Só o admin lê (GET /orders/excluidos).
 */
export interface PedidoExcluido {
  id: string;
  /** O id que o pedido tinha em `orders`. */
  order_id: string;
  order_number: number | null;
  deleted_at: string;
  deleted_by_name: string | null;
  snapshot: Order & {
    items: Array<
      OrderItem & {
        product?: { sku: string; name: string } | null;
        variant?: { size: string } | null;
      }
    >;
    customer?: { name: string; cnpj: string | null } | null;
    rep?: { name: string } | null;
  };
}

// ─── Pedido na página pública (link do e-mail) ───────────────────────────────
/** Uma referência do pedido, com a grade de tamanhos que o cliente comprou. */
export interface ItemPedidoPublico {
  /** Referência (SKU) do produto. */
  ref: string;
  nome: string;
  /** Foto do catálogo. Nulo = sem foto vinculada. */
  foto: string | null;
  /** Cada tamanho pedido e sua quantidade (ex.: [{ tamanho: 'M', quantidade: 3 }]). */
  tamanhos: Array<{ tamanho: string; quantidade: number }>;
  pecas: number;
  unit_price: number;
  total: number;
}

/**
 * O que a página pública do pedido recebe. Sem login: quem tem o link (do
 * e-mail) vê. Um subconjunto seguro — nada de custo da fábrica, id interno etc.
 */
export interface PedidoPublico {
  numero: string;
  /** ISO da criação. */
  data: string;
  status: OrderStatus;
  /** Passo para a barra de progresso da página. */
  passo: 'enviado' | 'aprovado' | 'entregue' | 'recusado';
  cliente: string;
  representante: string;
  total: number;
  totalPecas: number;
  produtos: ItemPedidoPublico[];
  /** Descrição da condição de pagamento ("30/60/90 DIAS"). Nulo = não escolhida. */
  condicaoDePagamento?: string | null;
  /** `true` = o link já passou dos 7 dias após o faturamento. */
  expirado: boolean;
}

export interface CreateOrderRequest {
  /** Ignorado para loja (usa o cliente dela) e ausente na vitrine. */
  customer_id?: string | undefined;
  notes?: string | undefined;
  local_id?: string | undefined;
  /**
   * `true` = o representante fechou o pedido e ele já entra na fila do gerente
   * (`pending_approval`). `false`/ausente = rascunho, ainda em montagem.
   */
  submit?: boolean | undefined;
  /** Vitrine: quem está pedindo. Obrigatórios nesse caminho, ignorados nos outros. */
  guest_name?: string | undefined;
  guest_whatsapp?: string | undefined;
  /**
   * Desconto em % no pedido inteiro, fechado na montagem. Só o REPRESENTANTE
   * manda — o servidor descarta o campo de loja, vitrine e gerência. Vai para
   * `orders.discount_percent` e já sai aplicado no total.
   */
  discount_percent?: number | undefined;
  /**
   * O mesmo desconto, em REAIS. Mande um OU outro: o servidor converte o valor
   * em percentual usando a soma que ele mesmo calculou dos itens — nunca um
   * total vindo do aparelho. Valor maior que o pedido é ignorado.
   */
  discount_value?: number | undefined;
  /**
   * O escritório lança EM NOME deste representante (059): o pedido nasce dele,
   * com o desconto que ele deu. Só vale para admin, gerente e financeiro —
   * ver `donoDoPedidoNovo`.
   */
  em_nome_de?: string | undefined;
  /** O pedido veio do "Importar pedido" (a planilha do modelo oficial). */
  importado_da_planilha?: boolean | undefined;
  /**
   * Condição de pagamento escolhida por quem montou (rep ou loja). Opcional:
   * sem ela o pedido sai como sempre saiu, com o COND PGTO em branco.
   */
  payment_condition_id?: string | undefined;
  items: Array<{
    product_id: string;
    variant_id?: string | undefined;
    quantity: number;
    unit_price: number;
  }>;
}

export interface UpdateOrderStatusRequest {
  status: OrderStatus;
  notes?: string;
  /**
   * Ao LANÇAR (sent_erp): o número que o Control deu ao pedido — duas letras
   * e a numeração ("CS17379"). Obrigatório nesse passo; quem cunha é o ERP.
   */
  erp_order_id?: string;
  /**
   * Ao LANÇAR (sent_erp): o pedido já está no Control, mas sem o número aqui.
   * Só o financeiro (Yan, 12/11/2026): ele recebe pedido por outros meios e a
   * numeração do Control não segue a do app. Com número digitado, é ignorado.
   */
  sem_numero?: boolean;
}

/**
 * O OUTRO pedido que já usa o número do Control digitado — vai junto do 409
 * ERP_NUMBER_IN_USE (`pedido_em_uso`) para o financeiro saber QUAL é e abrir
 * (Yan, 12/11/2026: "tem outro pedido com o mesmo número e eu quero ver qual é").
 */
export interface PedidoComONumeroErp {
  id: string;
  /** O número do pedido no app (#14890); null em banco sem a 009/012. */
  numero: number | null;
  /** Razão social do cliente, ou o nome do visitante; null se não deu para ler. */
  cliente: string | null;
}

export interface OfflineSyncOrder extends CreateOrderRequest {
  local_id: string;
  created_at: string;
  updated_at: string;
}

export interface SyncRequest {
  orders: OfflineSyncOrder[];
}

export interface SyncResult {
  synced: number;
  failed: Array<{ local_id: string; error: string }>;
}
