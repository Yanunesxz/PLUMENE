/**
 * Carimba como FATURADOS os pedidos da planilha de faturamento que sai do
 * Control ("Faturamento Corpo Sensual <Mês> <Ano>.xlsx").
 *
 * Nasceu em 01/12/2026 com a planilha de novembro (Yan): "esses são os pedidos
 * que foram faturados no mês, conseguimos fazer a relação e lançar no app?".
 * Enquanto a API do Control não existe (canal_faturamento='manual'), essa
 * planilha é a fonte do faturado.
 *
 * A planilha tem, na primeira aba, as colunas: CLIENTE (código no Control),
 * TITULO (nome), Cod Pedido (CS17508 / SX17511), Data Faturamento, Valor
 * Pedido, REPRESENTANTE, MARCA. A linha de total no fim (sem pedido) é ignorada.
 *
 * Regras combinadas com o Yan:
 *   - Casa pelo número do Control (`orders.erp_order_id`). Pedido que não
 *     existe no app foi feito direto no Control: fica de fora (sem peças, não
 *     há o que lançar).
 *   - O número só vale se o CLIENTE bate (código do Control igual ao
 *     `customers.erp_id`; sem código, todas as palavras do nome menor no
 *     outro). Número digitado errado no lançamento aponta para pedido de outra
 *     loja — esse NÃO é carimbado e sai no relatório para o financeiro corrigir.
 *   - Pedido da planilha que NÃO existe no app, mas cujo cliente tem pedido
 *     lançado e sem carimbo, sai no topo como "número digitado errado?" (em
 *     novembro/2026 eram 4: CS1746 no lugar de CS17463, CS17578 no lugar de
 *     CS17558...). Não carimba: corrige-se o número no pedido e roda de novo.
 *     Vale o número da PLANILHA (Yan, 01/12/2026).
 *   - Idem quando o cliente tem pedido JÁ faturado na tela sem número (a
 *     venda interna carimba sem número e sem valor): sai no topo para dar o
 *     número e o valor ao pedido.
 *   - Data do carimbo = "Data Faturamento" da planilha (é a data real da nota;
 *     a planilha "de novembro" trazia a maioria em outubro). `--data` força
 *     uma data só para todos.
 *   - "Valor Pedido" vira `invoiced_total` (027). Pedido JÁ faturado ganha só
 *     o valor, e só se estiver vazio; a data dele não muda.
 *   - Faz o que o botão faz: foto do original (044), última compra do cliente
 *     só para frente, cliente inativo (052) que comprou volta à régua, rastro
 *     em order_erp_events (048) com origem 'script'. NÃO manda push para o
 *     representante (seriam dezenas de avisos de uma vez, de notas antigas).
 *   - Recusa rodar com canal_faturamento='api' (segundo escritor do carimbo).
 *
 * Uso (sem --aplicar é ENSAIO: lê, cruza e escreve o relatório, sem gravar):
 *   node _tools/faturar-pela-planilha.mjs --empresa=<uuid> --planilha "C:\...\Faturamento.xlsx"
 *   node _tools/faturar-pela-planilha.mjs --empresa=<uuid> --planilha "..." --aplicar
 * Opções:
 *   --relatorio "C:\...\Relacao.xlsx"  onde salvar a relação (padrão: ao lado
 *                                      da planilha, "Relacao - <nome>.xlsx")
 *   --data AAAA-MM-DD                  uma data só para todos os carimbos
 *   --aba 2  (ou --aba "Planilha2")    qual aba ler (padrão: a primeira)
 *   --forcar CS17678,CS17578           carimba mesmo com cliente diferente
 *                                      (só depois de conferir pedido a pedido)
 *
 * O console mostra só números de pedido e contagens; nomes e valores ficam no
 * relatório, que é arquivo local.
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const RAIZ = path.resolve(import.meta.dirname, '..');
const requireApi = createRequire(pathToFileURL(path.join(RAIZ, 'apps/api/package.json')));
const requireWeb = createRequire(pathToFileURL(path.join(RAIZ, 'apps/web/package.json')));
const { createClient } = requireApi('@supabase/supabase-js');
const XLSX = requireWeb('xlsx');

/** `--nome=valor` ou `--nome valor`. */
const arg = (nome) => {
  const comIgual = process.argv.find((a) => a.startsWith(`--${nome}=`));
  if (comIgual) return comIgual.slice(nome.length + 3).trim() || null;
  const i = process.argv.indexOf(`--${nome}`);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
};
const APLICAR = process.argv.includes('--aplicar');
const EMPRESA = arg('empresa');
const PLANILHA = arg('planilha');
const DATA_UNICA = arg('data');
const ABA = arg('aba');
const FORCAR = new Set((arg('forcar') ?? '').split(',').map((v) => normNumero(v)).filter(Boolean));
const POR_NOME = `Planilha de faturamento ${PLANILHA ? path.basename(PLANILHA) : ''}`.trim().slice(0, 120);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (!EMPRESA || !UUID.test(EMPRESA)) {
  console.error('Falta --empresa=<uuid> (a empresa dos pedidos; o banco pode ter mais de uma).');
  process.exit(1);
}
if (!PLANILHA || !existsSync(PLANILHA)) {
  console.error('Falta --planilha "caminho do .xlsx" (ou o arquivo não existe).');
  process.exit(1);
}
if (DATA_UNICA && !/^\d{4}-\d{2}-\d{2}$/.test(DATA_UNICA)) {
  console.error('--data precisa ser AAAA-MM-DD.');
  process.exit(1);
}
const RELATORIO = arg('relatorio')
  ?? path.join(path.dirname(PLANILHA), `Relacao - ${path.basename(PLANILHA).replace(/\.xlsx?$/i, '')}.xlsx`);

