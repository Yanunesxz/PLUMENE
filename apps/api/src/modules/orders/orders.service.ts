import { supabase } from '../../config/supabase.js';
import { detectar, detectarComCerteza } from '../../lib/detectarColuna.js';
import { guardarOriginal, lerOriginal } from './pedidoOriginal.service.js';
import { cancelarNotasAtivas, lerNotasDoPedido } from './notasDoPedido.service.js';
import { registrarNoErp, lerSincronia, garantirFotoDoErp, atualizarNumeroNaFoto } from './erpSync.service.js';
import { nomeDeQuemCancelou } from './cancelamento.service.js';
import { nomeDoUsuario } from '../../lib/nomeDoUsuario.js';
import { lerFracionamento } from './fracionamento.service.js';
import { lerAtendimentoDoPedido } from './atendimento.service.js';
import { buscarTudo } from '../../lib/paginacao.js';
import { enviarConfirmacaoDoPedido } from './pedidoEmail.js';
import { condicaoValida, detectarColunaDaCondicao } from './paymentConditions.service.js';
import { gravarOrigemDoNumero, registrarEventoErp } from './eventosErp.service.js';
import { lerCanais, type Canais } from '../../lib/canais.js';
import type {
  Order,
  OrderWithItems,
  PedidoExcluido,
  CreateOrderRequest,
  UpdateOrderStatusRequest,
  PedidoComONumeroErp,
} from '@csb/shared';
import {
  ORDER_STATUS_FLOW,
  STATUS_QUE_CONTAM_PARA_A_META,
  podeInativarPedido,
  podeReativarPedido,
  precoDoTamanho,
  podeTrocarTabelaDoPedido,
  pedidoJaLancadoNoControl,
  apenasLinhasDeCor,
  juntarObservacao,
  normalizarNumeroErp,
  numeroErpValido,
  vendeEmNomeProprio,
  entradaDoPedido,
  podeMexerNoPedido as podeMexerNoPedidoAberto,
} from '@csb/shared';
import type { AuthRole, OrderSource, PodeTrocarTabela, ResultadoDaTrocaDeTabela } from '@csb/shared';

/**
 * O canal da empresa para uma ação da TELA, com desfecho próprio quando o
 * banco não responde.
 *
 * `lerCanais` lança de propósito (soluço de rede não pode abrir nem fechar
 * canal). Só que "lançar" atravessa dois botões que antes nem consultavam
 * `companies` — lançar no ERP e faturar pedido com número —, e uma exceção
 * solta ali vira 500 sem código: a Larissa lê "Erro interno do servidor" e não
 * sabe se o número foi gravado. Aqui a falha vira CANAL_INDISPONIVEL, que o
 * controller traduz em 503 com a frase "tente de novo".
 */
