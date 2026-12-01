import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { CustomerListItem, PaymentCondition, ProductWithPrice } from '@csb/shared';
import { montarLinhas, type ItemParaPlanilha } from '../apps/web/src/lib/planilha/linhas.js';
import { preencherModelo } from '../apps/web/src/lib/planilha/modeloOficial.js';
import { lerPlanilhaDoPedido, PlanilhaNaoReconhecida } from '../apps/web/src/lib/planilha/leitura.js';
import {
  acharClienteDaPlanilha,
  acharCondicaoDaPlanilha,
  juntarPlanilhas,
  montarItensDaPlanilha,
  PlanilhasDeClientesDiferentes,
} from '../apps/web/src/lib/planilha/importacao.js';

/**
 * A importação de pedido pela planilha (01/12/2026): o caminho de volta da
 * exportação. O teste que mais importa é a IDA E VOLTA — o que o app exporta
 * para o Control tem de voltar como o mesmo pedido —, porque é o mesmo
 * formulário dos dois lados e um mapa de células trocado só apareceria no
 * celular do representante.
 */

const MODELO = readFileSync(path.resolve(__dirname, '../apps/web/public/modelos/pedido-cs-1.xlsx'));

const item = (sku: string, size: string, quantity: number, unit_price = 43.9, observacao?: string): ItemParaPlanilha => ({
  sku,
  size,
  quantity,
  unit_price,
  observacao,
});

function exportar(itens: ItemParaPlanilha[], extras: Partial<Parameters<typeof preencherModelo>[1]> = {}) {
  const { linhas } = montarLinhas(itens);
  return preencherModelo(MODELO, { linhas, ...extras }).arquivo;
}

/** Troca o conteúdo cru de uma célula do sheet1 — para simular quem preencheu no Excel. */
function trocarCelula(arquivo: Uint8Array, referencia: string, conteudo: string): Uint8Array {
  const partes = unzipSync(arquivo);
  const xml = strFromU8(partes['xl/worksheets/sheet1.xml']!);
  const padrao = new RegExp(`<c\\s+r="${referencia}"([^>]*?)(?:\\/>|>[\\s\\S]*?<\\/c>)`);
  if (!padrao.test(xml)) throw new Error(`célula ${referencia} não existe no modelo`);
  const novo = xml.replace(padrao, (_, atributos: string) => {
    const semTipo = atributos.replace(/\st="[^"]*"/g, '');
    return conteudo.startsWith('t=')
      ? `<c r="${referencia}"${semTipo} ${conteudo.split('|')[0]}>${conteudo.split('|')[1]}</c>`
      : `<c r="${referencia}"${semTipo}>${conteudo}</c>`;
  });
  partes['xl/worksheets/sheet1.xml'] = strToU8(novo);
  return zipSync(partes);
}

const variante = (id: string, size: string) => ({ id, size, in_stock: true });

const produto = (sku: string, sizes: string[], extra: Partial<ProductWithPrice> = {}): ProductWithPrice => ({
  id: `p-${sku}`,
  sku,
  name: `Pijama ${sku}`,
  collection: null,
  brand: null,
  image_url: `https://fotos/${sku}.jpg`,
  variant_group: null,
  color_name: null,
  color_hex: null,
  active: true,
  price: 43.9,
  price_larger: 53.9,
  variants: sizes.map((s) => variante(`v-${sku}-${s}`, s)),
  ...extra,
});

const CATALOGO: ProductWithPrice[] = [
  produto('0130', ['PP', 'P', 'M', 'G', 'GG', '48', '50', '52', '54']),
  produto('2130', ['P', 'M', 'G', 'GG', 'EG']),
  produto('0080', ['02', '04', '06', '08', '10', '12', '14', '16'], { price: 30, price_larger: null }),
  produto('0015', ['P', 'M', 'G', 'GG'], {
    colors: [
      { codigo: '01', nome: 'azul', hex: '#00f', variadas: false },
      { codigo: '02', nome: 'pink', hex: '#f0f', variadas: false },
      { codigo: '03', nome: 'Variadas', hex: null, variadas: true },
    ],
  }),
  produto('0999', ['P', 'M'], { active: false }),
];

