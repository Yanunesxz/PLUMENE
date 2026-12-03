import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  RotateCcw,
  ShoppingCart,
  UploadCloud,
  UserPlus,
  UserSearch,
} from 'lucide-react';
import { db } from '../../offline/db.js';
import { useAuthStore } from '../../store/authStore.js';
import { useCartStore } from '../../store/cartStore.js';
import { useImportacaoStore } from '../../store/importacaoStore.js';
import { useCondicoesDePagamento } from '../../hooks/useCondicoesDePagamento.js';
import { Button } from '../../components/interface/Button.js';
import { SearchSelect } from '../../components/interface/SearchSelect.js';
import { formatBRL } from '../../lib/utils.js';
import { compararReferencia } from '../../lib/pedido.js';
import { compararTamanho } from '../../components/comercial/grade.js';
import { lerPlanilhaDoPedido, PlanilhaNaoReconhecida } from '../../lib/planilha/leitura.js';
import {
  acharClienteDaPlanilha,
  acharCondicaoDaPlanilha,
  juntarPlanilhas,
  montarItensDaPlanilha,
  PlanilhasDeClientesDiferentes,
  type ArquivoLido,
} from '../../lib/planilha/importacao.js';
import { apenasDigitos, juntarObservacao } from '@csb/shared';

/**
 * IMPORTAR PEDIDO DA PLANILHA (01/12/2026).
 *
 * Pedido do Yan: "uma aba de importação de pedidos da planilha para o
 * aplicativo dos representantes, vai ser o mesmo modelo" — e "atrelar o
 * cliente e etc". O representante recebe o formulário oficial preenchido (o
 * mesmo que o app exporta para o Control: o lojista que mandou por WhatsApp,
 * o escritório, uma planilha velha) e, em vez de digitar peça por peça,
 * sobe o arquivo aqui.
 *
 * A tela só LÊ e mostra o que achou: o cliente (pelo CNPJ na carteira), as
 * peças (pelo catálogo), a condição, o desconto e as observações — e tudo o
 * que não casou, como aviso. "Montar pedido" enche o carrinho e abre o Novo
 * pedido com tudo no lugar, igual ao "Clonar pedido": é lá que se confere,
 * mexe e salva. Nada vai ao servidor daqui, e por isso funciona sem internet
 * (catálogo e carteira são os do aparelho).
 */
