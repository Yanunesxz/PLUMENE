import { useEffect, useState, useMemo, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeft, Package, WifiOff, MessageCircle, Trash2, Check, X, Pencil, Minus, Plus, Copy, Send, Link2, Split } from 'lucide-react';
import { db } from '../../offline/db.js';
import { useAuthStore } from '../../store/authStore.js';
import { useCartStore } from '../../store/cartStore.js';
import { useOnlineStatus } from '../../hooks/useOnlineStatus.js';
import { useDecidirPedido } from '../../hooks/useDecidirPedido.js';
import { api } from '../../services/api.js';
import { Badge } from '../../components/interface/Badge.js';
import { Button } from '../../components/interface/Button.js';
import { Skeleton } from '../../components/interface/Skeleton.js';
import { Toast } from '../../components/interface/Toast.js';
import { formatBRL } from '../../lib/utils.js';
import { MARCA } from '../../lib/marca.js';
import {
  nomeDoComprador,
  origemParaExibir,
  decisaoDoPedido,
  seloDoPedido,
  compararReferencia,
  linkDoWhatsApp,
  situacaoDoWhatsapp,
  copiarTexto,
  mensagemDaCopiaAoRepresentante,
  podeLancarNoErp,
  podeMarcarLancadoSemNumero,
  pedidoEmUsoDaRecusa,
  lancaPeloControl,
  faturaPeloControl,
  serieDoControl,
  exemploDeNumeroErp,
  estadoDaEspera,
  mensagemDaEspera,
  ESPERA_DO_CONTROL,
  podeCancelarSolicitacao,
  PERGUNTA_CANCELAR_SOLICITACAO,
} from '../../lib/pedido.js';
import { compararTamanho } from '../../components/comercial/grade.js';
import { usePermissao } from '../../hooks/usePermissao.js';
import { useCondicoesDePagamento } from '../../hooks/useCondicoesDePagamento.js';
import { SeletorTamanho, type PickedSize } from '../../components/comercial/SeletorTamanho.js';
import { SearchSelect } from '../../components/interface/SearchSelect.js';
import { CampoDesconto } from '../../components/comercial/CampoDesconto.js';
import { ConfirmarFaturamento } from '../../components/comercial/ConfirmarFaturamento.js';
import { ConfirmarLancado } from '../../components/comercial/ConfirmarLancado.js';
import { LancarNoErp, type EsperaPeloControl } from '../../components/comercial/LancarNoErp.js';
import { PedidoOriginal } from '../../components/comercial/PedidoOriginal.js';
import { AtualizarNoErp } from '../../components/comercial/AtualizarNoErp.js';
import { CancelarPedido } from '../../components/comercial/CancelarPedido.js';
import { InativarPedido } from '../../components/comercial/InativarPedido.js';
import { TrocarClienteDoPedido } from '../../components/comercial/TrocarClienteDoPedido.js';
import { TrocarTabelaDoPedido } from '../../components/comercial/TrocarTabelaDoPedido.js';
import { FracionarPedido } from '../../components/comercial/FracionarPedido.js';
import { VendidoAtendido } from '../../components/comercial/VendidoAtendido.js';
import { EntregasDoPedido } from '../../components/comercial/EntregasDoPedido.js';
import { AvisoDeValorMinimo } from '../../components/comercial/AvisoDeValorMinimo.js';
import { CartaoCashbackDoPedido } from '../cashback/CartaoCashbackDoPedido.js';
import {
  precoDoTamanho,
  coresPorSku,
  semLinhasDeCor,
  minimoDaCondicao,
  ehSoLeitura,
  vendeEmNomeProprio,
  podeCancelarPedido,
  podeInformarMotivo,
  podeInativarPedido,
  podeReativarPedido,
  exibeCarimboInativo,
  podeTrocarClienteDoPedido,
  podeTrocarTabelaDoPedido,
  pedidoJaLancadoNoControl,
  podeFracionarPedido,
  podeMudarDataDeEnvio,
} from '@csb/shared';
import type {
  ResultadoDaTrocaDeCliente,
  ResultadoDaTrocaDeTabela,
  Order,
  OrderWithItems,
  ApiResponse,
  OrderStatus,
  ProductWithPrice,
  SincroniaComOErp,
  PedidoParaComparar,
  EntregaPedida,
  FracionamentoDoPedido,
  PedidoComONumeroErp,
} from '@csb/shared';

/** Uma linha do pedido em edição. O preço é só ilustração — o servidor refaz. */
interface LinhaEdit {
  product_id: string;
  variant_id: string | null;
  quantity: number;
  unit_price: number;
}

/**
 * Preço de um produto NA TABELA DO PEDIDO. Vive só em memória, nesta tela: no
 * cache do aparelho cabe um preço por produto, sem dizer de que tabela ele
 * veio, e era isso que fazia a peça nova nascer com o preço de outra tabela.
 */
interface PrecoNaTabela {
  price: number | null;
  price_larger: number | null;
}

/**
 * O pedido como o GET /orders/:id devolve: o pedido inteiro mais os canais da
 * empresa (048, `OrderWithItems.canais`), que dizem se "Lançar" digita o
 * número ou solicita ao Control e se o botão de faturado existe. O cache
 * offline não tem os canais.
 */
type PedidoNaTela = OrderWithItems;