describe('ida e volta: o que o app exporta volta como o mesmo pedido', () => {
  const arquivo = exportar(
    [
      item('0130', 'M', 3),
      item('0130', '48', 2, 53.9),
      item('2130', 'P', 1),
      item('2130', 'EG', 4, 53.9),
      item('0080', '02', 5, 30),
      item('0080', '12', 6, 30),
    ],
    {
      numeroDoPedido: '14884',
      data: '27/11/2026',
      cliente: {
        razaoSocial: 'LOJA DA MARIA LTDA',
        nomeFantasia: 'Maria Modas',
        cnpj: '01.234.567/0001-89',
        whatsapp: '(32) 99999-0000',
        email: 'maria@loja.com',
        endereco: 'Rua A, 10 - Centro',
      },
      condicaoDePagamento: '30/60/90 DIAS',
      descontoPercentual: 7.5,
      observacao: 'PÁGINA 01. Entregar até dia 10\nBoleto em nome da filial',
    },
  );

  const folha = lerPlanilhaDoPedido(arquivo);

  it('lê o cabeçalho nas mesmas células em que a exportação escreve', () => {
    expect(folha.cabecalho).toMatchObject({
      numeroDoPedido: '14884',
      data: '27/11/2026',
      razaoSocial: 'LOJA DA MARIA LTDA',
      nomeFantasia: 'Maria Modas',
      cnpj: '01.234.567/0001-89',
      whatsapp: '(32) 99999-0000',
      email: 'maria@loja.com',
      endereco: 'Rua A, 10 - Centro',
      condicaoDePagamento: '30/60/90 DIAS',
    });
  });

  it('lê o desconto da FRAÇÃO do DESC % de volta em percentual', () => {
    expect(folha.descontoPercentual).toBe(7.5);
  });

  it('tira a marca de página do rodapé e guarda o recado com as quebras de linha', () => {
    expect(folha.pagina).toBe(1);
    expect(folha.observacao).toBe('Entregar até dia 10\nBoleto em nome da filial');
  });

  it('lê a grade: a linha base, a PLUS logo abaixo, o infantil e o juvenil', () => {
    expect(folha.linhas.map((l) => [l.ref, l.quantidades, l.pecas])).toEqual([
      ['0130', { N: 3 }, 3],
      ['0130 PLUS', { Q: 2 }, 2],
      ['2130', { M: 1 }, 1],
      ['2130 PLUS', { Q: 4 }, 4],
      ['0080', { M: 5 }, 5],
      ['0080', { V: 6 }, 6],
    ]);
    expect(folha.totalDePecas).toBe(21);
  });

  it('remonta os itens: a PLUS volta para o mesmo produto, e a coluna vira o tamanho do produto', () => {
    const { itens, avisos, pecasFora } = montarItensDaPlanilha(folha.linhas, CATALOGO);
    expect(avisos).toEqual([]);
    expect(pecasFora).toBe(0);
    expect(itens.map((i) => [i.sku, i.size, i.quantity, i.variant_id])).toEqual([
      ['0130', 'M', 3, 'v-0130-M'],
      ['0130', '48', 2, 'v-0130-48'],
      ['2130', 'P', 1, 'v-2130-P'],
      ['2130', 'EG', 4, 'v-2130-EG'],
      ['0080', '02', 5, 'v-0080-02'],
      ['0080', '12', 6, 'v-0080-12'],
    ]);
  });

  it('o preço é o do APP (faixa maior incluída), não o da planilha', () => {
    const { itens } = montarItensDaPlanilha(folha.linhas, CATALOGO);
    expect(itens.find((i) => i.size === 'M')!.unit_price).toBe(43.9);
    expect(itens.find((i) => i.size === 'EG')!.unit_price).toBe(53.9);
    expect(itens.find((i) => i.size === '48')!.unit_price).toBe(53.9);
  });
});