const env = {};
for (const l of readFileSync(path.join(RAIZ, 'apps/api/.env'), 'utf8').split(/\r?\n/)) {
  const m = l.match(/^([A-Z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}
const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const STATUS_FATURAVEIS = new Set(['approved', 'sent_erp']);
const agoraIso = () => new Date().toISOString();
/** O mesmo `normalizarNumeroErp` do @csb/shared. */
function normNumero(v) {
  return String(v ?? '').toUpperCase().replace(/[\s.\-/]/g, '');
}
const semZeros = (v) => String(v ?? '').replace(/\D/g, '').replace(/^0+/, '');

// ─── O cliente bate? ─────────────────────────────────────────────────────────
// Nome do Control e do app quase nunca são iguais letra a letra ("MARLENE DE
// SOUZA" × "Marlene de Souza ME", CPF colado no fim, acento). Compara as
// palavras que sobram tirando sufixo de empresa, preposição e número.
//
// RIGOR (02/12/2026): a primeira versão aceitava metade das palavras em comum,
// e "FARINACIO CONFECCOES LTDA" passou por "ENCANTO CONFECCOES LTDA" — o
// CS17680 da Farinacio foi carimbado no pedido da Encanto. Agora: código do
// Control dos dois lados manda; sem código, TODAS as palavras do nome menor
// (pelo menos duas) precisam estar no outro. Na dúvida o pedido sai para
// conferir — carimbar errado custa mais que perguntar.
const PALAVRAS_VAZIAS = new Set([
  'DE', 'DA', 'DO', 'DAS', 'DOS', 'E', 'LTDA', 'ME', 'EPP', 'EIRELI', 'MEI', 'CIA', 'CPF', 'CNPJ', 'SA', 'MICRO', 'EMPRESA',
]);
const palavras = (s) => new Set(
  String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    .replace(/[^A-Z ]/g, ' ').split(/\s+/).filter((p) => p.length > 1 && !PALAVRAS_VAZIAS.has(p)),
);
/** A linha da planilha `p` é do cliente `c` do app? */
function mesmoCliente(p, c) {
  if (!c) return false;
  const cod = semZeros(c.erp_id);
  if (p.cliente_cod && cod) return p.cliente_cod === cod;
  return [c.name, c.trade_name].some((nome) => {
    const pa = palavras(p.cliente);
    const pb = palavras(nome);
    const [menor, maior] = pa.size <= pb.size ? [pa, pb] : [pb, pa];
    return menor.size >= 2 && [...menor].every((w) => maior.has(w));
  });
}

// ─── A planilha ──────────────────────────────────────────────────────────────
function lerPlanilha(arquivo) {
  const wb = XLSX.read(readFileSync(arquivo));
  // A planilha de novembro/2026 veio com DUAS abas: a 1ª repetia o mês
  // anterior e o mês certo estava na 2ª. `--aba` escolhe (número ou nome);
  // sem ela vale a 1ª, e havendo mais de uma o script avisa.
  let nomeDaAba = wb.SheetNames[0];
  if (ABA) {
    nomeDaAba = /^\d+$/.test(ABA) ? wb.SheetNames[Number(ABA) - 1] : wb.SheetNames.find((n) => n === ABA);
    if (!nomeDaAba) throw new Error(`Não achei a aba "${ABA}". Abas: ${wb.SheetNames.join(', ')}`);
  } else if (wb.SheetNames.length > 1) {
    console.log(`⚠️  A planilha tem ${wb.SheetNames.length} abas (${wb.SheetNames.join(', ')}); lendo "${nomeDaAba}". Use --aba para outra.\n`);
  }
  console.log(`Aba: ${nomeDaAba}`);
  const linhas = XLSX.utils.sheet_to_json(wb.Sheets[nomeDaAba], { header: 1, raw: true, defval: null });
  const chave = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
  const iCab = linhas.findIndex((l) => l.some((c) => chave(c) === 'COD PEDIDO'));
  if (iCab < 0) throw new Error('Não achei a coluna "Cod Pedido" na primeira aba.');
  const cab = linhas[iCab].map(chave);
  const col = (nome) => {
    const i = cab.indexOf(nome);
    if (i < 0) throw new Error(`Não achei a coluna "${nome}" na planilha.`);
    return i;
  };
  const c = {
    cliente: col('CLIENTE'), titulo: col('TITULO'), pedido: col('COD PEDIDO'),
    data: col('DATA FATURAMENTO'), valor: col('VALOR PEDIDO'), rep: col('REPRESENTANTE'),
  };
  const dois = (n) => String(n).padStart(2, '0');
  const dia = (v) => {
    // Data do Excel chega como número de série; lido pelo código de data, sem
    // passar por Date — fuso nenhum troca o dia.
    if (typeof v === 'number') {
      const d = XLSX.SSF.parse_date_code(v);
      return d ? `${d.y}-${dois(d.m)}-${dois(d.d)}` : null;
    }
    const m = String(v ?? '').match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
  };
  return linhas.slice(iCab + 1)
    .filter((l) => l[c.pedido])
    .map((l) => ({
      pedido: normNumero(l[c.pedido]),
      cliente_cod: semZeros(l[c.cliente]),
      cliente: String(l[c.titulo] ?? '').trim(),
      data: dia(l[c.data]),
      valor: Math.round(Number(l[c.valor]) * 100) / 100,
      rep: String(l[c.rep] ?? '').trim(),
    }));
}

// ─── Leituras do banco ───────────────────────────────────────────────────────
const temTabela = async (tabela, coluna) => !(await db.from(tabela).select(coluna).limit(1)).error;

const { data: empresa, error: erroEmpresa } = await db.from('companies').select('id').eq('id', EMPRESA).maybeSingle();
if (erroEmpresa || !empresa) {
  console.error(`❌ Empresa não encontrada neste banco${erroEmpresa ? ` (${erroEmpresa.message})` : ''}.`);
  process.exit(1);
}
const { data: canal, error: erroCanal } = await db.from('companies').select('canal_faturamento').eq('id', EMPRESA).maybeSingle();
if (erroCanal) {
  const semColuna = erroCanal.code === '42703' || erroCanal.code === 'PGRST204'
    || /does not exist|schema cache/i.test(erroCanal.message ?? '');
  if (!semColuna) {
    console.error(`❌ Falha ao ler o canal do faturamento: ${erroCanal.message}`);
    process.exit(1);
  }
} else if (canal?.canal_faturamento === 'api') {
  console.error('❌ O faturamento desta empresa vem do Control pela API (canal_faturamento=api). Carimbo pela planilha recusado.');
  process.exit(1);
}

const temOriginais = await temTabela('order_originals', 'order_id');
const temEventos = await temTabela('order_erp_events', 'id');
const temValor = await temTabela('orders', 'invoiced_total');
const temInativoCliente = await temTabela('customers', 'inativo');
const temInativoPedido = await temTabela('orders', 'inactive');
const temUltimaCompra = await temTabela('customers', 'last_purchase_at');
if (!temValor) {
  console.error('❌ Sem a coluna invoiced_total (migração 027) não há onde gravar o valor faturado.');
  process.exit(1);
}

const planilha = lerPlanilha(PLANILHA);
console.log(`Planilha: ${planilha.length} pedido(s). ${APLICAR ? 'APLICANDO' : 'ENSAIO (nada será gravado)'}\n`);

// ─── Pedidos em aberto no app (para achar número digitado errado) ────────────
// Na planilha de novembro/2026, 4 pedidos "fora do app" eram pedidos do app
// com o número errado ("CS1746" no lugar de CS17463, 5 e 7 trocados...). O
// sinal é sempre o mesmo: a nota é de um cliente que tem pedido lançado e sem
// carimbo no app. O script só APONTA — quem confirma é o financeiro (ou o Yan),
// porque o mesmo cliente pode ter dois pedidos em aberto.
async function lerPedidosComCliente(filtrar) {
  const pedidos = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await filtrar(db.from('orders')
      .select('id, order_number, erp_order_id, status, total, customer_id, created_at, invoiced_at')
      .eq('company_id', EMPRESA))
      .order('order_number', { ascending: true })
      .range(de, de + 999);
    if (error) { console.error(`  (sem a busca de número errado: ${error.message})`); return []; }
    pedidos.push(...data);
    if (data.length < 1000) break;
  }
  const ids = [...new Set(pedidos.map((o) => o.customer_id).filter(Boolean))];
  const clientes = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('customers').select('id, erp_id, name, trade_name')
      .eq('company_id', EMPRESA).in('id', ids.slice(i, i + 200));
    for (const c of data ?? []) clientes.set(c.id, c);
  }
  return pedidos.map((o) => ({ ...o, cliente: clientes.get(o.customer_id) ?? null })).filter((o) => o.cliente);
}
const emAberto = await lerPedidosComCliente((q) => q
  .in('status', [...STATUS_FATURAVEIS]).or('invoiced.is.null,invoiced.eq.false'));
// Pedidos já FATURADOS na tela, mas sem número do Control. Em novembro/2026
// eram 17, quase todos da venda interna: a Simone carimba o pedido na hora, sem
// número e sem valor, e a nota aparece na planilha como "fora do app" — com o
// mesmo cliente e o mesmo valor. O script só aponta: dar o número (e o valor)
// ao pedido é decisão de quem confere. A faixa é mais estreita que a dos
// pedidos em aberto (valor de 80% a 125%, carimbo até 45 dias da nota): o
// "Cliente Varejo" é um cliente só para muitas vendas e casaria com tudo.
const faturadosSemNumero = await lerPedidosComCliente((q) => q
  .eq('invoiced', true).is('erp_order_id', null));
const faturadoSemNumeroDe = (p) => faturadosSemNumero.filter((o) => {
  if (!mesmoCliente(p, o.cliente)) return false;
  const total = Number(o.total);
  if (!(total > 0) || p.valor / total < 0.8 || p.valor / total > 1.25) return false;
  if (!p.data || !o.invoiced_at) return true;
  return Math.abs(Date.parse(p.data) - Date.parse(o.invoiced_at.slice(0, 10))) <= 45 * 864e5;
}).sort((a, b) => Math.abs(p.valor - Number(a.total)) - Math.abs(p.valor - Number(b.total)));
/**
 * Pedidos em aberto do mesmo cliente que podem ser a nota da linha: criados
 * até o dia da nota e com valor na mesma ordem de grandeza (o financeiro corta
 * peça, junta dois pedidos num só ou divide um em dois — por isso a faixa é
 * larga: de 40% a 250% do total montado).
 */
const suspeitosDe = (p) => emAberto.filter((o) => {
  if (!mesmoCliente(p, o.cliente)) return false;
  if (p.data && o.created_at && o.created_at.slice(0, 10) > p.data) return false;
  const total = Number(o.total);
  return total > 0 && p.valor / total >= 0.4 && p.valor / total <= 2.5;
});

async function registrarEvento(o, tipo, antes, depois) {
  if (!temEventos) return;
  const agora = agoraIso();
  const { error } = await db.from('order_erp_events').insert({
    company_id: EMPRESA, order_id: o.id, order_number: o.order_number ?? null,
    tipo, origem: 'script', por: null, por_nome: POR_NOME, motivo: null,
    antes, depois, created_at: agora, updated_at: agora,
  });
  if (error) console.error(`  #${o.order_number}: rastro ${tipo} não gravou (${error.message})`);
}

/** A foto do pedido antes do carimbo (044) — igual ao `guardarOriginal` da API. */
async function guardarOriginal(o) {
  if (!temOriginais || o.status === 'draft') return;
  const { data: existe } = await db.from('order_originals').select('order_id')
    .eq('order_id', o.id).eq('company_id', EMPRESA).maybeSingle();
  if (existe) return;
  let { data: pedido, error } = await db.from('orders')
    .select('*, items:order_items(*, product:products(sku, erp_id, name), variant:product_variants(size))')
    .eq('id', o.id).eq('company_id', EMPRESA).maybeSingle();
  if (error || !pedido) {
    ({ data: pedido } = await db.from('orders').select('*, items:order_items(*)')
      .eq('id', o.id).eq('company_id', EMPRESA).maybeSingle());
  }
  if (!pedido) return;
  const pecas = (pedido.items ?? []).reduce((s, i) => s + Number(i.quantity ?? 0), 0);
  const { error: erroFoto } = await db.from('order_originals').insert({
    order_id: o.id, company_id: EMPRESA, total: pedido.total ?? null, pecas,
    snapshot: pedido, motivo: 'faturamento', guardado_por: null,
  });
  if (erroFoto && erroFoto.code !== '23505') console.error(`  #${o.order_number}: foto do original não gravou (${erroFoto.message})`);
}

/** Igual ao `registrarCompraDoCliente` da API: só para frente. */
async function registrarCompraDoCliente(customer_id, dia) {
  if (!customer_id || !temUltimaCompra) return;
  if (temInativoCliente) {
    const { error } = await db.from('customers').update({
      inativo: false, inativo_motivo: null, inativo_nota: null,
      inativo_marcado_em: agoraIso(), inativo_origem: 'app', updated_at: agoraIso(),
    }).eq('id', customer_id).eq('company_id', EMPRESA).eq('inativo', true).lt('inativo_marcado_em', dia);
    if (error) console.error(`  cliente ${customer_id}: não voltou à régua (${error.message})`);
  }
  const { error } = await db.from('customers').update({ last_purchase_at: dia, updated_at: agoraIso() })
    .eq('id', customer_id).eq('company_id', EMPRESA)
    .or(`last_purchase_at.is.null,last_purchase_at.lt.${dia}`);
  if (error) console.error(`  cliente ${customer_id}: última compra não gravou (${error.message})`);
}

// ─── Cruzar e carimbar ───────────────────────────────────────────────────────
const RESULTADOS = {
  carimbado: 'Carimbado como faturado',
  seria_carimbado: 'Seria carimbado (ensaio)',
  valor_gravado: 'Já estava faturado — gravado só o valor',
  valor_seria_gravado: 'Já está faturado — seria gravado só o valor (ensaio)',
  ja_faturado_com_valor: 'Já estava faturado e com valor — nada mudou',
  cliente_diferente: 'NÃO carimbado — o número aponta para pedido de OUTRO cliente no app (corrigir o número)',
  fora_do_app: 'Não existe no app (pedido feito direto no Control)',
  numero_errado_no_app: 'NÃO carimbado — não existe no app com esse número, mas o cliente tem pedido em aberto: número digitado errado? Corrigir no pedido e rodar de novo',
  faturado_sem_numero: 'Não existe no app com esse número, mas o cliente tem pedido FATURADO na tela sem número: dar o número (e o valor) a ele',
  numero_repetido: 'NÃO carimbado — mais de um pedido com esse número no app',
  status_nao_faturavel: 'NÃO carimbado — pedido não está aprovado nem lançado no app',
  pedido_inativo: 'NÃO carimbado — pedido inativo no app (reativar antes)',
  sem_data: 'NÃO carimbado — sem data de faturamento na planilha',
  valor_invalido: 'NÃO carimbado — valor da planilha zerado ou inválido',
  sem_valor: 'Sem valor na planilha (troca?) — não é nota, nada a faturar',
  mudou_no_meio: 'NÃO carimbado — o pedido mudou durante a rodada',
  erro: 'Erro ao ler ou gravar',
};
const contagem = {};
const relacao = [];
const anotar = (linha, o, cliente, resultado, detalhe = '') => {
  contagem[resultado] = (contagem[resultado] ?? 0) + 1;
  relacao.push({ linha, o, cliente, resultado, detalhe });
};

for (const p of planilha) {
  // Linha sem valor não é nota (em novembro/2026 vieram "TR17777"... com R$ 0 —
  // trocas). Fica no relatório e não procura pedido.
  if (!(p.valor > 0)) { anotar(p, null, null, 'sem_valor'); continue; }
  const { data: achados, error } = await db.from('orders').select('*')
    .eq('company_id', EMPRESA).eq('erp_order_id', p.pedido);
  if (error) { anotar(p, null, null, 'erro', error.message); continue; }
  if (!achados?.length) {
    const suspeitos = suspeitosDe(p);
    if (suspeitos.length) {
      const s = suspeitos[0];
      anotar(p, s, s.cliente, 'numero_errado_no_app',
        suspeitos.map((x) => `#${x.order_number} está com ${x.erp_order_id ?? 'sem número'}, R$ ${x.total}`).join('; '));
      continue;
    }
    const semNumero = faturadoSemNumeroDe(p);
    if (semNumero.length) {
      const s = semNumero[0];
      anotar(p, s, s.cliente, 'faturado_sem_numero',
        semNumero.map((x) => `#${x.order_number} faturado em ${x.invoiced_at?.slice(0, 10) ?? '?'}, R$ ${x.total}`).join('; '));
      continue;
    }
    anotar(p, null, null, 'fora_do_app');
    continue;
  }
  if (achados.length > 1) { anotar(p, null, null, 'numero_repetido'); continue; }
  const o = achados[0];

  let cliente = null;
  if (o.customer_id) {
    ({ data: cliente } = await db.from('customers').select('id, erp_id, name, trade_name')
      .eq('id', o.customer_id).eq('company_id', EMPRESA).maybeSingle());
  }
  if (!mesmoCliente(p, cliente) && !FORCAR.has(p.pedido)) { anotar(p, o, cliente, 'cliente_diferente'); continue; }
  if (!(p.valor > 0)) { anotar(p, o, cliente, 'valor_invalido'); continue; }

  // Já faturado: só o valor, e só se ainda não tem.
  if (o.invoiced === true) {
    if (o.invoiced_total != null) { anotar(p, o, cliente, 'ja_faturado_com_valor'); continue; }
    if (!APLICAR) { anotar(p, o, cliente, 'valor_seria_gravado'); continue; }
    const { data: gravados, error: erroValor } = await db.from('orders')
      .update({ invoiced_total: p.valor, updated_at: agoraIso() })
      .eq('id', o.id).eq('company_id', EMPRESA).eq('invoiced', true).is('invoiced_total', null).select('id');
    if (erroValor) { anotar(p, o, cliente, 'erro', erroValor.message); continue; }
    if (!gravados?.length) { anotar(p, o, cliente, 'mudou_no_meio'); continue; }
    await registrarEvento(o, 'faturamento_alterado',
      { invoiced: true, invoiced_at: o.invoiced_at, invoiced_total: null },
      { invoiced: true, invoiced_at: o.invoiced_at, invoiced_total: p.valor });
    anotar(p, o, cliente, 'valor_gravado');
    continue;
  }

  if (!STATUS_FATURAVEIS.has(o.status)) { anotar(p, o, cliente, 'status_nao_faturavel', o.status); continue; }
  if (temInativoPedido && o.inactive === true) { anotar(p, o, cliente, 'pedido_inativo'); continue; }
  const dia = DATA_UNICA ?? p.data;
  if (!dia) { anotar(p, o, cliente, 'sem_data'); continue; }
  if (!APLICAR) { anotar(p, o, cliente, 'seria_carimbado'); continue; }

  // Meio-dia UTC (9h em Brasília): o fuso não empurra o carimbo para o dia
  // (nem o mês) vizinho.
  const quando = new Date(`${dia}T12:00:00.000Z`).toISOString();
  await guardarOriginal(o);
  let carimbo = db.from('orders')
    .update({ invoiced: true, invoiced_at: quando, invoiced_total: p.valor, updated_at: agoraIso() })
    .eq('id', o.id).eq('company_id', EMPRESA).or('invoiced.is.null,invoiced.eq.false');
  if (temInativoPedido) carimbo = carimbo.or('inactive.is.null,inactive.eq.false');
  const { data: gravados, error: erroCarimbo } = await carimbo.select('id');
  if (erroCarimbo) { anotar(p, o, cliente, 'erro', erroCarimbo.message); continue; }
  if (!gravados?.length) { anotar(p, o, cliente, 'mudou_no_meio'); continue; }
  await registrarCompraDoCliente(o.customer_id, dia);
  await registrarEvento(o, 'faturado',
    { invoiced: o.invoiced ?? false, invoiced_at: o.invoiced_at ?? null, invoiced_total: o.invoiced_total ?? null },
    { invoiced: true, invoiced_at: quando, invoiced_total: p.valor });
  anotar(p, o, cliente, 'carimbado');
}

// ─── O relatório ─────────────────────────────────────────────────────────────
const PRIMEIRO = ['cliente_diferente', 'numero_errado_no_app', 'faturado_sem_numero', 'numero_repetido', 'status_nao_faturavel', 'pedido_inativo', 'sem_data',
  'valor_invalido', 'mudou_no_meio', 'erro'];
const peso = (r) => (PRIMEIRO.includes(r) ? 0 : r === 'fora_do_app' ? 2 : 1);
relacao.sort((a, b) => peso(a.resultado) - peso(b.resultado) || a.linha.pedido.localeCompare(b.linha.pedido));
const folha = XLSX.utils.aoa_to_sheet([
  ['Pedido Control', 'Data Faturamento', 'Valor faturado', 'Cliente (planilha)', 'Representante',
    'Nº no app', 'Total montado no app', 'Cliente no app', 'Resultado'],
  ...relacao.map(({ linha, o, cliente, resultado, detalhe }) => [
    linha.pedido, linha.data, linha.valor, linha.cliente, linha.rep,
    o?.order_number ?? null, o?.total ?? null, cliente?.name ?? cliente?.trade_name ?? null,
    RESULTADOS[resultado] + (detalhe ? ` (${detalhe})` : ''),
  ]),
]);
folha['!cols'] = [14, 15, 14, 42, 22, 10, 18, 36, 70].map((wch) => ({ wch }));
folha['!autofilter'] = { ref: folha['!ref'] };
const livro = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(livro, folha, 'Relação');
XLSX.writeFile(livro, RELATORIO);

for (const [r, n] of Object.entries(contagem)) console.log(`  ${String(n).padStart(4)}  ${RESULTADOS[r]}`);
const atencao = relacao.filter((r) => PRIMEIRO.includes(r.resultado));
if (atencao.length) {
  console.log('\nPara conferir:');
  for (const r of atencao) {
    const noApp = r.o ? ` → #${r.o.order_number}${['numero_errado_no_app', 'faturado_sem_numero'].includes(r.resultado) ? ` (está com ${r.o.erp_order_id ?? 'sem número'})` : ''}` : '';
    console.log(`  ${r.linha.pedido}${noApp}: ${RESULTADOS[r.resultado]}`);
  }
}
console.log(`\nRelação salva em: ${RELATORIO}`);
if (!APLICAR) console.log('ENSAIO — nada foi gravado. Rode de novo com --aplicar.');
