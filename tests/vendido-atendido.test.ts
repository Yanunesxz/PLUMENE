import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { criarSupabaseFake, type ConsultaFeita } from './supabaseFake.js';
import {
  calcularAtendimento,
  donoDoPedidoNovo,
  entradaDoPedido,
  entregaFaturada,
  entregaLancada,
  percentualDeAtendimento,
  repSugeridoParaOCliente,
  somarAtendimentoPorRep,
  vendidoDoGrupo,
  type EntregaParaAtender,
} from '@csb/shared';
import { limitesDoMes } from '../apps/api/src/modules/orders/atendimento.service.js';

/**
 * PEDIDO VENDIDO × PEDIDO ATENDIDO (migração 059; Yan, 03/12/2026).
 *
 * Vendido = o pedido como a Larissa APROVOU (foto da aprovação). Atendido = o
 * que foi lançado no Control (num fracionado, a soma das entregas) e só FECHA
 * quando volta faturado — até lá fica "em andamento". O escritório lança EM
 * NOME do rep que manda pedido escrito ou planilha — e o pedido conta para ele.
 */

const entrega = (o: Partial<EntregaParaAtender> = {}): EntregaParaAtender => ({
  id: 'o1',
  order_number: 57,
  status: 'sent_erp',
  invoiced: false,
  total: 1000,
  pecas: 100,
  erp_order_id: 'PL02727',
  ...o,
});