describe('cores na coluna OBSERVAÇÃO', () => {
  it('"Cor 2" (o número que a exportação escreve) escolhe a bolinha 02', () => {
    const folha = lerPlanilhaDoPedido(exportar([item('0015', 'M', 3, 43.9, 'Cor 2')]));
    const { itens, linhasDeCor } = montarItensDaPlanilha(folha.linhas, CATALOGO);
    expect(itens).toMatchObject([{ sku: '0015', size: 'M', quantity: 3, color_code: '02', color_name: 'pink' }]);
    expect(linhasDeCor).toEqual([]);
  });

  it('o nome da cor também casa, sem diferença de maiúscula e acento', () => {
    const folha = lerPlanilhaDoPedido(exportar([item('0015', 'G', 2, 43.9, 'AZUL')]));
    const { itens } = montarItensDaPlanilha(folha.linhas, CATALOGO);
    expect(itens[0]).toMatchObject({ color_code: '01', color_name: 'azul' });
  });

  it('cores por tamanho ("3M Cor 2 / 2G Cor 1") repartem a grade', () => {
    const folha = lerPlanilhaDoPedido(
      exportar([item('0015', 'M', 3, 43.9, '3M Cor 2 / 2G Cor 1'), item('0015', 'G', 2, 43.9)]),
    );
    const { itens } = montarItensDaPlanilha(folha.linhas, CATALOGO);
    expect(itens.map((i) => [i.size, i.quantity, i.color_code])).toEqual([
      ['M', 3, '02'],
      ['G', 2, '01'],
    ]);
  });

  it('"Variado" é sortido: nenhuma cor', () => {
    const folha = lerPlanilhaDoPedido(exportar([item('0130', 'P', 2, 43.9, 'Variado')]));
    const { itens, linhasDeCor, avisos } = montarItensDaPlanilha(folha.linhas, CATALOGO);
    expect(itens[0]).toMatchObject({ color_code: null, color_name: null });
    expect(linhasDeCor).toEqual([]);
    expect(avisos).toEqual([]);
  });

  it('cor sem bolinha vai para as observações no formato das notas, e avisa uma vez só', () => {
    const folha = lerPlanilhaDoPedido(
      exportar([item('0130', 'M', 3, 43.9, 'vinho'), item('0130', '48', 1, 53.9, 'vinho')]),
    );
    const { itens, linhasDeCor, avisos } = montarItensDaPlanilha(folha.linhas, CATALOGO);
    expect(itens.every((i) => i.color_code === null)).toBe(true);
    expect(linhasDeCor).toEqual(['0130 3M vinho', '0130 148 vinho']);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toContain('0130: vinho');
  });
});

describe('o que não casa não some calado', () => {
  it('referência fora do catálogo e peça que saiu da coleção viram aviso e contam como fora', () => {
    const folha = lerPlanilhaDoPedido(exportar([item('7777', 'M', 2), item('0999', 'P', 3), item('0130', 'P', 1)]));
    const { itens, avisos, pecasFora } = montarItensDaPlanilha(folha.linhas, CATALOGO);
    expect(itens).toHaveLength(1);
    expect(pecasFora).toBe(5);
    expect(avisos.join('\n')).toMatch(/7777.*não encontrada/);
    expect(avisos.join('\n')).toMatch(/0999.*não está mais no catálogo/);
  });

  it('tamanho que o produto não tem é aviso com a coluna da planilha', () => {
    // 2130 não tem PP: a coluna L fica sem tamanho.
    const folha = lerPlanilhaDoPedido(exportar([item('2130', 'PP', 2)]));
    const { itens, avisos, pecasFora } = montarItensDaPlanilha(folha.linhas, CATALOGO);
    expect(itens).toEqual([]);
    expect(pecasFora).toBe(2);
    expect(avisos[0]).toContain('coluna L (PP/36)');
  });
});

