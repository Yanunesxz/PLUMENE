import type { FastifyRequest, FastifyReply } from 'fastify';
import { supabase } from '../../config/supabase.js';
import { detectar } from '../../lib/detectarColuna.js';
import { emLotes } from '../../lib/paginacao.js';
import {
  calcularAtendimento,
  competenciaDe,
  somarAtendimentoPorRep,
  vendidoDoGrupo,
  type AtendimentoDoPedido,
  type AtendimentoDoRep,
  type AtendimentoParaSomar,
  type EntregaParaAtender,
  type LadoDoPedido,
  type OrderStatus,
  type OrderWithItems,
} from '@csb/shared';

/**
 * PEDIDO VENDIDO × PEDIDO ATENDIDO (059) — as leituras do banco.
 *
 * A conta mora em `@csb/shared` (`calcularAtendimento`); aqui só se junta o que
 * ela precisa: a FOTO da aprovação (`order_originals`, o Vendido) e as ENTREGAS
 * do pedido (ele mesmo, ou o grupo inteiro quando foi fracionado — 057), com o
 * valor faturado de cada uma.
 *
 * Nada aqui derruba quem chamou: o detalhe do pedido sem o bloco de
 * atendimento continua sendo o detalhe do pedido.
 */

interface LinhaDaEntrega {
  id: string;
  order_number: number | null;
  status: OrderStatus;
  invoiced: boolean | null;
  total: number | string | null;
  invoiced_total?: number | string | null;
  erp_order_id: string | null;
  rep_id?: string;
  split_group_id?: string | null;
  split_at?: string | null;
  items?: Array<{ quantity: number | null }> | null;
}

interface LinhaDaFoto {
  order_id: string;
  pecas: number | null;
  total: number | string | null;
  guardado_em: string;
}

const pecasDe = (itens: Array<{ quantity?: number | null }> | null | undefined): number =>
  (itens ?? []).reduce((s, i) => s + Number(i.quantity ?? 0), 0);

const comoEntrega = (l: LinhaDaEntrega): EntregaParaAtender => ({
  id: l.id,
  order_number: l.order_number ?? null,
  status: l.status,
  invoiced: l.invoiced === true,
  total: l.total == null ? null : Number(l.total),
  invoiced_total: l.invoiced_total == null ? null : Number(l.invoiced_total),
  pecas: pecasDe(l.items),
  erp_order_id: l.erp_order_id ?? null,
});

const comoVendido = (f: LinhaDaFoto | null | undefined): LadoDoPedido | null =>
  f ? { pecas: Number(f.pecas ?? 0), total: f.total == null ? null : Number(f.total) } : null;

async function temFotos(): Promise<boolean> {
  return detectar('order_originals', 'order_id');
}

async function temFracionamento(): Promise<boolean> {
  return detectar('orders', 'split_group_id');
}

/**
 * A conta de UM pedido, para o detalhe. Num fracionado, a conta é do grupo
 * (o Vendido sai de `vendidoDoGrupo`; o Atendido soma as entregas).
 */