describe('a conta do pedido', () => {
  it('vendido 150, lançado 138: 92% em peças, em andamento até faturar', () => {
    const a = calcularAtendimento({
      vendido: { pecas: 150, total: 1500 },
      entregas: [entrega({ pecas: 138, total: 1380 })],
    });
    expect(a.situacao).toBe('em_andamento');
    expect(a.percentual_pecas).toBe(92);
    expect(a.percentual_valor).toBe(92);
    expect(a.numeros).toEqual(['PL02727']);
    expect(a.sem_foto).toBe(false);
  });

  it('voltou faturado: fecha, e o R$ do Atendido é o da nota', () => {
    const a = calcularAtendimento({
      vendido: { pecas: 150, total: 1500 },
      entregas: [entrega({ pecas: 138, total: 1380, invoiced: true, invoiced_total: 1200 })],
    });
    expect(a.situacao).toBe('faturado');
    expect(a.entregas_pendentes).toBe(0);
    expect(a.atendido.total).toBe(1200);
    expect(a.percentual_valor).toBe(80);
    expect(a.percentual_pecas).toBe(92);
  });

  it('enquanto não entra no Control, não há Atendido nem %', () => {
    const a = calcularAtendimento({
      vendido: { pecas: 150, total: 1500 },
      entregas: [entrega({ status: 'approved', erp_order_id: null })],
    });
    expect(a.situacao).toBe('aguardando');
    expect(a.atendido.pecas).toBe(0);
    expect(a.percentual_pecas).toBeNull();
  });

  it('fracionado: soma as entregas lançadas e mostra os números juntos', () => {
    const a = calcularAtendimento({
      vendido: { pecas: 150, total: 21227.7 },
      entregas: [
        entrega({ id: 'a', pecas: 50, total: 7000, erp_order_id: 'PL02727' }),
        entrega({ id: 'b', pecas: 50, total: 7000, erp_order_id: 'PL02728' }),
        entrega({ id: 'c', pecas: 38, total: 5530, erp_order_id: 'PL02729', invoiced: true }),
      ],
    });
    expect(a.atendido.pecas).toBe(138);
    expect(a.atendido.total).toBe(19530);
    expect(a.numeros).toEqual(['PL02727', 'PL02728', 'PL02729']);
    expect(a.entregas).toBe(3);
  });

  it('fracionado com uma entrega faturada e outra fora do Control: em andamento', () => {
    const a = calcularAtendimento({
      vendido: { pecas: 100, total: 1000 },
      entregas: [
        entrega({ id: 'a', pecas: 50, total: 500, invoiced: true }),
        entrega({ id: 'b', pecas: 50, total: 500, status: 'approved', erp_order_id: null }),
      ],
    });
    expect(a.situacao).toBe('em_andamento');
    expect(a.entregas_pendentes).toBe(1);
  });

  it('lançado conta no Atendido; só faturado fecha', () => {
    expect(entregaLancada({ status: 'sent_erp', invoiced: false, erp_order_id: 'PL1' })).toBe(true);
    expect(entregaFaturada({ status: 'sent_erp', invoiced: false })).toBe(false);
    expect(entregaFaturada({ status: 'sent_erp', invoiced: true })).toBe(true);
    expect(entregaFaturada({ status: 'rejected', invoiced: true })).toBe(false);
  });

  it('entrega cancelada não é atendida, mesmo com número do Control', () => {
    expect(entregaLancada({ status: 'rejected', invoiced: false, erp_order_id: 'PL1' })).toBe(false);
    const a = calcularAtendimento({
      vendido: { pecas: 10, total: 100 },
      entregas: [entrega({ status: 'rejected', pecas: 10 })],
    });
    expect(a.situacao).toBe('cancelado');
    expect(a.atendido.pecas).toBe(0);
  });

  it('pedido sem foto (antes da 059): o Vendido é o pedido de hoje, e avisa', () => {
    const a = calcularAtendimento({ vendido: null, entregas: [entrega({ pecas: 40, total: 400 })] });
    expect(a.sem_foto).toBe(true);
    expect(a.vendido.pecas).toBe(40);
    expect(a.percentual_pecas).toBe(100);
  });

  it('fracionado DEPOIS de aprovar: a foto da raiz vale para o grupo', () => {
    const v = vendidoDoGrupo({
      raiz: { foto: { pecas: 150, total: 1500, guardado_em: '2026-12-01T10:00:00Z' }, split_at: '2026-12-02T10:00:00Z' },
      fotos: new Map([['b', { pecas: 999, total: 9990 }]]),
      entregas: [entrega({ id: 'a', pecas: 100 }), entrega({ id: 'b', pecas: 50 })],
    });
    expect(v).toEqual({ pecas: 150, total: 1500 });
  });

  it('fracionado ANTES de aprovar: soma as fotos de cada entrega (a sem foto entra como está)', () => {
    const v = vendidoDoGrupo({
      raiz: { foto: { pecas: 60, total: 600, guardado_em: '2026-12-03T10:00:00Z' }, split_at: '2026-12-02T10:00:00Z' },
      fotos: new Map([['a', { pecas: 60, total: 600 }]]),
      entregas: [entrega({ id: 'a', pecas: 55, total: 550 }), entrega({ id: 'b', pecas: 40, total: 400 })],
    });
    expect(v).toEqual({ pecas: 100, total: 1000 });
  });

  it('fracionado sem nenhuma foto: sem Vendido (usa o pedido de hoje)', () => {
    const v = vendidoDoGrupo({
      raiz: { foto: null, split_at: '2026-12-02T10:00:00Z' },
      fotos: new Map(),
      entregas: [entrega({ id: 'a' })],
    });
    expect(v).toBeNull();
  });

  it('vendido zero não tem percentual', () => {
    expect(percentualDeAtendimento(10, 0)).toBeNull();
    expect(percentualDeAtendimento(1, 3)).toBe(33.3);
  });
});