export function PaginaDetalhePedido() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { token, user } = useAuthStore();
  const isOnline = useOnlineStatus();
  // As teclas do gerente: sem elas o botão some, em vez de aparecer e responder
  // "acesso negado" no toque. Quem protege de verdade é a API.
  const podeFaturar = usePermissao('faturar_pedidos');
  const podeAprovar = usePermissao('aprovar_pedidos');
  // A VENDA INTERNA fatura o próprio pedido: o balcão fecha a própria venda.
  const ehVendaInterna = user?.role === 'rep' && user?.venda_interna === true;
  // A loja acompanha o próprio pedido: não fatura e não apaga (a rota nega os
  // dois), então os botões não aparecem em vez de responder 403 no toque.
  const ehLoja = user?.role === 'store';
  // O visualizador (054): "ele pode ver tudo so nao pode alterar nada" (Yan,
  // 15/10/2026). Vale também para os dois botões de WhatsApp desta tela, que
  // não são rota nenhuma (são link wa.me, não dá 403) e MANDAM mensagem para
  // fora em nome da fábrica — ação, como convidar loja, que ele não tem.
  // "Copiar link do pedido" fica: copiar não manda nada a ninguém.
  const soLeitura = ehSoLeitura(user?.role);
  // Quem mexe no Control de verdade: é quem confirma que já atualizou lá.
  const ehEscritorioDoErp = user?.role === 'financeiro' || user?.role === 'admin';
  // undefined = carregando, null = não encontrado
  const [order, setOrder] = useState<PedidoNaTela | null | undefined>(undefined);
  // Por onde o número do Control e o faturado chegam nesta empresa (048). Sem
  // os canais (cache offline, ou a API não leu), a tela é a de sempre: manual.
  const canaisDaEmpresa = order?.canais ?? null;
  const pelaApi = lancaPeloControl(canaisDaEmpresa);
  const faturadoPeloControl = faturaPeloControl(canaisDaEmpresa);

  /**
   * Busca o pedido INTEIRO de novo depois de uma mudança.
   *
   * As rotas de edição devolvem só o pedido cru (sem o que o GET monta: a foto
   * do que o Control conhece, o original da 044, o link público, quem vendeu).
   * Trocar o pedido da tela por essa resposta apagava o cartão "Atualizar no
   * ERP" justo no instante em que a edição o fazia nascer. Falhou a rede? Fica
   * o que já está na tela.
   */
  // Cada recarga leva um número; só a MAIS NOVA pode trocar o pedido da tela.
  // Duas edições seguidas disparam dois GETs, e no 3G o primeiro pode voltar
  // depois do segundo — sem isto ele apagaria da tela o que veio depois dele.
  const recargaMaisNova = useRef(0);
  const recarregarPedido = async () => {
    if (!id || !token) return;
    const esta = ++recargaMaisNova.current;
    try {
      const r = await api.get<ApiResponse<PedidoNaTela>>(`/orders/${id}`, token);
      if (esta === recargaMaisNova.current) setOrder(r.data);
    } catch {
      /* sem rede: mantém o pedido que já está na tela */
    }
  };

  /**
   * Toda mudança que esta tela aplica no pedido passa por aqui: ela vence as
   * recargas que já estavam no ar (a resposta atrasada de uma edição anterior
   * não apaga o lançamento, o carimbo ou o aviso que vieram depois) e mescla
   * sobre o pedido MAIS NOVO, nunca sobre o da hora do toque.
   */
  const mudarPedido = (mudanca: (atual: PedidoNaTela) => PedidoNaTela) => {
    recargaMaisNova.current++;
    setOrder((prev) => (prev ? mudanca(prev) : prev));
  };

  // O financeiro fatura — é a razão de ele existir ("quem aceita os pedidos").
  // E a venda interna, só nos pedidos DELA.
  const canInvoice =
    ((user?.role === 'manager' || user?.role === 'admin' || user?.role === 'financeiro') &&
      podeFaturar) ||
    (ehVendaInterna && !!order && order.rep_id === user.id);
  // DESMARCAR é do escritório. Para a venda interna o carimbo é sem volta — é
  // ele que fecha o pedido, e por isso vem com pergunta antes (ver o diálogo
  // lá embaixo). Erro de toque se resolve com o financeiro, não sozinha.
  const podeDesmarcar =
    (user?.role === 'manager' || user?.role === 'admin' || user?.role === 'financeiro') && podeFaturar;
  const [confirmandoFatura, setConfirmandoFatura] = useState(false);
  // ─── Cancelar com motivo (053) ─────────────────────────────────────────────
  const [cancelandoPedido, setCancelandoPedido] = useState(false);
  const [salvandoCancelamento, setSalvandoCancelamento] = useState(false);
  const cancelamento = order
    ? podeCancelarPedido(order, user?.role, user?.id, user?.role === 'rep' && user?.venda_interna === true)
    : 'forbidden';
  // Pedido já cancelado (inclusive o recusado antes da 053, sem porquê).
  const soOMotivo = !!order && podeInformarMotivo(order, user?.role);

  // ─── Pedido inativo (055) ──────────────────────────────────────────────────
  // O carimbo de quem foi aprovado e depois o Control inativou: fica na lista,
  // sai da bonificação. Financeiro e admin marcam e desmarcam; o representante
  // só vê. A regra é a mesma da API (shared) — o botão não aparece onde a
  // rota vai negar.
  const [inativando, setInativando] = useState(false);
  const [salvandoInativo, setSalvandoInativo] = useState(false);
  const podeInativar = !!order && podeInativarPedido(order, user?.role) === 'ok';
  const podeReativar = !!order && podeReativarPedido(order, user?.role) === 'ok';

  const mudarInativo = async (inactive: boolean, note?: string) => {
    if (!id || !token || salvandoInativo) return;
    setSalvandoInativo(true);
    try {
      await api.patch<ApiResponse<Order>>(`/orders/${id}/inativo`, { inactive, ...(note ? { note } : {}) }, token);
      setInativando(false);
      // Relê o pedido inteiro: a resposta crua não traz o nome de quem inativou.
      const r = await api.get<ApiResponse<OrderWithItems>>(`/orders/${id}`, token);
      setOrder(r.data);
      // O cache do aparelho alimenta a lista e a meta do representante: sem
      // isto a régua dele só mudaria no próximo GET /orders (como o faturado
      // da lista faz com db.orders.put).
      await db.orders
        .update(id, {
          inactive: r.data.inactive ?? inactive,
          inactive_at: r.data.inactive_at ?? null,
          inactive_by: r.data.inactive_by ?? null,
          inactive_note: r.data.inactive_note ?? null,
        })
        .catch(() => {});
      setToast({
        message: inactive ? 'Pedido marcado como inativo — saiu da bonificação do mês.' : 'Pedido reativado.',
        type: 'success',
      });
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Não foi possível mudar o carimbo do pedido.',
        type: 'error',
      });
    } finally {
      setSalvandoInativo(false);
    }
  };

  // ─── Trocar o cliente do pedido (rep escolheu a loja errada, 08/10/2026) ──
  const podeTrocarCliente =
    !!order && !!order.customer_id && podeTrocarClienteDoPedido(order, user?.role, user?.id) === 'ok';
  const [trocandoCliente, setTrocandoCliente] = useState(false);
  const [salvandoTroca, setSalvandoTroca] = useState(false);
  const [erroDaTroca, setErroDaTroca] = useState<string | null>(null);

  // ─── Trocar a TABELA do pedido já feito (27/10/2026) ──────────────────────
  // Financeiro e admin até faturar; a venda interna no próprio pedido até o
  // financeiro lançar. O representante comum não vê o botão.
  const podeTrocarTabela =
    !!order && podeTrocarTabelaDoPedido(order, user?.role, user?.id, user?.venda_interna) === 'ok';
  const [trocandoTabela, setTrocandoTabela] = useState(false);
  const [salvandoTabela, setSalvandoTabela] = useState(false);
  const [erroDaTabela, setErroDaTabela] = useState<string | null>(null);

  const trocarTabela = async (price_table_id: string) => {
    if (!id || !token || salvandoTabela) return;
    setSalvandoTabela(true);
    setErroDaTabela(null);
    try {
      const res = await api.patch<ApiResponse<OrderWithItems> & { meta?: ResultadoDaTrocaDeTabela }>(
        `/orders/${id}/tabela`,
        { price_table_id },
        token,
      );
      // Relê o pedido inteiro: itens e total mudaram.
      const r = await api.get<ApiResponse<OrderWithItems>>(`/orders/${id}`, token);
      setOrder(r.data);
      await db.orders
        .update(id, { price_table_id, total: r.data.total })
        .catch(() => {});
      setTrocandoTabela(false);
      setToast({
        message: res.meta?.ja_no_control
          ? 'Tabela trocada — acerte o preço no Control também.'
          : 'Tabela trocada e preços recalculados.',
        type: 'success',
      });
    } catch (err) {
      setErroDaTabela(err instanceof Error ? err.message : 'Não foi possível trocar a tabela.');
    } finally {
      setSalvandoTabela(false);
    }
  };

  // ─── Fracionar em entregas (057, 05/11/2026) ──────────────────────────────
  // O pedido que a fábrica manda em mais de uma data vira N pedidos ligados,
  // cada um com a sua data de envio. O portão é o de mexer nas peças
  // (`podeFracionarPedido`, shared — o mesmo que a API usa); online, porque
  // fracionar vale para todo mundo e não entra na fila offline.
  const [fracionando, setFracionando] = useState(false);
  const [salvandoFracionamento, setSalvandoFracionamento] = useState(false);
  const [erroDoFracionamento, setErroDoFracionamento] = useState<string | null>(null);
  const [salvandoDataDeEnvio, setSalvandoDataDeEnvio] = useState(false);
  const podeFracionar =
    !!order &&
    isOnline &&
    podeAprovar &&
    // Uma peça só não tem como ir em duas entregas.
    order.items.reduce((s, i) => s + i.quantity, 0) >= 2 &&
    order.items.every((i) => !!i.id) &&
    podeFracionarPedido(order, user?.role, user?.id, user?.venda_interna === true) === 'ok';
  const podeMudarEnvio =
    !!order &&
    isOnline &&
    podeAprovar &&
    podeMudarDataDeEnvio(order, user?.role, user?.id, user?.venda_interna === true) === 'ok';

  // As entregas do grupo. Online a API manda o bloco pronto; no cache do
  // aparelho (sem rede) ele é montado com as entregas que a lista já baixou —
  // o aviso e os botões continuam aparecendo.
  const grupoDoPedido = order?.split_group_id ?? null;
  const entregasNoAparelho = useLiveQuery(
    () => (grupoDoPedido ? db.orders.filter((o) => o.split_group_id === grupoDoPedido).toArray() : []),
    [grupoDoPedido],
  );
  const fracionamento = useMemo<FracionamentoDoPedido | null>(() => {
    if (!order?.split_group_id) return null;
    if (order.fracionamento) return order.fracionamento;
    const locais = entregasNoAparelho && entregasNoAparelho.length > 0 ? entregasNoAparelho : [order];
    return {
      grupo: order.split_group_id,
      indice: order.split_index ?? 0,
      total_de_entregas: order.split_count ?? 0,
      ship_date: order.ship_date ?? null,
      fracionado_em: order.split_at ?? null,
      fracionado_por_nome: null,
      entregas: [...locais]
        .sort((a, b) => (a.split_index ?? 0) - (b.split_index ?? 0))
        .map((o) => ({
          id: o.id,
          order_number: o.order_number ?? null,
          indice: o.split_index ?? 0,
          ship_date: o.ship_date ?? null,
          status: o.status,
          invoiced: o.invoiced === true,
          total: o.total ?? null,
          erp_order_id: o.erp_order_id ?? null,
        })),
    };
  }, [order, entregasNoAparelho]);

  const fracionar = async (entregas: EntregaPedida[]) => {
    if (!id || !token || !order || salvandoFracionamento) return;
    setSalvandoFracionamento(true);
    setErroDoFracionamento(null);
    try {
      const res = await api.post<ApiResponse<{ order: Order; entregas: Order[] }>>(
        `/orders/${id}/fracionar`,
        { entregas },
        token,
      );
      // O cache do aparelho alimenta a lista: as entregas novas entram já, com
      // o nome do cliente que o pedido de origem tinha, e a de origem encolhe.
      const nome = order.customer_name ? { customer_name: order.customer_name } : {};
      await db.orders.bulkPut(res.data.entregas.map((e) => ({ ...e, ...nome }))).catch(() => {});
      setFracionando(false);
      await recarregarPedido();
      setToast({
        message: `Pedido fracionado em ${res.data.entregas.length} entregas — cada uma virou um pedido.`,
        type: 'success',
      });
    } catch (err) {
      setErroDoFracionamento(err instanceof Error ? err.message : 'Não foi possível fracionar o pedido.');
    } finally {
      setSalvandoFracionamento(false);
    }
  };

  const mudarDataDeEnvio = async (ship_date: string) => {
    if (!id || !token || salvandoDataDeEnvio) return;
    setSalvandoDataDeEnvio(true);
    try {
      const res = await api.patch<ApiResponse<Order>>(`/orders/${id}/data-de-envio`, { ship_date }, token);
      const gravada = res.data.ship_date ?? ship_date;
      await db.orders.update(id, { ship_date: gravada }).catch(() => {});
      // Relê o pedido inteiro: a data também aparece no botão da entrega.
      await recarregarPedido();
      setToast({ message: 'Data de envio atualizada.', type: 'success' });
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Não foi possível mudar a data de envio.',
        type: 'error',
      });
    } finally {
      setSalvandoDataDeEnvio(false);
    }
  };

  const trocarCliente = async (customer_id: string) => {
    if (!id || !token || salvandoTroca) return;
    setSalvandoTroca(true);
    setErroDaTroca(null);
    try {
      const res = await api.patch<ApiResponse<Order> & { meta?: ResultadoDaTrocaDeCliente }>(
        `/orders/${id}/cliente`,
        { customer_id },
        token,
      );
      // Relê o pedido inteiro: o WhatsApp e o código do cliente vêm na leitura.
      const r = await api.get<ApiResponse<OrderWithItems>>(`/orders/${id}`, token);
      setOrder(r.data);
      // A lista lê o cache: sem o nome novo junto, ela seguiria no antigo.
      await db.orders.update(id, { customer_id, customer_name: r.data.customer_name }).catch(() => {});
      setTrocandoCliente(false);
      const avisos = [
        res.meta?.tabela_diferente ? 'o cliente novo é de outra tabela — confira os preços' : null,
        res.meta?.ja_no_control ? 'troque o cliente no Control também' : null,
      ].filter(Boolean);
      setToast({
        message: avisos.length ? `Cliente trocado — ${avisos.join('; ')}.` : 'Cliente trocado.',
        type: 'success',
      });
    } catch (err) {
      setErroDaTroca(err instanceof Error ? err.message : 'Não foi possível trocar o cliente.');
    } finally {
      setSalvandoTroca(false);
    }
  };

  const cancelarComMotivo = async (motivo: { reason_id: string; note?: string }) => {
    if (!id || !token || salvandoCancelamento) return;
    setSalvandoCancelamento(true);
    try {
      await api.patch<ApiResponse<Order>>(`/orders/${id}/cancelar`, motivo, token);
      setCancelandoPedido(false);
      // Relê o pedido inteiro: a resposta crua não traz o nome de quem cancelou.
      const r = await api.get<ApiResponse<OrderWithItems>>(`/orders/${id}`, token);
      setOrder(r.data);
      await db.orders.update(id, { status: 'rejected' }).catch(() => {});
      setToast({
        message: soOMotivo ? 'Motivo registrado.' : 'Pedido cancelado — está na aba Cancelados.',
        type: 'success',
      });
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : 'Não foi possível cancelar.', type: 'error' });
    } finally {
      setSalvandoCancelamento(false);
    }
  };
  const [invoicing, setInvoicing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  // "Link copiado" no próprio botão por uns segundos: o toque não abre nada,
  // então a pessoa precisa ver que funcionou.
  const [linkCopiado, setLinkCopiado] = useState(false);
  useEffect(() => {
    if (!linkCopiado) return;
    const t = setTimeout(() => setLinkCopiado(false), 2500);
    return () => clearTimeout(t);
  }, [linkCopiado]);
  const copiarLinkDoPedido = async (link: string) => {
    if (!link) return;
    if (await copiarTexto(link)) setLinkCopiado(true);
    else setToast({ message: `Não deu para copiar sozinho. O link é: ${link}`, type: 'error' });
  };

  // A última recusa da API, com as palavras dela — o diálogo do lançamento
  // mostra o motivo real (número repetido, canal na API) em vez de um genérico.
  const ultimaRecusa = useRef<string | null>(null);
  const lerUltimaRecusa = (): string | null => ultimaRecusa.current;
  // O número digitado já é de outro pedido: qual é (12/11/2026). O diálogo
  // de lançar e o de corrigir oferecem abri-lo.
  const ultimoPedidoEmUso = useRef<PedidoComONumeroErp | null>(null);
  const [pedidoEmUso, setPedidoEmUso] = useState<PedidoComONumeroErp | null>(null);
  const { decidir, decidindo } = useDecidirPedido((mensagem, erro, causa) => {
    if (erro) {
      ultimaRecusa.current = mensagem;
      ultimoPedidoEmUso.current = pedidoEmUsoDaRecusa(causa);
    }
    setToast({ message: mensagem, type: erro ? 'error' : 'success' });
  });

  // Quem abre um pedido parado quer decidir ali mesmo — obrigar a voltar para
  // uma lista para apertar o botão é o tipo de caminho que ninguém descobre.
  const decisao = order ? decisaoDoPedido(user?.role, order.status, podeAprovar) : null;

  const handleDecisao = async (
    status: OrderStatus,
    extra?: { erp_order_id?: string; sem_numero?: boolean },
  ): Promise<boolean> => {
    if (!id || !order) return false;
    const deu = await decidir(id, status, extra);
    if (deu) {
      mudarPedido((atual) => ({
        ...atual,
        status,
        ...(extra?.erp_order_id ? { erp_order_id: extra.erp_order_id } : {}),
      }));
      // Lançar no ERP cria a foto do que o Control conhece (046) lá no servidor:
      // a tela precisa dela para o aviso existir se o pedido mudar depois.
      if (status === 'sent_erp') void recarregarPedido();
    }
    return deu;
  };

  // ─── Lançar no Control: o número que o ERP deu ─────────────────────────────
  const [lancando, setLancando] = useState(false);
  const [erroDoLancamento, setErroDoLancamento] = useState<string | null>(null);
  const [ultimoErp, setUltimoErp] = useState<string | null>(null);
  const [carregandoUltimo, setCarregandoUltimo] = useState(false);
  // A série desta marca (CS / PL) para o exemplo e a sugestão — só ilustração;
  // quem cunha o número é o Control.
  const exemploDoNumero = exemploDeNumeroErp(serieDoControl(MARCA.nome, ultimoErp));

  // ─── Solicitar ao Control (049): o canal na API ────────────────────────────
  // Ninguém digita número: o clique solicita, e a tela consulta o pedido a
  // cada 3 s, por até 3 min, até o Control devolver o número pela confirmação.
  const [espera, setEspera] = useState<EsperaPeloControl>({ estado: 'parado' });
  const inicioDaEspera = useRef(0);
  // O diálogo está aberto AGORA? A consulta continua com ele fechado ("Fechar e
  // esperar"), e aí o número chega num aviso em vez de no diálogo.
  const dialogoAberto = useRef(lancando);
  useEffect(() => {
    dialogoAberto.current = lancando;
  }, [lancando]);

  const solicitarAoControl = async () => {
    if (!id || !token || !order || espera.estado === 'solicitando') return;
    setErroDoLancamento(null);
    setEspera({ estado: 'solicitando' });
    try {
      const res = await api.patch<ApiResponse<{ solicitado_em: string; ja_solicitado: boolean }>>(
        `/orders/${id}/solicitar-erp`,
        {},
        token,
      );
      mudarPedido((atual) => ({ ...atual, erp_requested_at: res.data.solicitado_em }));
      inicioDaEspera.current = Date.now();
      setEspera({ estado: 'aguardando', solicitadoEm: res.data.solicitado_em });
    } catch (err) {
      // Já tem número: o Control confirmou entre a abertura do diálogo e o
      // clique. A recarga traz o número; o diálogo mostra o motivo.
      if ((err as { code?: string }).code === 'ORDER_HAS_ERP_NUMBER') void recarregarPedido();
      setErroDoLancamento(err instanceof Error ? err.message : 'Não foi possível solicitar ao Control.');
      setEspera({ estado: 'parado', solicitadoEm: order.erp_requested_at ?? null });
    }
  };

  // A consulta periódica, enquanto a espera está em curso (até 3 min) — COM O
  // DIÁLOGO FECHADO TAMBÉM: "Fechar e esperar" promete que o número aparece
  // aqui quando chegar, e antes fechar parava a consulta até recarregar a tela
  // (revisão de 16/09/2026). Chegando com o diálogo fechado, o pedido da tela
  // é trocado e a frase do "Parabéns" vem num aviso.
  useEffect(() => {
    if (espera.estado !== 'aguardando' || !id || !token) return;
    let vivo = true;
    const consultar = async () => {
      try {
        const r = await api.get<ApiResponse<PedidoNaTela>>(`/orders/${id}`, token);
        if (!vivo) return;
        const estado = estadoDaEspera(r.data, inicioDaEspera.current, Date.now());
        if (estado === 'importado') {
          // O pedido inteiro, como veio: status, número, foto do Control (046).
          recargaMaisNova.current++;
          setOrder(r.data);
          void db.orders.update(id, { status: r.data.status, erp_order_id: r.data.erp_order_id });
          setEspera({ estado: 'importado', numero: r.data.erp_order_id });
          if (!dialogoAberto.current) {
            setToast({ message: mensagemDaEspera('importado', r.data.erp_order_id), type: 'success' });
          }
        } else if (estado === 'esgotou') {
          setEspera({ estado: 'esgotou' });
        }
      } catch {
        // Sem rede nesta rodada: tenta na próxima — a menos que o tempo acabou.
        if (vivo && Date.now() - inicioDaEspera.current >= ESPERA_DO_CONTROL.limite_ms) {
          setEspera({ estado: 'esgotou' });
        }
      }
    };
    const timer = setInterval(() => void consultar(), ESPERA_DO_CONTROL.intervalo_ms);
    return () => {
      vivo = false;
      clearInterval(timer);
    };
  }, [espera.estado, id, token]);

  // ─── Cancelar a solicitação (050): enquanto o número não chega ────────────
  // Tira o pedido da fila do Control. A espera para (a consulta só roda em
  // 'aguardando') e a tela volta ao aprovado "a lançar", como antes do clique.
  // Se o Control já tinha puxado o pedido, a confirmação dele ainda é aceita e
  // o número aparece quando a tela recarregar o pedido.
  const [cancelandoSolicitacao, setCancelandoSolicitacao] = useState(false);
  const cancelarSolicitacao = async () => {
    if (!id || !token || !order || cancelandoSolicitacao) return;
    if (!window.confirm(PERGUNTA_CANCELAR_SOLICITACAO)) return;
    setCancelandoSolicitacao(true);
    setErroDoLancamento(null);
    try {
      await api.patch<ApiResponse<{ solicitado_em: string | null; ja_cancelado: boolean }>>(
        `/orders/${id}/cancelar-solicitacao`,
        {},
        token,
      );
      setEspera({ estado: 'parado' });
      mudarPedido((atual) => ({ ...atual, erp_requested_at: null, erp_requested_by: null, solicitacao_erp: null }));
      setLancando(false);
      setToast({ message: 'Solicitação cancelada — o pedido saiu da fila do Control.', type: 'success' });
    } catch (err) {
      const mensagem = err instanceof Error ? err.message : 'Não foi possível cancelar a solicitação.';
      if ((err as { code?: string }).code === 'JA_IMPORTADO') {
        // O número chegou no meio: o pedido vem inteiro, com o número, e a
        // espera termina como importado — o diálogo aberto mostra o "Parabéns".
        try {
          const r = await api.get<ApiResponse<PedidoNaTela>>(`/orders/${id}`, token);
          recargaMaisNova.current++;
          setOrder(r.data);
          if (r.data.erp_order_id) {
            void db.orders.update(id, { status: r.data.status, erp_order_id: r.data.erp_order_id });
            setEspera({ estado: 'importado', numero: r.data.erp_order_id });
            if (dialogoAberto.current) return;
          }
        } catch {
          /* sem rede: a frase da API já diz o que houve */
        }
      }
      if (dialogoAberto.current) setErroDoLancamento(mensagem);
      else setToast({ message: mensagem, type: 'error' });
    } finally {
      setCancelandoSolicitacao(false);
    }
  };

  /**
   * O botão "Cancelar solicitação", num lugar só: ele aparece debaixo do
   * "Lançar no Control" e, desde 19/10/2026, também sozinho no pedido que
   * deixou de estar aceito (ver o bloco do cancelado na fila).
   */
  const botaoCancelarSolicitacao = (
    <Button
      variant="outline"
      className="mt-2 w-full text-danger"
      disabled={cancelandoSolicitacao || !isOnline}
      onClick={() => void cancelarSolicitacao()}
    >
      <X className="h-4 w-4" strokeWidth={2.5} />
      {cancelandoSolicitacao ? 'Cancelando…' : 'Cancelar solicitação'}
    </Button>
  );

  const abrirLancamento = async () => {
    setLancando(true);
    setErroDoLancamento(null);
    setPedidoEmUso(null);
    // Canal na API: nada de último número nem sugestão — o diálogo só solicita.
    // Se já estava solicitado, ele abre no "conferir agora".
    if (pelaApi) {
      // Reabrir no meio da espera volta a mostrar a espera (a consulta não parou).
      setEspera((atual) =>
        atual.estado === 'aguardando' ? atual : { estado: 'parado', solicitadoEm: order?.erp_requested_at ?? null },
      );
      return;
    }
    if (!token) return;
    setCarregandoUltimo(true);
    try {
      const res = await api.get<ApiResponse<{ ultimo: string | null }>>('/orders/ultimo-numero-erp', token);
      setUltimoErp(res.data.ultimo);
    } catch {
      setUltimoErp(null); // sem sugestão; ela digita
    } finally {
      setCarregandoUltimo(false);
    }
  };

  const lancarNoErp = async (numeroErp: string) => {
    setErroDoLancamento(null);
    // Só fecha quando deu certo. Se a API recusa (número repetido, formato), o
    // diálogo fica aberto COM o que ela digitou — jogar o número fora e
    // reabrir com a sugestão de novo é o caminho curto para carimbar o errado.
    ultimaRecusa.current = null;
    ultimoPedidoEmUso.current = null;
    setPedidoEmUso(null);
    if (await handleDecisao('sent_erp', { erp_order_id: numeroErp })) setLancando(false);
    else {
      setErroDoLancamento(lerUltimaRecusa() ?? 'O número não foi aceito — confira no Control e tente de novo.');
      setPedidoEmUso(ultimoPedidoEmUso.current);
    }
  };

  // ─── Marcar lançado SEM o número (só o financeiro, 12/11/2026) ─────────────
  // O pedido já está no Control, chegou lá por outro caminho, e a numeração de
  // lá não segue a do app: passa para "A faturar" com o número vazio. A
  // recusa da API (papel, canal na API) vira toast — o diálogo fecha igual.
  const [confirmandoLancado, setConfirmandoLancado] = useState(false);
  const marcarLancadoSemNumero = async () => {
    await handleDecisao('sent_erp', { sem_numero: true });
    setConfirmandoLancado(false);
  };

  // ─── Corrigir o número do Control (financeiro/admin, antes da nota) ────────
  const [corrigindoNumero, setCorrigindoNumero] = useState(false);
  const [erroDaCorrecao, setErroDaCorrecao] = useState<string | null>(null);
  const [salvandoNumero, setSalvandoNumero] = useState(false);

  const corrigirNumero = async (numeroErp: string) => {
    if (!id || !token) return;
    setSalvandoNumero(true);
    setErroDaCorrecao(null);
    setPedidoEmUso(null);
    try {
      const res = await api.patch<ApiResponse<{ erp_order_id: string }>>(
        `/orders/${id}/numero-erp`,
        { erp_order_id: numeroErp },
        token,
      );
      mudarPedido((atual) => ({ ...atual, erp_order_id: res.data.erp_order_id }));
      await db.orders.update(id, { erp_order_id: res.data.erp_order_id });
      setCorrigindoNumero(false);
      setToast({ message: `Número corrigido para ${res.data.erp_order_id}.`, type: 'success' });
    } catch (err) {
      setErroDaCorrecao(err instanceof Error ? err.message : 'Não foi possível corrigir.');
      setPedidoEmUso(pedidoEmUsoDaRecusa(err));
    } finally {
      setSalvandoNumero(false);
    }
  };

  // ─── Atualizar no ERP (046) ───────────────────────────────────────────────
  // A venda interna mexe no próprio pedido até o carimbo, inclusive depois de
  // lançado. Quando mexe, o Control fica com a versão velha, e é daqui que a
  // fábrica fica sabendo.
  const [sincronizando, setSincronizando] = useState(false);
  const [erroDaSincronia, setErroDaSincronia] = useState<string | null>(null);

  const mexerNaSincronia = async (acao: 'pedir' | 'confirmar', observacao?: string, assinaturaVista?: string) => {
    if (!id || !token || !order || sincronizando) return;
    setSincronizando(true);
    setErroDaSincronia(null);
    try {
      const res = await api.patch<
        ApiResponse<SincroniaComOErp> & { avisados?: { financeiro: number; admin: number } | null }
      >(
        `/orders/${id}/erp-sync`,
        {
          acao,
          ...(observacao?.trim() ? { observacao: observacao.trim() } : {}),
          // A Larissa confirma O QUE CONFERIU (congelado pelo cartão quando o
          // aviso apareceu): se a venda interna mexeu de novo enquanto ela
          // digitava no Control, a API recusa em vez de engolir.
          ...(acao === 'confirmar' && assinaturaVista ? { assinatura: assinaturaVista } : {}),
        },
        token,
      );
      mudarPedido((atual) => ({ ...atual, erp_sync: res.data }));
      const avisados = res.avisados;
      if (acao === 'confirmar') {
        setToast({ message: 'Control atualizado — o aviso saiu deste pedido.', type: 'success' });
      } else if (!avisados) {
        setToast({
          message: 'Ficou registrado no pedido, mas não deu para confirmar o envio do aviso. Avise a Larissa por outro canal.',
          type: 'error',
        });
      } else if (avisados.financeiro > 0) {
        // "Enviado", nunca "chegou": o push não confirma entrega — o celular pode
        // estar desligado e o aviso esperar lá no serviço do navegador.
        setToast({
          message: `Aviso enviado para ${avisados.financeiro} celular(es) do financeiro.`,
          type: 'success',
        });
      } else {
        // Registrado, mas quem mexe no Control não recebeu: dizer "avisado" aqui
        // seria mentir para quem está esperando.
        setToast({
          message:
            avisados.admin > 0
              ? 'O aviso saiu só para o admin — ninguém do financeiro está com aviso ligado. Avise a Larissa por outro canal.'
              : 'Ficou registrado no pedido, mas ninguém do financeiro está com aviso ligado no celular. Avise a Larissa por outro canal.',
          type: 'error',
        });
      }
    } catch (err) {
      setErroDaSincronia(err instanceof Error ? err.message : 'Não foi possível registrar.');
      // O pedido pode ter mudado de novo (409): a lista do cartão tem de ser a de agora.
      void recarregarPedido();
    } finally {
      setSincronizando(false);
    }
  };

  const [salvandoDesconto, setSalvandoDesconto] = useState(false);

  /**
   * Quem pode MEXER neste pedido — peças, desconto e condição de pagamento
   * seguem o mesmo portão, espelho do da API: o representante nos próprios,
   * enquanto estão com ele (rascunho/triagem); o gerente e o admin em tudo que
   * ainda não virou nota — triagem, fila e até o aprovado. Regra do Yan: "o
   * gerente pode mudar o pedido do representante e do cliente".
   *
   * Online porque alterar vale para os outros — não entra na fila offline.
   */
  const podeMudarPedido =
    !!order &&
    !order.invoiced &&
    isOnline &&
    (vendeEmNomeProprio(user?.role)
      ? // Até a fábrica DECIDIR: o pedido do rep nasce direto na fila, e é lá
        // que ele corrige o que acabou de passar. Aprovado, fecha a mão dele —
        // exceto na VENDA INTERNA, que carimba o próprio faturamento: enquanto
        // o carimbo não vem, o pedido é dela para ajustar, em qualquer estado
        // (inclusive já na fábrica). O `!order.invoiced` lá em cima é o teto.
        // O SAC (056) entra pelo mesmo ramo: o pedido é dele enquanto está
        // com ele — e a API confere o dono (`podeMexerNoPedido`).
        (user?.venda_interna === true && order.rep_id === user?.id) ||
        order.status === 'draft' ||
        order.status === 'pending_rep' ||
        order.status === 'pending_approval'
      : (user?.role === 'manager' || user?.role === 'admin' || user?.role === 'financeiro') &&
        (order.status === 'pending_rep' ||
          order.status === 'pending_approval' ||
          order.status === 'approved' ||
          // O rascunho do PRÓPRIO gerente — o alheio é montagem privada do rep.
          (order.status === 'draft' && order.rep_id === user.id)));

  // A % é do representante (029): o SAC (056) altera o pedido, mas o desconto
  // não é dele — a API recusa o PATCH com 403, e o campo some daqui.
  const podeDarDesconto = podeMudarPedido && user?.role !== 'sac';

  /** Soma dos itens, sem desconto — é o "Valor Parcial" do formulário. */
  const bruto = (order?.items ?? []).reduce((s, i) => s + (i.total ?? 0), 0);

  const aplicarDesconto = async (desconto: { percent?: number; valor?: number }) => {
    if (!id || !order || salvandoDesconto) return;
    setSalvandoDesconto(true);
    try {
      // O servidor refaz a conta a partir dos itens e devolve o pedido inteiro:
      // aplicar o percentual na tela sobre o total já descontado acumularia
      // desconto a cada troca (10% depois 10% viraria 19%). E quando vem em
      // reais, é ele quem converte — com a soma que ele mesmo tem.
      const res = await api.patch<ApiResponse<OrderWithItems>>(
        `/orders/${id}/desconto`,
        desconto.valor != null ? { desconto_valor: desconto.valor } : { desconto: desconto.percent },
        token!,
      );
      mudarPedido((atual) => ({ ...atual, ...res.data }));
      void recarregarPedido();
      const zerou = desconto.valor === 0 || desconto.percent === 0;
      setToast({
        message: zerou
          ? 'Desconto removido.'
          : desconto.valor != null
            ? `Desconto de ${formatBRL(desconto.valor)} aplicado.`
            : `Desconto de ${desconto.percent}% aplicado.`,
        type: 'success',
      });
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Não foi possível aplicar o desconto.',
        type: 'error',
      });
    } finally {
      setSalvandoDesconto(false);
    }
  };

  // ─── Edição das peças ──────────────────────────────────────────────────────
  const [editando, setEditando] = useState(false);
  const [linhasEdit, setLinhasEdit] = useState<LinhaEdit[]>([]);
  const [buscaPeca, setBuscaPeca] = useState('');
  const [pickerEdit, setPickerEdit] = useState<{ product: ProductWithPrice; group: ProductWithPrice[] } | null>(null);
  const [salvandoPecas, setSalvandoPecas] = useState(false);
  /** produto → preço na tabela DESTE pedido. null = não deu para buscar. */
  const [precosDaTabela, setPrecosDaTabela] = useState<Map<string, PrecoNaTabela> | null>(null);
  const [carregandoPrecos, setCarregandoPrecos] = useState(false);

  const podeEditarPecas = podeMudarPedido;

  const iniciarEdicao = () => {
    if (!order) return;
    // Nasce na mesma ordem da lista (ref crescente). Peça acrescentada depois
    // entra no fim, de propósito: linha pulando de lugar no meio da edição
    // faria o dedo errar o stepper.
    setLinhasEdit(
      itensOrdenados.map((i) => ({
        product_id: i.product_id,
        variant_id: i.variant_id,
        quantity: i.quantity,
        unit_price: i.unit_price,
      })),
    );
    setBuscaPeca('');
    setEditando(true);
  };

  const mudarQtd = (idx: number, delta: number) =>
    setLinhasEdit((ls) =>
      ls.map((l, i) => (i === idx ? { ...l, quantity: Math.max(1, l.quantity + delta) } : l)),
    );

  const removerLinha = (idx: number) => setLinhasEdit((ls) => ls.filter((_, i) => i !== idx));

  /** As peças que o seletor devolveu entram somando na linha que já existe. */
  const adicionarPecas = (chosen: ProductWithPrice, lines: PickedSize[]) => {
    setLinhasEdit((ls) => {
      const novas = [...ls];
      // O preço na tela tem que ser o da tabela DESTE pedido. O do `chosen` vem
      // do cache do aparelho, que guarda o preço da última tela a baixar o
      // catálogo — a lista de pedidos pede /products sem tabela, então é a de
      // quem está logado. Sem a busca por tabela, cai no cache, como era.
      const daTabela = precosDaTabela?.get(chosen.id) ?? chosen;
      for (const l of lines) {
        const preco = precoDoTamanho(l.size, daTabela.price, daTabela.price_larger) ?? 0;
        const idx = novas.findIndex(
          (n) => n.product_id === chosen.id && n.variant_id === l.variant_id,
        );
        if (idx >= 0) {
          novas[idx] = { ...novas[idx]!, quantity: novas[idx]!.quantity + l.quantity };
        } else {
          novas.push({
            product_id: chosen.id,
            variant_id: l.variant_id,
            quantity: l.quantity,
            unit_price: preco,
          });
        }
      }
      return novas;
    });
    setBuscaPeca('');
  };

  const salvarPecas = async () => {
    if (!id || !order || !token || linhasEdit.length === 0 || salvandoPecas) return;
    setSalvandoPecas(true);
    try {
      // Só (produto × variante × quantidade) — o servidor reprecifica tudo pela
      // tabela do pedido e reaplica o desconto. Preço daqui é ilustração.
      const res = await api.patch<ApiResponse<OrderWithItems>>(
        `/orders/${id}/items`,
        {
          items: linhasEdit.map((l) => ({
            product_id: l.product_id,
            variant_id: l.variant_id ?? undefined,
            quantity: l.quantity,
          })),
        },
        token,
      );
      // Mescla (a resposta vem sem a foto do Control e sem o original) e depois
      // busca o pedido inteiro — é esta edição que faz o cartão "Atualizar no
      // ERP" e o "original × faturado" nascerem.
      mudarPedido((atual) => ({ ...atual, ...res.data }));
      void recarregarPedido();
      void db.orders.update(id, { total: res.data.total ?? 0 });
      setEditando(false);
      setToast({ message: 'Peças do pedido atualizadas.', type: 'success' });
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Não foi possível salvar as peças.',
        type: 'error',
      });
    } finally {
      setSalvandoPecas(false);
    }
  };

  const products = useLiveQuery(() => db.products.toArray(), []);
  const customers = useLiveQuery(() => db.customers.toArray(), []);
  const condicoes = useCondicoesDePagamento();

  const [salvandoCondicao, setSalvandoCondicao] = useState(false);

  const salvarCondicao = async (novaId: string) => {
    if (!id || !order || !token || salvandoCondicao) return;
    if ((order.payment_condition_id ?? '') === novaId) return;
    setSalvandoCondicao(true);
    try {
      const res = await api.patch<ApiResponse<Order>>(
        `/orders/${id}/pagamento`,
        { payment_condition_id: novaId || null },
        token,
      );
      // O embed `payment_condition` fica para trás no update — zera para o
      // rótulo resolver pelo cache das condições, que tem a nova.
      mudarPedido((atual) => ({ ...atual, ...res.data, payment_condition: null }));
      void recarregarPedido();
      setToast({
        message: novaId ? 'Condição de pagamento atualizada.' : 'Condição de pagamento removida.',
        type: 'success',
      });
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Não foi possível trocar a condição.',
        type: 'error',
      });
    } finally {
      setSalvandoCondicao(false);
    }
  };

  // A condição de pagamento: a API manda resolvida; offline, o cache do Dexie
  // resolve pelo id. Sem nenhuma das duas, a linha não aparece.
  const condicaoDoPedido =
    order?.payment_condition?.description ??
    (order?.payment_condition_id
      ? (condicoes.find((c) => c.id === order.payment_condition_id)?.description ?? null)
      : null);
  // A condição inteira, pelo cache: o pedido mínimo dela (049) vira aviso junto
  // do total — na edição das peças e na troca de condição. Só avisa (decisão do
  // Yan, 16/09/2026): nada aqui entra em `disabled` de botão nenhum.
  const condicaoAtual = order?.payment_condition_id
    ? condicoes.find((c) => c.id === order.payment_condition_id)
    : undefined;

  // ─── O preço que a EDIÇÃO mostra sai da tabela DO PEDIDO ───────────────────
  /**
   * Qual tabela precifica este pedido, na mesma ordem do servidor (setOrderItems):
   * a gravada no pedido, senão a do cadastro do cliente, senão a do
   * representante — esta última só quando o dono é quem está logado, que é o
   * único caso em que esta tela sabe qual é.
   */
  const tabelaDoPedido = useMemo(() => {
    if (!order) return null;
    const doCliente = order.customer_id
      ? ((customers ?? []).find((c) => c.id === order.customer_id)?.price_table_id ?? null)
      : null;
    return (
      order.price_table_id ??
      doCliente ??
      (order.rep_id === user?.id ? (user?.price_table_id ?? null) : null)
    );
  }, [order, customers, user]);

  /**
   * Ao entrar em edição, baixa o catálogo NA TABELA DO PEDIDO e guarda só em
   * memória. Nada disso vai para o Dexie: gravar ali trocaria o preço de todas
   * as outras telas — é a mesma precaução que o seletor de tabela do catálogo
   * já toma. Falhou (sem sinal, ou 403 de tabela que o representante não vê)?
   * A tela segue com o cache do aparelho, como era antes desta correção.
   */
  useEffect(() => {
    if (!editando || !token || !tabelaDoPedido) {
      setPrecosDaTabela(null);
      return;
    }
    let vivo = true;
    setCarregandoPrecos(true);
    void api
      .getLista<ApiResponse<ProductWithPrice[]>>(
        `/products?price_table_id=${encodeURIComponent(tabelaDoPedido)}`,
        token,
      )
      .then((res) => {
        if (!vivo) return;
        const mapa = new Map<string, PrecoNaTabela>();
        // Só o que TEM preço nesta tabela: peça sem preço aqui derruba a edição
        // inteira no salvar, com "preço não encontrado" e sem dizer qual ref.
        for (const p of res.data) {
          if (p.price != null) mapa.set(p.id, { price: p.price, price_larger: p.price_larger });
        }
        setPrecosDaTabela(mapa);
      })
      .catch(() => {
        if (vivo) setPrecosDaTabela(null);
      })
      .finally(() => {
        if (vivo) setCarregandoPrecos(false);
      });
    return () => {
      vivo = false;
    };
  }, [editando, token, tabelaDoPedido]);

  /** O produto com o preço da tabela do pedido — só para mostrar e escolher. */
  const naTabelaDoPedido = (p: ProductWithPrice): ProductWithPrice => {
    const daTabela = precosDaTabela?.get(p.id);
    return daTabela ? { ...p, price: daTabela.price, price_larger: daTabela.price_larger } : p;
  };

  const prodMap = useMemo(() => {
    const m = new Map<string, ProductWithPrice>();
    for (const p of products ?? []) m.set(p.id, p);
    return m;
  }, [products]);
  const variantSize = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of products ?? []) for (const v of p.variants ?? []) m.set(v.id, v.size);
    return m;
  }, [products]);
  // A busca do "adicionar peça": referência ou nome, a partir de 2 letras.
  const resultadosBusca = useMemo(() => {
    const q = buscaPeca.trim().toLowerCase();
    if (q.length < 2) return [];
    return (products ?? [])
      .filter(
        (p) => p.active && (p.sku.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)),
      )
      // Peça sem preço na tabela DESTE pedido não pode entrar: ao salvar, o
      // servidor recusa a edição inteira com "preço não encontrado" e sem dizer
      // qual referência. Enquanto a busca não respondeu, a lista fica como era.
      .filter((p) => !precosDaTabela || precosDaTabela.has(p.id))
      .slice(0, 6);
  }, [buscaPeca, products, precosDaTabela]);

  const abrirPickerEdit = (p: ProductWithPrice) => {
    const group = p.variant_group
      ? (products ?? []).filter((x) => x.variant_group === p.variant_group && x.active)
      : [p];
    setPickerEdit({ product: p, group });
  };

  // Prévia do total na edição, com o desconto do pedido mantido. O número final
  // é o do servidor, que reprecifica pela tabela do pedido ao salvar.
  const totalEditPrevia =
    linhasEdit.reduce((s, l) => s + l.quantity * l.unit_price, 0) *
    (1 - (order?.discount_percent ?? 0) / 100);

  const custName = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of customers ?? []) m.set(c.id, c.name);
    return m;
  }, [customers]);
  const custWhats = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of customers ?? []) if (c.whatsapp) m.set(c.id, c.whatsapp);
    return m;
  }, [customers]);

  // O código do cliente NO CONTROL — vem do cache de clientes (agora carrega o
  // erp_id). Cliente criado no app ainda sem código = linha não aparece.
  const codigoDoCliente = order?.customer_id
    ? ((customers ?? []).find((c) => c.id === order.customer_id)?.erp_id ?? null)
    : null;

  // Ref crescente e, na mesma ref, a ordem da grade — a ordem do catálogo
  // impresso, que é como se confere um pedido. Do banco os itens chegam na
  // ordem em que foram gravados, que não diz nada.
  const itensOrdenados = useMemo(() => {
    if (!order?.items) return [];
    return [...order.items].sort((a, b) => {
      const refA = prodMap.get(a.product_id)?.sku ?? '';
      const refB = prodMap.get(b.product_id)?.sku ?? '';
      return (
        compararReferencia(refA, refB) ||
        compararTamanho(
          (a.variant_id && variantSize.get(a.variant_id)) || '',
          (b.variant_id && variantSize.get(b.variant_id)) || '',
        )
      );
    });
  }, [order?.items, prodMap, variantSize]);

  // Uma linha por REFERÊNCIA, com a grade junta — é assim que se confere um
  // pedido: a peça, os tamanhos dela e a cor, não uma linha solta por tamanho.
  // A ordem vem de itensOrdenados, então os grupos já saem por ref crescente
  // e cada grade na ordem de tamanho.
  const grupos = useMemo(() => {
    const porProduto = new Map<
      string,
      { product_id: string; linhas: typeof itensOrdenados; pecas: number; total: number }
    >();
    for (const item of itensOrdenados) {
      let g = porProduto.get(item.product_id);
      if (!g) {
        g = { product_id: item.product_id, linhas: [], pecas: 0, total: 0 };
        porProduto.set(item.product_id, g);
      }
      g.linhas.push(item);
      g.pecas += item.quantity;
      g.total += item.total;
    }
    return [...porProduto.values()];
  }, [itensOrdenados]);

  // As peças de HOJE com referência e tamanho — é o que a comparação com o
  // original precisa, e a foto do original já vem assim do servidor.
  const itensComRef = useMemo(
    () =>
      itensOrdenados.map((i) => ({
        ...i,
        product: prodMap.get(i.product_id)
          ? { sku: prodMap.get(i.product_id)!.sku, name: prodMap.get(i.product_id)!.name }
          : null,
        variant: i.variant_id && variantSize.get(i.variant_id)
          ? { size: variantSize.get(i.variant_id)! }
          : null,
      })),
    [itensOrdenados, prodMap, variantSize],
  );

  // O pedido de hoje no recorte que vai para o Control: peças, desconto,
  // condição, observação e cliente — o mesmo que a foto do lançamento guarda.
  // O cliente PRECISA estar aqui: a foto guarda o dela, e um pedido de hoje
  // sem cliente nenhum acenderia o aviso de troca em todo pedido lançado.
  const pedidoHoje = useMemo<PedidoParaComparar>(
    () => ({
      items: itensComRef,
      discount_percent: order?.discount_percent ?? null,
      payment_condition_id: order?.payment_condition_id ?? null,
      notes: order?.notes ?? null,
      customer_id: order?.customer_id ?? null,
    }),
    [itensComRef, order?.discount_percent, order?.payment_condition_id, order?.notes, order?.customer_id],
  );

  // A cor escolhida mora nas linhas "0015 3M azul" das notas (o item vai
  // sortido para o ERP) — aqui ela volta para a linha do produto, onde quem
  // confere olha. O que sobra das notas é o recado que o rep digitou.
  const skusDoPedido = useMemo(() => {
    const s = new Set<string>();
    for (const item of order?.items ?? []) {
      const sku = prodMap.get(item.product_id)?.sku;
      if (sku) s.add(sku);
    }
    return s;
  }, [order?.items, prodMap]);
  const corPorRef = useMemo(
    () => coresPorSku(order?.notes, skusDoPedido),
    [order?.notes, skusDoPedido],
  );
  const obsDoRep = useMemo(
    () => semLinhasDeCor(order?.notes, skusDoPedido),
    [order?.notes, skusDoPedido],
  );

  // Pedido de vitrine não tem cadastro: o contato é o que o visitante digitou
  // no fechamento. É por ele que o representante vai retornar.
  // O número do cliente vem do CADASTRO, pela API (22/09/2026). A cópia da
  // carteira no aparelho fica só para o pedido aberto do cache offline — com
  // ela sozinha, o cliente que não estava no aparelho saía sem número e o
  // WhatsApp pedia para escolher o contato ("depende do pedido", disse o Yan).
  const zapDoComprador = order?.customer_id
    ? order.customer_whatsapp !== undefined
      ? order.customer_whatsapp
      : (custWhats.get(order.customer_id) ?? null)
    : (order?.guest_whatsapp ?? null);
  // A cópia vai para o rep quando quem olha NÃO é ele — o escritório (ou a
  // venda interna num pedido de outro rep) avisando quem vendeu.
  //
  // `!soLeitura` porque para o visualizador a condição seria SEMPRE verdadeira
  // (o id dele nunca é o `rep_id` de um pedido), e mandar a cópia é mandar
  // mensagem — o que ele não faz (15/10/2026).
  const enviaCopiaAoRep = !ehLoja && !soLeitura && !!order?.rep_info && order.rep_id !== user?.id;

  const clearCart = useCartStore((s) => s.clear);
  const addToCart = useCartStore((s) => s.add);

  // Clonar: monta o MESMO pedido de novo no carrinho e cai na tela de novo
  // pedido com cliente, condição, desconto e observações já no lugar. Os
  // preços saem da tabela ATUAL (não os do pedido antigo — preço velho em
  // pedido novo é briga na certa); peça que saiu do catálogo fica de fora,
  // avisada. As observações vão como estão — as linhas de cor viajam nelas.
  const clonarPedido = () => {
    if (!order) return;
    clearCart();
    let pecasFora = 0;
    for (const item of itensOrdenados) {
      const p = prodMap.get(item.product_id);
      const size = (item.variant_id && variantSize.get(item.variant_id)) || '';
      if (!p) {
        pecasFora += item.quantity;
        continue;
      }
      addToCart({
        product_id: item.product_id,
        variant_id: item.variant_id ?? null,
        size,
        product_name: p.name,
        sku: p.sku,
        quantity: item.quantity,
        unit_price: precoDoTamanho(size, p.price, p.price_larger) ?? item.unit_price,
        color_code: null,
        color_name: null,
      });
    }
    const query = order.customer_id ? `?customer_id=${order.customer_id}` : '';
    void navigate(`/orders/new${query}`, {
      state: {
        clone: {
          numero: order.order_number ?? null,
          notes: order.notes ?? '',
          payment_condition_id: order.payment_condition_id ?? '',
          discount_percent: Number(order.discount_percent ?? 0),
          pecasFora,
        },
      },
    });
  };

  useEffect(() => {
    if (!id) return;
    let cancel = false;
    // A carga também entra na fila das recargas: o token renovado no meio de uma
    // edição dispara esta carga de novo, e ela não pode apagar da tela o que foi
    // salvo depois de ter saído.
    const esta = ++recargaMaisNova.current;
    const aindaVale = () => !cancel && esta === recargaMaisNova.current;
    const fallbackLocal = async () => {
      const local = await db.orders.get(id);
      if (!aindaVale()) return;
      // Sem rede e já com ESTE pedido completo na tela: fica o que está. A cópia
      // do aparelho não tem peças nem a foto do Control, e trocar por ela sumiria
      // com o aviso "Atualizar no ERP" até a próxima carga boa. Pedido diferente
      // (navegou de um para outro) nunca herda o anterior.
      setOrder((prev) =>
        prev && prev.id === id ? prev : local ? ({ ...local, items: [] } as OrderWithItems) : null,
      );
    };
    if (token) {
      api
        .get<ApiResponse<PedidoNaTela>>(`/orders/${id}`, token)
        .then((r) => {
          if (aindaVale()) setOrder(r.data);
        })
        .catch(() => void fallbackLocal());
    } else {
      void fallbackLocal();
    }
    return () => {
      cancel = true;
    };
  }, [id, token]);

  // ─── A observação livre (o recado do rep) ───────────────────────────────────
  // Editável pelo mesmo portão das peças: a venda interna mexe em qualquer
  // estado até o carimbo. Só o texto livre vai — as linhas de cor o servidor
  // preserva sozinho.
  const [editandoObs, setEditandoObs] = useState(false);
  const [textoObs, setTextoObs] = useState('');
  const [salvandoObs, setSalvandoObs] = useState(false);

  const salvarObs = async () => {
    if (!id || !token || !order || salvandoObs) return;
    setSalvandoObs(true);
    try {
      const res = await api.patch<ApiResponse<Order>>(
        `/orders/${id}/observacao`,
        { notes: textoObs.trim() },
        token,
      );
      mudarPedido((atual) => ({ ...atual, notes: res.data.notes ?? null }));
      void recarregarPedido();
      setEditandoObs(false);
      setToast({ message: 'Observação salva.', type: 'success' });
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Não foi possível salvar a observação.',
        type: 'error',
      });
    } finally {
      setSalvandoObs(false);
    }
  };

  const toggleInvoiced = async () => {
    if (!id || !token || !order) return;
    setInvoicing(true);
    try {
      const res = await api.patch<ApiResponse<OrderWithItems>>(
        `/orders/${id}/invoice`,
        { invoiced: !order.invoiced },
        token,
      );
      mudarPedido((atual) => ({ ...atual, invoiced: !!res.data.invoiced, invoiced_at: res.data.invoiced_at ?? null }));
    } catch (err) {
      // Mantém o estado anterior, mas DIZ por quê: com o faturamento vindo do
      // Control pela integração, o botão é recusado e quem clicou precisa saber
      // que não foi falha de rede.
      setToast({
        message: err instanceof Error ? err.message : 'Não foi possível marcar o faturamento.',
        type: 'error',
      });
    } finally {
      setInvoicing(false);
    }
  };

  const handleDelete = async () => {
    if (!id || !token || !order) return;
    if (!window.confirm('Excluir este pedido? Esta ação não pode ser desfeita.')) return;
    setDeleting(true);
    try {
      await api.del<ApiResponse<{ ok: boolean }>>(`/orders/${id}`, token);
      await db.orders.delete(id);
      navigate('/orders');
    } catch (err) {
      // Recusa por estar no Control — com número, ou com solicitação em aberto
      // (049): recarrega para a tela mostrar o estado de agora. É de lá que sai
      // o "Cancelar solicitação", a saída que a mensagem ensina.
      const codigo = (err as { code?: string }).code;
      if (codigo === 'ORDER_HAS_ERP_NUMBER' || codigo === 'ORDER_REQUESTED_TO_ERP') void recarregarPedido();
      window.alert(err instanceof Error ? err.message : 'Erro ao excluir pedido');
      setDeleting(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl p-4 md:p-6">
      <button
        type="button"
        onClick={() => navigate('/orders')}
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> Voltar
      </button>

      {order === undefined ? (
        <div className="space-y-3">
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
      ) : order === null ? (
        <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Package className="h-7 w-7" strokeWidth={1.5} />
          </div>
          <p className="font-medium text-foreground">Pedido não encontrado</p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
            <div className="flex items-start justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="font-mono text-xs text-muted-foreground">#{order.order_number ?? order.id.slice(0, 8)}</span>
                {/* O número do Control, quando já foi lançado: é por ele que a
                    fábrica e o financeiro falam do pedido. */}
                {order.erp_order_id && !ehLoja && (
                  <span className="flex shrink-0 items-center gap-1">
                    <span className="rounded bg-primary-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary-soft-foreground">
                      Control {order.erp_order_id}
                    </span>
                    {/* Digitou errado? Enquanto a nota não sai dá para corrigir —
                        é por este número que o faturamento acha o pedido. */}
                    {!order.invoiced && (user?.role === 'financeiro' || user?.role === 'admin') && (
                      <button
                        type="button"
                        onClick={() => {
                          setErroDaCorrecao(null);
                          setPedidoEmUso(null);
                          setCorrigindoNumero(true);
                        }}
                        className="text-[10px] font-semibold text-muted-foreground underline hover:text-foreground"
                      >
                        corrigir
                      </button>
                    )}
                  </span>
                )}
                {origemParaExibir(order) && (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {origemParaExibir(order)}
                  </span>
                )}
              </span>
              <Badge variant={seloDoPedido(order, user?.role).variante}>
                {seloDoPedido(order, user?.role).texto}
              </Badge>
            </div>
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-baseline gap-2">
                <p className="min-w-0 truncate text-lg font-bold text-foreground">
                  {ehLoja ? (user?.name ?? 'Meu pedido') : nomeDoComprador(order, custName)}
                </p>
                {/* Cliente errado no pedido: o rep troca antes de enviar para a
                    fábrica; o financeiro e o admin, até faturar. */}
                {podeTrocarCliente && (
                  <button
                    type="button"
                    onClick={() => {
                      setErroDaTroca(null);
                      setTrocandoCliente(true);
                    }}
                    className="shrink-0 text-xs font-semibold text-muted-foreground underline hover:text-foreground"
                  >
                    trocar cliente
                  </button>
                )}
                {podeTrocarTabela && (
                  <button
                    type="button"
                    onClick={() => {
                      setErroDaTabela(null);
                      setTrocandoTabela(true);
                    }}
                    className="shrink-0 text-xs font-semibold text-muted-foreground underline hover:text-foreground"
                  >
                    trocar tabela
                  </button>
                )}
              </span>
              {zapDoComprador && (
                <a
                  href={linkDoWhatsApp(zapDoComprador)}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Falar no WhatsApp"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-positive-soft-foreground transition-colors hover:bg-positive-soft"
                >
                  <MessageCircle className="h-[18px] w-[18px]" />
                </a>
              )}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {new Date(order.created_at).toLocaleDateString('pt-BR', {
                day: '2-digit',
                month: 'long',
                year: 'numeric',
              })}
            </p>

            {/* Quem vendeu e os códigos no Control — o que o financeiro confere
                antes de lançar no ERP. A loja não precisa disso. */}
            {!ehLoja && (order.rep_info || codigoDoCliente) && (
              <p className="mt-1 text-xs text-muted-foreground">
                {order.rep_info && (
                  <>
                    Representante:{' '}
                    <span className="font-medium text-foreground">{order.rep_info.name}</span>
                    {order.rep_info.erp_rep_id ? ` (cód. ${order.rep_info.erp_rep_id})` : ''}
                  </>
                )}
                {order.rep_info && codigoDoCliente ? ' · ' : ''}
                {codigoDoCliente && (
                  <>
                    Cód. cliente no ERP:{' '}
                    <span className="font-medium text-foreground">{codigoDoCliente}</span>
                  </>
                )}
              </p>
            )}

            {/* Editável enquanto o pedido está ao alcance de quem olha — o
                gerente corrige a condição sem devolver o pedido pro rep. */}
            {podeMudarPedido && condicoes.length > 0 ? (
              <div className="mt-2 space-y-1">
                <p className="text-xs text-muted-foreground">Cond. de pagamento</p>
                <SearchSelect
                  id="condicao-pedido"
                  value={order.payment_condition_id ?? ''}
                  onSelect={(v) => void salvarCondicao(v)}
                  placeholder="Sem condição — escolher…"
                  searchPlaceholder="Digite os prazos ou o código…"
                  emptyText="Nenhuma condição encontrada"
                  options={[
                    { value: '', label: 'Sem condição' },
                    ...condicoes.map((c) => {
                      const minimo = minimoDaCondicao(c.valor_minimo);
                      return {
                        value: c.id,
                        label: c.description,
                        sublabel:
                          minimo != null ? `Código ${c.code} · mínimo ${formatBRL(minimo)}` : `Código ${c.code}`,
                      };
                    }),
                  ]}
                />
                {!editando && <AvisoDeValorMinimo condicao={condicaoAtual} total={order.total ?? 0} />}
              </div>
            ) : (
              condicaoDoPedido && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Cond. de pagamento:{' '}
                  <span className="font-medium text-foreground">{condicaoDoPedido}</span>
                </p>
              )
            )}

            {/* O cliente pediu o link? Um toque abre o WhatsApp dele com a
                mensagem e o link públicos prontos — decisão do Yan (14/08/2026):
                nada automático, o representante manda quando pedirem. Vale
                ANTES de ir para a fábrica: a página é viva (lê o banco a cada
                abertura), então o rep manda o link, ajusta o pedido no app e a
                cliente vê a versão nova no MESMO link. O link só existe online
                (a API assina o token); no cache offline o botão some. */}
            {!ehLoja && !soLeitura && order.public_link && (
              <a
                href={linkDoWhatsApp(
                  zapDoComprador,
                  `Olá! Seu pedido #${order.order_number ?? ''} da ${MARCA.nome} está registrado. ` +
                    `Veja as peças com fotos e acompanhe por aqui: ${order.public_link}`,
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-input text-sm font-medium text-foreground transition-colors hover:bg-positive-soft hover:text-positive-soft-foreground"
              >
                <MessageCircle className="h-4 w-4" strokeWidth={2.5} />
                Enviar pedido para o cliente
              </a>
            )}
            {/* O aviso de WhatsApp incompleto acompanha o botão: sem botão de
                enviar, não há o que avisar. */}
            {!ehLoja &&
              !soLeitura &&
              order.public_link &&
              situacaoDoWhatsapp(zapDoComprador) !== 'ok' && (
              <p className="mt-1.5 text-xs text-muted-foreground">
                {situacaoDoWhatsapp(zapDoComprador) === 'sem'
                  ? 'O cliente está sem WhatsApp no cadastro: o WhatsApp vai pedir para você escolher o contato.'
                  : `O WhatsApp do cadastro (${zapDoComprador ?? ''}) está sem DDD ou incompleto: confira no cadastro do cliente.`}
              </p>
            )}

            {/* A cópia para o representante e o link solto (Yan, 22/09/2026).
                A cópia é para quem NÃO é o dono do pedido — o escritório
                avisando o rep; o próprio rep já tem o pedido no app. */}
            {!ehLoja && order.public_link && (
              <div className={`mt-2 grid gap-2 ${enviaCopiaAoRep ? 'sm:grid-cols-2' : ''}`}>
                {enviaCopiaAoRep && (
                  <a
                    href={linkDoWhatsApp(
                      order.rep_info?.phone,
                      mensagemDaCopiaAoRepresentante({
                        representante: order.rep_info?.name,
                        numero: order.order_number,
                        cliente: nomeDoComprador(order, custName),
                        marca: MARCA.nome,
                        link: order.public_link,
                      }),
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-input text-sm font-medium text-foreground transition-colors hover:bg-positive-soft hover:text-positive-soft-foreground"
                  >
                    <Send className="h-4 w-4" strokeWidth={2.5} />
                    Enviar cópia ao representante
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => void copiarLinkDoPedido(order.public_link ?? '')}
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-input text-sm font-medium text-foreground transition-colors hover:bg-sunken"
                >
                  {linkCopiado ? (
                    <Check className="h-4 w-4 text-positive-soft-foreground" strokeWidth={2.5} />
                  ) : (
                    <Link2 className="h-4 w-4" strokeWidth={2.5} />
                  )}
                  {linkCopiado ? 'Link copiado' : 'Copiar link do pedido'}
                </button>
              </div>
            )}
            {/* Só com o telefone de fato lido: a API antiga (ou a janela em que o
                app publica antes dela) não manda o campo, e isso não é "sem telefone". */}
            {enviaCopiaAoRep &&
              order.public_link &&
              order.rep_info?.phone !== undefined &&
              situacaoDoWhatsapp(order.rep_info.phone) !== 'ok' && (
              <p className="mt-1.5 text-xs text-muted-foreground">
                {situacaoDoWhatsapp(order.rep_info?.phone) === 'sem'
                  ? 'O representante está sem telefone no cadastro: o WhatsApp vai pedir para você escolher o contato.'
                  : `O telefone do representante (${order.rep_info?.phone ?? ''}) está sem DDD ou incompleto: confira em Representantes.`}
              </p>
            )}

            {/* Fazer o MESMO pedido de novo — pedido de reposição é rotina.
                Só o representante (o pedido é dele); vale em qualquer
                situação, do rascunho ao já enviado. */}
            {user?.role === 'rep' && order.items.length > 0 && (
              <button
                type="button"
                onClick={clonarPedido}
                className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-input text-sm font-medium text-foreground transition-colors hover:bg-sunken"
              >
                <Copy className="h-4 w-4" strokeWidth={2.5} />
                Clonar pedido
              </button>
            )}

            {/* Fracionar em entregas (057): a fábrica vai mandar em mais de uma
                data. Some depois de fracionado — aí o aviso das entregas, logo
                abaixo deste cartão, é quem manda. */}
            {podeFracionar && (
              <button
                type="button"
                onClick={() => {
                  setErroDoFracionamento(null);
                  setFracionando(true);
                }}
                className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-input text-sm font-medium text-foreground transition-colors hover:bg-sunken"
              >
                <Split className="h-4 w-4" strokeWidth={2.5} />
                Fracionar em entregas
              </button>
            )}

            <div className={`mt-3 items-center justify-between gap-2 border-t border-border pt-3 ${ehLoja ? 'hidden' : 'flex'}`}>
              <span className="flex items-center gap-2">
                {order.invoiced ? (
                  <Badge variant="green">Faturado</Badge>
                ) : (
                  <Badge variant="gray">Não faturado</Badge>
                )}
                {order.invoiced && order.invoiced_at && (
                  <span className="text-xs text-muted-foreground">
                    em {new Date(order.invoiced_at).toLocaleDateString('pt-BR')}
                  </span>
                )}
                {/* O carimbo da 055, ao lado do faturado: outra marca, não
                    status. No cancelado ele some — a mesma regra da lista. */}
                {exibeCarimboInativo(order) && <Badge variant="gray">Pedido inativo</Badge>}
              </span>
              {/* Com o faturamento vindo do Control pela API (048/049), o botão
                  manual some para TODOS — o carimbo chega sozinho, com a nota. */}
              {faturadoPeloControl ? (
                <span className="text-xs text-muted-foreground">
                  {order.invoiced ? 'pelo Control' : 'o faturado chega pelo Control'}
                </span>
              ) : (
                canInvoice &&
                // Pedido cancelado (053) e pedido inativo (055) não se faturam —
                // a API recusa os dois; o desmarcar segue valendo.
                (order.invoiced ? podeDesmarcar : order.status !== 'rejected' && !order.inactive) && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={invoicing}
                    onClick={() => {
                      // A venda interna confirma antes: o carimbo dela não volta.
                      if (!order.invoiced && ehVendaInterna) setConfirmandoFatura(true);
                      else void toggleInvoiced();
                    }}
                  >
                    {order.invoiced ? 'Desmarcar' : 'Marcar faturado'}
                  </Button>
                )
              )}
            </div>
          </div>

          {/* Pedido fracionado (057): o aviso, a data de envio desta entrega e
              um botão para cada entrega do grupo. A loja também vê — é a
              mercadoria dela chegando em mais de uma data. */}
          {fracionamento && (
            <EntregasDoPedido
              // Outra entrega aberta = cartão novo: a edição da data recomeça.
              key={order.id}
              fracionamento={fracionamento}
              atualId={order.id}
              papel={user?.role}
              podeMudarData={podeMudarEnvio}
              salvandoData={salvandoDataDeEnvio}
              onMudarData={(d) => void mudarDataDeEnvio(d)}
              onAbrir={(outro) => navigate(`/orders/${outro}`)}
            />
          )}

          {/* O desconto fica ACIMA da decisão: é a última coisa que se ajusta
              antes de decidir — o rep no que está com ele, o gerente em tudo
              que ainda não virou nota. */}
          {podeDarDesconto && (
            <div className="rounded-xl border border-border bg-card p-4">
              <CampoDesconto
                bruto={bruto}
                percentual={Number(order.discount_percent ?? 0)}
                desabilitado={salvandoDesconto}
                onAplicar={(d) => void aplicarDesconto(d)}
                rodape="Vai no campo DESC % da planilha da fábrica. Os preços das peças não mudam."
              />
            </div>
          )}

          {/* O rascunho é o pedido salvo que a fábrica ainda não viu. Este é o
              botão que o tira da área "Enviar pra fábrica" — até lá, o
              representante confere e altera à vontade. Na VENDA INTERNA o mesmo
              botão APROVA na hora: balcão não pede licença à fábrica. */}
          {order.status === 'draft' && !ehLoja && podeAprovar && (
            <div className="rounded-xl border border-primary/30 bg-primary-soft p-4">
              <p className="mb-3 text-sm text-foreground">
                {ehVendaInterna
                  ? 'Venda interna: ao aprovar, o pedido já sai aprovado — depois é só marcar o faturamento.'
                  : 'Este pedido está salvo, mas ainda não foi. Confira as peças, o desconto e a condição — quando estiver certo, mande.'}
              </p>
              <Button
                size="lg"
                className="w-full bg-positive hover:bg-positive/90 active:bg-positive/80"
                disabled={decidindo !== null}
                onClick={() => void handleDecisao(ehVendaInterna ? 'approved' : 'pending_approval')}
              >
                <Check className="h-4 w-4" strokeWidth={2.5} />
                {ehVendaInterna ? 'Aprovar venda' : 'Enviar para a fábrica'}
              </Button>
            </div>
          )}

          {/* Aceito, mas ainda fora do Control. Este botão registra o LANÇAMENTO:
              a fábrica importou a planilha no ERP e o pedido passa a esperar só a
              nota. É mesa do financeiro — "os pedidos só vão ser incluídos pela
              Larissa" (Yan, 10/09/2026); o admin fica como válvula. Gerente e
              representante não lançam, e a API recusa se tentarem. */}
          {podeLancarNoErp(user?.role, order.status, order.invoiced) && (
              <div className="rounded-xl border border-primary/30 bg-primary-soft p-4">
                <p className="mb-3 text-sm text-foreground">
                  {pelaApi
                    ? order.erp_requested_at
                      ? `Pedido solicitado ao Control em ${new Date(order.erp_requested_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}. O número aparece aqui quando o Control responder — dá para conferir agora.`
                      : 'Pedido aceito. Lance no Control: o pedido entra na fila da integração e o Control devolve o número em instantes — sem digitar nada.'
                    : 'Pedido aceito. Depois de importar a planilha no Control, lance aqui com o número que o Control deu — ele sai da fila "A lançar" e fica aguardando a nota.'}
                </p>
                <Button
                  size="lg"
                  className="w-full"
                  disabled={decidindo !== null || (pelaApi && !isOnline)}
                  onClick={() => void abrirLancamento()}
                >
                  <Check className="h-4 w-4" strokeWidth={2.5} />
                  {pelaApi ? (order.erp_requested_at ? 'Conferir no Control' : 'Lançar no Control') : 'Lançar no ERP'}
                </Button>
                {/* Já está no Control e o número de lá não está à mão: só o
                    FINANCEIRO marca lançado sem ele (Yan, 12/11/2026). */}
                {!pelaApi && podeMarcarLancadoSemNumero(user?.role, order) && (
                  <Button
                    variant="outline"
                    className="mt-2 w-full"
                    disabled={decidindo !== null}
                    onClick={() => setConfirmandoLancado(true)}
                  >
                    Já foi lançado — sem número
                  </Button>
                )}
                {/* Solicitado e ainda sem número: dá para tirar da fila do Control. */}
                {podeCancelarSolicitacao(user?.role, order) && botaoCancelarSolicitacao}
              </div>
            )}

          {/* O PEDIDO QUE SAIU DE "ACEITO" E FICOU NA FILA DO CONTROL
              (19/10/2026). O bloco de cima só aparece em pedido 'approved', e
              cancelar o pedido (053) o manda para 'rejected' sem limpar a
              solicitação. O resultado: a exclusão recusava com 409 "cancele a
              solicitação antes de excluir" e não havia botão nenhum que
              fizesse isso — o pedido ficava impossível de excluir pelo app.
              A regra de quem pode é a mesma de sempre (financeiro e admin). */}
          {!podeLancarNoErp(user?.role, order.status, order.invoiced) &&
            podeCancelarSolicitacao(user?.role, order) && (
              <div className="rounded-xl border border-primary/30 bg-primary-soft p-4">
                <p className="mb-3 text-sm text-foreground">
                  Este pedido não está mais aceito, mas continua na fila do Control. Tire-o da fila —
                  é isso que libera excluí-lo aqui.
                </p>
                {botaoCancelarSolicitacao}
              </div>
            )}

          {decisao && (
            <div className="rounded-xl border border-primary/30 bg-primary-soft p-4">
              <p className="mb-3 text-sm text-foreground">{decisao.explicacao}</p>
              <div className="flex gap-2">
                <Button
                  size="lg"
                  className="flex-1 bg-positive hover:bg-positive/90 active:bg-positive/80"
                  disabled={decidindo !== null}
                  onClick={() => void handleDecisao(decisao.aceitar)}
                >
                  <Check className="h-4 w-4" strokeWidth={2.5} />
                  {decisao.rotuloAceitar}
                </Button>
                <Button
                  size="lg"
                  variant="destructive"
                  disabled={decidindo !== null}
                  // Recusar é cancelar com motivo (053): a janela pede o porquê.
                  // Sem a regra do cancelamento (caso raro), cai no recusar antigo.
                  onClick={() =>
                    cancelamento === 'ok' ? setCancelandoPedido(true) : void handleDecisao('rejected')
                  }
                >
                  <X className="h-4 w-4" strokeWidth={2.5} />
                  {decisao.rotuloRecusar}
                </Button>
              </div>
            </div>
          )}

          {/* O Control ficou para trás (046). Só aparece quando o pedido de hoje
              diverge do que a fábrica tem na mão. */}
          {order.erp_sync && !ehLoja && (
            <AtualizarNoErp
              // Foto nova (confirmação) = cartão novo: a lista conferida recomeça.
              key={order.erp_sync.confirmado_em}
              sincronia={order.erp_sync}
              pedidoHoje={pedidoHoje}
              numeroNoControl={order.erp_order_id}
              orderId={order.id}
              faturado={!!order.invoiced}
              podePedir={(podeEditarPecas || ehEscritorioDoErp) && !order.invoiced}
              podeConfirmar={ehEscritorioDoErp && !order.invoiced}
              ocupado={sincronizando}
              erro={erroDaSincronia}
              onPedir={(obs) => void mexerNaSincronia('pedir', obs)}
              onConfirmar={(assinatura) => void mexerNaSincronia('confirmar', undefined, assinatura)}
            />
          )}

          {/* Cancelado com motivo (053): o porquê, quem e quando, no topo. */}
          {order.status === 'rejected' && !ehLoja && (order.cancelled_at || soOMotivo) && (
            <div className="rounded-xl border border-danger/30 bg-danger-soft/40 p-4">
              <div className="flex items-start justify-between gap-3">
                <p className="text-sm font-semibold text-danger-soft-foreground">Pedido cancelado</p>
                {soOMotivo && (
                  <Button variant="outline" size="sm" onClick={() => setCancelandoPedido(true)}>
                    {order.cancel_reason_label ? 'Trocar motivo' : 'Informar motivo'}
                  </Button>
                )}
              </div>
              {!order.cancel_reason_label && (
                <p className="mt-1 text-sm text-danger-soft-foreground">Sem motivo registrado.</p>
              )}
              {order.cancel_reason_label && (
                <p className="mt-1 text-sm text-foreground">
                  <span className="text-muted-foreground">Motivo: </span>
                  {order.cancel_reason_label}
                </p>
              )}
              {order.cancel_note && (
                <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">“{order.cancel_note}”</p>
              )}
              {order.cancelled_at && (
                <p className="mt-1 text-[11px] text-subtle">
                  Cancelado{order.cancelled_by_name ? ` por ${order.cancelled_by_name}` : ''} em{' '}
                  {new Date(order.cancelled_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                </p>
              )}
            </div>
          )}

          {/* Pedido inativo (055): quem, quando e a observação — e o desfazer
              para o financeiro/admin. O representante vê, não mexe; a loja
              não vê; no cancelado o bloco some (o carimbo fica só no rastro). */}
          {exibeCarimboInativo(order) && !ehLoja && (
            <div className="rounded-xl border border-border bg-muted/40 p-4">
              <div className="flex items-start justify-between gap-3">
                <p className="text-sm font-semibold text-foreground">Pedido inativo</p>
                {podeReativar && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={salvandoInativo}
                    onClick={() => void mudarInativo(false)}
                  >
                    {salvandoInativo ? 'Reativando…' : 'Reativar pedido'}
                  </Button>
                )}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                Aprovado e depois inativado — fica fora da bonificação do mês. O pedido continua na
                lista como estava.
              </p>
              {order.inactive_note && (
                <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">“{order.inactive_note}”</p>
              )}
              {order.inactive_at && (
                <p className="mt-1 text-[11px] text-subtle">
                  Inativado{order.inactive_by_name ? ` por ${order.inactive_by_name}` : ''} em{' '}
                  {new Date(order.inactive_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                </p>
              )}
            </div>
          )}

          {/* Pedido vendido × atendido (059): o que chegou, o que foi para o
              Control e o %. Controle interno — a loja não vê (a API nem manda). */}
          {order.atendimento && !ehLoja && (
            <VendidoAtendido atendimento={order.atendimento} numero={order.order_number ?? null} entrada={order.entrada} />
          )}

          {/* Veio assim, foi faturado assado (044). Só aparece quando há o
              que comparar — e para quem trabalha o pedido, não para a loja. */}
          {/* A cópia do original é de ANTES do fracionamento (057): o que saiu
              para as outras entregas apareceria abaixo como peça cortada. O
              aviso diz que não foi — a comparação continua a de sempre. */}
          {order.original &&
            !ehLoja &&
            order.split_at &&
            Date.parse(order.original.guardado_em) < Date.parse(order.split_at) && (
              <p className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
                Este pedido foi fracionado depois da cópia abaixo: parte das peças que aparecem como
                retiradas está nas outras entregas, não foi cortada.
              </p>
            )}

          {order.original && !ehLoja && (
            <PedidoOriginal
              original={order.original}
              itensAtuais={itensComRef}
              totalAtual={order.total}
              invoicedTotal={order.invoiced_total}
              faturado={!!order.invoiced}
              notas={order.notas}
            />
          )}

          <div className="rounded-xl border border-border bg-card shadow-sm">
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <h2 className="text-sm font-semibold text-foreground">Itens</h2>
              <span className="flex items-center gap-3">
                {podeEditarPecas && !editando && (
                  <button
                    type="button"
                    onClick={iniciarEdicao}
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary transition-colors hover:opacity-80"
                  >
                    <Pencil className="h-3.5 w-3.5" /> Editar peças
                  </button>
                )}
                {/* PEÇAS, não linhas — é o número que a fábrica confere no
                    romaneio e o que o representante fala com o lojista ("131
                    peças"). A contagem de linhas fica ao lado, menor. */}
                <span className="text-xs text-muted-foreground">
                  <span className="tnum font-semibold text-foreground">
                    {editando
                      ? linhasEdit.reduce((s, l) => s + l.quantity, 0)
                      : order.items.reduce((s, i) => s + i.quantity, 0)}
                  </span>{' '}
                  peças · {editando ? linhasEdit.length : grupos.length} ref.
                </span>
              </span>
            </div>

            {editando ? (
              <>
                <div className="border-b border-border px-4 py-3">
                  <input
                    value={buscaPeca}
                    onChange={(e) => setBuscaPeca(e.target.value)}
                    disabled={carregandoPrecos}
                    placeholder={
                      carregandoPrecos
                        ? 'Buscando o preço da tabela deste pedido…'
                        : 'Adicionar peça — referência ou nome'
                    }
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-subtle disabled:opacity-60"
                  />
                  {resultadosBusca.length > 0 && (
                    <ul className="mt-2 overflow-hidden rounded-lg border border-border">
                      {resultadosBusca.map((p) => (
                        <li key={p.id}>
                          <button
                            type="button"
                            onClick={() => abrirPickerEdit(p)}
                            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-sunken"
                          >
                            <span className="tnum shrink-0 font-mono text-[11px] font-semibold text-subtle">
                              {p.sku}
                            </span>
                            <span className="min-w-0 truncate text-foreground">{p.name}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <ul className="divide-y divide-border">
                  {linhasEdit.map((l, idx) => {
                    const p = prodMap.get(l.product_id);
                    const tam = l.variant_id ? variantSize.get(l.variant_id) : undefined;
                    return (
                      <li
                        key={`${l.product_id}|${l.variant_id ?? '-'}`}
                        className="flex items-center gap-2 px-4 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-foreground">
                            {p?.name ?? 'Produto'}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {p?.sku ? `${p.sku} · ` : ''}
                            {tam ? `Tam ${tam} · ` : ''}
                            {formatBRL(l.unit_price)}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            aria-label="Tirar uma peça"
                            disabled={l.quantity <= 1}
                            onClick={() => mudarQtd(idx, -1)}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-border text-foreground transition-colors hover:bg-sunken disabled:opacity-40"
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </button>
                          <span className="tnum w-8 text-center text-sm font-semibold text-foreground">
                            {l.quantity}
                          </span>
                          <button
                            type="button"
                            aria-label="Somar uma peça"
                            onClick={() => mudarQtd(idx, 1)}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-border text-foreground transition-colors hover:bg-sunken"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <button
                          type="button"
                          aria-label="Tirar esta peça do pedido"
                          onClick={() => removerLinha(idx)}
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-danger-soft-foreground transition-colors hover:bg-danger-soft"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </li>
                    );
                  })}
                  {linhasEdit.length === 0 && (
                    <li className="px-4 py-6 text-center text-sm text-muted-foreground">
                      Sem peças. Para cancelar o pedido, use recusar ou excluir.
                    </li>
                  )}
                </ul>

                <div className="space-y-2 border-t border-border px-4 py-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">
                      Prévia
                      {(order.discount_percent ?? 0) > 0
                        ? ` (com ${order.discount_percent}% de desconto)`
                        : ''}
                    </span>
                    <span className="text-xl font-bold text-foreground">
                      {formatBRL(totalEditPrevia)}
                    </span>
                  </div>
                  <p className="text-[11px] leading-tight text-subtle">
                    Ao salvar, os preços saem da tabela do pedido — é o valor do servidor que vale.
                  </p>
                  {linhasEdit.length > 0 && <AvisoDeValorMinimo condicao={condicaoAtual} total={totalEditPrevia} />}
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      className="flex-1"
                      disabled={salvandoPecas}
                      onClick={() => setEditando(false)}
                    >
                      Cancelar
                    </Button>
                    <Button
                      className="flex-1"
                      disabled={salvandoPecas || linhasEdit.length === 0}
                      onClick={() => void salvarPecas()}
                    >
                      {salvandoPecas ? 'Salvando…' : 'Salvar peças'}
                    </Button>
                  </div>
                </div>
              </>
            ) : order.items.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
                {!isOnline && <WifiOff className="h-5 w-5 text-muted-foreground" />}
                <p className="text-sm text-muted-foreground">
                  {isOnline ? 'Sem itens neste pedido.' : 'Itens disponíveis quando reconectar.'}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-border">
                {grupos.map((g) => {
                  const p = prodMap.get(g.product_id);
                  const cor = p?.sku ? corPorRef.get(p.sku) : undefined;
                  const precos = [...new Set(g.linhas.map((l) => l.unit_price))];
                  return (
                    <li key={g.product_id} className="flex items-start gap-3 px-4 py-3">
                      <div className="h-16 w-10 shrink-0 overflow-hidden rounded-lg bg-sunken">
                        {p?.image_url ? (
                          <img
                            src={p.image_url}
                            alt={p.name}
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-primary/40">
                            <Package className="h-4 w-4" strokeWidth={1.5} />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">
                          {p?.name ?? 'Produto'}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {p?.sku ?? ''}
                          {cor && (
                            <>
                              {p?.sku ? ' · ' : ''}
                              <span className="font-medium text-primary">{cor}</span>
                            </>
                          )}
                        </p>
                        {/* A grade junta: um chip por tamanho, na ordem da grade. */}
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          {g.linhas.map((l) => (
                            <span
                              key={l.id}
                              className="tnum rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-semibold text-foreground"
                            >
                              {(l.variant_id && variantSize.get(l.variant_id)) || 'Único'}
                              <span className="font-normal text-muted-foreground"> ×{l.quantity}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="text-sm font-semibold text-foreground">{formatBRL(g.total)}</p>
                        <p className="tnum text-[11px] text-muted-foreground">
                          {g.pecas} {g.pecas === 1 ? 'peça' : 'peças'}
                          {' · '}
                          {precos.length === 1
                            ? formatBRL(precos[0] ?? 0)
                            : `${formatBRL(Math.min(...precos))}–${formatBRL(Math.max(...precos))}`}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {!editando && (
              <div className="border-t border-border px-4 py-3">
                {/* Com desconto, o rodapé mostra a conta inteira: o que as peças
                    somam, quanto saiu, e o que o lojista deve. Sem ele, só o
                    total — três linhas para dizer um número seria ruído. */}
                {(order.discount_percent ?? 0) > 0 && (
                  <>
                    <div className="mb-1 flex items-center justify-between text-sm text-muted-foreground">
                      <span>Valor das peças</span>
                      <span className="tnum">{formatBRL(bruto)}</span>
                    </div>
                    <div className="mb-2 flex items-center justify-between text-sm text-positive">
                      <span>
                        Desconto ({Number(order.discount_percent).toFixed(2).replace(/\.?0+$/, '')}%)
                      </span>
                      <span className="tnum">−{formatBRL(bruto - (order.total ?? 0))}</span>
                    </div>
                  </>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Total</span>
                  <span className="text-xl font-bold text-foreground">{formatBRL(order.total ?? 0)}</span>
                </div>
              </div>
            )}
          </div>

          {/* Só o recado do rep: as linhas de cor já aparecem em cada item.
              Quem ainda pode mexer no pedido edita aqui — mesma janela das
              peças e do desconto (para a venda interna, até o carimbo). */}
          {(obsDoRep || podeMudarPedido) && (
            <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
              <div className="mb-1 flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-foreground">Observações</h2>
                {podeMudarPedido && !editandoObs && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setTextoObs(obsDoRep);
                      setEditandoObs(true);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" strokeWidth={2.5} />
                    {obsDoRep ? 'Editar' : 'Escrever'}
                  </Button>
                )}
              </div>
              {editandoObs ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void salvarObs();
                  }}
                  className="grid gap-2"
                >
                  <textarea
                    value={textoObs}
                    onChange={(e) => setTextoObs(e.target.value)}
                    rows={4}
                    autoFocus
                    placeholder="Remessa, boleto, recado para a fábrica…"
                    className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                    aria-label="Observações do pedido"
                  />
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => setEditandoObs(false)}>
                      Cancelar
                    </Button>
                    <Button type="submit" size="sm" disabled={salvandoObs}>
                      {salvandoObs ? 'Salvando…' : 'Salvar'}
                    </Button>
                  </div>
                </form>
              ) : obsDoRep ? (
                <p className="whitespace-pre-line text-sm text-muted-foreground">{obsDoRep}</p>
              ) : (
                <p className="text-sm text-subtle">Nenhuma observação.</p>
              )}
            </div>
          )}

          {/* Cashback do cliente (058): cartão à parte, só fala com /cashback.
              Usar escreve "Utilizado R$ X do cashback" na observação acima. */}
          {!ehLoja && <CartaoCashbackDoPedido orderId={order.id} onMudou={() => void recarregarPedido()} />}

          {/* Cancelar com motivo (053) — quando não há o "Recusar" da fila,
              que já abre a mesma janela. */}
          {!decisao && !ehLoja && cancelamento === 'ok' && (
            <Button
              variant="outline"
              size="lg"
              className="w-full text-danger-soft-foreground hover:bg-danger-soft"
              disabled={salvandoCancelamento}
              onClick={() => setCancelandoPedido(true)}
            >
              <X className="h-4 w-4" />
              Cancelar pedido
            </Button>
          )}

          {/* Inativar (055): o Control inativou um pedido já aprovado — o
              financeiro carimba aqui e ele sai da bonificação. */}
          {!ehLoja && podeInativar && (
            <Button
              variant="outline"
              size="lg"
              className="w-full"
              disabled={salvandoInativo}
              onClick={() => setInativando(true)}
            >
              Inativar pedido
            </Button>
          )}

          {!order.invoiced && !ehLoja && podeAprovar && (
            <Button
              variant="outline"
              size="lg"
              className="w-full text-danger-soft-foreground hover:bg-danger-soft"
              disabled={deleting}
              onClick={() => void handleDelete()}
            >
              <Trash2 className="h-4 w-4" />
              {deleting ? 'Excluindo…' : 'Excluir pedido'}
            </Button>
          )}
        </div>
      )}

      {pickerEdit && (
        <SeletorTamanho
          product={naTabelaDoPedido(pickerEdit.product)}
          colorGroup={
            pickerEdit.group.length > 1 ? pickerEdit.group.map(naTabelaDoPedido) : undefined
          }
          onClose={() => setPickerEdit(null)}
          onConfirm={(chosen, lines) => adicionarPecas(chosen, lines)}
        />
      )}

      {lancando && order && (
        <LancarNoErp
          modo={pelaApi ? 'solicitar' : 'lancar'}
          numeroDoPedido={order.order_number}
          ultimo={ultimoErp}
          carregandoUltimo={carregandoUltimo}
          ocupado={decidindo !== null}
          erro={erroDoLancamento}
          pedidoEmUso={pedidoEmUso}
          exemplo={exemploDoNumero}
          espera={espera}
          onSolicitar={() => void solicitarAoControl()}
          {...(podeCancelarSolicitacao(user?.role, order)
            ? { onCancelarSolicitacao: () => void cancelarSolicitacao() }
            : {})}
          cancelandoSolicitacao={cancelandoSolicitacao}
          onConfirmar={(n) => void lancarNoErp(n)}
          onCancelar={() => {
            setErroDoLancamento(null);
            setLancando(false);
            // "Fechar e esperar": a espera segue (a consulta continua); o resto volta ao início.
            setEspera((atual) => (atual.estado === 'aguardando' ? atual : { estado: 'parado' }));
          }}
        />
      )}

      {confirmandoLancado && order && (
        <ConfirmarLancado
          numero={order.order_number}
          cliente={nomeDoComprador(order, custName)}
          total={order.total}
          ocupado={decidindo !== null}
          onConfirmar={() => void marcarLancadoSemNumero()}
          onCancelar={() => setConfirmandoLancado(false)}
        />
      )}

      {corrigindoNumero && order && (
        <LancarNoErp
          modo="corrigir"
          atual={order.erp_order_id}
          numeroDoPedido={order.order_number}
          ultimo={null}
          carregandoUltimo={false}
          ocupado={salvandoNumero}
          erro={erroDaCorrecao}
          pedidoEmUso={pedidoEmUso}
          exemplo={exemploDoNumero}
          onConfirmar={(n) => void corrigirNumero(n)}
          onCancelar={() => setCorrigindoNumero(false)}
        />
      )}

      {confirmandoFatura && order && (
        <ConfirmarFaturamento
          numero={order.order_number}
          cliente={nomeDoComprador(order, custName)}
          total={order.total}
          ocupado={invoicing}
          onConfirmar={() => {
            setConfirmandoFatura(false);
            void toggleInvoiced();
          }}
          onCancelar={() => setConfirmandoFatura(false)}
        />
      )}

      {cancelandoPedido && order && (
        <CancelarPedido
          numero={order.order_number}
          cliente={nomeDoComprador(order, custName)}
          ocupado={salvandoCancelamento}
          onConfirmar={(m) => void cancelarComMotivo(m)}
          onFechar={() => setCancelandoPedido(false)}
          soOMotivo={soOMotivo}
        />
      )}

      {inativando && order && (
        <InativarPedido
          numero={order.order_number}
          cliente={nomeDoComprador(order, custName)}
          ocupado={salvandoInativo}
          onConfirmar={(note) => void mudarInativo(true, note)}
          onFechar={() => setInativando(false)}
        />
      )}

      {trocandoCliente && order && (
        <TrocarClienteDoPedido
          numero={order.order_number}
          clienteAtualId={order.customer_id}
          clientes={customers ?? []}
          tabelaDoPedido={order.price_table_id}
          jaNoControl={order.status === 'sent_erp' || !!order.erp_order_id || !!order.erp_requested_at}
          ocupado={salvandoTroca}
          erro={erroDaTroca}
          onConfirmar={(c) => void trocarCliente(c)}
          onFechar={() => setTrocandoCliente(false)}
        />
      )}

      {trocandoTabela && order && token && (
        <TrocarTabelaDoPedido
          orderId={order.id}
          token={token}
          numero={order.order_number}
          tabelaAtualId={order.price_table_id}
          jaNoControl={pedidoJaLancadoNoControl(order)}
          ocupado={salvandoTabela}
          erro={erroDaTabela}
          onConfirmar={(t) => void trocarTabela(t)}
          onFechar={() => setTrocandoTabela(false)}
        />
      )}

      {fracionando && order && (
        <FracionarPedido
          numero={order.order_number}
          itens={itensOrdenados.map((i) => ({
            id: i.id,
            sku: prodMap.get(i.product_id)?.sku ?? '—',
            nome: prodMap.get(i.product_id)?.name ?? '',
            tamanho: (i.variant_id && variantSize.get(i.variant_id)) || '—',
            quantity: i.quantity,
            unit_price: i.unit_price,
          }))}
          descontoPercentual={Number(order.discount_percent ?? 0)}
          jaNoControl={pedidoJaLancadoNoControl(order)}
          ocupado={salvandoFracionamento}
          erro={erroDoFracionamento}
          onConfirmar={(entregas) => void fracionar(entregas)}
          onFechar={() => setFracionando(false)}
        />
      )}

      {toast && <Toast message={toast.message} type={toast.type} onDone={() => setToast(null)} />}
    </div>
  );
}
