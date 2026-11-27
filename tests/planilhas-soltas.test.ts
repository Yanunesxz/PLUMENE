import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import type { OrderWithItems } from '../packages/shared/src/index.js';

/**
 * Pedido que passa de 32 linhas sai em várias planilhas — e cada uma é
 * entregue SOLTA, com o número do pedido no nome. Até 27/11/2026 elas iam num
 * "pedidos-control-<dia>.zip": o Yan exportou o #14884 (44 linhas, 2
 * planilhas) e reclamou "veio em .zip" — o pacote nem tinha o número do
 * pedido no nome, e precisava ser extraído antes de importar no Control.
 */

const MODELO = path.resolve(__dirname, '../apps/web/public/modelos/pedido-cs-1.xlsx');

/** 20 referências, cada uma com M e EG: 20 linhas base + 20 PLUS = 40 linhas. */
const REFS = Array.from({ length: 20 }, (_, i) => String(1100 + i));

const PEDIDO = {
  id: 'o-planilhas-soltas',
  order_number: 14884,
  created_at: '2026-11-27T13:17:25Z',
  notes: null,
  rep_id: 'rep-1',
  customer_id: null,
  discount_percent: 0,
  items: REFS.flatMap((ref) => [
    { product_id: `p${ref}`, variant_id: `v${ref}m`, quantity: 2, unit_price: 30 },
    { product_id: `p${ref}`, variant_id: `v${ref}eg`, quantity: 1, unit_price: 33 },
  ]),
} as unknown as OrderWithItems;

const CONTEXTO = {
  skuDoProduto: new Map(REFS.map((ref) => [`p${ref}`, ref])),
  tamanhoDaVariante: new Map(
    REFS.flatMap((ref) => [
      [`v${ref}m`, 'M'],
      [`v${ref}eg`, 'EG'],
    ]),
  ),
  tabelaDoPedido: () => 1 as const,
};

const NOMES = ['pedido-14884-tabela-1-parte-1-de-2.xlsx', 'pedido-14884-tabela-1-parte-2-de-2.xlsx'];

function modeloDoDisco() {
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(readFileSync(MODELO))));
}

/** O que o navegador baixaria pelo `<a download>`, na ordem. */
function downloadsDoNavegador(): string[] {
  const baixados: string[] = [];
  vi.stubGlobal('document', {
    body: { appendChild: () => undefined },
    createElement: () => {
      const link = { href: '', download: '', click: () => baixados.push(link.download), remove: () => undefined };
      return link;
    },
  });
  return baixados;
}

/** Cada planilha entregue é um .xlsx de verdade, não um pacote de planilhas. */
async function ehUmFormulario(arquivo: Blob): Promise<boolean> {
  const partes = unzipSync(new Uint8Array(await arquivo.arrayBuffer()));
  return 'xl/worksheets/sheet1.xml' in partes && !Object.keys(partes).some((p) => p.endsWith('.xlsx'));
}

describe('pedido com mais de 32 linhas: as planilhas saem soltas, sem .zip', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('no celular: uma folha de compartilhamento com as duas planilhas, cada uma com o número do pedido', async () => {
    modeloDoDisco();
    const compartilhados: File[][] = [];
    vi.stubGlobal('navigator', {
      canShare: () => true,
      share: async ({ files }: { files: File[] }) => {
        compartilhados.push(files);
      },
    });
    const baixados = downloadsDoNavegador();

    const { exportarPedidosParaControl } = await import('../apps/web/src/lib/exportOrders.js');
    const resultado = await exportarPedidosParaControl([PEDIDO], CONTEXTO);

    expect(resultado.cancelado).toBe(false);
    expect(resultado.arquivos).toBe(2);
    expect(resultado.planilhas.map((p) => p.nome)).toEqual(NOMES);
    expect(compartilhados).toHaveLength(1);
    expect(compartilhados[0]!.map((f) => f.name)).toEqual(NOMES);
    for (const arquivo of compartilhados[0]!) expect(await ehUmFormulario(arquivo)).toBe(true);
    expect(baixados).toEqual([]);
  });

  it('no computador: dois downloads .xlsx, nenhum .zip', async () => {
    modeloDoDisco();
    vi.stubGlobal('navigator', {});
    const baixados = downloadsDoNavegador();

    const { exportarPedidosParaControl } = await import('../apps/web/src/lib/exportOrders.js');
    const resultado = await exportarPedidosParaControl([PEDIDO], CONTEXTO);

    expect(resultado.cancelado).toBe(false);
    expect(baixados).toEqual(NOMES);
    expect(baixados.some((nome) => nome.endsWith('.zip'))).toBe(false);
  });

  it('fechou a folha de compartilhamento: nada é baixado escondido', async () => {
    modeloDoDisco();
    vi.stubGlobal('navigator', {
      canShare: () => true,
      share: async () => {
        throw new DOMException('fechou', 'AbortError');
      },
    });
    const baixados = downloadsDoNavegador();

    const { exportarPedidosParaControl } = await import('../apps/web/src/lib/exportOrders.js');
    const resultado = await exportarPedidosParaControl([PEDIDO], CONTEXTO);

    expect(resultado.cancelado).toBe(true);
    expect(baixados).toEqual([]);
  });

  it('o botão de cada planilha na lista entrega só aquela', async () => {
    modeloDoDisco();
    vi.stubGlobal('navigator', {});
    downloadsDoNavegador();
    const { exportarPedidosParaControl, baixarPlanilha } = await import('../apps/web/src/lib/exportOrders.js');
    const { planilhas } = await exportarPedidosParaControl([PEDIDO], CONTEXTO);

    const baixados = downloadsDoNavegador();
    await baixarPlanilha(planilhas[1]!);
    expect(baixados).toEqual([NOMES[1]]);
  });

  it('a tela não fala mais em extrair .zip', () => {
    const tela = readFileSync(
      path.resolve(__dirname, '../apps/web/src/modules/pedidos/PaginaPedidos.tsx'),
      'utf8',
    );
    expect(tela).not.toMatch(/Extraia o \.zip/);
    expect(tela).toMatch(/baixarPlanilha\(planilha\)/);
  });
});