describe('o mês por representante', () => {
  const faturado = (rep_id: string, vendido: number, atendido: number) => ({
    rep_id,
    atendimento: calcularAtendimento({
      vendido: { pecas: vendido, total: vendido * 10 },
      entregas: [entrega({ pecas: atendido, total: atendido * 10, invoiced: true })],
    }),
  });

  it('só o pedido FATURADO entra no %; lançado sem faturar e não lançado esperam à parte', () => {
    const r = somarAtendimentoPorRep(
      [
        faturado('simone', 100, 90),
        faturado('simone', 100, 100),
        {
          rep_id: 'simone',
          atendimento: calcularAtendimento({
            vendido: { pecas: 300, total: 3000 },
            entregas: [entrega({ pecas: 10, total: 100 })],
          }),
        },
        {
          rep_id: 'simone',
          atendimento: calcularAtendimento({
            vendido: { pecas: 500, total: 5000 },
            entregas: [entrega({ status: 'approved', erp_order_id: null })],
          }),
        },
        {
          rep_id: 'simone',
          atendimento: calcularAtendimento({
            vendido: { pecas: 5, total: 50 },
            entregas: [entrega({ status: 'rejected' })],
          }),
        },
      ],
      new Map([['simone', 'SIMONE']]),
    );
    expect(r).toHaveLength(1);
    expect(r[0]!.rep_nome).toBe('SIMONE');
    expect(r[0]!.pedidos).toBe(2);
    expect(r[0]!.aguardando).toBe(2);
    expect(r[0]!.cancelados).toBe(1);
    expect(r[0]!.percentual_pecas).toBe(95);
    expect(r[0]!.vendido.total).toBe(2000);
  });

  it('quem atendeu pior vem primeiro', () => {
    const r = somarAtendimentoPorRep([faturado('a', 100, 100), faturado('b', 100, 60)]);
    expect(r.map((x) => x.rep_id)).toEqual(['b', 'a']);
  });

  it('o mês vai da meia-noite de Brasília à meia-noite do mês seguinte', () => {
    expect(limitesDoMes('2026-12-01')).toEqual({
      de: '2026-12-01T00:00:00-03:00',
      ate: '2027-01-01T00:00:00-03:00',
    });
  });
});

describe('de onde veio o pedido', () => {
  it('lê a origem pelo que o pedido já guarda', () => {
    expect(entradaDoPedido({ source: 'store' })).toBe('loja');
    expect(entradaDoPedido({ source: 'showcase' })).toBe('vitrine');
    expect(entradaDoPedido({ source: 'rep', rep_id: 'r', created_by: 'r' })).toBe('app');
    expect(entradaDoPedido({ source: 'rep', rep_id: 'r', created_by: 'larissa' })).toBe('escritorio');
    expect(entradaDoPedido({ source: 'rep', rep_id: 'r', created_by: 'larissa', import_source: 'planilha' })).toBe(
      'planilha',
    );
  });
});

describe('lançar em nome do representante', () => {
  it('o escritório lança em nome do rep, com o desconto dele', () => {
    expect(donoDoPedidoNovo({ papel: 'financeiro', quem: 'larissa', em_nome_de: 'simone' })).toEqual({
      rep_id: 'simone',
      em_nome_de_rep: true,
      desconto_vale: true,
    });
  });

  it('o escritório sem rep: pedido dele e sem desconto, como sempre foi', () => {
    expect(donoDoPedidoNovo({ papel: 'manager', quem: 'g' })).toEqual({
      rep_id: 'g',
      em_nome_de_rep: false,
      desconto_vale: false,
    });
  });

  it('rep, SAC e loja não lançam em nome de ninguém', () => {
    expect(donoDoPedidoNovo({ papel: 'rep', quem: 'r', em_nome_de: 'outro' }).rep_id).toBe('r');
    expect(donoDoPedidoNovo({ papel: 'sac', quem: 's', em_nome_de: 'outro' }).rep_id).toBe('s');
    expect(donoDoPedidoNovo({ papel: 'visualizador', quem: 'v', em_nome_de: 'outro' }).em_nome_de_rep).toBe(false);
  });

  it('sugere o dono do cliente pelo código do Control, depois quem cadastrou', () => {
    const reps = [
      { id: 'simone', erp_rep_id: '00779', active: true },
      { id: 'joao', erp_rep_id: '00123', active: true },
      { id: 'saiu', erp_rep_id: '00555', active: false },
    ];
    expect(repSugeridoParaOCliente({ rep_erp_id: '779' }, reps)).toBe('simone');
    expect(repSugeridoParaOCliente({ rep_erp_id: null, rep_id: 'joao' }, reps)).toBe('joao');
    expect(repSugeridoParaOCliente({ rep_erp_id: '555' }, reps)).toBeNull();
    expect(repSugeridoParaOCliente(null, reps)).toBeNull();
  });
});

// ─── Pela rota: POST /orders ─────────────────────────────────────────────────

