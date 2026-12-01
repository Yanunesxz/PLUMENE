import { useEffect, useState, useMemo, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { Plus, ClipboardList, Search, FileSpreadsheet, FileUp, X, Download } from 'lucide-react';
import { db } from '../../offline/db.js';
import { useAuthStore } from '../../store/authStore.js';
import { api } from '../../services/api.js';
import { Badge } from '../../components/interface/Badge.js';
import { Input } from '../../components/interface/Input.js';
import { Select } from '../../components/interface/Select.js';
import { Skeleton } from '../../components/interface/Skeleton.js';
import { Button, buttonVariants } from '../../components/interface/Button.js';
import { Toast } from '../../components/interface/Toast.js';
import { ConfirmarFaturamento } from '../../components/comercial/ConfirmarFaturamento.js';
import { ConfirmarLancado } from '../../components/comercial/ConfirmarLancado.js';
import { cn, formatBRL } from '../../lib/utils.js';
import { MARCA } from '../../lib/marca.js';
import {
  baixarPlanilha,
  exportarPedidosParaControl,
  type PlanilhaGerada,
} from '../../lib/exportOrders.js';
import { LINHAS_POR_FOLHA } from '../../lib/planilha/linhas.js';
import { numeroDaTabela, type NumeroDaTabela } from '../../lib/planilha/tabela.js';
import { useMinhasTabelas } from '../../hooks/useMinhasTabelas.js';
import {
  faturaPeloControl,
  lancaPeloControl,
  mostraPlanilhaDoControl,
  nomeDoComprador,
  origemParaExibir,
  podeMarcarLancadoSemNumero,
  seloDoPedido,
  type CanaisDoPedido,
} from '../../lib/pedido.js';
import { PedidosExcluidos } from './PedidosExcluidos.js';
import { ehSoLeitura, exibeCarimboInativo, rotuloDaEntrega } from '@csb/shared';
import type {
  Order,
  Customer,
  CustomerListItem,
  ApiResponse,
  OrderStatus,
  OrderWithItems,
  RepListItem,
  ProductWithPrice,
  CorDaFicha,
  PriceTable,
} from '@csb/shared';

const ALL_REPS = '__all__';

/**
 * Filtros por papel: cada um só vê estado que existe no mundo dele.
 *
 * A loja não tem rascunho e não aprova nada — mostrar "Pendentes" e "Rascunhos"
 * para ela seria oferecer duas gavetas que nunca enchem.
 *
 * Para o representante, as duas primeiras gavetas são o FLUXO dele: "Enviar pra
 * fábrica" (o pedido salvo, que ele confere e altera com calma) e "Enviados"
 * (o que já está na fila). O gerente mantém o vocabulário da mesa dele.
 */
/**
 * Além dos status, dois filtros COMPOSTOS que olham o carimbo do faturamento:
 * "A faturar" (aprovado, nota ainda não saiu — é este que vai pro Control e
 * espera) e "Faturados". Para o representante são só INFORMAÇÃO: quem fatura
 * continua sendo o financeiro/fábrica (e a venda interna, nos próprios).
 */
type FiltroDeStatus = OrderStatus | 'all' | 'a_faturar' | 'faturados' | 'excluidos';

function filtrosDeStatus(
  papel: 'store' | 'fabrica' | 'rep',
  ehAdmin = false,
): { value: FiltroDeStatus; label: string }[] {
  if (papel === 'store') {
    return [
      { value: 'all', label: 'Todos' },
      { value: 'pending_rep', label: 'Com o representante' },
      { value: 'approved', label: 'Aprovados' },
      { value: 'rejected', label: 'Cancelados' },
    ];
  }
  if (papel === 'rep') {
    return [
      { value: 'all', label: 'Todos' },
      { value: 'draft', label: 'Enviar pra fábrica' },
      { value: 'pending_approval', label: 'Enviados' },
      { value: 'pending_rep', label: 'Para revisar' },
      { value: 'a_faturar', label: 'Aprovados — sem faturar' },
      { value: 'faturados', label: 'Faturados' },
      { value: 'rejected', label: 'Cancelados' },
    ];
  }
  return [
    { value: 'all', label: 'Todos' },
    { value: 'pending_rep', label: 'Para revisar' },
    { value: 'pending_approval', label: 'Pendentes' },
    { value: 'a_faturar', label: 'A faturar' },
    { value: 'faturados', label: 'Faturados' },
    { value: 'rejected', label: 'Cancelados' },
    { value: 'draft', label: 'Rascunhos' },
    // A cópia dos pedidos apagados (migração 040) — auditoria, só do admin.
    ...(ehAdmin ? [{ value: 'excluidos' as const, label: 'Excluídos' }] : []),
  ];
}

/** O filtro composto resolve status + carimbo; o simples, só o status. */
function pedidoNoFiltro(o: Order, filtro: FiltroDeStatus): boolean {
  if (filtro === 'all') return true;
  // Excluído não está em `orders` — a aba lê outra fonte (PedidosExcluidos).
  if (filtro === 'excluidos') return false;
  // Para gerente e rep, "a faturar" é todo aprovado sem nota — lançado no ERP
  // ou não. O detalhe do lançamento é mesa do financeiro, que tem fila própria.
  if (filtro === 'a_faturar') {
    return (o.status === 'approved' || o.status === 'sent_erp') && !o.invoiced;
  }
  if (filtro === 'faturados') return o.invoiced === true;
  return o.status === filtro;
}

/**
 * A MESA do financeiro: filas por ação, não por status interno.
 *
 * "Chegaram" é o que espera o aceite dele; "A faturar" é o que ele já aceitou
 * (ou a venda interna auto-aprovou) e falta cobrar; "Faturados" é o resolvido.
 * O "já vi" é consequência da AÇÃO — aceitou, mudou de fila — e não de um
 * marcador de lido, que mentiria (abrir sem tratar não é tratar).
 */
type FilaDoFinanceiro = 'chegaram' | 'a_lancar' | 'a_faturar' | 'faturados' | 'cancelados' | 'rascunhos' | 'all';

const FILAS_DO_FINANCEIRO: { value: FilaDoFinanceiro; label: string }[] = [
  { value: 'chegaram', label: 'Chegaram' },
  { value: 'a_lancar', label: 'A lançar' },
  { value: 'a_faturar', label: 'A faturar' },
  { value: 'faturados', label: 'Faturados' },
  // Cancelados com motivo (053) — pedido da Larissa, 30/09/2026.
  { value: 'cancelados', label: 'Cancelados' },
  { value: 'rascunhos', label: 'Rascunhos' },
  { value: 'all', label: 'Todos' },
];

function pedidoNaFila(o: Order, fila: FilaDoFinanceiro): boolean {
  if (fila === 'all') return true;
  if (fila === 'chegaram') return o.status === 'pending_approval';
  // Aceito e ainda fora do Control: é o que espera o LANÇAMENTO (a planilha).
  if (fila === 'a_lancar') return o.status === 'approved' && !o.invoiced;
  // Lançado no ERP: agora é só esperar a nota sair para carimbar o faturado.
  if (fila === 'a_faturar') return o.status === 'sent_erp' && !o.invoiced;
  if (fila === 'faturados') return o.invoiced === true;
  if (fila === 'cancelados') return o.status === 'rejected';
  return o.status === 'draft';
}

export function PaginaPedidos() {
  const { token, hasRole, user } = useAuthStore();
  // O financeiro anda com a fábrica aqui: mesmos filtros, mesmo filtro por
  // representante (a API já limita a lista dele aos aprovados + os próprios).
  // O visualizador (054) também: sem ele nesta lista, cairia nos filtros do
  // REPRESENTANTE e perderia o "Filtrar por representante" — e ele enxerga
  // pedido de todos ("pode ver tudo", Yan, 15/10/2026).
  const isManager = hasRole('manager', 'admin', 'financeiro', 'visualizador');
  const ehFinanceiro = hasRole('financeiro');
  const ehLoja = hasRole('store');
  // Papel que não altera nada: todo botão de ação desta tela some para ele —
  // nada de botão que leva a 403.
  const soLeitura = ehSoLeitura(user?.role);
  // Os mesmos papéis da rota /importar-pedido (router/index.tsx).
  const podeImportar = ['rep', 'manager', 'admin', 'financeiro', 'sac'].includes(user?.role ?? '');
  // A venda interna (Simone e Nicoli) fecha a própria venda: carimba o
  // faturado direto do cartão, sem abrir pedido por pedido. A API confere de
  // novo que o pedido é DELA; desfazer um toque errado fica no detalhe.
  const ehVendaInterna = user?.role === 'rep' && user?.venda_interna === true;
  // Com o faturamento vindo do Control pela API (048), o botão manual some para
  // TODOS (decisão 11) — no detalhe e aqui no cartão. A lista não recebe os
  // canais junto dos pedidos: pergunta uma vez. Sem resposta (offline), a tela
  // é a de sempre e o servidor recusa o carimbo com FATURAMENTO_PELO_CONTROL.
  const [canais, setCanais] = useState<CanaisDoPedido | null>(null);
  const faturadoPeloControl = faturaPeloControl(canais);
  // O canal de PEDIDOS manda na planilha do Control: com ele na API quem
  // lança é o programa da fábrica, e exportar para importar à mão colocaria o
  // mesmo pedido duas vezes no Control. Sem resposta (offline), a planilha
  // fica — é o jeito de trabalhar enquanto o canal é manual.
  const ofereceAPlanilha = mostraPlanilhaDoControl(canais, MARCA.exportaControl);
  const [faturando, setFaturando] = useState<string | null>(null);
  // O carimbo trava o pedido para sempre — ninguém fatura sem confirmar antes.
  const [confirmandoFatura, setConfirmandoFatura] = useState<Order | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const marcarFaturado = async (order: Order) => {
    if (!token || faturando) return;
    setFaturando(order.id);
    try {
      const res = await api.patch<ApiResponse<Order>>(
        `/orders/${order.id}/invoice`,
        { invoiced: true },
        token,
      );
      await db.orders.put(res.data);
      setConfirmandoFatura(null);
      setToast({ message: `Pedido #${order.order_number ?? ''} faturado.`, type: 'success' });
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Não foi possível marcar o faturamento.',
        type: 'error',
      });
    } finally {
      setFaturando(null);
    }
  };

  // "Marcar lançado" sem o número do Control — só o FINANCEIRO (Yan,
  // 12/11/2026). O pedido já está no Control, chegou lá por outro caminho e a
  // numeração de lá não segue a do app: sai de "A lançar" e vai para "A
  // faturar". Com o canal de pedidos na API o número vem do próprio Control, e
  // o botão some (a API recusa do mesmo jeito).
  const [marcandoLancado, setMarcandoLancado] = useState<string | null>(null);
  const [confirmandoLancado, setConfirmandoLancado] = useState<Order | null>(null);
  const lancadoPeloControl = lancaPeloControl(canais);

  const marcarLancado = async (order: Order) => {
    if (!token || marcandoLancado) return;
    setMarcandoLancado(order.id);
    try {
      const res = await api.patch<ApiResponse<Order>>(
        `/orders/${order.id}/status`,
        { status: 'sent_erp', sem_numero: true },
        token,
      );
      await db.orders.update(order.id, { status: res.data.status, updated_at: res.data.updated_at });
      setConfirmandoLancado(null);
      setToast({
        message: `Pedido #${order.order_number ?? ''} marcado como lançado — agora está em "A faturar".`,
        type: 'success',
      });
    } catch (err) {
      setConfirmandoLancado(null);
      setToast({
        message: err instanceof Error ? err.message : 'Não foi possível marcar como lançado.',
        type: 'error',
      });
    } finally {
      setMarcandoLancado(null);
    }
  };
  // A aba "Excluídos" (040) é auditoria — e auditar é o trabalho do
  // visualizador (054), então ele vê a aba junto com o admin. É só leitura.
  const veExcluidos = hasRole('admin', 'visualizador');
  const STATUS_FILTERS = useMemo(
    () => filtrosDeStatus(ehLoja ? 'store' : isManager ? 'fabrica' : 'rep', veExcluidos),
    [ehLoja, isManager, veExcluidos],
  );
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<FiltroDeStatus>('all');
  // A mesa abre na fila do trabalho novo — o que espera o aceite.
  const [fila, setFila] = useState<FilaDoFinanceiro>('chegaram');
  const [repId, setRepId] = useState<string>(ALL_REPS);
  const [reps, setReps] = useState<RepListItem[] | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  // O que o operador precisa conferir antes de lançar no Control. Fica na tela
  // até ele fechar: um toast de 3s não dá tempo de ler uma lista de referências.
  const [avisosDaExportacao, setAvisosDaExportacao] = useState<string[]>([]);
  // Saiu mais de uma planilha? Cada uma vem solta (até 27/11/2026 vinham num
  // .zip — "veio em .zip", Yan, no #14884). A tela lista os arquivos com um
  // botão para baixar cada um de novo: o navegador pode segurar o segundo
  // download automático, e o toque na lista nunca é barrado.
  const [planilhasDaExportacao, setPlanilhasDaExportacao] = useState<PlanilhaGerada[] | null>(null);
  // `todas`, não `tabelas`: pedido de cliente numa tabela desligada no Control
  // continua saindo na planilha dela. A lista de escolha (só ativas) deixaria o
  // pedido "tabela não identificada".
  const { todas: tabelas } = useMinhasTabelas();
  // "Minhas tabelas" é o conjunto de quem VENDE. O financeiro não tem tabela
  // nenhuma atrelada, então para ele a lista vinha vazia e todo pedido saía
  // "tabela de preço não identificada — exportado na Tabela 1" — o que a
  // Larissa via e o admin não (Yan, 07/10/2026). Quem lê os pedidos de todos
  // reconhece as tabelas da empresa inteira, que a API já entrega a esses papéis.
  const [tabelasDaEmpresa, setTabelasDaEmpresa] = useState<PriceTable[]>([]);

  const orders = useLiveQuery(() => db.orders.orderBy('created_at').reverse().toArray(), []);
  const customers = useLiveQuery(() => db.customers.toArray(), []);
  const products = useLiveQuery(() => db.products.toArray(), []);

  const customerName = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of customers ?? []) m.set(c.id, c.name);
    return m;
  }, [customers]);

  const productSku = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of products ?? []) m.set(p.id, p.sku);
    return m;
  }, [products]);

  // product_id → cor. Vai na coluna OBSERVAÇÃO de cada linha da planilha — é o
  // campo que a fábrica lê na separação (cada cor é um produto próprio).
  const corDoProduto = useMemo(() => {
    const m = new Map<string, string | null>();
    for (const p of products ?? []) m.set(p.id, p.color_name ?? null);
    return m;
  }, [products]);

  // product_id → as bolinhas do catálogo da peça. A planilha troca o nome da
  // cor escolhida pelo número da bolinha ("Cor 2") — "na hora de subir pro
  // Control tem que ser Cor 1, Cor 2, do jeito que está no catálogo" (Yan,
  // 22/09/2026). Vem do mesmo catálogo em cache que dá o SKU e o tamanho.
  const coresDoProduto = useMemo(() => {
    const m = new Map<string, CorDaFicha[]>();
    for (const p of products ?? []) if (p.colors && p.colors.length > 0) m.set(p.id, p.colors);
    return m;
  }, [products]);

  // variant_id → tamanho. A planilha põe a quantidade na COLUNA do tamanho, então
  // sem isto o item não tem onde cair.
  const tamanhoDaVariante = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of products ?? []) {
      for (const v of p.variants ?? []) m.set(v.id, v.size);
    }
    return m;
  }, [products]);

  // Quem precifica o pedido é o CADASTRO do cliente — a mesma regra que o
  // servidor usa ao criar o pedido (ver orders.controller: tabelaDaLoja).
  const tabelaDoCliente = useMemo(() => {
    const m = new Map<string, string | null>();
    for (const c of customers ?? []) m.set(c.id, c.price_table_id ?? null);
    return m;
  }, [customers]);

  // A metade que o cliente não responde: 536 dos 1.000 clientes não têm tabela
  // própria e são precificados pela do representante. Sem esta segunda volta, a
  // maioria dos pedidos sairia "tabela não identificada".
  const tabelaDoRep = useMemo(() => {
    const m = new Map<string, string | null>();
    for (const r of reps ?? []) m.set(r.id, r.price_table_id);
    // O representante comum não carrega /reps (é rota de gerente) — a tabela
    // dele vem do próprio login.
    if (user?.id) m.set(user.id, user.price_table_id ?? null);
    return m;
  }, [reps, user]);

  const numeroPorTabela = useMemo(() => {
    const m = new Map<string, NumeroDaTabela>();
    for (const t of [...tabelas, ...tabelasDaEmpresa]) {
      const numero = numeroDaTabela(t);
      if (numero) m.set(t.id, numero);
    }
    return m;
  }, [tabelas, tabelasDaEmpresa]);

  useEffect(() => {
    if (!token || !isManager) return;
    api
      .getLista<ApiResponse<PriceTable[]>>('/price-tables?incluir_inativas=1', token)
      .then((res) => setTabelasDaEmpresa(res.data))
      .catch(() => {
        /* offline: fica com "minhas tabelas" */
      });
  }, [token, isManager]);

  useEffect(() => {
    if (!token) return;
    setLoading(true);
    api
      .get<ApiResponse<Order[]>>('/orders', token)
      .then((res) => db.orders.bulkPut(res.data))
      .catch(() => {
        /* offline: usamos o cache */
      })
      .finally(() => setLoading(false));
    // garante os nomes de cliente para a busca, mesmo sem passar pela aba Clientes.
    // A loja não pede: ela não tem carteira, e a rota responde 403 para ela.
    if (!ehLoja) {
      api
        .getLista<ApiResponse<CustomerListItem[]>>('/customers', token)
        .then((res) => db.customers.bulkPut(res.data))
        .catch(() => {});
    }
    // garante o SKU dos produtos para a exportação, mesmo sem passar pelo Catálogo
    api
      .getLista<ApiResponse<ProductWithPrice[]>>('/products', token)
      .then((res) => db.products.bulkPut(res.data))
      .catch(() => {});
  }, [token, ehLoja]);

  // A lista só relia os pedidos ao ABRIR a tela. O rep deixa o app aberto nela
  // o dia inteiro e vai e volta do WhatsApp — e o que o escritório mudou (o
  // cliente trocado pela Larissa, 08/10/2026) não chegava até ele sair e
  // voltar. Agora relê quando o app volta para a frente e quando a internet
  // volta, no máximo uma vez a cada 30 s.
  useEffect(() => {
    if (!token) return;
    let ultima = Date.now();
    const reler = () => {
      if (document.visibilityState !== 'visible' || Date.now() - ultima < 30_000) return;
      ultima = Date.now();
      api
        .get<ApiResponse<Order[]>>('/orders', token)
        .then((res) => db.orders.bulkPut(res.data))
        .catch(() => {
          /* offline: segue o cache */
        });
    };
    document.addEventListener('visibilitychange', reler);
    window.addEventListener('online', reler);
    return () => {
      document.removeEventListener('visibilitychange', reler);
      window.removeEventListener('online', reler);
    };
  }, [token]);

  // Até 19/10/2026 só a venda interna perguntava os canais, porque só o
  // "Marcar faturado" do cartão dependia deles. Agora a exportação da planilha
  // também depende, e ela aparece para quem tem pedido na tela: pergunta
  // também quando a marca tem o formulário do Control.
  useEffect(() => {
    if (!token || (!ehVendaInterna && !MARCA.exportaControl)) return;
    api
      .get<ApiResponse<CanaisDoPedido | null>>('/orders/canais', token)
      .then((res) => setCanais(res.data))
      .catch(() => setCanais(null));
  }, [token, ehVendaInterna]);

  // Lista de representantes para o filtro do gerente (rep comum só vê os seus).
  useEffect(() => {
    if (!token || !isManager) return;
    api
      .get<ApiResponse<RepListItem[]>>('/reps', token)
      .then((res) => setReps(res.data))
      .catch(() => setReps([]));
  }, [token, isManager]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const lista = (orders ?? [])
      .filter((o) => (ehFinanceiro ? pedidoNaFila(o, fila) : pedidoNoFiltro(o, status)))
      .filter((o) => repId === ALL_REPS || o.rep_id === repId)
      .filter((o) => {
        if (!q) return true;
        const name = nomeDoComprador(o, customerName).toLowerCase();
        return name.includes(q) || o.id.toLowerCase().includes(q);
      });
    // Nas filas de TRABALHO o mais antigo vem primeiro — fila é fila, e sem
    // isso o pedido velho fica soterrado pelos novos até alguém reclamar.
    if (ehFinanceiro && (fila === 'chegaram' || fila === 'a_lancar' || fila === 'a_faturar')) {
      return [...lista].reverse();
    }
    return lista;
  }, [orders, status, fila, ehFinanceiro, repId, search, customerName]);

  // O placar da mesa: o dia do financeiro num relance.
  const placar = useMemo(() => {
    if (!ehFinanceiro) return null;
    const todos = orders ?? [];
    const mes = new Date().toISOString().slice(0, 7);
    return {
      chegaram: todos.filter((o) => pedidoNaFila(o, 'chegaram')).length,
      aLancar: todos.filter((o) => pedidoNaFila(o, 'a_lancar')).length,
      aFaturar: todos.filter((o) => pedidoNaFila(o, 'a_faturar')).length,
      faturadosNoMes: todos.filter((o) => o.invoiced && (o.invoiced_at ?? '').startsWith(mes)).length,
    };
  }, [ehFinanceiro, orders]);

  // Os representantes de venda interna, para o selinho no cartão: o pedido
  // deles chega direto em "A faturar" sem passar pelo aceite — o selo explica.
  const repsVendaInterna = useMemo(
    () => new Set((reps ?? []).filter((r) => r.venda_interna === true).map((r) => r.id)),
    [reps],
  );

  const isInitialLoading = orders === undefined || (loading && (orders?.length ?? 0) === 0);
  const hasOrders = (orders?.length ?? 0) > 0;
  // A escolha de pedidos só existe enquanto a planilha existe. Os canais
  // chegam DEPOIS da tela: a resposta 'api' fecha a escolha que já estava
  // aberta, em vez de deixar o financeiro marcando pedidos para um botão que
  // acabou de sumir.
  const escolhendoParaExportar = selectMode && ofereceAPlanilha;

  function toggleSelectMode() {
    setSelectMode((v) => !v);
    setSelected(new Set());
  }

  function toggleSelected(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleExport() {
    if (!token || selected.size === 0) return;
    // O canal pode ter virado 'api' entre o toque e este ponto: nenhuma
    // planilha sai depois que o Control passou a receber os pedidos sozinho.
    if (!ofereceAPlanilha) return;
    setExporting(true);
    setAvisosDaExportacao([]);
    setPlanilhasDaExportacao(null);
    try {
      const detailed = await Promise.all(
        Array.from(selected).map((id) =>
          api.get<ApiResponse<OrderWithItems>>(`/orders/${id}`, token).then((res) => res.data),
        ),
      );

      // O cabeçalho do formulário pede o que o cache offline não guarda
      // (endereço, e-mail — cortados do CustomerListItem por peso). Busca o
      // cadastro completo de cada cliente exportado; falhou, sai só com o que o
      // cache tem (razão social, CNPJ, WhatsApp) — nunca trava a exportação.
      const idsDosClientes = [
        ...new Set(detailed.map((p) => p.customer_id).filter((id): id is string => !!id)),
      ];
      const cadastroCompleto = new Map<string, Customer>();
      await Promise.all(
        idsDosClientes.map(async (id) => {
          try {
            const r = await api.get<ApiResponse<Customer>>(`/customers/${id}`, token);
            cadastroCompleto.set(id, r.data);
          } catch {
            /* segue com o cache */
          }
        }),
      );
      const cachePorId = new Map((customers ?? []).map((c) => [c.id, c]));

      const resultado = await exportarPedidosParaControl(detailed, {
        skuDoProduto: productSku,
        tamanhoDaVariante,
        corDoProduto,
        coresDoProduto,
        tabelaDoPedido: (pedido) => {
          // A do próprio pedido primeiro (migração 025). É a única que não é
          // palpite: o cliente pode ter trocado de tabela depois, e o rep pode
          // ter escolhido outra só para aquele pedido.
          const daLoja = pedido.customer_id ? tabelaDoCliente.get(pedido.customer_id) : null;
          const id = pedido.price_table_id ?? daLoja ?? tabelaDoRep.get(pedido.rep_id) ?? null;
          return id ? (numeroPorTabela.get(id) ?? null) : null;
        },
        clienteDoPedido: (pedido) => {
          if (!pedido.customer_id) return null;
          const completo = cadastroCompleto.get(pedido.customer_id);
          const doCache = cachePorId.get(pedido.customer_id);
          if (!completo && !doCache) return null;
          return {
            razaoSocial: completo?.name ?? doCache?.name,
            nomeFantasia: completo?.trade_name ?? doCache?.trade_name ?? undefined,
            cnpj: completo?.cnpj ?? doCache?.cnpj ?? undefined,
            whatsapp: completo?.whatsapp ?? doCache?.whatsapp ?? undefined,
            endereco: completo?.address ?? undefined,
            email: completo?.email ?? undefined,
          };
        },
      });
      setAvisosDaExportacao(resultado.avisos);
      setPlanilhasDaExportacao(
        resultado.planilhas.length > 1 && !resultado.cancelado ? resultado.planilhas : null,
      );
      // Com aviso na tela, sair do modo de seleção esconderia o que ele precisa
      // ler junto com os pedidos que escolheu.
      if (resultado.avisos.length === 0 && !resultado.cancelado) {
        setSelectMode(false);
        setSelected(new Set());
      }
    } catch (err) {
      setAvisosDaExportacao([
        err instanceof Error ? `Não deu para gerar a planilha: ${err.message}` : 'Não deu para gerar a planilha.',
      ]);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="p-4 md:p-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <h1 className="titulo text-[26px] leading-none text-foreground md:text-[32px]">Pedidos</h1>
          {hasOrders && <p className="text-sm text-muted-foreground">{filtered.length} de {orders?.length}</p>}
        </div>
        <div className="flex items-center gap-2">
          {escolhendoParaExportar ? (
            <Button variant="outline" size="md" onClick={toggleSelectMode}>
              <X className="h-4 w-4" strokeWidth={2.5} />
              Cancelar
            </Button>
          ) : (
            // A exportação preenche o formulário oficial do Control da Corpo
            // Sensual — instalação de outra marca esconde o botão até ter
            // formato próprio (VITE_BRAND_CONTROL_EXPORT=false). Com o canal
            // de pedidos na API some também, e aí sai a frase: lá o Control
            // já recebe o pedido pela integração.
            hasOrders &&
            MARCA.exportaControl &&
            (ofereceAPlanilha ? (
              <Button variant="outline" size="md" onClick={toggleSelectMode}>
                <FileSpreadsheet className="h-4 w-4" strokeWidth={2.5} />
                Exportar
              </Button>
            ) : (
              // No lugar do botão, a frase: sem ela o financeiro procura a
              // exportação, não acha, e acha que o app quebrou. Estreita e
              // quebrando em linhas, para ocupar no celular o mesmo espaço
              // que o botão ocupava ao lado de "Novo pedido".
              <span className="max-w-[7.5rem] text-right text-xs leading-tight text-muted-foreground">
                O Control recebe os pedidos sozinho.
              </span>
            ))
          )}
          {/* Importar pedido da planilha (Yan, 01/12/2026: "coloca aqui pra
              importar") — ao lado de Exportar, para os papéis da rota
              /importar-pedido. Só de tablet para cima: no celular o cabeçalho
              não comporta três botões, e lá o rep tem a aba Importar no menu
              e os outros o link no Novo pedido. */}
          {podeImportar && (
            <Link
              to="/importar-pedido"
              className={cn(buttonVariants({ variant: 'outline', size: 'md' }), 'hidden sm:inline-flex')}
            >
              <FileUp className="h-4 w-4" strokeWidth={2.5} />
              Importar
            </Link>
          )}
          {/* Quem só olha não monta pedido (visualizador, 054): o link some em
              vez de levar a uma tela que ele não pode usar. "Exportar" e
              "Gerar planilha" ficam — exportar só LÊ e gera arquivo. */}
          {!soLeitura && (
            <Link to="/orders/new" className={cn(buttonVariants({ size: 'md' }))}>
              <Plus className="h-4 w-4" strokeWidth={2.5} />
              Novo pedido
            </Link>
          )}
        </div>
      </div>

      {escolhendoParaExportar && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary-soft p-3">
          <p className="text-sm font-medium text-foreground">{selected.size} selecionado(s)</p>
          <Button size="sm" onClick={handleExport} disabled={selected.size === 0 || exporting}>
            <FileSpreadsheet className="h-4 w-4" strokeWidth={2.5} />
            {exporting ? 'Gerando…' : 'Gerar planilha (.xlsx)'}
          </Button>
        </div>
      )}

      {planilhasDaExportacao && (
        <div className="mb-4 rounded-xl border border-primary/30 bg-primary/5 p-3">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm text-foreground">
              <span className="font-semibold">Saíram {planilhasDaExportacao.length} planilhas — importe todas no Control.</span>{' '}
              Cada uma é um formulário completo, e pedido com mais de {LINHAS_POR_FOLHA} linhas não cabe num só.
              Faltou alguma no download? Baixe de novo aqui.
            </p>
            <button
              type="button"
              onClick={() => setPlanilhasDaExportacao(null)}
              aria-label="Fechar a lista de planilhas"
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" strokeWidth={2.5} />
            </button>
          </div>
          <ul className="mt-2 space-y-1.5">
            {planilhasDaExportacao.map((planilha) => (
              <li key={planilha.nome}>
                <button
                  type="button"
                  onClick={() => void baixarPlanilha(planilha)}
                  className="flex w-full items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-left text-sm text-foreground hover:bg-muted"
                >
                  <Download className="h-4 w-4 shrink-0 text-primary" strokeWidth={2.5} />
                  <span className="min-w-0 break-all">{planilha.nome}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {avisosDaExportacao.length > 0 && (
        <div className="mb-4 rounded-xl border border-danger/30 bg-danger/5 p-3">
          <div className="mb-2 flex items-start justify-between gap-3">
            <p className="text-sm font-semibold text-foreground">
              Confira antes de lançar no Control
            </p>
            <button
              type="button"
              onClick={() => setAvisosDaExportacao([])}
              aria-label="Fechar avisos da exportação"
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" strokeWidth={2.5} />
            </button>
          </div>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {avisosDaExportacao.map((aviso) => (
              <li key={aviso}>{aviso}</li>
            ))}
          </ul>
        </div>
      )}

      {hasOrders && (
        <>
          <div className="mb-3 flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                strokeWidth={2}
              />
              <Input
                type="search"
                inputMode="search"
                placeholder="Buscar por cliente ou nº do pedido…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            {isManager && reps && reps.length > 0 && (
              <div className="sm:w-56">
                <Select
                  value={repId}
                  onChange={(e) => setRepId(e.target.value)}
                  aria-label="Filtrar por representante"
                >
                  <option value={ALL_REPS}>Todos os representantes</option>
                  {reps.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>
          <div className="no-scrollbar mb-4 flex gap-2 overflow-x-auto pb-1">
            {ehFinanceiro
              ? FILAS_DO_FINANCEIRO.map((f) => (
                  <Chip key={f.value} active={fila === f.value} onClick={() => setFila(f.value)}>
                    {f.label}
                    {f.value === 'chegaram' && placar && placar.chegaram > 0
                      ? ` (${placar.chegaram})`
                      : f.value === 'a_lancar' && placar && placar.aLancar > 0
                        ? ` (${placar.aLancar})`
                        : f.value === 'a_faturar' && placar && placar.aFaturar > 0
                          ? ` (${placar.aFaturar})`
                          : ''}
                  </Chip>
                ))
              : STATUS_FILTERS.map((f) => (
                  <Chip key={f.value} active={status === f.value} onClick={() => setStatus(f.value)}>
                    {f.label}
                  </Chip>
                ))}
          </div>

          {placar && (
            <p className="-mt-2 mb-4 text-xs text-muted-foreground">
              {placar.chegaram} aguardando aceite · {placar.aLancar} a lançar ·{' '}
              {placar.aFaturar} a faturar · {placar.faturadosNoMes} faturado(s) no mês
            </p>
          )}
        </>
      )}

      {status === 'excluidos' && veExcluidos && token ? (
        <PedidosExcluidos token={token} />
      ) : isInitialLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-24 w-full rounded-xl" />
          ))}
        </div>
      ) : !hasOrders ? (
        <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <ClipboardList className="h-7 w-7" strokeWidth={1.5} />
          </div>
          <div className="space-y-0.5">
            <p className="font-medium text-foreground">Nenhum pedido ainda</p>
            <p className="text-sm text-muted-foreground">Toque em “Novo pedido” para começar.</p>
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Search className="h-7 w-7" strokeWidth={1.5} />
          </div>
          <p className="text-sm text-muted-foreground">Nenhum pedido para essa busca ou filtro.</p>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((order) => {
            const isSelected = selected.has(order.id);
            const card = (
              <>
                <div className="flex items-start justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="font-mono text-xs text-muted-foreground">#{order.order_number ?? order.id.slice(0, 8)}</span>
                    {/* Só aparece quando NÃO foi o representante que montou —
                        é a informação de que o pedido chegou sozinho. */}
                    {origemParaExibir(order) && (
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        {origemParaExibir(order)}
                      </span>
                    )}
                    {/* Explica ao financeiro por que este pedido chegou direto
                        em "A faturar" sem passar pelo aceite dele. */}
                    {ehFinanceiro && repsVendaInterna.has(order.rep_id) && (
                      <span className="shrink-0 rounded bg-primary-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary-soft-foreground">
                        Venda interna
                      </span>
                    )}
                  </span>
                  <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                    {/* O carimbo da 055 ao lado do selo: o pedido continua no
                        status que tinha, só saiu da bonificação. É controle
                        interno da bonificação — a loja não vê (o detalhe
                        também esconde dela), e no cancelado ele some
                        (16/10/2026). */}
                    {!ehLoja && exibeCarimboInativo(order) && <Badge variant="gray">Pedido inativo</Badge>}
                    {/* Pedido fracionado (057): qual entrega é esta. Todos
                        veem — a loja inclusive, é a mercadoria dela em mais
                        de uma data. */}
                    {order.split_group_id && (
                      <Badge variant="brand">{rotuloDaEntrega(order.split_index, order.split_count)}</Badge>
                    )}
                    <Badge variant={seloDoPedido(order, user?.role).variante}>
                      {seloDoPedido(order, user?.role).texto}
                    </Badge>
                  </span>
                </div>
                {/* Na loja, o comprador é sempre ela mesma — repetir o próprio
                    nome em todo cartão só ocupa espaço. */}
                {!ehLoja && (
                  <p className="mt-2 truncate text-sm font-medium text-foreground">
                    {nomeDoComprador(order, customerName)}
                  </p>
                )}
                <p className="mt-0.5 text-lg font-bold text-foreground">{formatBRL(order.total)}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {new Date(order.created_at).toLocaleDateString('pt-BR', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                  })}
                </p>
                {/* O balcão da venda interna: o campo do faturamento à mão, no
                    próprio cartão. Faturou, trava — desfazer é no detalhe. */}
                {ehVendaInterna &&
                  (order.invoiced ? (
                    <p className="mt-2 text-xs font-semibold text-positive-soft-foreground">
                      ✓ Faturado
                      {order.invoiced_at
                        ? ` em ${new Date(order.invoiced_at).toLocaleDateString('pt-BR')}`
                        : ''}
                    </p>
                  ) : !faturadoPeloControl &&
                    !order.inactive &&
                    (order.status === 'approved' || order.status === 'sent_erp') ? (
                    <button
                      type="button"
                      disabled={faturando === order.id}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setConfirmandoFatura(order);
                      }}
                      className="mt-2 rounded-lg border border-positive/40 px-2.5 py-1.5 text-xs font-semibold text-positive-soft-foreground transition-colors hover:bg-positive-soft disabled:opacity-50"
                    >
                      {faturando === order.id ? 'Marcando…' : 'Marcar faturado'}
                    </button>
                  ) : null)}
                {/* A mesa do financeiro: o pedido que já está no Control sai
                    de "A lançar" sem precisar do número de lá. */}
                {!escolhendoParaExportar &&
                  !lancadoPeloControl &&
                  podeMarcarLancadoSemNumero(user?.role, order) && (
                    <button
                      type="button"
                      disabled={marcandoLancado === order.id}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setConfirmandoLancado(order);
                      }}
                      className="mt-2 rounded-lg border border-primary/40 px-2.5 py-1.5 text-xs font-semibold text-primary transition-colors hover:bg-primary-soft disabled:opacity-50"
                    >
                      {marcandoLancado === order.id ? 'Marcando…' : 'Marcar lançado'}
                    </button>
                  )}
              </>
            );

            if (escolhendoParaExportar) {
              return (
                <button
                  key={order.id}
                  type="button"
                  onClick={() => toggleSelected(order.id)}
                  className={cn(
                    'relative block rounded-xl border bg-card p-4 text-left shadow-sm transition-shadow',
                    isSelected ? 'border-primary ring-2 ring-primary/30' : 'border-border hover:border-primary/30',
                  )}
                >
                  <span
                    className={cn(
                      'absolute right-3 top-3 flex h-5 w-5 items-center justify-center rounded-full border-2',
                      isSelected ? 'border-primary bg-primary' : 'border-border bg-background',
                    )}
                  >
                    {isSelected && <span className="h-2 w-2 rounded-full bg-primary-foreground" />}
                  </span>
                  {card}
                </button>
              );
            }

            return (
              <Link
                key={order.id}
                to={`/orders/${order.id}`}
                className="block rounded-xl border border-border bg-card p-4 shadow-sm transition-shadow hover:border-primary/30 hover:shadow-md"
              >
                {card}
              </Link>
            );
          })}
        </div>
      )}

      {confirmandoFatura && (
        <ConfirmarFaturamento
          numero={confirmandoFatura.order_number}
          cliente={nomeDoComprador(confirmandoFatura, customerName)}
          total={confirmandoFatura.total}
          ocupado={faturando === confirmandoFatura.id}
          onConfirmar={() => void marcarFaturado(confirmandoFatura)}
          onCancelar={() => setConfirmandoFatura(null)}
        />
      )}

      {confirmandoLancado && (
        <ConfirmarLancado
          numero={confirmandoLancado.order_number}
          cliente={nomeDoComprador(confirmandoLancado, customerName)}
          total={confirmandoLancado.total}
          ocupado={marcandoLancado === confirmandoLancado.id}
          onConfirmar={() => void marcarLancado(confirmandoLancado)}
          onCancelar={() => setConfirmandoLancado(null)}
        />
      )}

      {toast &&<Toast message={toast.message} type={toast.type} onDone={() => setToast(null)} />}
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'shrink-0 whitespace-nowrap rounded-full border px-3.5 text-xs font-medium transition-colors',
        active
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-border bg-card text-muted-foreground hover:border-primary/50 hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}