async function lerCanaisDaTela(company_id: string): Promise<Canais> {
  try {
    return await lerCanais(company_id);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[canais] sem resposta do banco sobre os canais da empresa ${company_id}: ${msg}`);
    throw new Error('CANAL_INDISPONIVEL');
  }
}

export async function getOrders(
  company_id: string,
  role: AuthRole,
  rep_id: string,
  customer_id?: string | null,
): Promise<Order[]> {
  // Paginado: o PostgREST corta em 1.000 linhas SEM avisar. Passando disso, o
  // gerente veria a lista mais antiga sumir da tela — e as somas do painel
  // (vendas do mês, faturamento, ticket) sairiam erradas sem nada indicar erro.
  //
  // O NOME do cliente vem junto (08/10/2026): a lista lia o nome da carteira
  // em cache no aparelho, e depois que o financeiro trocou o cliente de dois
  // pedidos do Magno para lojas fora da carteira dele, o celular dele não tinha
  // como dizer de quem eram.
  const linhas = await buscarTudo<Order & { customer?: { name: string } | null }>((de, ate) => {
    let query = supabase
      .from('orders')
      .select('*, customer:customers(name)')
      .eq('company_id', company_id)
      .order('created_at', { ascending: false })
      .range(de, ate);

    // Sem filtro para o escritório — gerente, admin e o VISUALIZADOR (054,
    // 15/10/2026) veem pedido de TODOS os representantes, que é o que a regra
    // do Yan pede ("pode ver tudo so nao pode alterar nada"). Quem não pode
    // chegar aqui é barrado pelo `requireRole` da rota.
    // Quem vende em nome próprio — o representante e o SAC (056) — vê só os
    // SEUS: o SAC monta pedido para qualquer cliente, mas não é escritório.
    if (vendeEmNomeProprio(role)) query = query.eq('rep_id', rep_id);
    // A loja enxerga por CLIENTE, não por representante: são os pedidos dela,
    // tenha quem tiver montado (ela mesma ou o representante).
    if (role === 'store') query = query.eq('customer_id', customer_id ?? '');
    // O financeiro é "quem aceita os pedidos" (Yan, 14/08): o que o rep MANDA
    // para a fábrica cai direto na mesa dele — fila de aprovação, aprovados e
    // enviados ao ERP — mais os que ele próprio criar. Fora do alcance dele só
    // a triagem (pedido de loja parado no rep) e o rascunho alheio.
    if (role === 'financeiro') {
      // + os cancelados (053): a aba "Cancelados" é da mesa dele.
      query = query.or(`status.in.(pending_approval,approved,sent_erp,rejected),rep_id.eq.${rep_id}`);
    }

    return query;
  });
  return linhas.map(({ customer, ...pedido }) =>
    customer?.name ? { ...pedido, customer_name: customer.name } : pedido,
  );
}

export async function getOrderById(
  id: string,
  company_id: string,
  role?: AuthRole,
  rep_id?: string,
  customer_id?: string | null,
): Promise<OrderWithItems | null> {
  // A condição de pagamento volta já resolvida (código + descrição): é o que a
  // tela mostra, o e-mail escreve e a planilha põe no COND PGTO. O embed só
  // entra com a migração 028 aplicada — sem ela, o select falharia inteiro.
  const colunas = (await detectarColunaDaCondicao())
    ? '*, items:order_items(*), payment_condition:payment_conditions(code, description)'
    : '*, items:order_items(*)';

  let query = supabase
    .from('orders')
    .select(colunas)
    .eq('id', id)
    .eq('company_id', company_id);

  // Representante só acessa os próprios pedidos (gerente, admin e o
  // visualizador da 054 veem todos — o detalhe é leitura).
  // O SAC (056) idem: o detalhe é só dos pedidos dele.
  if (vendeEmNomeProprio(role) && rep_id) query = query.eq('rep_id', rep_id);
  // Loja só acessa os pedidos do cliente que ela representa.
  if (role === 'store') query = query.eq('customer_id', customer_id ?? '');

  const { data: order, error } = await query.single();

  if (error || !order) return null;
  // `as unknown`: o select dinâmico (com/sem embed) tira do supabase-js a
  // inferência do shape — mesmo caso do getPriceMap logo abaixo.
  const pedido = order as unknown as OrderWithItems;
  // A cópia do original (044), quando existe: é ela que deixa a tela mostrar
  // "o pedido veio assim, foi faturado assado". Só existe em pedido que
  // encolheu — no resto, ausente, e a tela não mostra bloco nenhum.
  const original = await lerOriginal(pedido.id, company_id);
  if (original) pedido.original = original;
  // E o que o Control conhece (046): é comparando com isto que a tela descobre
  // que a fábrica está com a versão velha depois de a venda interna editar.
  const sincronia = await lerSincronia(pedido.id, company_id);
  if (sincronia) pedido.erp_sync = sincronia;
  // Cancelado com motivo (053): quem cancelou, pelo nome.
  if (pedido.cancelled_by) pedido.cancelled_by_name = await nomeDeQuemCancelou(pedido.cancelled_by);
  // Pedido inativo (055): quem inativou, pelo nome — o mesmo caminho do 053.
  if (pedido.inactive_by) pedido.inactive_by_name = await nomeDoUsuario(pedido.inactive_by);
  // Pedido fracionado (057): em que entrega ele está e quais são as outras —
  // é o que dá o aviso e os botões "ir para a entrega 2". Só consulta quando o
  // pedido tem grupo; sem a 057 a coluna nem vem.
  if (pedido.split_group_id) {
    pedido.fracionamento = await lerFracionamento(pedido, company_id, role, rep_id, customer_id);
  }
  // As notas que o Control informou, com as peças de cada uma (048): é o
  // "como foi faturado" de verdade. Sem a 048, lista vazia.
  pedido.notas = await lerNotasDoPedido(pedido.id, company_id);
  // PEDIDO VENDIDO × PEDIDO ATENDIDO (059): o que chegou, o que foi para o
  // Control e o %. Controle interno — a loja não vê.
  if (role !== 'store') {
    pedido.entrada = entradaDoPedido(pedido);
    pedido.atendimento = await lerAtendimentoDoPedido(pedido, company_id);
  }
  // O pedido foi SOLICITADO ao Control (049)? O `*` já traz a coluna quando
  // ela existe; aqui ela vira o bloco que a tela lê para ficar consultando
  // até o número chegar. Sem a 049, o bloco não existe.
  if (pedido.erp_requested_at) {
    pedido.solicitacao_erp = {
      solicitado_em: pedido.erp_requested_at,
      solicitado_por: pedido.erp_requested_by ?? null,
    };
  }
  return pedido;
}

interface PrecoDoProduto {
  price: number;
  price_larger: number | null;
}

/**
 * `product_prices.price_larger` vem da migração 026 — mesmo cuidado das outras
 * detecções deste arquivo. Sem a coluna, a faixa maior fica null e todo tamanho
 * paga o preço normal: é o comportamento anterior à migração, não um erro.
 */
async function detectarColunaDaFaixaMaior(): Promise<boolean> {
  return detectar('product_prices', 'price_larger');
}

// Preço dos produtos na tabela de preço do representante. É a fonte autoritativa:
// o unit_price que vem do cliente nunca é usado para gravar/totalizar o pedido.
async function getPriceMap(
  price_table_id: string | null,
  productIds: string[],
): Promise<Map<string, PrecoDoProduto>> {
  const map = new Map<string, PrecoDoProduto>();
  if (!price_table_id || productIds.length === 0) return map;

  const colunas = (await detectarColunaDaFaixaMaior())
    ? 'product_id, price, price_larger'
    : 'product_id, price';

  const { data } = await supabase
    .from('product_prices')
    .select(colunas)
    .eq('price_table_id', price_table_id)
    .in('product_id', productIds);

  for (const pp of (data ?? []) as unknown as Array<{
    product_id: string;
    price: number;
    price_larger?: number | null;
  }>) {
    map.set(pp.product_id, { price: pp.price, price_larger: pp.price_larger ?? null });
  }
  return map;
}

/**
 * O tamanho de cada variante pedida — é ele que decide a faixa de preço.
 *
 * Vem do banco, nunca do corpo da requisição: o tamanho escolhe entre o preço
 * normal e o da faixa maior, então aceitá-lo do cliente seria deixar quem monta
 * o pedido escolher quanto vai pagar pelo EG.
 */
async function getSizeMap(variantIds: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (variantIds.length === 0) return map;

  const { data } = await supabase
    .from('product_variants')
    .select('id, size')
    .in('id', variantIds);

  for (const v of data ?? []) map.set(v.id as string, v.size as string);
  return map;
}

/**
 * `orders.source`, `guest_name` e `guest_whatsapp` vêm da migração 014, que pode
 * não estar aplicada. Mandar coluna inexistente no INSERT faz o PostgREST
 * recusar o pedido INTEIRO — o representante deixaria de conseguir vender até
 * alguém rodar o SQL. Detecta uma vez e guarda, para o deploy não depender da
 * ordem. (Mesmo padrão de `reps.service.ts` e `partner.service.ts`.)
 */
async function detectarColunasDeOrigem(): Promise<boolean> {
  return detectar('orders', 'source');
}

/** `orders.import_source` vem da 059 — sem ela, o pedido entra sem a marca. */
async function detectarColunaDaImportacao(): Promise<boolean> {
  return detectar('orders', 'import_source');
}

/** `orders.price_table_id` vem da migração 025 — mesmo cuidado da 014 acima. */
async function detectarColunaDaTabela(): Promise<boolean> {
  return detectar('orders', 'price_table_id');
}

/** `orders.discount_percent` vem da migração 029 — mesmo cuidado das outras. */
async function detectarColunaDoDesconto(): Promise<boolean> {
  return detectar('orders', 'discount_percent');
}

/**
 * `pending_rep` (triagem do representante) vem da migração 015, que altera o
 * CHECK de `orders.status`. CHECK não dá para detectar com um SELECT como se faz
 * com coluna: descobrimos tentando gravar. Se o banco recusar, o pedido de loja
 * e de vitrine volta a cair direto na fila do gerente — que é o comportamento da
 * 014 — em vez de a compra simplesmente falhar para quem está do outro lado.
 */
let temTriagem = true;

function recusouOStatus(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === '23514' && /status/i.test(error.message ?? '');
}

/** Postgres: violação de índice único. */
const CHAVE_DUPLICADA = '23505';

/**
 * O número do Control digitado já é de OUTRO pedido. Leva junto qual é —
 * "tem outro pedido com o mesmo número e eu quero ver qual é e mudar" (Yan,
 * 12/11/2026). `pedido` é null quando não deu para achá-lo (a corrida que só o
 * índice único da 042 pegou e a releitura não trouxe).
 */
export class NumeroErpEmUso extends Error {
  constructor(readonly pedido: PedidoComONumeroErp | null) {
    super('ERP_NUMBER_IN_USE');
  }
}

/**
 * O outro pedido desta empresa que já usa `numero` — null quando está livre.
 * Falha de leitura conta como livre, como sempre contou: quem segura a
 * duplicata de verdade é o índice único da 042, na gravação.
 */
export async function pedidoComONumeroErp(
  company_id: string,
  numero: string,
  id: string,
): Promise<PedidoComONumeroErp | null> {
  // `*` de propósito: `order_number` (009/012) é opcional no resto do código.
  const { data, error } = await supabase
    .from('orders')
    .select('*, customer:customers(name)')
    .eq('company_id', company_id)
    .eq('erp_order_id', numero)
    .neq('id', id)
    .limit(1);
  if (error) {
    console.error(`[numero] falha ao conferir quem usa ${numero}: ${error.message}`);
    return null;
  }
  const dono = (Array.isArray(data) ? data[0] : undefined) as
    | { id: string; order_number?: number | null; guest_name?: string | null; customer?: { name?: string | null } | null }
    | undefined;
  if (!dono) return null;
  return {
    id: dono.id,
    numero: dono.order_number ?? null,
    cliente: dono.customer?.name?.trim() || dono.guest_name?.trim() || null,
  };
}

/** O pedido que já nasceu deste `local_id`, se houver. */
async function pedidoDoLocalId(
  local_id: string,
  company_id: string,
): Promise<OrderWithItems | null> {
  const { data } = await supabase
    .from('orders')
    .select('id')
    .eq('company_id', company_id)
    .eq('local_id', local_id)
    .maybeSingle();

  const existente = data as { id: string } | null;
  return existente ? getOrderById(existente.id, company_id) : null;
}

export interface OrigemPedido {
  /** Quem montou. `showcase` é o único que pode ficar sem cliente. */
  source: OrderSource;
  /** Vitrine: contato informado no fechamento, já que não há cadastro. */
  guest_name?: string | null;
  guest_whatsapp?: string | null;
  /**
   * Representante de VENDA INTERNA (migração 031): o pedido enviado nasce
   * APROVADO — venda de balcão não passa pela fila da fábrica. Vem do token.
   */
  venda_interna?: boolean;
  /**
   * Quem apertou enviar. Para a loja é o usuário dela; para a vitrine não há
   * usuário, então fica o representante dono do link. `rep_id` continua sendo
   * quem RECEBE o pedido — os dois só coincidem no caminho do representante.
   */
  created_by?: string;
}

/** Quantos "juntado em" seguir: o cadastro que ficou pode ter sido juntado de novo. */
const SALTOS_DE_JUNCAO = 5;

interface ClienteDoPedido {
  id: string;
  price_table_id: string | null;
}

/**
 * O cliente do pedido na empresa — seguindo a exclusão com junção (050).
 *
 * O admin exclui um cadastro em dobro juntando-o em outro, mas o aparelho do
 * representante continua com o cliente antigo no cache (e a loja cujo login foi
 * herdado, com ele no token por até 1h). Sem isto, o pedido para o cliente
 * excluído era recusado online e, pela fila offline, sumia. Aqui: cliente que
 * não existe mais e tem cópia em deleted_customers com `juntado_em` vira o
 * cadastro que ficou (em cadeia, com limite) — e o rastro fica na própria cópia
 * e no log. Excluído sem junção, ou sem a 050, continua "não encontrado".
 */
async function clienteDoPedido(customer_id: string, company_id: string): Promise<ClienteDoPedido | null> {
  const vistos = new Set<string>();
  let alvo = customer_id;
  for (let salto = 0; ; salto++) {
    const { data: customer } = await supabase
      .from('customers')
      .select('id, price_table_id')
      .eq('id', alvo)
      .eq('company_id', company_id)
      .maybeSingle();
    if (customer) {
      const achado = customer as ClienteDoPedido;
      if (achado.id !== customer_id) {
        console.warn(
          `[pedido] o cliente ${customer_id} foi excluído e juntado em ${achado.id}: o pedido entra no cadastro que ficou`,
        );
      }
      return achado;
    }
    if (salto >= SALTOS_DE_JUNCAO || !(await detectar('deleted_customers', 'id'))) return null;

    vistos.add(alvo);
    const { data: copia, error } = await supabase
      .from('deleted_customers')
      .select('juntado_em')
      .eq('company_id', company_id)
      .eq('customer_id', alvo)
      .not('juntado_em', 'is', null)
      .order('deleted_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const juntadoEm = error ? null : ((copia as { juntado_em: string | null } | null)?.juntado_em ?? null);
    if (!juntadoEm || vistos.has(juntadoEm)) return null;
    alvo = juntadoEm;
  }
}

export async function createOrder(
  company_id: string,
  rep_id: string,
  price_table_id: string | null,
  body: CreateOrderRequest,
  origem: OrigemPedido = { source: 'rep' },
): Promise<OrderWithItems | null> {
  const daVitrine = origem.source === 'showcase';

  // Pedido offline reenviado: se ele já entrou, devolve o que existe em vez de
  // criar outro. O aparelho só limpa a fila quando a resposta chega, então uma
  // resposta perdida no caminho (sinal caindo, servidor reiniciando) faz a fila
  // ser reenviada inteira — e o segundo pedido idêntico vira segunda nota.
  if (body.local_id) {
    const jaEntrou = await pedidoDoLocalId(body.local_id, company_id);
    if (jaEntrou) return jaEntrou;
  }

  // Sem a 014, `orders.customer_id` ainda é NOT NULL e não há onde guardar o
  // contato do visitante: o pedido de vitrine simplesmente não cabe no banco.
  // Falha aqui, com motivo, em vez de estourar um 500 sem explicação.
  if (daVitrine && !(await detectarColunasDeOrigem())) {
    throw new Error('ACESSO_INDISPONIVEL');
  }

  // Cliente do pedido: obrigatório e liberado em todo caminho, MENOS na
  // vitrine antiga de visitante (link sem cliente atrelado, anterior à 035) —
  // ali quem pediu se identifica só por nome e WhatsApp. Vitrine com cliente
  // (o link novo) passa pela mesma checagem dos outros.
  // O cliente que o pedido grava: o do corpo, ou o cadastro em que ele foi
  // juntado quando o admin o excluiu (`clienteDoPedido`).
  let customerIdDoPedido = body.customer_id ?? null;
  if (!daVitrine || body.customer_id) {
    if (!body.customer_id) return null;
    const customer = await clienteDoPedido(body.customer_id, company_id);

    if (!customer) return null;
    customerIdDoPedido = customer.id;
    // Cliente BLOQUEADO no Control não trava o representante (decisão 8 de
    // 16/09/2026): o pedido nasce normalmente e o financeiro é avisado na
    // hora de decidir — o bloqueio, o motivo e a pendência financeira ficam
    // no cadastro (customers.blocked, block_reason, pendencia_financeira).
    // Até 16/09 este ponto recusava com CUSTOMER_BLOCKED.

    // A tabela do pedido é a do CADASTRO do cliente — aqui, no único lugar
    // por onde todo pedido passa. O caminho online já resolvia isso no
    // controller; o offline (fila de sync) mandava a tabela do REPRESENTANTE,
    // e um cliente de tabela 3 nasceu em pedido de tabela 1 (#14637, Simone,
    // 03/09/2026). Sem tabela no cadastro, vale a que o chamador mandou.
    const tabelaDoCliente = customer.price_table_id;
    if (tabelaDoCliente) price_table_id = tabelaDoCliente;
  }

  // Recalcula o preço no servidor pela tabela do representante. Se algum item
  // não tiver preço definido nessa tabela, o pedido é recusado (não confiamos
  // num preço vindo do cliente).
  const productIds = [...new Set(body.items.map((item) => item.product_id))];
  const variantIds = [...new Set(body.items.map((i) => i.variant_id).filter((v): v is string => !!v))];
  const [priceMap, sizeMap] = await Promise.all([
    getPriceMap(price_table_id, productIds),
    getSizeMap(variantIds),
  ]);

  const items = body.items.map((item) => {
    const preco = priceMap.get(item.product_id);
    if (preco === undefined) {
      throw new Error('PRICE_NOT_FOUND');
    }
    // O EG (e a grade plus 48-54) custa mais caro na tabela da fábrica. Quem
    // decide é o tamanho da variante, lido do banco — ver `precoDoTamanho`.
    // Item sem variante cai na faixa normal: é o pedido antigo/offline que não
    // gravou o tamanho, e cobrar o preço maior por suposição seria pior.
    const unit_price = precoDoTamanho(
      item.variant_id ? sizeMap.get(item.variant_id) : null,
      preco.price,
      preco.price_larger,
    );
    if (unit_price == null) {
      throw new Error('PRICE_NOT_FOUND');
    }
    return {
      product_id: item.product_id,
      variant_id: item.variant_id ?? null,
      quantity: item.quantity,
      unit_price,
      total: item.quantity * unit_price,
    };
  });

  const totalBruto = items.reduce((sum, item) => sum + item.total, 0);

  // O desconto que o representante fechou com o lojista, dado na MONTAGEM — é
  // aqui que ele aparece para quem monta, porque o pedido do rep nasce direto
  // na fila do gerente e nunca passa por uma tela de "antes de mandar".
  //
  // Só na origem 'rep' (o controller descarta o campo de quem não é) e só com a
  // 029 no banco: descontar o total sem gravar QUANTO foi dado faria a planilha
  // do Control sair cheia ao lado de um total menor — dois números que não
  // fecham, e ninguém saberia qual vale.
  // Em % ou em R$: o valor vira percentual com a soma que ACABAMOS de calcular.
  // Desconto maior que o pedido é erro de digitação — o pedido sai sem desconto
  // em vez de virar 100% e entregar a mercadoria de graça.
  const pctPedido =
    body.discount_value != null
      ? (percentualDoValor(body.discount_value, totalBruto) ?? 0)
      : (body.discount_percent ?? 0);
  const comDesconto =
    origem.source === 'rep' && pctPedido > 0 && (await detectarColunaDoDesconto());
  const total = comDesconto
    ? Number((totalBruto * (1 - pctPedido / 100)).toFixed(2))
    : totalBruto;
  const descontoGravado = comDesconto ? { discount_percent: pctPedido } : {};

  // Pedido enviado pelo representante já nasce na fila do gerente. Sem isto ele
  // ficava em 'draft' para sempre e a tela de aprovação nunca via nada.
  //
  // Loja e vitrine não têm rascunho nem falam direto com a fábrica: param no
  // REPRESENTANTE (`pending_rep`), que decide se aquilo vira pedido. Quem monta
  // o pedido nunca escolhe o próprio status.
  const statusInicial: Order['status'] =
    origem.source === 'rep'
      ? body.submit
        ? // Venda interna nasce APROVADA: o balcão não pede licença à fábrica.
          // "Faturado" segue sendo o carimbo de sempre, nunca um status.
          origem.venda_interna
          ? 'approved'
          : 'pending_approval'
        : 'draft'
      : temTriagem
        ? 'pending_rep'
        : 'pending_approval';

  // Qual tabela precificou ESTE pedido. Sem isso, quem lê depois só consegue
  // deduzir pelo cadastro do cliente — e a dedução erra quando o cliente troca
  // de tabela, ou quando o representante escolheu outra só para este pedido.
  const tabelaGravada =
    price_table_id && (await detectarColunaDaTabela()) ? { price_table_id } : {};

  // A condição de pagamento que o rep (ou a loja) escolheu. Validada: precisa
  // ser desta empresa e estar ativa. Inválida ou com a 028 pendente, o pedido
  // segue SEM ela — condição é acessória, e recusar a venda por causa dela
  // seria o dano maior. O COND PGTO da planilha sai em branco, como sempre foi.
  const condicaoEscolhida = await condicaoValida(body.payment_condition_id, company_id);
  const condicaoGravada = condicaoEscolhida ? { payment_condition_id: condicaoEscolhida } : {};

  const camposDeOrigem = (await detectarColunasDeOrigem())
    ? {
        source: origem.source,
        guest_name: origem.guest_name ?? null,
        guest_whatsapp: origem.guest_whatsapp ?? null,
      }
    : {};

  // Veio do "Importar pedido" (059): fica marcado para o Vendido dizer de onde
  // veio. Sem a coluna, o pedido entra igual — só sem a marca.
  const importacaoGravada =
    body.importado_da_planilha === true && (await detectarColunaDaImportacao())
      ? { import_source: 'planilha' }
      : {};

  const gravar = (status: Order['status']) =>
    supabase
      .from('orders')
      .insert({
        company_id,
        rep_id,
        // Vitrine COM cliente (link novo, 035) grava o cliente; a de visitante
        // (link antigo) segue sem — o contato fica nos campos guest_*.
        customer_id: customerIdDoPedido,
        status,
        total,
        notes: body.notes ?? null,
        local_id: body.local_id ?? null,
        created_by: origem.created_by ?? rep_id,
        ...camposDeOrigem,
        ...tabelaGravada,
        ...condicaoGravada,
        ...descontoGravado,
        ...importacaoGravada,
      })
      .select()
      .single();

  let { data: order, error: orderError } = await gravar(statusInicial);

  // Banco ainda sem a 015: cai para a fila do gerente e não tenta de novo.
  if (recusouOStatus(orderError) && statusInicial === 'pending_rep') {
    temTriagem = false;
    ({ data: order, error: orderError } = await gravar('pending_approval'));
  }

  // Duas requisições com o mesmo `local_id` ao mesmo tempo passam as duas pela
  // checagem lá em cima antes de qualquer uma inserir — acontece quando a
  // sincronização automática ao reconectar coincide com o toque no botão. Quem
  // perder a corrida encontra o pedido do outro em vez de devolver erro.
  if ((orderError as { code?: string } | null)?.code === CHAVE_DUPLICADA && body.local_id) {
    const doOutro = await pedidoDoLocalId(body.local_id, company_id);
    if (doOutro) return doOutro;
  }

  if (orderError || !order) return null;

  const orderId = (order as Order).id;
  const itemsToInsert = items.map((item) => ({ order_id: orderId, ...item }));

  const { error: itemsError } = await supabase.from('order_items').insert(itemsToInsert);
  if (itemsError) {
    // Rollback compensatório: um pedido sem itens não deve existir. Sem isso,
    // uma falha aqui deixaria um pedido órfão (sem itens) no banco.
    await supabase.from('orders').delete().eq('id', orderId);
    return null;
  }

  // PEDIDO VENDIDO (059): congela na APROVAÇÃO. O único pedido que já nasce
  // aprovado é o da venda interna — a foto sai agora. Foto que falha não
  // derruba o pedido (fica no log, como sempre na 044).
  if ((order as Order).status === 'approved') {
    const foto = await guardarOriginal(order as Order, 'aprovacao', origem.created_by ?? rep_id);
    if (foto === 'falhou') console.error(`[059] pedido ${orderId} criado sem a foto do Vendido`);
  }

  const pedidoCompleto = await getOrderById(orderId, company_id);

  // Pedido fechado (não rascunho) manda a confirmação para o cliente e o rep.
  // Em segundo plano: e-mail é acessório e nunca pode segurar nem derrubar o
  // pedido. Rascunho não dispara — ainda está em montagem.
  if (pedidoCompleto && pedidoCompleto.status !== 'draft') {
    void enviarConfirmacaoDoPedido(pedidoCompleto);
  }

  return pedidoCompleto;
}

export type DeleteOrderResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'not_found'
        | 'forbidden'
        | 'invoiced'
        | 'tem_numero_erp'
        /** Solicitado ao Control e ainda sem número: cancele a solicitação antes (049). */
        | 'solicitado_ao_erp'
        /** O banco não respondeu se a 049 existe: sem saber, não se apaga. */
        | 'sem_resposta_do_banco'
        | 'sem_copia';
    };

// ─── Pedidos excluídos (migração 040) ────────────────────────────────────────
//
// Excluir continua apagando o pedido de `orders` — listas, filas, metas e
// relatórios não precisam saber de nada. O que muda é que, um instante antes
// do DELETE, o pedido inteiro é copiado para `deleted_orders`, com quem apagou
// e quando. É o que a aba "Excluídos" do admin lê. Pedido do Yan (03/09/2026),
// depois de dois pedidos da CS sumirem sem rastro nenhum.

/** `deleted_orders` vem da migração 040 — mesmo cuidado das outras. */
async function detectarPedidosExcluidos(): Promise<boolean> {
  return detectar('deleted_orders', 'id');
}

/**
 * A cópia leva o que a aba precisa mostrar sem consultar mais nada: as peças
 * já com referência e tamanho, o cliente e o representante — porque, depois
 * do DELETE, os itens não existem mais para serem resolvidos.
 */
const COLUNAS_DA_COPIA =
  '*, items:order_items(*, product:products(sku, name), variant:product_variants(size)), ' +
  'customer:customers(name, cnpj), rep:users!orders_rep_id_fkey(name)';

type ResultadoDaCopia = 'guardada' | 'sem_tabela' | 'falhou';

async function guardarCopiaAntesDeExcluir(
  id: string,
  company_id: string,
  quem: { id: string; nome: string },
): Promise<ResultadoDaCopia> {
  if (!(await detectarPedidosExcluidos())) return 'sem_tabela';

  // O select rico depende dos embeds; se algum faltar (banco antigo), a cópia
  // sai sem eles — melhor um retrato incompleto do que nenhum.
  let pedido: unknown = null;
  const rico = await supabase
    .from('orders')
    .select(COLUNAS_DA_COPIA)
    .eq('id', id)
    .eq('company_id', company_id)
    .maybeSingle();
  if (!rico.error && rico.data) {
    pedido = rico.data;
  } else {
    const simples = await supabase
      .from('orders')
      .select('*, items:order_items(*)')
      .eq('id', id)
      .eq('company_id', company_id)
      .maybeSingle();
    pedido = simples.data ?? null;
  }
  if (!pedido) return 'falhou';

  const { error } = await supabase.from('deleted_orders').insert({
    company_id,
    order_id: id,
    order_number: (pedido as { order_number?: number | null }).order_number ?? null,
    deleted_by: quem.id,
    deleted_by_name: quem.nome,
    snapshot: pedido,
  });
  return error ? 'falhou' : 'guardada';
}

export async function deleteOrder(
  id: string,
  company_id: string,
  rep_id: string,
  role: AuthRole,
  /** Nome de quem está excluindo — vai gravado na cópia, para a aba do admin. */
  nome_de_quem_exclui = '',
): Promise<DeleteOrderResult> {
  // `erp_requested_at` é da 049, e o código sobe antes de o SQL rodar: pedir a
  // coluna num banco que ainda não a tem derruba o SELECT inteiro e o pedido
  // viraria "não encontrado". Então a sonda decide o que pedir — e "não sei"
  // NÃO vira "não existe" aqui (ver a recusa logo abaixo).
  const temSolicitacao = await detectarComCerteza('orders', 'erp_requested_at');
  const colunas =
    temSolicitacao === 'existe'
      ? 'id, rep_id, invoiced, erp_order_id, erp_requested_at'
      : 'id, rep_id, invoiced, erp_order_id';

  const { data: order } = await supabase
    .from('orders')
    .select(colunas)
    .eq('id', id)
    .eq('company_id', company_id)
    .maybeSingle();

  if (!order) return { ok: false, reason: 'not_found' };
  // `as unknown`: o select dinâmico (com/sem a coluna da 049) tira do
  // supabase-js a inferência do shape — mesmo caso do getOrderById.
  const o = order as unknown as {
    rep_id: string;
    invoiced: boolean | null;
    erp_order_id?: string | null;
    erp_requested_at?: string | null;
  };
  // Representante e SAC (056) só apagam o próprio pedido.
  if (vendeEmNomeProprio(role) && o.rep_id !== rep_id) return { ok: false, reason: 'forbidden' };
  if (o.invoiced) return { ok: false, reason: 'invoiced' };
  // Pedido com número do Control já existe LÁ (integração, fase 0). Apagar aqui
  // deixaria o Control com um pedido que o app não conhece mais — e o
  // faturamento dele chegaria procurando um número sem dono. Vale para todos,
  // admin incluído: o caminho é o financeiro corrigir, não o pedido sumir.
  if (o.erp_order_id) return { ok: false, reason: 'tem_numero_erp' };

  // Sem saber se a 049 existe não dá para saber se há solicitação em aberto —
  // e é justamente este o guarda que impede o pedido órfão no Control. Apagar
  // na dúvida, por um soluço de rede, é o pior desfecho possível: a recusa é
  // "tente de novo", nada foi excluído.
  if (temSolicitacao === 'nao_sei') return { ok: false, reason: 'sem_resposta_do_banco' };

  // Solicitado ao Control e ainda sem número (049): o pedido JÁ SAIU na fila
  // GET /partner/v1/pedidos e pode estar sendo gravado no Control neste
  // segundo. Apagar aqui deixa o Control com um pedido órfão — e ele nem
  // apareceria em GET /partner/v1/pedidos/excluidos, que só lista quem tinha
  // número. A saída é cancelar a solicitação primeiro
  // (PATCH /orders/:id/cancelar-solicitacao): sem solicitação em aberto, o
  // pedido volta a ser um aprovado comum e a exclusão passa.
  if (o.erp_requested_at) return { ok: false, reason: 'solicitado_ao_erp' };

  // Com a tabela no ar, a cópia é obrigatória: se ela não gravou, o pedido não
  // é apagado — é exatamente o "sumiu sem rastro" que a 040 existe para evitar.
  // Sem a tabela (migração ainda não rodada), exclui como sempre excluiu.
  const copia = await guardarCopiaAntesDeExcluir(id, company_id, { id: rep_id, nome: nome_de_quem_exclui });
  if (copia === 'falhou') return { ok: false, reason: 'sem_copia' };

  // order_items tem ON DELETE CASCADE — somem junto.
  const { error } = await supabase.from('orders').delete().eq('id', id).eq('company_id', company_id);
  if (error) return { ok: false, reason: 'not_found' };
  return { ok: true };
}

/** A aba "Excluídos" do admin: os mais recentes primeiro. `null` = o banco falhou. */
export async function listDeletedOrders(company_id: string): Promise<PedidoExcluido[] | null> {
  // Sem a migração 040 não há o que listar — a aba fica vazia, sem erro.
  if (!(await detectarPedidosExcluidos())) return [];
  const { data, error } = await supabase
    .from('deleted_orders')
    .select('id, order_id, order_number, deleted_at, deleted_by_name, snapshot')
    .eq('company_id', company_id)
    .order('deleted_at', { ascending: false })
    .limit(200);
  if (error) return null;
  return (data ?? []) as PedidoExcluido[];
}

export type DescontoResult =
  | { ok: true; order: Order }
  | { ok: false; reason: 'not_found' | 'forbidden' | 'tarde_demais' | 'sem_coluna' | 'maior_que_o_pedido' | 'sem_foto_do_erp' };

/**
 * O percentual que corresponde a um desconto em REAIS.
 *
 * Seis casas porque o percentual é o que fica guardado: R$ 8,90 sobre
 * R$ 1.234,56 dá 0,720915…%, e cortar em duas casas devolveria R$ 8,89 — um
 * centavo a menos do que foi combinado com o lojista (ver migração 032).
 *
 * `null` quando o desconto passa do valor do pedido: isso não é desconto, é
 * erro de digitação, e virar 100% em silêncio seria dar a mercadoria.
 */
function percentualDoValor(valor: number, bruto: number): number | null {
  if (bruto <= 0) return valor > 0 ? null : 0;
  if (valor > bruto) return null;
  return Number(((valor / bruto) * 100).toFixed(6));
}

/**
 * O percentual de desconto do pedido inteiro.
 *
 * Quem pode e quando é o `podeMexerNoPedido`: o representante nos próprios,
 * enquanto estão com ele; o gerente em tudo que ainda não virou nota.
 *
 * O total é recalculado A PARTIR DOS ITENS, nunca do total gravado: aplicar o
 * percentual sobre o total anterior descontaria em cima do já descontado a cada
 * troca de percentual (10% depois 10% viraria 19%).
 *
 * Os `unit_price` não são tocados. O formulário do Control tem campo próprio
 * para o desconto (DESC % em AB46) e espera a coluna UNIT com o preço de
 * tabela — ver a migração 029.
 */
export async function setOrderDiscount(
  id: string,
  company_id: string,
  rep_id: string,
  role: AuthRole,
  desconto: { percent?: number | undefined; valor?: number | undefined },
  vendaInterna = false,
): Promise<DescontoResult> {
  const { data: order } = await supabase
    .from('orders')
    .select('id, rep_id, status, invoiced')
    .eq('id', id)
    .eq('company_id', company_id)
    .maybeSingle();

  if (!order) return { ok: false, reason: 'not_found' };
  const o = order as unknown as Order;

  const acesso = podeMexerNoPedido(o, role, rep_id, vendaInterna);
  if (acesso !== 'ok') return { ok: false, reason: acesso };

  // Pedido já lançado sem foto do que o Control conhece (lançado antes da 046):
  // a foto sai AGORA, antes de mexer. Se ela falha, a edição SEGUE mesmo assim
  // — ver fotoDoErpSemTravar.
  await fotoDoErpSemTravar(o, company_id);

  const { data: itens } = await supabase
    .from('order_items')
    .select('total')
    .eq('order_id', id);

  const bruto = (itens ?? []).reduce((s, i) => s + Number((i as { total: number }).total), 0);

  // Desconto em REAIS vira percentual aqui, com a soma que o servidor calculou —
  // nunca com um total vindo do aparelho, que pode estar velho ou adulterado.
  const percent =
    desconto.valor != null ? percentualDoValor(desconto.valor, bruto) : (desconto.percent ?? 0);
  if (percent == null) return { ok: false, reason: 'maior_que_o_pedido' };

  const total = Number((bruto * (1 - percent / 100)).toFixed(2));

  const { data, error } = await supabase
    .from('orders')
    .update({ discount_percent: percent, total, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('company_id', company_id)
    .select()
    .maybeSingle();

  // Sem a migração 028 o PostgREST recusa a coluna. Falha com motivo, em vez de
  // gravar o total descontado e perder o registro de quanto foi dado.
  if (error) return { ok: false, reason: 'sem_coluna' };
  if (!data) return { ok: false, reason: 'not_found' };
  return { ok: true, order: data as Order };
}

/**
 * Quem pode MEXER num pedido — peças, desconto e condição de pagamento passam
 * todos por este portão, para as três coisas nunca divergirem.
 *
 * Representante: nos PRÓPRIOS pedidos, até a fábrica DECIDIR. O pedido dele
 * nasce direto na fila (`pending_approval`) — se a fila já fosse "da fábrica",
 * ele não teria janela nenhuma para corrigir o que acabou de passar. O que
 * fecha a mão dele é a decisão do gerente (aprovado), não o envio — regra do
 * Yan (14/08/2026): a Simone passa o pedido e precisa poder alterar.
 *
 * Gerente/admin: em tudo que ainda está nas mãos da fábrica — triagem, fila e
 * até o já aprovado: "o gerente pode mudar o pedido do representante e do
 * cliente".
 *
 * VENDA INTERNA (031): o teto dela é o CARIMBO, não o envio. Quem fatura o
 * pedido dela é ela mesma (não há integração que avise), então enquanto o
 * carimbo não veio o pedido continua na mão dela — inclusive já enviado à
 * fábrica. Regra do Yan (01/09/2026): "ela tem que poder alterar esses
 * pedidos, só trava depois de marcar como faturado".
 *
 * Ninguém: pedido faturado ou já no ERP. A nota saiu por aquele valor; mexer
 * aqui criaria uma verdade diferente da do Control.
 */
/**
 * A foto do que o Control conhece (046), tirada antes de uma edição — SEM
 * travar a edição quando ela falha.
 *
 * Até 23/09/2026 a edição parava com 503 quando a foto não saía (soluço na
 * detecção da tabela ou na busca): a ideia era não perder o aviso "mudou depois
 * de ir para o ERP". Na prática travou a Simone num pedido antigo, e o Yan
 * cravou: "não pode travar nada agora, o Fábio vai demorar pra API". Então a
 * falha fica registrada no log e a venda segue; o que se perde é só o aviso
 * daquela mudança — a próxima foto sai com ela dentro.
 */
async function fotoDoErpSemTravar(o: Pick<Order, 'id' | 'status'>, company_id: string): Promise<void> {
  const foto = await garantirFotoDoErp(o, company_id);
  if (foto === 'falhou') {
    console.error(`[046] sem foto do Control para o pedido ${o.id}; a edição segue sem ela`);
  }
}

/**
 * O portão de "mexer no pedido em aberto". A regra mora no shared desde
 * 05/11/2026 (`podeMexerNoPedido`), porque o fracionamento precisa da MESMA na
 * tela; aqui fica só o nome que as edições deste arquivo já usavam.
 */
function podeMexerNoPedido(
  o: Order,
  role: AuthRole,
  user_id: string,
  vendaInterna = false,
): 'ok' | 'forbidden' | 'tarde_demais' {
  return podeMexerNoPedidoAberto(o, role, user_id, vendaInterna);
}

export interface ItemEditado {
  product_id: string;
  variant_id?: string | undefined;
  quantity: number;
}

export type EditarPecasResult =
  | { ok: true; order: OrderWithItems }
  | {
      ok: false;
      reason:
        | 'not_found'
        | 'forbidden'
        | 'tarde_demais'
        | 'price_not_found'
        | 'save_failed'
        | 'sem_foto_do_erp'
        | 'original_nao_guardado';
    };

/**
 * Troca as peças de um pedido que ainda não foi para a fábrica.
 *
 * É a triagem de verdade: a loja monta o pedido dela, mas quem conhece o
 * cliente é o representante — ele tira a peça que sabe que não vai vender e
 * acrescenta a que o lojista esqueceu. O gerente faz o mesmo ajuste fino na
 * fila dele, antes de aprovar.
 *
 * O corpo traz só (produto × variante × quantidade). Preço NUNCA vem do
 * aparelho: cada linha é reprecificada pela tabela do pedido, com a mesma
 * régua do `createOrder` — inclusive a faixa maior do EG/48-54. E o desconto
 * do pedido continua valendo: o total sai da soma nova × (1 − desconto).
 */
export async function setOrderItems(
  id: string,
  company_id: string,
  user_id: string,
  role: AuthRole,
  itens: ItemEditado[],
  vendaInterna = false,
): Promise<EditarPecasResult> {
  // `select('*')` de propósito: traz `price_table_id` (025) e `discount_percent`
  // (029) quando existem, sem quebrar quando a migração ainda não rodou.
  const { data: order } = await supabase
    .from('orders')
    .select('*')
    .eq('id', id)
    .eq('company_id', company_id)
    .maybeSingle();

  if (!order) return { ok: false, reason: 'not_found' };
  const o = order as Order;

  const acesso = podeMexerNoPedido(o, role, user_id, vendaInterna);
  if (acesso !== 'ok') return { ok: false, reason: acesso };

  // ANTES de trocar qualquer peça: a foto do que o representante fechou (044).
  // Só a primeira vale, e rascunho não entra — quem está montando o pedido não
  // está cortando nada.
  //
  // Se a foto FALHA (a tabela existe e o banco recusou), a edição não passa:
  // cortar sem ela apagaria o original para sempre — a próxima foto já sairia
  // com o corte dentro, e o "veio assim, foi faturado assado" perderia a
  // primeira metade. Tabela ausente (044 não rodou) ou foto já tirada seguem.
  const original = await guardarOriginal(o, 'edicao', user_id);
  if (original === 'falhou') return { ok: false, reason: 'original_nao_guardado' };

  // Pedido já lançado sem foto do que o Control conhece (lançado antes da 046):
  // a foto sai AGORA, antes de mexer. Se ela falha, a edição SEGUE mesmo assim
  // — ver fotoDoErpSemTravar.
  await fotoDoErpSemTravar(o, company_id);

  // A tabela DO pedido, com a mesma dedução de sempre: a gravada (025), senão a
  // do cadastro do cliente, senão a do representante dono.
  let tabela: string | null = o.price_table_id ?? null;
  if (!tabela && o.customer_id) {
    const { data: cli } = await supabase
      .from('customers')
      .select('price_table_id')
      .eq('id', o.customer_id)
      .maybeSingle();
    tabela = (cli as { price_table_id: string | null } | null)?.price_table_id ?? null;
  }
  if (!tabela) {
    const { data: rep } = await supabase
      .from('users')
      .select('price_table_id')
      .eq('id', o.rep_id)
      .maybeSingle();
    tabela = (rep as { price_table_id: string | null } | null)?.price_table_id ?? null;
  }

  const productIds = [...new Set(itens.map((i) => i.product_id))];
  const variantIds = [...new Set(itens.map((i) => i.variant_id).filter((v): v is string => !!v))];
  const [priceMap, sizeMap] = await Promise.all([
    getPriceMap(tabela, productIds),
    getSizeMap(variantIds),
  ]);

  let novos: Array<{
    order_id: string;
    product_id: string;
    variant_id: string | null;
    quantity: number;
    unit_price: number;
    total: number;
  }>;
  try {
    novos = itens.map((item) => {
      const preco = priceMap.get(item.product_id);
      if (preco === undefined) throw new Error('PRICE_NOT_FOUND');
      const unit_price = precoDoTamanho(
        item.variant_id ? sizeMap.get(item.variant_id) : null,
        preco.price,
        preco.price_larger,
      );
      if (unit_price == null) throw new Error('PRICE_NOT_FOUND');
      return {
        order_id: id,
        product_id: item.product_id,
        variant_id: item.variant_id ?? null,
        quantity: item.quantity,
        unit_price,
        total: Number((item.quantity * unit_price).toFixed(2)),
      };
    });
  } catch {
    return { ok: false, reason: 'price_not_found' };
  }

  const bruto = novos.reduce((s, n) => s + n.total, 0);
  const pct = Number(o.discount_percent ?? 0);
  const total = Number((bruto * (1 - pct / 100)).toFixed(2));

  // Troca de fato: guarda os antigos, apaga, insere os novos. Se a inserção
  // falhar no meio, repõe os antigos — e um pedido que porventura fique com o
  // total antigo e itens novos diverge para MENOS, que é a direção visível
  // (mesma escolha do corrigir-pedidos: divergência que aparece, não que cobra).
  const { data: antigos } = await supabase.from('order_items').select('*').eq('order_id', id);
  const { error: eDel } = await supabase.from('order_items').delete().eq('order_id', id);
  if (eDel) return { ok: false, reason: 'save_failed' };

  const { error: eIns } = await supabase.from('order_items').insert(novos);
  if (eIns) {
    if (antigos && antigos.length > 0) await supabase.from('order_items').insert(antigos);
    return { ok: false, reason: 'save_failed' };
  }

  const { error: eUpd } = await supabase
    .from('orders')
    .update({ total, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('company_id', company_id);
  if (eUpd) return { ok: false, reason: 'save_failed' };

  const { data: atualizado } = await supabase
    .from('orders')
    .select('*, items:order_items(*)')
    .eq('id', id)
    .eq('company_id', company_id)
    .maybeSingle();

  return { ok: true, order: (atualizado ?? { ...o, total, items: novos }) as OrderWithItems };
}

export type TrocaDeTabelaResult =
  | ({ ok: true; order: OrderWithItems } & ResultadoDaTrocaDeTabela)
  | {
      ok: false;
      reason:
        | 'not_found'
        | 'sem_coluna'
        | 'price_not_found'
        | 'save_failed'
        | 'original_nao_guardado'
        | Exclude<PodeTrocarTabela, 'ok'>;
    };

/**
 * TROCAR A TABELA DE PREÇO DO PEDIDO já feito (Yan, 27/10/2026). Quem pode e
 * até quando: `podeTrocarTabelaDoPedido` (shared) — financeiro e admin até
 * faturar; a venda interna no próprio pedido até o financeiro lançar no
 * Control.
 *
 * Reprecifica os itens pela tabela nova com a MESMA régua do `setOrderItems`
 * (preço nunca vem do aparelho; faixa maior do EG/48-54 inclusive), mantendo
 * quantidades e desconto. Com `simular`, só calcula — é a prévia da tela, que
 * mostra quanto o total muda antes de confirmar. Se algum produto não tem
 * preço na tabela nova, nada muda.
 *
 * Antes de gravar: a foto do que o representante fechou (044) e, no pedido já
 * lançado, a do que o Control conhece (046) — a foto que falha NÃO trava a
 * troca (ordem de 23/09/2026).
 */
export async function trocarTabelaDoPedido(
  id: string,
  company_id: string,
  quem: { id: string; role: AuthRole; venda_interna?: boolean },
  price_table_id: string,
  simular = false,
): Promise<TrocaDeTabelaResult> {
  const { data: lido } = await supabase
    .from('orders')
    .select('*, items:order_items(*)')
    .eq('id', id)
    .eq('company_id', company_id)
    .maybeSingle();
  if (!lido) return { ok: false, reason: 'not_found' };
  const o = lido as unknown as OrderWithItems;

  const acesso = podeTrocarTabelaDoPedido(o, quem.role, quem.id, quem.venda_interna);
  if (acesso !== 'ok') return { ok: false, reason: acesso };

  // `orders.price_table_id` é da migração 025.
  if (!(await detectarColunaDaTabela())) return { ok: false, reason: 'sem_coluna' };

  // A tabela nova (da empresa, ativa) é conferida pelo CONTROLADOR: este
  // arquivo nunca consulta `price_tables` — a tabela gravada num pedido não
  // depende de ela estar ativa (tests/tabela-inativa.test.ts).

  const antes = o.price_table_id ?? null;
  const jaNoControl = pedidoJaLancadoNoControl(o);
  const totalAntes = Number(o.total ?? 0);
  const itens = o.items ?? [];

  // A mesma tabela (duplo toque): nada a gravar.
  if (antes === price_table_id) {
    return {
      ok: true,
      order: o,
      tabela_antes: antes,
      tabela_depois: price_table_id,
      total_antes: totalAntes,
      total_depois: totalAntes,
      mudou: false,
      ja_no_control: jaNoControl,
    };
  }

  const productIds = [...new Set(itens.map((i) => i.product_id))];
  const variantIds = [...new Set(itens.map((i) => i.variant_id).filter((v): v is string => !!v))];
  const [priceMap, sizeMap] = await Promise.all([getPriceMap(price_table_id, productIds), getSizeMap(variantIds)]);

  let novos: Array<{
    order_id: string;
    product_id: string;
    variant_id: string | null;
    quantity: number;
    unit_price: number;
    total: number;
  }>;
  try {
    novos = itens.map((item) => {
      const preco = priceMap.get(item.product_id);
      if (preco === undefined) throw new Error('PRICE_NOT_FOUND');
      const unit_price = precoDoTamanho(
        item.variant_id ? sizeMap.get(item.variant_id) : null,
        preco.price,
        preco.price_larger,
      );
      if (unit_price == null) throw new Error('PRICE_NOT_FOUND');
      return {
        order_id: id,
        product_id: item.product_id,
        variant_id: item.variant_id ?? null,
        quantity: item.quantity,
        unit_price,
        total: Number((item.quantity * unit_price).toFixed(2)),
      };
    });
  } catch {
    return { ok: false, reason: 'price_not_found' };
  }

  const bruto = novos.reduce((s, n) => s + n.total, 0);
  const pct = Number(o.discount_percent ?? 0);
  const totalDepois = Number((bruto * (1 - pct / 100)).toFixed(2));

  const resultado = {
    tabela_antes: antes,
    tabela_depois: price_table_id,
    total_antes: totalAntes,
    total_depois: totalDepois,
    ja_no_control: jaNoControl,
  };
  if (simular) return { ok: true, order: o, mudou: false, ...resultado };

  const original = await guardarOriginal(o, 'edicao', quem.id);
  if (original === 'falhou') return { ok: false, reason: 'original_nao_guardado' };
  await fotoDoErpSemTravar(o, company_id);

  // O pedido primeiro, e só se ele continua trocável: o faturamento (ou o
  // lançamento, para a venda interna) chegando no meio não passa por cima.
  let gravar = supabase
    .from('orders')
    .update({ price_table_id, total: totalDepois, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('company_id', company_id)
    .neq('status', 'rejected')
    .or('invoiced.is.null,invoiced.eq.false');
  if (quem.role === 'rep') gravar = gravar.neq('status', 'sent_erp').is('erp_order_id', null);
  const { data: gravado, error: eOrd } = await gravar.select('id').maybeSingle();
  if (eOrd || !gravado) return { ok: false, reason: eOrd ? 'save_failed' : quem.role === 'rep' ? 'ja_lancado' : 'faturado' };

  // Os itens: guarda os antigos, apaga, insere os novos; se falhar no meio,
  // repõe os antigos e a tabela/total de antes (divergência nunca fica calada).
  const { data: antigos } = await supabase.from('order_items').select('*').eq('order_id', id);
  const desfazer = async () => {
    if (antigos && antigos.length > 0) await supabase.from('order_items').insert(antigos);
    await supabase
      .from('orders')
      .update({ price_table_id: antes, total: totalAntes, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('company_id', company_id);
  };
  const { error: eDel } = await supabase.from('order_items').delete().eq('order_id', id);
  if (eDel) {
    await desfazer();
    return { ok: false, reason: 'save_failed' };
  }
  const { error: eIns } = await supabase.from('order_items').insert(novos);
  if (eIns) {
    await desfazer();
    return { ok: false, reason: 'save_failed' };
  }

  console.info(
    `[troca-tabela] pedido ${o.order_number ?? id}: tabela ${antes ?? '-'} -> ${price_table_id}, total ${totalAntes} -> ${totalDepois}, por ${quem.id} (${quem.role})`,
  );

  const { data: atualizado } = await supabase
    .from('orders')
    .select('*, items:order_items(*)')
    .eq('id', id)
    .eq('company_id', company_id)
    .maybeSingle();
  return {
    ok: true,
    order: (atualizado ?? { ...o, price_table_id, total: totalDepois, items: novos }) as OrderWithItems,
    mudou: true,
    ...resultado,
  };
}

export type PagamentoResult =
  | { ok: true; order: Order }
  | { ok: false; reason: 'not_found' | 'forbidden' | 'tarde_demais' | 'condicao_invalida' | 'sem_coluna' | 'sem_foto_do_erp' };

/**
 * Troca a condição de pagamento de um pedido em aberto.
 *
 * Na criação a condição é acessória (inválida = pedido segue sem ela), mas aqui
 * a intenção é explícita: quem está TROCANDO uma condição quer aquela condição.
 * Id inválido é recusado com motivo, em vez de silenciosamente virar "sem
 * condição". `null` remove — o COND PGTO da planilha volta a sair em branco.
 */
export async function setOrderPayment(
  id: string,
  company_id: string,
  user_id: string,
  role: AuthRole,
  payment_condition_id: string | null,
  vendaInterna = false,
): Promise<PagamentoResult> {
  const { data: order } = await supabase
    .from('orders')
    .select('id, rep_id, status, invoiced')
    .eq('id', id)
    .eq('company_id', company_id)
    .maybeSingle();

  if (!order) return { ok: false, reason: 'not_found' };
  const o = order as unknown as Order;

  const acesso = podeMexerNoPedido(o, role, user_id, vendaInterna);
  if (acesso !== 'ok') return { ok: false, reason: acesso };

  if (!(await detectarColunaDaCondicao())) return { ok: false, reason: 'sem_coluna' };

  // Pedido já lançado sem foto do que o Control conhece (lançado antes da 046):
  // a foto sai AGORA, antes de mexer. Se ela falha, a edição SEGUE mesmo assim
  // — ver fotoDoErpSemTravar.
  await fotoDoErpSemTravar(o, company_id);

  let gravar: string | null = null;
  if (payment_condition_id) {
    gravar = await condicaoValida(payment_condition_id, company_id);
    if (!gravar) return { ok: false, reason: 'condicao_invalida' };
  }

  const { data, error } = await supabase
    .from('orders')
    .update({ payment_condition_id: gravar, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('company_id', company_id)
    .select()
    .maybeSingle();

  if (error || !data) return { ok: false, reason: 'not_found' };
  return { ok: true, order: data as Order };
}

export type CorrigirNumeroErpResult =
  | { ok: true; erp_order_id: string }
  | { ok: false; motivo: 'em_uso'; pedido_em_uso: PedidoComONumeroErp | null }
  | { ok: false; motivo: 'not_found' | 'formato' | 'nao_lancado' | 'ja_faturado' | 'erro' };

/**
 * Corrige o número do Control de um pedido já lançado.
 *
 * Existe porque errar o número é fácil (o diálogo sugere o próximo da
 * sequência, e a sugestão pode não ser o que o Control deu) e o estrago é
 * grande: é por esse número que o faturamento do ERP acha o pedido. Sem
 * conserto, o pedido ficaria esperando uma nota que nunca chega.
 *
 * Depois da NOTA o número não muda mais: aí ele é o que está no documento
 * fiscal, e divergir disso seria criar uma segunda verdade.
 */
export async function corrigirNumeroErp(
  id: string,
  company_id: string,
  numeroDigitado: string,
  /** Quem corrigiu — vai para a origem do número e para o rastro (048). */
  quem: { id?: string | null; nome?: string | null } = {},
): Promise<CorrigirNumeroErpResult> {
  const numero = normalizarNumeroErp(numeroDigitado);
  if (!numero || !numeroErpValido(numero)) return { ok: false, motivo: 'formato' };

  // `*` de propósito: `order_number` (009/012) é opcional em todo o resto do
  // código, e pedi-la pelo nome faria um banco sem ela responder 42703 — que,
  // lido só pelo `data`, viraria "pedido não encontrado" para um pedido que
  // existe. E o erro é lido: falha de banco não pode virar 404.
  const { data: pedido, error: erroLeitura } = await supabase
    .from('orders')
    .select('*')
    .eq('id', id)
    .eq('company_id', company_id)
    .maybeSingle();
  if (erroLeitura) {
    console.error(`[numero] falha ao ler o pedido ${id} para corrigir o número: ${erroLeitura.message}`);
    return { ok: false, motivo: 'erro' };
  }
  if (!pedido) return { ok: false, motivo: 'not_found' };
  const o = pedido as {
    order_number?: number | null;
    status: Order['status'];
    invoiced: boolean | null;
    erp_order_id: string | null;
  };
  if (o.status !== 'sent_erp' || !o.erp_order_id) return { ok: false, motivo: 'nao_lancado' };
  if (o.invoiced) return { ok: false, motivo: 'ja_faturado' };

  // O mesmo número de novo (duplo toque): nada a gravar. Regravar trocaria a
  // origem e o "quando" do número sem mudança nenhuma. Grafia diferente do que
  // está gravado segue e grava — é a normalização chegando.
  if (o.erp_order_id === numero) return { ok: true, erp_order_id: numero };

  const dono = await pedidoComONumeroErp(company_id, numero, id);
  if (dono) return { ok: false, motivo: 'em_uso', pedido_em_uso: dono };

  // A correção é um dos quatro escritores do número: fica dito no pedido (048).
  const patch = await gravarOrigemDoNumero(
    { erp_order_id: numero, updated_at: new Date().toISOString() },
    'correcao',
    quem.id ?? null,
  );
  const { error } = await supabase
    .from('orders')
    .update(patch)
    .eq('id', id)
    .eq('company_id', company_id);
  if (error) {
    if ((error as { code?: string }).code !== CHAVE_DUPLICADA) return { ok: false, motivo: 'erro' };
    return { ok: false, motivo: 'em_uso', pedido_em_uso: await pedidoComONumeroErp(company_id, numero, id) };
  }
  // A foto do que o Control conhece passa a apontar o número certo (046).
  await atualizarNumeroNaFoto(id, company_id, numero);
  // E o rastro: de qual número para qual, e quem. Nunca derruba a correção.
  await registrarEventoErp({
    company_id,
    order_id: id,
    order_number: o.order_number ?? null,
    tipo: 'numero_corrigido',
    origem: 'tela',
    por: quem.id ?? null,
    por_nome: quem.nome ?? null,
    antes: { erp_order_id: o.erp_order_id },
    depois: { erp_order_id: numero },
  });
  return { ok: true, erp_order_id: numero };
}

/**
 * O último número do Control lançado nesta empresa — é dele que a tela sugere
 * o próximo, para a Larissa seguir a ordem de lá sem consultar o ERP.
 */
export async function ultimoNumeroErp(company_id: string): Promise<string | null> {
  const { data } = await supabase
    .from('orders')
    .select('erp_order_id')
    .eq('company_id', company_id)
    .not('erp_order_id', 'is', null)
    .order('synced_at', { ascending: false, nullsFirst: false })
    .limit(1);
  const linha = (data ?? [])[0] as { erp_order_id: string | null } | undefined;
  return linha?.erp_order_id ?? null;
}

export type SolicitarErpResult =
  | {
      ok: true;
      /** Quando foi solicitado (o de agora, ou o de antes se já estava). */
      solicitado_em: string;
      /** `true` = já estava solicitado; nada foi gravado nem registrado. */
      ja_solicitado: boolean;
    }
  | {
      ok: false;
      reason:
        | 'not_found'
        | 'nao_aprovado'
        | 'ja_faturado'
        | 'ja_lancado'
        | 'canal_manual'
        | 'canal_indisponivel'
        | 'sem_migracao'
        | 'erro';
      /** Em `ja_lancado`: o número que o pedido já tem. */
      erp_order_id?: string;
    };

/** O que a solicitação lê do pedido. `*` de propósito: as colunas da 049 podem não existir. */
interface PedidoParaSolicitar {
  order_number?: number | null;
  status: Order['status'];
  invoiced?: boolean | null;
  erp_order_id: string | null;
  erp_requested_at?: string | null;
  erp_requested_by?: string | null;
}

/**
 * Lê o pedido dentro da empresa para solicitar ou cancelar a solicitação.
 * `falhou` separa "o banco não respondeu" (500) de "não existe" (404).
 */
async function lerPedidoParaSolicitar(
  id: string,
  company_id: string,
  rotulo: string,
): Promise<{ pedido: PedidoParaSolicitar | null; falhou: boolean }> {
  const { data, error } = await supabase
    .from('orders')
    .select('*')
    .eq('id', id)
    .eq('company_id', company_id)
    .maybeSingle();
  if (error) {
    console.error(`[${rotulo}] falha ao ler o pedido ${id}: ${error.message}`);
    return { pedido: null, falhou: true };
  }
  return { pedido: (data as PedidoParaSolicitar | null) ?? null, falhou: false };
}

/**
 * "Lançar no Control" com o canal de pedidos na API (049, decisão 2 de
 * 16/09/2026).
 *
 * O lançamento continua sendo UM CLIQUE do financeiro — só que, com o canal
 * na API, ele não digita número nenhum: o clique SOLICITA. O pedido ganha
 * `erp_requested_at`/`erp_requested_by`, entra na fila que o Control puxa
 * (GET /partner/v1/pedidos) e fica como está (approved, sem número) até o
 * Control confirmar pelo POST /confirmar — aí vira sent_erp com o número. A
 * tela fica consultando GET /orders/:id até isso acontecer.
 *
 * Regras, nesta ordem: existe → ainda sem número → não faturado → aprovado →
 * canal na API → a 049 rodou → se já está solicitado, responde ok sem gravar
 * (idempotente: o segundo clique, ou o clique depois do tempo esgotar, só
 * volta a esperar) → grava só se ninguém mexeu no meio → evento
 * 'solicitado_ao_erp'. Status nunca muda aqui.
 */
export async function solicitarLancamentoNoErp(
  id: string,
  company_id: string,
  quem: { id: string; nome?: string | null },
): Promise<SolicitarErpResult> {
  const ler = () => lerPedidoParaSolicitar(id, company_id, 'solicitar-erp');

  const responderPeloEstado = (o: PedidoParaSolicitar): SolicitarErpResult | null => {
    if (o.erp_order_id) return { ok: false, reason: 'ja_lancado', erp_order_id: o.erp_order_id };
    if (o.invoiced) return { ok: false, reason: 'ja_faturado' };
    if (o.status !== 'approved') return { ok: false, reason: 'nao_aprovado' };
    if (o.erp_requested_at) return { ok: true, solicitado_em: o.erp_requested_at, ja_solicitado: true };
    return null;
  };

  const leitura = await ler();
  if (leitura.falhou) return { ok: false, reason: 'erro' };
  if (!leitura.pedido) return { ok: false, reason: 'not_found' };
  const o = leitura.pedido;

  // As três recusas de estado vêm ANTES do canal: um pedido já lançado ou já
  // faturado não é caso de "canal", é caso de "não há o que solicitar".
  if (o.erp_order_id) return { ok: false, reason: 'ja_lancado', erp_order_id: o.erp_order_id };
  if (o.invoiced) return { ok: false, reason: 'ja_faturado' };
  if (o.status !== 'approved') return { ok: false, reason: 'nao_aprovado' };

  let canais: Canais;
  try {
    canais = await lerCanaisDaTela(company_id);
  } catch {
    return { ok: false, reason: 'canal_indisponivel' };
  }
  if (canais.pedido_erp !== 'api') return { ok: false, reason: 'canal_manual' };

  // A 049 rodou? Sonda que não responde não pode virar "migração pendente"
  // (a Larissa leria "ainda não funciona" por um soluço de rede): é o mesmo
  // "tente de novo" do canal.
  const coluna = await detectarComCerteza('orders', 'erp_requested_at');
  if (coluna === 'nao_sei') return { ok: false, reason: 'canal_indisponivel' };
  if (coluna === 'nao_existe') return { ok: false, reason: 'sem_migracao' };

  if (o.erp_requested_at) return { ok: true, solicitado_em: o.erp_requested_at, ja_solicitado: true };

  const agora = new Date().toISOString();
  const { data: afetadas, error } = await supabase
    .from('orders')
    .update({ erp_requested_at: agora, erp_requested_by: quem.id, updated_at: agora })
    .eq('id', id)
    .eq('company_id', company_id)
    // Só se o pedido continua como foi lido: aprovado, sem número, NÃO
    // faturado e ainda não solicitado. Dois cliques ao mesmo tempo gravam um só
    // (e um só evento); um carimbo manual que caia entre a leitura e o UPDATE
    // não deixa pedido faturado marcado como "Solicitado ao Control" — o
    // relido responde ja_faturado.
    .eq('status', 'approved')
    .is('erp_order_id', null)
    .or('invoiced.is.null,invoiced.eq.false')
    .is('erp_requested_at', null)
    .select('id');
  if (error) {
    console.error(`[solicitar-erp] falha ao solicitar o pedido ${id}: ${error.message}`);
    return { ok: false, reason: 'erro' };
  }

  if (!Array.isArray(afetadas) || afetadas.length === 0) {
    // Alguém mexeu entre a leitura e a gravação: responde pelo estado de agora.
    const relido = await ler();
    if (relido.falhou) return { ok: false, reason: 'erro' };
    if (!relido.pedido) return { ok: false, reason: 'not_found' };
    return responderPeloEstado(relido.pedido) ?? { ok: false, reason: 'erro' };
  }

  // O rastro (048/049). Nunca derruba a solicitação: ela já está gravada.
  await registrarEventoErp({
    company_id,
    order_id: id,
    order_number: o.order_number ?? null,
    tipo: 'solicitado_ao_erp',
    origem: 'tela',
    por: quem.id,
    por_nome: quem.nome ?? null,
    antes: null,
    depois: { erp_order_id: null, erp_requested_at: agora, erp_requested_by: quem.id, status: 'approved' },
  });
  return { ok: true, solicitado_em: agora, ja_solicitado: false };
}

export type CancelarSolicitacaoResult =
  | {
      ok: true;
      /** O carimbo que foi tirado (ou `null` quando outro clique já tinha tirado). */
      solicitado_em: string | null;
      /** `true` = outro clique cancelou no meio; nada foi gravado aqui nem registrado. */
      ja_cancelado: boolean;
    }
  | {
      ok: false;
      reason: 'not_found' | 'nao_solicitado' | 'ja_importado' | 'sem_migracao' | 'indisponivel' | 'erro';
      /** Em `ja_importado`: o número que o Control deu. */
      erp_order_id?: string;
    };

/**
 * "Cancelar solicitação" (decisão do Yan, 16/09/2026 à tarde): o financeiro
 * clicou "Lançar no Control" e o Control ainda não importou — cancelar tira o
 * pedido da fila que o Control puxa (GET /partner/v1/pedidos só entrega
 * aprovado COM `erp_requested_at`). O pedido volta a ser um aprovado "a
 * lançar", como antes do clique. Status nunca muda aqui.
 *
 * Regras, nesta ordem: a 049 rodou (sem ela não existe solicitação: 409
 * MIGRACAO_PENDENTE; sonda sem resposta é "tente de novo") → o pedido existe
 * na empresa → ainda sem número do Control (com número, JA_IMPORTADO: aí não
 * há o que cancelar, o Control já importou) → está solicitado → UPDATE só se
 * AINDA está solicitado e sem número (o número pode chegar entre a leitura e a
 * gravação: ninguém afetado → relê → JA_IMPORTADO com o número) → evento
 * 'solicitacao_cancelada', que só existe no CHECK depois da 050 — sem a 050
 * o cancelamento acontece sem evento, e o console guarda o carimbo apagado.
 *
 * O app não sabe se o Control já puxou o pedido da fila (entre a leitura e a
 * confirmação ele continua sem número). Cancelar não recusa a confirmação que
 * vier depois: o POST /partner/v1/pedidos/:id/confirmar aceita o aprovado que
 * já foi solicitado, e o número vence (revisão de 16/09/2026, à tarde).
 */
export async function cancelarSolicitacaoAoErp(
  id: string,
  company_id: string,
  quem: { id: string; nome?: string | null },
): Promise<CancelarSolicitacaoResult> {
  const coluna = await detectarComCerteza('orders', 'erp_requested_at');
  if (coluna === 'nao_sei') return { ok: false, reason: 'indisponivel' };
  if (coluna === 'nao_existe') return { ok: false, reason: 'sem_migracao' };

  const ler = () => lerPedidoParaSolicitar(id, company_id, 'cancelar-solicitacao');

  const leitura = await ler();
  if (leitura.falhou) return { ok: false, reason: 'erro' };
  if (!leitura.pedido) return { ok: false, reason: 'not_found' };
  const o = leitura.pedido;

  if (o.erp_order_id) return { ok: false, reason: 'ja_importado', erp_order_id: o.erp_order_id };
  if (!o.erp_requested_at) return { ok: false, reason: 'nao_solicitado' };

  const agora = new Date().toISOString();
  const { data: afetadas, error } = await supabase
    .from('orders')
    .update({ erp_requested_at: null, erp_requested_by: null, updated_at: agora })
    .eq('id', id)
    .eq('company_id', company_id)
    // Só se o Control AINDA não deu o número e o pedido AINDA está solicitado:
    // a confirmação que cai no meio vence, e o pedido não perde a solicitação
    // de um número que já existe.
    .is('erp_order_id', null)
    .not('erp_requested_at', 'is', null)
    .select('id');
  if (error) {
    console.error(`[cancelar-solicitacao] falha ao cancelar a solicitação do pedido ${id}: ${error.message}`);
    return { ok: false, reason: 'erro' };
  }

  if (!Array.isArray(afetadas) || afetadas.length === 0) {
    // Alguém mexeu entre a leitura e a gravação: responde pelo estado de agora.
    const relido = await ler();
    if (relido.falhou) return { ok: false, reason: 'erro' };
    if (!relido.pedido) return { ok: false, reason: 'not_found' };
    if (relido.pedido.erp_order_id) {
      return { ok: false, reason: 'ja_importado', erp_order_id: relido.pedido.erp_order_id };
    }
    // Outro clique já tirou da fila: o que a pessoa queria já aconteceu.
    if (!relido.pedido.erp_requested_at) return { ok: true, solicitado_em: null, ja_cancelado: true };
    return { ok: false, reason: 'erro' };
  }

  // O rastro. 'solicitacao_cancelada' só é aceito pelo CHECK depois da 050, e
  // a 050 é a que cria deleted_customers: é por ela que se sabe. O evento leva
  // a solicitação que foi apagada (quando e quem), que o pedido deixou de ter.
  // Sem a 050 (ou sem resposta sobre ela), o cancelamento fica sem evento — ele
  // já está gravado e o evento nunca derruba quem chamou — e o carimbo apagado
  // fica ao menos no log (só ids e o momento).
  if (await detectar('deleted_customers', 'id')) {
    await registrarEventoErp({
      company_id,
      order_id: id,
      order_number: o.order_number ?? null,
      tipo: 'solicitacao_cancelada',
      origem: 'tela',
      por: quem.id,
      por_nome: quem.nome ?? null,
      antes: {
        erp_order_id: null,
        erp_requested_at: o.erp_requested_at,
        erp_requested_by: o.erp_requested_by ?? null,
        status: o.status,
      },
      depois: { erp_order_id: null, erp_requested_at: null, erp_requested_by: null, status: o.status },
    });
  } else {
    console.warn(
      `[cancelar-solicitacao] pedido ${id}: solicitação de ${o.erp_requested_at} (por ${o.erp_requested_by ?? 'desconhecido'}) cancelada por ${quem.id}, sem evento (migração 050 ausente ou sem resposta do banco)`,
    );
  }
  return { ok: true, solicitado_em: o.erp_requested_at, ja_cancelado: false };
}

/** As referências (sku) das peças do pedido. Vazio se a leitura falhar. */
async function skusDoPedido(order_id: string): Promise<Set<string>> {
  const { data: itens, error } = await supabase.from('order_items').select('product_id').eq('order_id', order_id);
  if (error || !itens || itens.length === 0) return new Set();
  const ids = [...new Set((itens as { product_id: string }[]).map((i) => i.product_id))];
  const { data: prods, error: e2 } = await supabase.from('products').select('sku').in('id', ids);
  if (e2 || !prods) return new Set();
  return new Set((prods as { sku: string | null }[]).map((p) => p.sku).filter((s): s is string => !!s));
}

export type NotesResult =
  | { ok: true; order: Order }
  | { ok: false; reason: 'not_found' | 'forbidden' | 'tarde_demais' | 'sem_foto_do_erp' };

/**
 * Troca a observação do pedido — só o TEXTO LIVRE. As linhas de cor que o
 * catálogo escreveu nas notas ficam como estão: são a única memória da cor
 * escolhida (o item vai sortido para o ERP), e uma edição de recado não pode
 * apagá-las por acidente.
 *
 * O portão é o mesmo das peças e do desconto (`podeMexerNoPedido`) — para a
 * venda interna, portanto, vale em qualquer estado até o carimbo. Pedido do
 * Yan (01/09/2026): "para vendedora a Obs pode ser editada em todos, menos no
 * faturado".
 */
export async function setOrderNotes(
  id: string,
  company_id: string,
  user_id: string,
  role: AuthRole,
  textoLivre: string,
  vendaInterna = false,
): Promise<NotesResult> {
  const { data: order } = await supabase
    .from('orders')
    .select('id, rep_id, status, invoiced, notes')
    .eq('id', id)
    .eq('company_id', company_id)
    .maybeSingle();

  if (!order) return { ok: false, reason: 'not_found' };
  const o = order as unknown as Order;

  const acesso = podeMexerNoPedido(o, role, user_id, vendaInterna);
  if (acesso !== 'ok') return { ok: false, reason: acesso };

  // Pedido já lançado sem foto do que o Control conhece (lançado antes da 046):
  // a foto sai AGORA, antes de mexer. Se ela falha, a edição SEGUE mesmo assim
  // — ver fotoDoErpSemTravar.
  await fotoDoErpSemTravar(o, company_id);

  // As linhas de cor reconhecidas pelas REFERÊNCIAS DO PEDIDO — o mesmo
  // critério da tela, que tira essas linhas da caixa de texto antes de mandar.
  // Até 09/10/2026 o servidor usava só o modo genérico (ref de 3–4 dígitos), e
  // as refs de 5 dígitos da Plumene (22197, 22237…) eram tiradas pela tela e
  // não guardadas aqui: a cor escolhida sumia do pedido (PL02707). Sem as
  // peças em mãos, o modo genérico continua de reserva.
  const skus = await skusDoPedido(id);
  const cores = apenasLinhasDeCor(o.notes, skus.size > 0 ? skus : null);
  const notes = juntarObservacao(textoLivre, cores) ?? null;

  const { data, error } = await supabase
    .from('orders')
    .update({ notes, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('company_id', company_id)
    .select()
    .maybeSingle();

  if (error || !data) return { ok: false, reason: 'not_found' };
  return { ok: true, order: data as Order };
}

/** `customers.last_purchase_at` vem da migração 036 — mesmo cuidado das outras. */
async function detectarUltimaCompra(): Promise<boolean> {
  return detectar('customers', 'last_purchase_at');
}

/** A data do calendário (AAAA-MM-DD) de um momento, no fuso da fábrica. */
const DIA_EM_SAO_PAULO = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * O DIA da compra, em America/Sao_Paulo.
 *
 * `slice(0, 10)` de um ISO em UTC errava a noite: faturado às 22h de 13/08 em
 * São Paulo é 01h de 14/08 em UTC, e o selo da carteira ganhava um dia que não
 * houve. Data pura (AAAA-MM-DD) já é o dia e vale como veio. `null` quando não
 * dá para ler.
 */
export function diaDaCompra(quando: string | null | undefined): string | null {
  if (!quando) return null;
  const texto = quando.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return texto;
  const ms = Date.parse(texto);
  if (Number.isNaN(ms)) return null;
  return DIA_EM_SAO_PAULO.format(new Date(ms));
}

/**
 * O carimbo do faturamento empurra a última compra do cliente para FRENTE — é
 * o que mantém o selo da carteira vivo para quem vende pelo app.
 *
 * Só para frente, nunca para trás: desfazer um faturamento não apaga a compra
 * que existiu, e um carimbo retroativo não rejuvenesce o retrato. Falha aqui
 * não derruba o faturamento — o selo é acessório do carimbo, não o contrário.
 *
 * Quem chama só chama na TRANSIÇÃO para faturado: um recarimbo não é compra
 * nova. `company_id`, quando vem, entra no filtro (toda gravação é da empresa).
 */
export async function registrarCompraDoCliente(
  customer_id: string | null | undefined,
  quando: string | null | undefined,
  company_id?: string | null,
): Promise<void> {
  if (!customer_id) return;
  const dia = diaDaCompra(quando);
  if (!dia) return;
  try {
    if (!(await detectarUltimaCompra())) return;
    // Cliente INATIVO (052) que voltou a comprar não é mais inativo: a compra
    // faturada depois da marca devolve o cliente à régua sozinha — a mesma
    // regra que o CRM aplica ao "Perdido manual", para os dois lados baterem.
    if (await detectar('customers', 'inativo')) {
      let volta = supabase
        .from('customers')
        .update({
          inativo: false,
          inativo_motivo: null,
          inativo_nota: null,
          inativo_marcado_em: new Date().toISOString(),
          inativo_origem: 'app',
          updated_at: new Date().toISOString(),
        })
        .eq('id', customer_id)
        .eq('inativo', true)
        .lt('inativo_marcado_em', dia);
      if (company_id) volta = volta.eq('company_id', company_id);
      const { error: eVolta } = await volta;
      if (eVolta) console.error(`[faturado] falha ao reativar o cliente ${customer_id}: ${eVolta.message}`);
    }

    let consulta = supabase
      .from('customers')
      .update({ last_purchase_at: dia, updated_at: new Date().toISOString() })
      .eq('id', customer_id);
    if (company_id) consulta = consulta.eq('company_id', company_id);
    const { error } = await consulta.or(`last_purchase_at.is.null,last_purchase_at.lt.${dia}`);
    if (error) console.error(`[faturado] falha ao empurrar a última compra do cliente ${customer_id}: ${error.message}`);
  } catch (e) {
    /* acessório — nunca derruba o carimbo */
    console.error(`[faturado] falha ao empurrar a última compra do cliente ${customer_id}: ${String(e)}`);
  }
}

export type FaturadoResult =
  | {
      ok: true;
      order: Order;
      /** `false` = o pedido já estava assim; nada foi gravado nem avisado. */
      mudou: boolean;
    }
  | {
      ok: false;
      reason: 'not_found' | 'pedido_inativo' | 'faturamento_pelo_control' | 'canal_indisponivel' | 'erro';
    };

/**
 * O botão manual de faturado (e o desfazer).
 *
 * - Com `canal_faturamento='api'` (048), o faturado vem do Control, pela API,
 *   para TODO pedido — com ou sem número, de quem for (decisão 11 de
 *   16/09/2026): o botão recusa, para não haver dois escritores do mesmo
 *   carimbo. Com o canal manual segue como sempre.
 * - Recarimbo (já faturado) não grava nada: não move `invoiced_at`, não empurra
 *   a última compra e não avisa o representante de novo.
 * - Desfazer limpa também `invoiced_total` (027), como a API faz.
 */
export async function setOrderInvoiced(
  id: string,
  company_id: string,
  invoiced: boolean,
  opcoes: {
    /** Venda interna: o rep só carimba o PRÓPRIO pedido. Nulo = sem restrição. */
    somenteDoRep?: string | null;
    /** Quem apertou o botão — para o rastro (048). */
    por?: string | null;
    por_nome?: string | null;
  } = {},
): Promise<FaturadoResult> {
  // `*` de propósito: traz `invoiced_total` só quando a 027 existe — e é a
  // presença da chave que diz se o desfazer tem um valor para limpar.
  const lerPedido = async (): Promise<(Order & Record<string, unknown>) | null> => {
    let leitura = supabase.from('orders').select('*').eq('id', id).eq('company_id', company_id);
    if (opcoes.somenteDoRep) leitura = leitura.eq('rep_id', opcoes.somenteDoRep);
    const resposta = await leitura.maybeSingle();
    return (resposta.data as (Order & Record<string, unknown>) | null) ?? null;
  };
  const atual = await lerPedido();
  if (!atual) return { ok: false, reason: 'not_found' };

  // Pedido INATIVO (055) não se fatura pela tela: o carimbo diz que o Control
  // o tirou do caminho — "reative antes". Só no carimbar (o desfazer segue
  // livre) e ANTES do canal e da idempotência: não é caso de canal, é caso de
  // "não há o que faturar". A API de Parceiro (POST /partner/v1/faturamento)
  // não passa por aqui e continua carimbando: se o Control faturou, faturou
  // (decisão de 15/10/2026 — bloquear só a tela).
  if (invoiced && atual.inactive === true) return { ok: false, reason: 'pedido_inativo' };

  // O canal vale para todo pedido. Banco que não responde não carimba: um
  // soluço não pode reabrir o botão com o canal na API. Mas também não vira
  // 500 mudo — o desfecho é CANAL_INDISPONIVEL (503), e a tela mostra "tente
  // de novo em instantes". Sem a 048 (coluna ausente), `lerCanais` devolve os
  // padrões sem consultar a empresa: o botão carimba como sempre carimbou.
  let canais: Canais;
  try {
    canais = await lerCanaisDaTela(company_id);
  } catch {
    return { ok: false, reason: 'canal_indisponivel' };
  }
  if (canais.faturamento === 'api') return { ok: false, reason: 'faturamento_pelo_control' };

  const temValor = Object.prototype.hasOwnProperty.call(atual, 'invoiced_total');
  const jaFaturado = atual.invoiced === true;

  if (invoiced && jaFaturado) return { ok: true, order: atual, mudou: false };
  if (!invoiced && !jaFaturado && !atual.invoiced_at && (!temValor || atual.invoiced_total == null)) {
    return { ok: true, order: atual, mudou: false };
  }

  // O carimbo fecha o pedido para sempre. Se ninguém tinha cortado peça, esta
  // é a hora da foto (044): daí em diante todo pedido faturado tem o original
  // registrado, e o "veio assim, foi faturado assado" sempre tem as duas metades.
  if (invoiced) await guardarOriginal(atual, 'faturamento', opcoes.por ?? null);

  const agora = new Date().toISOString();
  const patch: Record<string, unknown> = {
    invoiced,
    invoiced_at: invoiced ? agora : null,
    updated_at: agora,
  };
  if (!invoiced && temValor) patch['invoiced_total'] = null;

  let query = supabase.from('orders').update(patch).eq('id', id).eq('company_id', company_id);
  if (opcoes.somenteDoRep) query = query.eq('rep_id', opcoes.somenteDoRep);
  // Dois toques ao mesmo tempo: só o primeiro carimba (e só ele avisa o rep).
  if (invoiced) query = query.or('invoiced.is.null,invoiced.eq.false');
  // E um "Inativar" que caia entre a leitura e o UPDATE não deixa pedido
  // inativo faturado. O filtro só entra com a 055 (a chave vem no `*`).
  if (invoiced && Object.prototype.hasOwnProperty.call(atual, 'inactive')) {
    query = query.or('inactive.is.null,inactive.eq.false');
  }

  const { data, error } = await query.select().maybeSingle();
  if (error) {
    console.error(`[faturado] falha ao gravar o faturado do pedido ${id}: ${error.message}`);
    return { ok: false, reason: 'erro' };
  }
  if (!data) {
    // O outro toque chegou antes: o pedido já está como pedido.
    const agoraLido = await lerPedido();
    return agoraLido ? { ok: true, order: agoraLido, mudou: false } : { ok: false, reason: 'not_found' };
  }

  const order = data as Order;
  if (invoiced) await registrarCompraDoCliente(order.customer_id, order.invoiced_at ?? agora, company_id);

  await registrarEventoErp({
    company_id,
    order_id: id,
    order_number: order.order_number ?? atual.order_number ?? null,
    tipo: invoiced ? 'faturado' : 'faturamento_desfeito',
    origem: 'tela',
    por: opcoes.por ?? null,
    por_nome: opcoes.por_nome ?? null,
    antes: {
      invoiced: atual.invoiced ?? false,
      invoiced_at: atual.invoiced_at ?? null,
      ...(temValor ? { invoiced_total: atual.invoiced_total ?? null } : {}),
    },
    depois: {
      invoiced,
      invoiced_at: invoiced ? (order.invoiced_at ?? agora) : null,
      ...(temValor ? { invoiced_total: invoiced ? (atual.invoiced_total ?? null) : null } : {}),
    },
  });

  // Desfazer à mão cancela as notas ativas (048), como o `faturado: false` da
  // API. Acessório: o desfazer já está gravado e não volta atrás.
  if (!invoiced) {
    const canceladas = await cancelarNotasAtivas(id, company_id, agora);
    for (const nota of canceladas ?? []) {
      await registrarEventoErp({
        company_id,
        order_id: id,
        order_number: order.order_number ?? atual.order_number ?? null,
        tipo: 'nota_cancelada',
        origem: 'tela',
        por: opcoes.por ?? null,
        por_nome: opcoes.por_nome ?? null,
        antes: { numero: nota.numero, serie: nota.serie, cancelada_em: null },
        depois: { numero: nota.numero, serie: nota.serie, cancelada_em: agora },
      });
    }
  }
  return { ok: true, order, mudou: true };
}

export type InativoResult =
  | {
      ok: true;
      order: Order;
      /** `false` = o pedido já estava assim; nada foi gravado nem avisado. */
      mudou: boolean;
    }
  | {
      ok: false;
      reason:
        | 'not_found'
        | 'sem_migracao'
        | 'banco_indisponivel'
        | 'forbidden'
        | 'status_nao_permite'
        | 'ja_faturado'
        | 'nao_esta_inativo'
        | 'erro';
    };

/**
 * O carimbo "PEDIDO INATIVO" (migração 055) e o desfazer.
 *
 * Pedido do Yan (15/10/2026): "o pedido pode ter o carimbo de inativo como o
 * de faturado: se o pedido for aprovado e depois inativado a pessoa não recebe
 * a bonificação". É outra marca, como Faturado — não muda status, não é
 * cancelar (053): o pedido continua na lista e sai da bonificação do mês.
 *
 * - Quem pode e quando é `podeInativarPedido`/`podeReativarPedido` (shared):
 *   financeiro e admin; só pedido aprovado/lançado (a lista que conta para a
 *   meta) e não faturado — faturado responde "desfature antes".
 * - Recarimbo (já inativo) não grava nada e não avisa o representante de novo.
 *   Reativar o que não está inativo é recusado.
 * - Sem a 055 nada é gravado: a sonda da coluna vem antes de tudo, e um
 *   soluço do banco não vira "migração pendente".
 * - Deixa o rastro em order_erp_events ('pedido_inativado'/'pedido_reativado'),
 *   como o Faturado deixa; a observação vai em `motivo`.
 */
export async function setOrderInactive(
  id: string,
  company_id: string,
  inactive: boolean,
  opcoes: {
    /** O papel de quem apertou — a mesma regra da tela decide. */
    role: AuthRole;
    /** Quem apertou o botão — fica na coluna e no rastro. */
    por: string;
    por_nome?: string | null;
    /** A observação de quem marcou (só ao inativar). */
    note?: string | null | undefined;
  },
): Promise<InativoResult> {
  // A 055 rodou? Sonda que não responde não pode virar "migração pendente"
  // (o financeiro leria "ainda não funciona" por um soluço de rede).
  const coluna = await detectarComCerteza('orders', 'inactive');
  if (coluna === 'nao_sei') return { ok: false, reason: 'banco_indisponivel' };
  if (coluna === 'nao_existe') return { ok: false, reason: 'sem_migracao' };

  const lerPedido = async (): Promise<(Order & Record<string, unknown>) | null> => {
    const resposta = await supabase.from('orders').select('*').eq('id', id).eq('company_id', company_id).maybeSingle();
    return (resposta.data as (Order & Record<string, unknown>) | null) ?? null;
  };
  const atual = await lerPedido();
  if (!atual) return { ok: false, reason: 'not_found' };

  if (inactive) {
    const acesso = podeInativarPedido(atual, opcoes.role);
    // Já inativo: o pedido está como pedido — nada a gravar, nada a avisar.
    if (acesso === 'ja_inativo') return { ok: true, order: atual, mudou: false };
    if (acesso === 'faturado') return { ok: false, reason: 'ja_faturado' };
    if (acesso !== 'ok') return { ok: false, reason: acesso };
  } else {
    const acesso = podeReativarPedido(atual, opcoes.role);
    if (acesso !== 'ok') return { ok: false, reason: acesso };
  }

  const agora = new Date().toISOString();
  const nota = inactive ? opcoes.note?.trim() || null : null;
  const patch = inactive
    ? { inactive: true, inactive_at: agora, inactive_by: opcoes.por, inactive_note: nota, updated_at: agora }
    : { inactive: false, inactive_at: null, inactive_by: null, inactive_note: null, updated_at: agora };

  let query = supabase.from('orders').update(patch).eq('id', id).eq('company_id', company_id);
  if (inactive) {
    // Só se o pedido CONTINUA como foi lido: aprovado/lançado, não faturado e
    // ainda não inativo. Dois toques gravam um só (e um só avisa o rep); um
    // faturado que caia entre a leitura e o UPDATE não vira inativo.
    query = query
      .in('status', [...STATUS_QUE_CONTAM_PARA_A_META])
      .or('invoiced.is.null,invoiced.eq.false')
      .or('inactive.is.null,inactive.eq.false');
  } else {
    query = query.eq('inactive', true);
  }

  const { data, error } = await query.select().maybeSingle();
  if (error) {
    console.error(`[inativo] falha ao gravar o carimbo do pedido ${id}: ${error.message}`);
    return { ok: false, reason: 'erro' };
  }
  if (!data) {
    // O outro toque (ou a nota) chegou antes: o pedido está como está.
    const agoraLido = await lerPedido();
    return agoraLido ? { ok: true, order: agoraLido, mudou: false } : { ok: false, reason: 'not_found' };
  }

  const order = data as Order;
  await registrarEventoErp({
    company_id,
    order_id: id,
    order_number: order.order_number ?? atual.order_number ?? null,
    tipo: inactive ? 'pedido_inativado' : 'pedido_reativado',
    origem: 'tela',
    por: opcoes.por,
    por_nome: opcoes.por_nome ?? null,
    motivo: nota,
    antes: { inactive: atual.inactive === true, inactive_at: atual.inactive_at ?? null },
    depois: { inactive, inactive_at: inactive ? (order.inactive_at ?? agora) : null },
  });
  return { ok: true, order, mudou: true };
}

export async function updateOrderStatus(
  id: string,
  company_id: string,
  approverId: string,
  body: UpdateOrderStatusRequest,
  role?: AuthRole,
  vendaInterna = false,
  /** Nome de quem decidiu — vai para o rastro do lançamento (048). */
  por_nome: string | null = null,
): Promise<Order | null> {
  const { data: current, error: currentError } = await supabase
    .from('orders')
    .select('status, rep_id, erp_order_id')
    .eq('id', id)
    .eq('company_id', company_id)
    .single();

  if (currentError || !current) return null;

  const row = current as { status: Order['status']; rep_id: string; erp_order_id?: string | null };

  // Representante — e o SAC (056) — só mexe no status dos próprios pedidos
  // (ex.: enviar para aprovação).
  if (vendeEmNomeProprio(role) && row.rep_id !== approverId) {
    throw new Error('FORBIDDEN_NOT_OWNER');
  }

  // O que o representante pode decidir é a TRIAGEM, e só ela: o pedido que
  // chegou da loja ou da vitrine ele manda para a fábrica ou recusa ali mesmo.
  // A palavra final sobre vender continua sendo do gerente — por isso `approved`
  // nunca sai da mão dele, e recusar fora da triagem seria o representante
  // derrubando um pedido que o gerente já tem na mesa.
  // O SAC (056) entra no mesmo ramo: manda o próprio rascunho para a fábrica
  // e nada mais — `vendaInterna` é sempre falso para ele.
  if (vendeEmNomeProprio(role)) {
    // VENDA INTERNA aprova o PRÓPRIO rascunho: o balcão não passa pela fila da
    // fábrica (migração 031). Só do rascunho — o resto do ciclo segue igual.
    const aprovandoVendaInterna =
      vendaInterna && body.status === 'approved' && row.status === 'draft';
    const forcandoAprovacao = body.status === 'approved' && !aprovandoVendaInterna;
    const recusandoForaDaTriagem = body.status === 'rejected' && row.status !== 'pending_rep';
    // Lançar no ERP é de quem importa a planilha no Control — financeiro e
    // fábrica. Representante (venda interna incluída) não carimba isso.
    const lancandoNoErp = body.status === 'sent_erp';
    if (forcandoAprovacao || recusandoForaDaTriagem || lancandoNoErp) {
      throw new Error('FORBIDDEN_ROLE');
    }
  }

  // O GERENTE não é mais porteiro (Yan, 02/09/2026): "nenhum pedido precisa
  // passar por ele — todos chegam direto no financeiro". Ele continua vendo e
  // organizando tudo (peças, desconto, condição, triagem de quem sumiu), mas a
  // decisão do pedido na fila — aprovar ou recusar — é do financeiro. O admin
  // fica como válvula de escape.
  if (
    role === 'manager' &&
    row.status === 'pending_approval' &&
    (body.status === 'approved' || body.status === 'rejected')
  ) {
    throw new Error('FORBIDDEN_ROLE');
  }

  // "Os pedidos só vão ser incluídos pela Larissa" (Yan, 10/09/2026): lançar
  // no ERP é do financeiro. O gerente vê e organiza; o admin fica como válvula.
  if (role === 'manager' && body.status === 'sent_erp') {
    throw new Error('FORBIDDEN_ROLE');
  }

  const allowed = ORDER_STATUS_FLOW[row.status];
  if (!allowed.includes(body.status)) {
    throw new Error('INVALID_STATUS_TRANSITION');
  }

  const update: Partial<Order> = {
    status: body.status,
    updated_at: new Date().toISOString(),
  };

  if (body.status === 'approved' || body.status === 'rejected') {
    update.approved_by = approverId;
  }

  // LANÇAR SEM NÚMERO (Yan, 12/11/2026): o financeiro recebe pedido por
  // outros meios, a numeração do Control não segue a do app, e o pedido que
  // já está lá ficava preso em "A lançar" por falta de um número que ela não
  // tinha como achar. Só o FINANCEIRO marca — nem o admin. O app continua sem
  // inventar número: o pedido passa a "A faturar" com o campo vazio.
  //
  // DESLIGADO em 03/12/2026 (059, Yan): o número do Control é OBRIGATÓRIO. É
  // por ele que o relatório de faturados do mês cruza com o pedido e fecha o
  // Pedido Atendido — lançado sem número nunca fecharia a conta. O pedido
  // continua sem poder passar a "A faturar" sem número: a Larissa lança no
  // Control, volta e digita o número que ele gerou.
  const lancandoSemNumero = body.status === 'sent_erp' && body.sem_numero === true && !body.erp_order_id?.trim();
  if (lancandoSemNumero) {
    throw new Error(role === 'financeiro' ? 'SEM_NUMERO_DESLIGADO' : 'SEM_NUMERO_SO_FINANCEIRO');
  }

  // LANÇAR exige o número que o Control deu ao pedido (Yan, 10/09/2026: "toda
  // vez que ela for lançar tem que carregar e seguir o padrão da fábrica"). O
  // app nunca inventa esse número; e um número do Control é de UM pedido só.
  if (body.status === 'sent_erp') {
    // Com o canal de pedidos ligado na API (048), o número vem do Control pela
    // API de parceiro — a tela deixa de ser um segundo escritor do mesmo campo.
    // Quem tentou DIGITAR um número ouve CANAL_API; quem chegou aqui sem número
    // ouve que o caminho é SOLICITAR (PATCH /orders/:id/solicitar-erp), que
    // não muda o status: o pedido vira sent_erp quando o Control confirmar.
    // Antes de validar o número: não adianta a Larissa acertar a digitação de
    // algo que a tela não pode mais gravar. Banco que não responde recusa o
    // lançamento com CANAL_INDISPONIVEL (503, "tente de novo") — nunca grava
    // no escuro, e nunca sem dizer o porquê.
    const canais = await lerCanaisDaTela(company_id);
    if (canais.pedido_erp === 'api') {
      throw new Error(body.erp_order_id?.trim() ? 'CANAL_API' : 'LANCAMENTO_PELO_CONTROL');
    }

    if (!lancandoSemNumero) {
      const numero = normalizarNumeroErp(body.erp_order_id);
      if (!numero || !numeroErpValido(numero)) throw new Error('ERP_NUMBER_REQUIRED');
      const dono = await pedidoComONumeroErp(company_id, numero, id);
      if (dono) throw new NumeroErpEmUso(dono);
      update.erp_order_id = numero;
      update.synced_at = new Date().toISOString();
      // De onde veio o número: do lançamento na tela, por quem (048).
      await gravarOrigemDoNumero(update, 'lancamento', approverId);
    }
    // Sem número, `synced_at` fica como está: é por ele que o "último lançado"
    // sugere o próximo número, e este pedido não tem número nenhum.
  }

  if (body.notes) {
    update.notes = body.notes;
  }

  const { data, error } = await supabase
    .from('orders')
    .update(update)
    .eq('id', id)
    .eq('company_id', company_id)
    .select()
    .single();

  // Duas pessoas lançando ao mesmo tempo leem "número livre" e gravam as duas;
  // quem chega depois bate no índice único da 042. Vira o mesmo 409 da leitura
  // — a Larissa vê "já está em outro pedido" em vez de um erro cru.
  if (error && (error as { code?: string }).code === CHAVE_DUPLICADA) {
    throw new NumeroErpEmUso(
      update.erp_order_id ? await pedidoComONumeroErp(company_id, update.erp_order_id, id) : null,
    );
  }
  if (error || !data) return null;

  // PEDIDO VENDIDO (059, Yan 03/12/2026): "chega pedido de um rep, ela
  // aprova, vira o vendido". A foto sai na aprovação, com o que a Larissa já
  // ajustou na fila. Não derruba a aprovação se falhar.
  if (body.status === 'approved') {
    const foto = await guardarOriginal(data as Order, 'aprovacao', approverId);
    if (foto === 'falhou') console.error(`[059] pedido ${id} aprovado sem a foto do Vendido`);
  }

  // Lançou no Control: a fábrica passa a conhecer o pedido COMO ELE ESTÁ AGORA.
  // É desta foto que sai o aviso de "mudou depois de ir para o ERP" quando a
  // venda interna editar as peças mais tarde. Acessório: não derruba o lançamento.
  if (body.status === 'sent_erp') {
    await registrarNoErp(id, company_id, approverId);
    // O rastro do número (048). Nunca derruba o lançamento.
    await registrarEventoErp({
      company_id,
      order_id: id,
      order_number: (data as Order).order_number ?? null,
      tipo: 'numero_gravado',
      origem: 'tela',
      por: approverId,
      por_nome,
      // O CHECK da 055 não tem um tipo próprio para isto; o motivo diz.
      ...(lancandoSemNumero ? { motivo: 'Marcado como lançado no Control sem o número' } : {}),
      antes: { erp_order_id: row.erp_order_id ?? null, status: row.status },
      depois: { erp_order_id: update.erp_order_id ?? null, status: 'sent_erp' },
    });
  }

  // O e-mail de confirmação acompanha o FECHAMENTO de verdade. Quando o pedido
  // nascia direto na fila, o create disparava; agora o pedido do representante
  // nasce rascunho na área "Enviar pra fábrica", e o momento em que o cliente
  // deve ser avisado é este — o rascunho virando pedido. Em segundo plano,
  // como no create: e-mail é acessório e não pode segurar a resposta.
  if (row.status === 'draft' && body.status === 'pending_approval') {
    const completo = await getOrderById(id, company_id);
    if (completo) void enviarConfirmacaoDoPedido(completo);
  }

  return data as Order;
}