const EMPRESA = 'empresa-1';
const SEGREDO = 'segredo-de-teste-nao-usar-em-producao'; // igual ao tests/setup.ts
const REP = '11111111-1111-4111-8111-111111111111';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function assinar(payload: Record<string, unknown>): string {
  const cabecalho = b64({ alg: 'HS256', typ: 'JWT' });
  const agora = Math.floor(Date.now() / 1000);
  const corpo = b64({ ...payload, iat: agora, exp: agora + 3600 });
  const assinatura = crypto.createHmac('sha256', SEGREDO).update(`${cabecalho}.${corpo}`).digest('base64url');
  return `${cabecalho}.${corpo}.${assinatura}`;
}
const TOKEN_LARISSA = assinar({
  sub: 'larissa',
  email: 'larissa@csb.com',
  company_id: EMPRESA,
  name: 'LARISSA',
  role: 'financeiro',
  price_table_id: null,
});

async function subir(papelDoAlvo: string) {
  const fake = criarSupabaseFake({
    users: (c: ConsultaFeita) =>
      c.filtros.some((f) => f.metodo === 'select' && String(f.args[0]).includes('role'))
        ? { data: { id: REP, role: papelDoAlvo }, error: null }
        : { data: { price_table_id: 'tabela-do-rep', name: 'SIMONE' }, error: null },
    customers: { data: { id: 'c1', price_table_id: null, blocked: false }, error: null },
    product_prices: { data: [{ product_id: 'p1', price: 100 }], error: null },
    orders: (c: ConsultaFeita) =>
      c.operacao === 'insert'
        ? { data: { id: 'o1', company_id: EMPRESA, ...(c.valores as object) }, error: null }
        : { data: { id: 'o1', company_id: EMPRESA, status: 'pending_approval', rep_id: REP, items: [] }, error: null },
    order_items: { data: [], error: null },
    order_originals: { data: null, error: null },
  } as never);
  vi.doMock('../apps/api/src/config/supabase.js', () => ({ supabase: fake.cliente }));
  const { buildApp } = await import('../apps/api/src/app.js');
  const app = await buildApp();
  await app.ready();
  return { app, fake };
}

const PEDIDO_ESCRITO = {
  customer_id: 'c1',
  submit: true,
  em_nome_de: REP,
  discount_percent: 5,
  importado_da_planilha: true,
  items: [{ product_id: 'p1', quantity: 10, unit_price: 0 }],
};

const pedidoGravado = (fake: ReturnType<typeof criarSupabaseFake>) =>
  fake.gravacoes.find((g) => g.tabela === 'orders' && g.operacao === 'insert')?.valores as
    | Record<string, unknown>
    | undefined;

describe('a Larissa lança o pedido escrito da Simone', () => {
  let app: FastifyInstance;
  let fake: ReturnType<typeof criarSupabaseFake>;

  beforeAll(async () => {
    vi.resetModules();
    ({ app, fake } = await subir('rep'));
  });
  afterAll(async () => {
    await app?.close();
  });

  it('o pedido nasce da Simone, com o desconto dela, digitado pela Larissa — e vai para a aprovação sem foto', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/orders',
      headers: { authorization: `Bearer ${TOKEN_LARISSA}` },
      payload: PEDIDO_ESCRITO,
    });
    expect(res.statusCode).toBe(201);
    const gravado = pedidoGravado(fake)!;
    expect(gravado.rep_id).toBe(REP);
    expect(gravado.created_by).toBe('larissa');
    expect(gravado.discount_percent).toBe(5);
    expect(gravado.total).toBe(950);
    expect(gravado.status).toBe('pending_approval');
    expect(gravado.import_source).toBe('planilha');
    // O Vendido só congela quando a Larissa APROVA — na fila ainda não há foto.
    const foto = fake.gravacoes.find((g) => g.tabela === 'order_originals' && g.operacao === 'insert');
    expect(foto).toBeUndefined();
  });
});

describe('em nome de alguém que não é representante', () => {
  let app: FastifyInstance;
  let fake: ReturnType<typeof criarSupabaseFake>;

  beforeAll(async () => {
    vi.resetModules();
    ({ app, fake } = await subir('admin'));
  });
  afterAll(async () => {
    await app?.close();
  });

  it('recusa com 400 e não grava nada', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/orders',
      headers: { authorization: `Bearer ${TOKEN_LARISSA}` },
      payload: PEDIDO_ESCRITO,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('REP_INVALIDO');
    expect(pedidoGravado(fake)).toBeUndefined();
  });
});