describe('planilha preenchida à mão no Excel', () => {
  it('aceita referência em número, quantidade em texto e DESC % digitado como 10', () => {
    let arquivo = exportar([item('0130', 'M', 1)]);
    arquivo = trocarCelula(arquivo, 'A13', '<v>130</v>');
    arquivo = trocarCelula(arquivo, 'N13', 't="inlineStr"|<is><t>4</t></is>');
    arquivo = trocarCelula(arquivo, 'AB46', '<v>10</v>');
    // CNPJ digitado como número: o Excel come o zero da frente.
    arquivo = trocarCelula(arquivo, 'C7', '<v>1234567000189</v>');
    const folha = lerPlanilhaDoPedido(arquivo);
    expect(folha.linhas).toMatchObject([{ ref: '130', quantidades: { N: 4 }, pecas: 4 }]);
    expect(folha.descontoPercentual).toBe(10);
    expect(folha.cabecalho.cnpj).toBe('1234567000189');
    const { itens } = montarItensDaPlanilha(folha.linhas, CATALOGO);
    expect(itens).toMatchObject([{ sku: '0130', size: 'M', quantity: 4 }]);
  });

  it('quantidade quebrada e peça sem referência viram aviso da leitura', () => {
    let arquivo = exportar([item('0130', 'M', 1)]);
    arquivo = trocarCelula(arquivo, 'O13', '<v>2.5</v>');
    arquivo = trocarCelula(arquivo, 'N14', '<v>3</v>');
    const folha = lerPlanilhaDoPedido(arquivo);
    expect(folha.avisos.join('\n')).toMatch(/2\.5.*coluna O/);
    expect(folha.avisos.join('\n')).toMatch(/Linha 14: tem 3 peça\(s\) mas não tem referência/);
  });

  it('a data digitada como data do Excel vira dd/mm/aaaa', () => {
    const arquivo = trocarCelula(exportar([item('0130', 'M', 1)]), 'B2', '<v>46357</v>');
    expect(lerPlanilhaDoPedido(arquivo).cabecalho.data).toBe('01/12/2026');
  });

  it('o modelo vazio não tem peça nenhuma (não inventa linha da sujeira do modelo)', () => {
    const folha = lerPlanilhaDoPedido(MODELO);
    expect(folha.linhas).toEqual([]);
    expect(folha.descontoPercentual).toBeNull();
  });
});

describe('arquivo que não é o formulário', () => {
  it('recusa o que não é .xlsx', () => {
    expect(() => lerPlanilhaDoPedido(strToU8('não sou planilha'))).toThrow(PlanilhaNaoReconhecida);
  });

  it('recusa .xlsx sem a grade do pedido', () => {
    const outro = trocarCelula(trocarCelula(MODELO, 'A12', 't="inlineStr"|<is><t>NOME</t></is>'), 'Z12', '<v>1</v>');
    expect(() => lerPlanilhaDoPedido(outro)).toThrow(/formulário de pedido/);
  });
});

describe('pedido em várias planilhas', () => {
  const parte = (pagina: number, sku: string, cliente = '01.234.567/0001-89') => ({
    nome: `pedido-14884-parte-${pagina}.xlsx`,
    folha: lerPlanilhaDoPedido(
      exportar([item(sku, 'M', pagina)], {
        cliente: { razaoSocial: 'LOJA DA MARIA LTDA', cnpj: cliente },
        observacao: pagina === 1 ? 'PÁGINA 01. Recado' : `PÁGINA 0${pagina}.`,
        descontoPercentual: 5,
      }),
    ),
  });

  it('junta as partes na ordem da página, com o rodapé da primeira', () => {
    const pedido = juntarPlanilhas([parte(2, '2130'), parte(1, '0130')]);
    expect(pedido.linhas.map((l) => l.ref)).toEqual(['0130', '2130']);
    expect(pedido.observacao).toBe('Recado');
    expect(pedido.descontoPercentual).toBe(5);
    expect(pedido.pecas).toBe(3);
  });

  it('recusa juntar planilhas de clientes diferentes', () => {
    expect(() => juntarPlanilhas([parte(1, '0130'), parte(2, '2130', '99.999.999/0001-99')])).toThrow(
      PlanilhasDeClientesDiferentes,
    );
  });
});