export function PaginaImportarPedido() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const user = useAuthStore((s) => s.user);
  const ehRep = user?.role === 'rep';
  // Quem pode cadastrar cliente (a mesma régua do botão "Novo cliente"): o
  // financeiro só lê cadastro; o visualizador nem entra aqui.
  const podeCadastrar = user?.role !== 'financeiro';

  const pedido = useImportacaoStore((s) => s.pedido);
  const clienteEscolhido = useImportacaoStore((s) => s.clienteEscolhido);
  const carregar = useImportacaoStore((s) => s.carregar);
  const escolherCliente = useImportacaoStore((s) => s.escolherCliente);
  const limpar = useImportacaoStore((s) => s.limpar);

  const itensNoCarrinho = useCartStore((s) => s.items);
  const clearCart = useCartStore((s) => s.clear);
  const addToCart = useCartStore((s) => s.add);

  const produtos = useLiveQuery(() => db.products.toArray(), []);
  const clientes = useLiveQuery(() => db.customers.toArray(), []);
  const pedidosLocais = useLiveQuery(() => db.orders.toArray(), []);
  const condicoes = useCondicoesDePagamento();

  const [lendo, setLendo] = useState(false);
  const [erro, setErro] = useState('');
  const [trocandoCliente, setTrocandoCliente] = useState(false);
  const entrada = useRef<HTMLInputElement | null>(null);

  // Volta do "Cadastrar com os dados da planilha": a tela de Clientes devolve
  // o id do cliente recém-criado. Ele vale como a escolha da pessoa.
  const clienteDaUrl = params.get('cliente');
  useEffect(() => {
    if (!clienteDaUrl) return;
    escolherCliente(clienteDaUrl);
    setParams({}, { replace: true });
  }, [clienteDaUrl, escolherCliente, setParams]);

  const lerArquivos = async (lista: FileList | null) => {
    if (!lista || lista.length === 0) return;
    setErro('');
    setLendo(true);
    try {
      const lidos: ArquivoLido[] = [];
      for (const arquivo of Array.from(lista)) {
        try {
          lidos.push({ nome: arquivo.name, folha: lerPlanilhaDoPedido(new Uint8Array(await arquivo.arrayBuffer())) });
        } catch (e) {
          if (e instanceof PlanilhaNaoReconhecida) throw new PlanilhaNaoReconhecida(`${arquivo.name}: ${e.message}`);
          throw e;
        }
      }
      const junto = juntarPlanilhas(lidos);
      if (junto.linhas.length === 0) {
        setErro('A planilha não tem nenhuma peça com quantidade na grade (linhas 13 a 44).');
        return;
      }
      carregar(junto);
      setTrocandoCliente(false);
    } catch (e) {
      setErro(
        e instanceof PlanilhaNaoReconhecida || e instanceof PlanilhasDeClientesDiferentes
          ? e.message
          : 'Não deu para ler a planilha. Confira se é o arquivo .xlsx do pedido.',
      );
    } finally {
      setLendo(false);
      if (entrada.current) entrada.current.value = '';
    }
  };

  const montagem = useMemo(
    () => (pedido && produtos ? montarItensDaPlanilha(pedido.linhas, produtos) : null),
    [pedido, produtos],
  );

  const achado = useMemo(
    () => (pedido && clientes ? acharClienteDaPlanilha(pedido.cabecalho, clientes) : null),
    [pedido, clientes],
  );
  const cliente = clienteEscolhido
    ? (clientes?.find((c) => c.id === clienteEscolhido) ?? null)
    : (achado?.cliente ?? null);

  const condicao = pedido ? acharCondicaoDaPlanilha(pedido.cabecalho.condicaoDePagamento, condicoes) : null;
  const desconto = pedido?.descontoPercentual ?? null;

  // Planilha que saiu do próprio app traz o número do pedido no "Nº PED".
  // Se esse pedido está no aparelho, avisa: importar de novo DUPLICA.
  const numeroDaPlanilha = pedido?.cabecalho.numeroDoPedido?.replace(/\D/g, '') ?? '';
  const pedidoJaExiste = numeroDaPlanilha
    ? pedidosLocais?.find((o) => o.order_number != null && String(o.order_number) === numeroDaPlanilha)
    : undefined;

  const pecasDoApp = montagem?.itens.reduce((s, i) => s + i.quantity, 0) ?? 0;
  const valorDoApp = montagem?.itens.reduce((s, i) => s + i.quantity * i.unit_price, 0) ?? 0;

  // Um cartão por referência, com a grade em ordem — a leitura de quem confere.
  const porReferencia = useMemo(() => {
    const grupos = new Map<string, { sku: string; nome: string; tamanhos: Array<{ size: string; qtd: number; cor: string | null }> }>();
    for (const i of montagem?.itens ?? []) {
      const g = grupos.get(i.sku) ?? { sku: i.sku, nome: i.product_name, tamanhos: [] };
      g.tamanhos.push({ size: i.size, qtd: i.quantity, cor: i.color_name });
      grupos.set(i.sku, g);
    }
    return [...grupos.values()]
      .sort((a, b) => compararReferencia(a.sku, b.sku))
      .map((g) => ({ ...g, tamanhos: g.tamanhos.sort((a, b) => compararTamanho(a.size, b.size)) }));
  }, [montagem]);

  const avisos = [...(pedido?.avisos ?? []), ...(montagem?.avisos ?? [])];

  const cadastrarCliente = () => {
    if (!pedido) return;
    const c = pedido.cabecalho;
    // O Excel come o zero da frente de quem digita o documento como número:
    // devolve os zeros até o tamanho de um CNPJ (ou de um CPF).
    const digitos = apenasDigitos(c.cnpj);
    const documento =
      digitos.length > 11 && digitos.length < 14
        ? digitos.padStart(14, '0')
        : digitos.length > 8 && digitos.length < 11
          ? digitos.padStart(11, '0')
          : digitos;
    void navigate('/customers?novo=1&voltar=importar', {
      state: {
        preencher: {
          name: c.razaoSocial ?? c.nomeFantasia ?? '',
          trade_name: c.nomeFantasia ?? '',
          cnpj: documento,
          inscricao_estadual: c.inscricaoEstadual ?? '',
          cep: c.cep ?? '',
          // O formulário tem o endereço numa linha só; vai para a rua e a
          // pessoa separa o número (o CEP completa o resto).
          logradouro: c.endereco ?? '',
          bairro: c.bairro ?? '',
          cidade: c.cidade ?? '',
          uf: (c.uf ?? '').slice(0, 2).toUpperCase(),
          whatsapp: c.whatsapp ?? c.telefone ?? '',
          email: c.email ?? '',
        },
      },
    });
  };

  const montarPedido = () => {
    if (!pedido || !montagem || montagem.itens.length === 0) return;
    clearCart();
    for (const item of montagem.itens) addToCart(item);
    const notas = juntarObservacao(pedido.observacao, montagem.linhasDeCor.join('\n')) ?? '';
    const query = cliente ? `?customer_id=${cliente.id}` : '';
    limpar();
    void navigate(`/orders/new${query}`, {
      state: {
        importado: {
          arquivos: pedido.arquivos,
          notes: notas,
          payment_condition_id: condicao?.id ?? '',
          // O desconto é do representante. O escritório leva junto: no Novo
          // pedido ele vale quando o pedido é lançado em nome do rep (059).
          discount_percent: desconto ?? 0,
          pecasFora: montagem.pecasFora,
          pecasDaPlanilha: pedido.pecas,
          totalDaPlanilha: pedido.total,
          condicaoNaoAchada: !condicao && pedido.cabecalho.condicaoDePagamento ? pedido.cabecalho.condicaoDePagamento : '',
        },
      },
    });
  };

  const carregando = !produtos || !clientes;

  return (
    <div className="mx-auto max-w-2xl p-4 md:p-6">
      <h1 className="titulo text-[26px] leading-none text-foreground md:text-[32px]">Importar pedido</h1>
      <p className="mb-4 mt-1 text-sm text-muted-foreground">
        Suba a planilha do pedido no formulário da fábrica — o mesmo que o app exporta para o Control. O app acha o
        cliente, as peças, a condição, o desconto e as observações e monta o pedido para você conferir.
      </p>

      <input
        ref={entrada}
        id="planilha-do-pedido"
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        multiple
        className="sr-only"
        onChange={(e) => void lerArquivos(e.target.files)}
      />

      {!pedido ? (
        <label
          htmlFor="planilha-do-pedido"
          className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-border bg-card px-4 py-10 text-center transition-colors hover:border-primary/50 hover:bg-primary-soft/40"
        >
          <UploadCloud className="h-9 w-9 text-primary" strokeWidth={1.75} />
          <span className="text-sm font-semibold text-foreground">
            {lendo ? 'Lendo a planilha…' : 'Escolher a planilha (.xlsx)'}
          </span>
          <span className="max-w-sm text-xs leading-relaxed text-muted-foreground">
            Pedido grande que veio em várias partes? Escolha todas de uma vez — o app junta.
          </span>
        </label>
      ) : (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 shadow-sm">
          <div className="flex min-w-0 items-center gap-2.5">
            <FileSpreadsheet className="h-5 w-5 shrink-0 text-primary" strokeWidth={2} />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-foreground">{pedido.arquivos.join(', ')}</p>
              <p className="text-xs text-muted-foreground">
                {[
                  pedido.cabecalho.numeroDoPedido && `Nº ${pedido.cabecalho.numeroDoPedido}`,
                  pedido.cabecalho.data && `de ${pedido.cabecalho.data}`,
                  `${pedido.pecas} peça(s) na planilha`,
                  pedido.total != null && pedido.total > 0 && formatBRL(pedido.total),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              limpar();
              setErro('');
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" strokeWidth={2.5} />
            Outra
          </Button>
        </div>
      )}

      {erro && (
        <div className="mt-4 flex items-start gap-2 rounded-xl border border-danger/30 bg-danger-soft p-3 text-sm text-danger-soft-foreground">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2.5} />
          <p>{erro}</p>
        </div>
      )}

      {pedido && carregando && <p className="text-sm text-muted-foreground">Carregando catálogo e clientes…</p>}

      {pedido && montagem && !carregando && (
        <div className="space-y-4">
          {pedidoJaExiste && (
            <div className="rounded-xl border border-warn/30 bg-warn-soft p-3 text-sm text-warn-soft-foreground">
              <p className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={2.5} />
                O pedido #{numeroDaPlanilha} já está no app
              </p>
              <p className="mt-1 text-xs leading-relaxed">
                Esta planilha tem o número de um pedido que você já tem. Importar cria um pedido NOVO, em dobro.{' '}
                <Link to={`/orders/${pedidoJaExiste.id}`} className="font-semibold underline">
                  Abrir o #{numeroDaPlanilha}
                </Link>
              </p>
            </div>
          )}

          {/* ─── Cliente ─────────────────────────────────────────────── */}
          <section className="rounded-xl border border-border bg-card p-4 shadow-sm">
            <h2 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">Cliente</h2>
            {cliente && !trocandoCliente ? (
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-positive" strokeWidth={2.5} />
                    <span className="truncate">{cliente.name}</span>
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {[cliente.trade_name, cliente.cnpj && `CNPJ ${cliente.cnpj}`].filter(Boolean).join(' · ')}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {clienteEscolhido
                      ? 'Escolhido por você.'
                      : achado?.por === 'documento'
                        ? 'Achado na sua carteira pelo CNPJ da planilha.'
                        : 'Achado na sua carteira pelo nome — confira.'}
                  </p>
                  {cliente.blocked && (
                    <p className="mt-1 text-xs text-warn-soft-foreground">
                      Bloqueado no Control{cliente.block_reason ? ` (${cliente.block_reason})` : ''}. O pedido segue.
                    </p>
                  )}
                </div>
                <Button variant="outline" size="sm" onClick={() => setTrocandoCliente(true)}>
                  Trocar
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                {!cliente && (
                  <div className="rounded-lg bg-warn-soft p-3 text-xs leading-relaxed text-warn-soft-foreground">
                    <p className="flex items-center gap-1.5 text-sm font-semibold">
                      <UserSearch className="h-4 w-4 shrink-0" strokeWidth={2.5} />
                      {achado?.documento ? 'Este CNPJ não está na sua carteira' : 'Não achei o cliente na sua carteira'}
                    </p>
                    <p className="mt-1">
                      Na planilha:{' '}
                      {[
                        pedido.cabecalho.razaoSocial,
                        pedido.cabecalho.nomeFantasia,
                        pedido.cabecalho.cnpj && `CNPJ ${pedido.cabecalho.cnpj}`,
                        [pedido.cabecalho.cidade, pedido.cabecalho.uf].filter(Boolean).join('/'),
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'sem dados de cliente'}
                    </p>
                  </div>
                )}
                <SearchSelect
                  id="cliente-da-importacao"
                  value={cliente?.id ?? ''}
                  onSelect={(id) => {
                    escolherCliente(id);
                    setTrocandoCliente(false);
                  }}
                  placeholder="Escolher o cliente na carteira"
                  searchPlaceholder="Buscar cliente por nome ou CNPJ…"
                  emptyText="Nenhum cliente encontrado"
                  options={(clientes ?? []).map((c) => ({
                    value: c.id,
                    label: c.name,
                    sublabel: c.cnpj ? `CNPJ ${c.cnpj}` : undefined,
                  }))}
                />
                {!cliente && podeCadastrar && (
                  <Button variant="outline" size="sm" onClick={cadastrarCliente}>
                    <UserPlus className="h-3.5 w-3.5" strokeWidth={2.5} />
                    Cadastrar com os dados da planilha
                  </Button>
                )}
                {!cliente && (
                  <p className="text-xs text-muted-foreground">
                    Dá para montar o pedido sem cliente e escolher na próxima tela.
                  </p>
                )}
              </div>
            )}
          </section>

          {/* ─── Condição, desconto, observações ──────────────────────── */}
          <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-sm">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Condição de pagamento</h2>
              <p className="mt-1 text-sm text-foreground">
                {condicao
                  ? condicao.description
                  : pedido.cabecalho.condicaoDePagamento
                    ? `“${pedido.cabecalho.condicaoDePagamento}” não bate com nenhuma condição do Control — escolha na próxima tela.`
                    : 'Não veio na planilha.'}
              </p>
            </div>
            {desconto != null && (
              <div>
                <h2 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Desconto</h2>
                <p className="mt-1 text-sm text-foreground">
                  {ehRep
                    ? `${desconto.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}% — do DESC % da planilha.`
                    : `${desconto.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}% — do DESC % da planilha. Vale quando o pedido é lançado em nome do representante (escolha na próxima tela).`}
                </p>
              </div>
            )}
            {(pedido.observacao || montagem.linhasDeCor.length > 0) && (
              <div>
                <h2 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Observações</h2>
                <p className="mt-1 whitespace-pre-line text-sm text-foreground">
                  {juntarObservacao(pedido.observacao, montagem.linhasDeCor.join('\n'))}
                </p>
              </div>
            )}
          </section>

          {/* ─── Peças ──────────────────────────────────────────────────── */}
          <section className="rounded-xl border border-border bg-card p-4 shadow-sm">
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                Peças · {porReferencia.length} referência(s)
              </h2>
              <p className="text-sm font-semibold text-foreground">
                {pecasDoApp} pç · {formatBRL(valorDoApp)}
              </p>
            </div>
            {porReferencia.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma peça da planilha bateu com o catálogo.</p>
            ) : (
              <ul className="divide-y divide-border">
                {porReferencia.map((g) => (
                  <li key={g.sku} className="py-2 first:pt-0 last:pb-0">
                    <p className="truncate text-sm font-medium text-foreground">
                      {g.sku} <span className="font-normal text-muted-foreground">· {g.nome}</span>
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {g.tamanhos.map((t) => (
                        <span
                          key={`${t.size}-${t.cor ?? ''}`}
                          className="rounded-md bg-primary-soft px-1.5 py-0.5 text-xs font-semibold text-primary-soft-foreground"
                        >
                          {t.qtd} {t.size || 'Único'}
                          {t.cor && <span className="font-normal"> · {t.cor}</span>}
                        </span>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-muted-foreground">
              Preço da tabela do app — o Novo pedido ajusta para a tabela do cliente. A planilha tinha {pedido.pecas}{' '}
              peça(s){pedido.total != null && pedido.total > 0 ? `, ${formatBRL(pedido.total)}` : ''}.
            </p>
          </section>

          {avisos.length > 0 && (
            <section className="rounded-xl border border-warn/30 bg-warn-soft p-4 text-warn-soft-foreground">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={2.5} />
                {avisos.length === 1 ? '1 ponto para conferir' : `${avisos.length} pontos para conferir`}
                {montagem.pecasFora > 0 && ` · ${montagem.pecasFora} peça(s) ficaram de fora`}
              </h2>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-relaxed">
                {avisos.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </section>
          )}

          <div className="space-y-2">
            {itensNoCarrinho.length > 0 && (
              <p className="text-xs text-muted-foreground">
                O pedido em montagem tem {itensNoCarrinho.reduce((s, i) => s + i.quantity, 0)} peça(s) — elas serão
                trocadas pelas da planilha.
              </p>
            )}
            <Button className="w-full" disabled={montagem.itens.length === 0} onClick={montarPedido}>
              <ShoppingCart className="h-4 w-4" strokeWidth={2.5} />
              Montar pedido para conferir
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              Nada é salvo ainda: o pedido só é gravado quando você salvar na próxima tela.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