export async function lerAtendimentoDoPedido(
  pedido: OrderWithItems,
  company_id: string,
): Promise<AtendimentoDoPedido | null> {
  // Rascunho ainda é montagem: não chegou à fábrica, não tem Vendido.
  if (pedido.status === 'draft') return null;
  try {
    const grupo = pedido.split_group_id ?? null;

    if (!grupo) {
      const entrega = comoEntrega({
        id: pedido.id,
        order_number: pedido.order_number ?? null,
        status: pedido.status,
        invoiced: pedido.invoiced ?? false,
        total: pedido.total,
        invoiced_total: pedido.invoiced_total ?? null,
        erp_order_id: pedido.erp_order_id ?? null,
        items: pedido.items,
      });
      // A foto já veio no detalhe (lerOriginal).
      const foto = pedido.original ? { pecas: pedido.original.pecas, total: pedido.original.total } : null;
      return calcularAtendimento({ vendido: foto, entregas: [entrega] });
    }

    const { data, error } = await supabase
      .from('orders')
      .select(`${COLUNAS_DA_ENTREGA}, split_at`)
      .eq('company_id', company_id)
      .eq('split_group_id', grupo);
    if (error || !Array.isArray(data)) return null;
    const linhas = data as unknown as LinhaDaEntrega[];
    const entregas = linhas.map(comoEntrega);
    const fotos = await lerFotos(
      company_id,
      linhas.map((l) => l.id),
    );
    const raiz = linhas.find((l) => l.id === grupo);
    return calcularAtendimento({ vendido: vendidoDoGrupoComFotos(grupo, raiz?.split_at ?? null, fotos, entregas), entregas });
  } catch (e) {
    console.error(`[059] falha ao calcular o atendimento do pedido ${pedido.id}:`, e);
    return null;
  }
}

const COLUNAS_DA_ENTREGA =
  'id, order_number, status, invoiced, invoiced_total, total, erp_order_id, items:order_items(quantity)';

/** As fotos (o Vendido) de uma lista de pedidos, por id. */
async function lerFotos(company_id: string, ids: string[]): Promise<Map<string, LinhaDaFoto>> {
  const fotos = new Map<string, LinhaDaFoto>();
  if (ids.length === 0 || !(await temFotos())) return fotos;
  for (const lote of emLotes(ids)) {
    const { data, error } = await supabase
      .from('order_originals')
      .select('order_id, pecas, total, guardado_em')
      .eq('company_id', company_id)
      .in('order_id', lote);
    if (error) throw new Error(error.message);
    for (const f of (data ?? []) as LinhaDaFoto[]) fotos.set(f.order_id, f);
  }
  return fotos;
}

/** O Vendido do grupo, a partir das fotos lidas (ver `vendidoDoGrupo`). */
function vendidoDoGrupoComFotos(
  grupo: string,
  split_at: string | null,
  fotos: Map<string, LinhaDaFoto>,
  entregas: EntregaParaAtender[],
): LadoDoPedido | null {
  const daRaiz = fotos.get(grupo);
  return vendidoDoGrupo({
    raiz: {
      foto: daRaiz ? { ...comoVendido(daRaiz)!, guardado_em: daRaiz.guardado_em } : null,
      split_at,
    },
    fotos: new Map([...fotos.entries()].map(([id, f]) => [id, comoVendido(f)!])),
    entregas,
  });
}

/** Os limites do mês em horário de Brasília (a competência é AAAA-MM-01). */
export function limitesDoMes(competencia: string): { de: string; ate: string } {
  const [a, m] = competencia.slice(0, 7).split('-').map(Number) as [number, number];
  const prox = m === 12 ? { a: a + 1, m: 1 } : { a, m: m + 1 };
  const fmt = (ano: number, mes: number) => `${ano}-${String(mes).padStart(2, '0')}-01T00:00:00-03:00`;
  return { de: fmt(a, m), ate: fmt(prox.a, prox.m) };
}

const COLUNAS_DO_MES = `${COLUNAS_DA_ENTREGA}, rep_id`;

/**
 * O mês por representante — o painel do escritório.
 *
 * O mês é o do pedido de ORIGEM (o que chegou à fábrica): uma entrega criada
 * pelo fracionamento no mês seguinte conta junto com o pedido que a gerou, e
 * não como pedido novo daquele mês. Rascunho fica fora (não chegou).
 */