describe('o cliente da planilha na carteira', () => {
  const cliente = (id: string, name: string, cnpj: string | null, extra: Partial<CustomerListItem> = {}) =>
    ({ id, name, trade_name: null, cnpj, ...extra }) as CustomerListItem;
  const carteira = [
    cliente('c1', 'LOJA DA MARIA LTDA', '01.234.567/0001-89', { trade_name: 'Maria Modas' }),
    cliente('c2', 'BOUTIQUE JOANA', '98765432100'),
  ];

  it('acha pelo CNPJ, mesmo com o zero da frente comido pelo Excel', () => {
    expect(acharClienteDaPlanilha({ cnpj: '1234567000189' }, carteira)).toMatchObject({
      cliente: { id: 'c1' },
      por: 'documento',
    });
  });

  it('sem documento, acha pela razão social ou pelo nome fantasia', () => {
    expect(acharClienteDaPlanilha({ nomeFantasia: 'maria modas' }, carteira)).toMatchObject({
      cliente: { id: 'c1' },
      por: 'nome',
    });
  });

  it('CNPJ fora da carteira não casa por nome parecido: a pessoa escolhe', () => {
    expect(acharClienteDaPlanilha({ cnpj: '11.111.111/0001-11', razaoSocial: 'OUTRA LOJA' }, carteira)).toMatchObject({
      cliente: null,
      documento: '11111111000111',
    });
  });
});

describe('o COND PGTO da planilha nas condições do Control', () => {
  const condicao = (id: string, code: number, description: string) =>
    ({ id, code, description, active: true }) as PaymentCondition;
  const condicoes = [
    condicao('a', 1, 'A VISTA'),
    condicao('b', 12, '30/60/90 DIAS'),
    condicao('c', 30, '30 DIAS'),
    condicao('d', 7, '28/56 DIAS'),
  ];

  it('a descrição exata, como a exportação escreve', () => {
    expect(acharCondicaoDaPlanilha('30/60/90 DIAS', condicoes)?.id).toBe('b');
    expect(acharCondicaoDaPlanilha('À vista', condicoes)?.id).toBe('a');
  });

  it('os prazos do jeito de quem escreve à mão', () => {
    expect(acharCondicaoDaPlanilha('30 60 90', condicoes)?.id).toBe('b');
    expect(acharCondicaoDaPlanilha('30', condicoes)?.id).toBe('c');
  });

  it('sem casamento único, nada — a pessoa escolhe', () => {
    expect(acharCondicaoDaPlanilha('45 DIAS', condicoes)).toBeNull();
    expect(acharCondicaoDaPlanilha('', condicoes)).toBeNull();
  });
});

describe('a aba Importar pedido', () => {
  it('está no menu do representante (e da venda interna), logo depois de Pedidos', async () => {
    const { navItemsForRole } = await import('../apps/web/src/components/layout/navItems.js');
    for (const vendaInterna of [false, true]) {
      const rotas = navItemsForRole('rep', null, vendaInterna).map((i) => i.to);
      expect(rotas[rotas.indexOf('/orders') + 1]).toBe('/importar-pedido');
    }
  });

  it('não entra no menu de quem não monta pedido, nem no da loja', async () => {
    const { navItemsForRole } = await import('../apps/web/src/components/layout/navItems.js');
    for (const papel of ['store', 'visualizador', 'relacionamento'] as const) {
      expect(navItemsForRole(papel).map((i) => i.to)).not.toContain('/importar-pedido');
    }
  });
});

describe('o botão Importar na lista de Pedidos', () => {
  const ler = (rel: string) => readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
  const papeis = (trecho: string | undefined) =>
    [...(trecho ?? '').matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort();

  it('leva a /importar-pedido e aparece para os MESMOS papéis da rota', () => {
    const lista = ler('apps/web/src/modules/pedidos/PaginaPedidos.tsx');
    const rota = ler('apps/web/src/router/index.tsx');
    expect(lista).toMatch(/podeImportar && \([\s\S]{0,80}to="\/importar-pedido"/);
    const daLista = papeis(lista.match(/const podeImportar = \[([^\]]*)\]/)?.[1]);
    const daRota = papeis(rota.match(/path: 'importar-pedido',\s*element: <PrivateRoute roles=\{\[([^\]]*)\]/)?.[1]);
    expect(daLista).toEqual(['admin', 'financeiro', 'manager', 'rep', 'sac']);
    expect(daLista).toEqual(daRota);
  });
});