export async function atendimentoDoMes(
  company_id: string,
  competencia: string,
): Promise<{ reps: AtendimentoDoRep[]; sem_foto: number }> {
  const { de, ate } = limitesDoMes(competencia);
  const fracionamento = await temFracionamento();
  const colunas = fracionamento ? `${COLUNAS_DO_MES}, split_group_id, split_at` : COLUNAS_DO_MES;

  // 1. Os pedidos que CHEGARAM no mês. Página a página: o PostgREST corta em mil.
  const doMes: LinhaDaEntrega[] = [];
  for (let pagina = 0; ; pagina += 1) {
    const { data, error } = await supabase
      .from('orders')
      .select(colunas)
      .eq('company_id', company_id)
      .neq('status', 'draft')
      .gte('created_at', de)
      .lt('created_at', ate)
      .order('created_at', { ascending: true })
      .range(pagina * 1000, pagina * 1000 + 999);
    if (error) throw new Error(error.message);
    const linhas = (data ?? []) as unknown as LinhaDaEntrega[];
    doMes.push(...linhas);
    if (linhas.length < 1000) break;
  }

  // Raiz = pedido não fracionado, ou a entrega 1 (o id dela É o grupo).
  const raizes = doMes.filter((l) => !l.split_group_id || l.split_group_id === l.id);

  // 2. As outras entregas dos fracionados, nascidas em qualquer mês.
  const grupos = raizes.filter((l) => l.split_group_id).map((l) => l.id);
  const porGrupo = new Map<string, LinhaDaEntrega[]>();
  for (const lote of emLotes(grupos)) {
    const { data, error } = await supabase
      .from('orders')
      .select(colunas)
      .eq('company_id', company_id)
      .in('split_group_id', lote);
    if (error) throw new Error(error.message);
    for (const l of (data ?? []) as unknown as LinhaDaEntrega[]) {
      const g = l.split_group_id!;
      porGrupo.set(g, [...(porGrupo.get(g) ?? []), l]);
    }
  }

  // 3. As fotos da aprovação — das raízes e de todas as entregas dos grupos.
  const idsComFoto = [
    ...raizes.map((l) => l.id),
    ...[...porGrupo.values()].flat().map((l) => l.id),
  ];
  const fotos = await lerFotos(company_id, [...new Set(idsComFoto)]);

  let semFoto = 0;
  const linhas: AtendimentoParaSomar[] = raizes.map((raiz) => {
    const doGrupo = raiz.split_group_id ? (porGrupo.get(raiz.id) ?? [raiz]) : [raiz];
    const entregas = doGrupo.map(comoEntrega);
    const vendido = raiz.split_group_id
      ? vendidoDoGrupoComFotos(raiz.id, raiz.split_at ?? null, fotos, entregas)
      : comoVendido(fotos.get(raiz.id));
    const atendimento = calcularAtendimento({ vendido, entregas });
    if (atendimento.sem_foto) semFoto += 1;
    return { rep_id: raiz.rep_id!, atendimento };
  });

  // 4. Os nomes.
  const ids = [...new Set(linhas.map((l) => l.rep_id))];
  const nomes = new Map<string, string>();
  for (const lote of emLotes(ids)) {
    const { data } = await supabase.from('users').select('id, name').in('id', lote);
    for (const u of (data ?? []) as Array<{ id: string; name: string }>) nomes.set(u.id, u.name);
  }

  return { reps: somarAtendimentoPorRep(linhas, nomes), sem_foto: semFoto };
}

/** GET /reps/atendimento?competencia=AAAA-MM-01 — leitura do escritório. */
export async function atendimentoDoMesHandler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const { company_id } = request.user;
  const { competencia } = (request.query as { competencia?: string }) ?? {};
  const mes = competencia && /^\d{4}-\d{2}/.test(competencia) ? `${competencia.slice(0, 7)}-01` : competenciaDe();
  try {
    const resultado = await atendimentoDoMes(company_id, mes);
    await reply.send({ data: { competencia: mes, ...resultado } });
  } catch (e) {
    request.log.error({ err: e }, 'falha ao ler o atendimento do mês');
    await reply
      .status(500)
      .send({ error: 'Não foi possível ler o atendimento', code: 'ATENDIMENTO_FALHOU', statusCode: 500 });
  }
}
