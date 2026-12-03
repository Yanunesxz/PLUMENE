# 🗂️ Estrutura do projeto — Corpo Sensual B2B

Mapa de onde fica cada parte do código. É um **monorepo pnpm** com 3 pacotes
(`apps/web`, `apps/api`, `packages/shared`) + ferramentas (`_tools`).

```
SetorxWeb/
├── apps/
│   ├── web/      → Frontend (React PWA)  → deploy Vercel
│   └── api/      → Backend (Fastify)     → deploy Railway
├── packages/
│   └── shared/   → Tipos e regras usados por web E api
├── _tools/       → Scripts utilitários (rodam local, acesso ao ERP)
├── tests/        → Testes automatizados (vitest) — cobrem web, api e shared.
│                  inventarioDeRotas.ts não é teste: é o LEITOR dos routers (toda rota e os
│                  papéis de cada uma). visualizador-inventario confere o texto e
│                  visualizador-rotas bate em cada escrita com token de visualizador exigindo
│                  403 — texto erra, 403 não
└── (raiz)        → Configuração do monorepo e deploy
```

---

## 📦 Raiz do monorepo

| Arquivo | Função |
|---|---|
| `package.json` | Scripts raiz (`dev:web`, `dev:api`, `seed`) e workspaces |
| `pnpm-workspace.yaml` | Define os pacotes do monorepo |
| `tsconfig.base.json` | Config TypeScript compartilhada |
| `Dockerfile` + `railway.toml` | Build/deploy da **API** no Railway. Uma instalação por marca: Corpo Sensual em `setorxweb-production.up.railway.app`, PLUMENE em `csbapi-production.up.railway.app` — as duas URLs (e a regra de uma chave de parceiro por marca) estão em `docs/API-PARCEIRO.md` |
| `.claude/launch.json` | Servidor de preview (porta 5173) |
| `vitest.config.ts` | Configuração dos testes (`pnpm test`) |
| `README.md` | Visão geral |

---

## 🔗 packages/shared — contrato comum (web ↔ api)

Tipos e regras que os dois lados importam (`@csb/shared`). **Mudou um tipo aqui? Afeta web e api.**

```
packages/shared/src/
├── index.ts              → barrel: re-exporta tudo
├── types/                → interfaces de dados (o "formato" de cada coisa)
│   ├── api.ts            → ApiResponse (envelope { data })
│   ├── control.ts        → SolicitacaoErp (o pedido solicitado ao Control, esperando o número) e
│   │                       NotaSubstituida (a nota nova por cima da anterior) — migração 049
│   ├── user.ts           → User, AuthPayload, Login*, RepListItem, Create/UpdateRepRequest
│   ├── customer.ts       → Customer, CustomerWithPriceTable, PriceTable, CreateCustomerRequest,
│   │                       DonoDoCliente (o `dono` da ficha) e os tipos do "Excluir cliente"
│   │                       (VinculosDoCliente, VinculosParaExcluir, ExcluirClienteRequest, ClienteExcluido)
│   ├── product.ts        → Product, ProductVariant (tamanho), ProductWithPrice, CatalogProduct
│   └── order.ts          → Order, OrderItem, OrderWithItems, CreateOrderRequest, tipos de sync
├── constants/            → uniões + rótulos PT
│   ├── userRole.ts       → 'admin' | 'manager' | 'rep' | 'store' | 'financeiro' | 'relacionamento' |
│   │                       'visualizador' | 'sac' + labels. As listas que a regra usa: PAPEIS_DA_FABRICA (quem
│   │                       MEXE em pedido de qualquer rep), PAPEIS_QUE_LEEM_O_ESCRITORIO (os mesmos +
│   │                       visualizador, que só LÊ), SO_LEITURA/ehSoLeitura (054: vê tudo, não altera
│   │                       nada), PAPEIS_QUE_VENDEM_EM_NOME_PROPRIO/vendeEmNomeProprio (rep e SAC, 056:
│   │                       o pedido nasce em nome dele e ele só vê os seus — é o que orders.service e
│   │                       podeCancelarPedido consultam onde antes diziam role === 'rep') e
│   │                       PAPEIS_GERENCIAVEIS/ehPapelGerenciavel (os papéis que o admin cria
│   │                       na tela de Logins — uma lista só, antes estava escrita à mão em cinco lugares)
│   ├── permissoes.ts     → teclas do gerente. temPermissao = quem ENTRA (deixa passar quem não é
│   │                       gerente, de propósito: é o que mantém a triagem do rep);
│   │                       teclaLigaOBotao = o botão APARECE (nega papel de só leitura)
│   └── orderStatus.ts    → status do pedido + labels + fluxo permitido
├── pedidos/              → regras do pedido que a API e a tela precisam contar IGUAL
│   ├── numeroErp.ts      → o número do Control ("CS17379"; série da marca, CS/PL): normaliza,
│   │                       valida, sugere o próximo
│   ├── observacaoCores.ts → as cores escolhidas dentro das observações (o item sai sortido):
│   │                       as notas gravam o NOME ("0015 3M pink") e o app mostra o nome;
│   │                       coresPorSkuParaOControl troca pelo número da bolinha ("Cor 3"; cor
│   │                       sortida e cor única seguem pelo nome) na planilha e na API
│   │                       (22/09/2026); coresSemNumeroParaOControl diz o que caiu no nome
│   │                       (a planilha avisa); observacaoGeralParaOControl = o rodapé /
│   │                       `observacoes` sem linha de cor, nem a de peça que saiu do pedido
│   ├── sincroniaErp.ts   → o que o Control conhece do pedido x o pedido de hoje (046)
│   ├── valorMinimo.ts    → o pedido mínimo da condição (049, payment_conditions.valor_minimo):
│   │                       avisoDeValorMinimo — só AVISA, nem a tela nem o servidor bloqueiam
│   ├── pedidoOriginal.ts → o pedido original x o faturado (044): usa os itens das notas ativas
│   │                       (048) quando eles chegam e, sem eles, NÃO diz "nenhuma peça cortada"
│   ├── cancelamento.ts   → quem cancela com motivo (053) e quando: podeCancelarPedido,
│   │                       podeInformarMotivo, os motivos iniciais do Yan
│   ├── trocaDeCliente.ts → quem troca o cliente do pedido (08/10/2026): financeiro/admin até
│   │                       faturar, o rep dono só antes da fábrica
│   ├── pedidoInativo.ts  → quem marca/desmarca "Pedido inativo" (055) e quando
│   │                       (podeInativarPedido / podeReativarPedido — o cancelado não entra
│   │                       nem sai) e se o carimbo aparece na tela (exibeCarimboInativo); a
│   │                       mesma regra da tela e da API
│   ├── mexerNoPedido.ts  → podeMexerNoPedido: o portão ÚNICO de mexer no pedido em aberto (peças,
│   │                       desconto, condição, observação e fracionar) — rep/SAC no próprio enquanto
│   │                       está com ele, escritório até lançar no Control, venda interna no próprio até
│   │                       faturar. Morava no orders.service.ts; veio para cá em 05/11/2026
│   └── fracionamento.ts  → FRACIONAR o pedido em entregas (057): podeFracionarPedido /
│                           podeMudarDataDeEnvio (a regra de mexer no pedido), dividirEmPartesIguais (a
│                           separação automática: a sobra roda entre as entregas, que terminam com o
│                           mesmo nº de peças ±1), conferirDistribuicao (toda peça em uma entrega, toda
│                           entrega com peça e data — a mesma conta na tela e na API),
│                           repartirObservacao (as linhas de cor "0015 6M azul" repartidas com a
│                           quantidade de cada entrega) e os rótulos ("Entrega 1/3")
├── cashback/
│   └── cashback.ts       → CASHBACK DA VENDA INTERNA (058): CASHBACK_PERCENTUAL (3), CASHBACK_VALIDADE_DIAS
│                           (90, contados do FATURAMENTO), creditoDoPedido (faturado, da venda interna, desde
│                           o início, nem cancelado nem inativo; base = valor da nota), montarExtrato (o uso
│                           consome o crédito que vence antes; o que sobra depois dos 90 dias se perde),
│                           linhaDoCashback ("Utilizado R$ 30,00 do cashback", sem espaço especial),
│                           observacaoComCashback/SemCashback, veAreaDeCashback e podeUsarCashback
├── cadastro/
│   ├── codigoErp.ts      → codigoMiolo (para CASAR: "#02225" = "2225") e codigoCanonico (para
│   │                       GRAVAR: "779" → "00779"). A mesma regra de public.codigo_miolo (048);
│   │                       tests/codigo-miolo.test.ts confere a paridade
│   └── edicao.ts         → o cadastro do cliente (051): quem edita, quem troca CPF/CNPJ, o
│                           histórico "antes → depois" e a normalização dos campos.
│                           PAPEIS_QUE_VEEM_A_FILA_DO_CONTROL / veAlteracoesPendentesDoCadastro =
│                           quem VÊ a fila "Cadastros alterados para atualizar no Control" (a
│                           mesma lista no requireRole da rota, no cartão do Painel e no da Minha
│                           Área); podeConfirmarAlteracaoNoControl = quem DÁ BAIXA nela
└── pricing/
    ├── faixaDeTamanho.ts → EG/XG/48-54 custam mais: qual tamanho é "faixa maior"
    │                       e qual preço cobrar. Usado pela API (grava o pedido)
    │                       E pelo app (mostra a tela) — precisa ser o MESMO.
    ├── tabelaAtiva.ts    → tabela desligada no Control (049, price_tables.active): some de toda
    │                       ESCOLHA, mas quem já está nela continua; rotuloDaTabela marca
    │                       "(inativa no Control)"; podeTrocarTabelaDoCliente deixa trocar
    │                       com uma ativa só quando o cliente está numa desligada
    └── priceTier.ts      → (LEGADO/abandonado) regra de preço por total do pedido
```

---

## 🖥️ apps/api — Backend (Fastify + Supabase)

```
apps/api/src/
├── app.ts                → buildApp(): monta o Fastify (helmet, compress, rate-limit 300/min,
│                           cors, jwt, tratamento de erro → INTERNAL_ERROR) e é QUEM REGISTRA
│                           os routers. Sem listen(): serve às duas entradas abaixo.
├── index.ts              → ENTRADA 1 (local / Docker / Railway): listen() + scheduler do ERP
│   (apps/api/api/index.ts → ENTRADA 2 (Vercel, função serverless): a mesma buildApp(),
│                           sem listen() e sem scheduler; o vercel.json reescreve tudo para cá.
│                           Medido em 15/09/2026: só o Railway responde; as URLs da Vercel dão 500)
│
├── config/
│   ├── env.ts            → lê variáveis de ambiente (requireEnv à mão — NÃO há zod aqui).
│   │                       PARTNER_API_KEYS não passa por ele: partner.auth.ts lê process.env
│   ├── supabase.ts       → cliente Supabase (service role — ignora RLS)
│   └── migrations/       → SQL versionado (rodar no Supabase SQL Editor, em ordem)
│       ├── 001_base_schema.sql        → tabelas núcleo
│       ├── 002_erp_schema.sql         → colunas/tabelas do ERP (variantes, etc.)
│       ├── 003_fix_sync_columns.sql   → ajustes
│       ├── 004_reps_price_table.sql   → cpf/legal_name/phone/price_table_id em users
│       ├── 005_rep_commission.sql     → commission_rate em users
│       ├── 006_order_invoiced.sql     → invoiced/invoiced_at em orders
│       ├── 007_customer_owner.sql     → rep_id em customers (dono)
│       ├── 008_sync_unique_keys.sql   → índices únicos p/ re-sync
│       ├── 009_order_number.sql       → nº sequencial (substituída pela 012)
│       ├── 010_company_cascade.sql    → ON DELETE CASCADE nas FKs de empresa
│       ├── 011_product_colors.sql     → variações de cor por produto
│       ├── 012_rep_carteira_e_numero.sql → código ERP do rep + nº do pedido
│       ├── 013_protecoes.sql          → travas contra dado impossível + auditoria
│       ├── 014_acesso_loja.sql        → papel 'store', convites e vitrine
│       ├── 015_triagem_do_representante.sql → status 'pending_rep' + users.rep_id
│       ├── 016_backfill_dono_da_loja.sql → preenche o rep dono das lojas antigas
│       ├── 017_pedido_offline_unico.sql → trava o pedido duplicado vindo do offline
│       ├── 018_tabelas_por_representante.sql → rep_price_tables (conjunto por rep)
│       ├── 019_cores_do_catalogo.sql  → nome da cor por produto
│       ├── 020_cor_par_do_catalogo.sql → a bolinha é o PAR (blusa + calça)
│       ├── 021_meta_de_bonus_por_representante.sql → faixas de bônus por mês
│       ├── 022_controle_de_logins.sql → permissions do gerente + last_login_at
│       ├── 023_grade_plus_size.sql → 48/50/52/54 nas 4 refs que têm plus size
│       ├── 024_remove_comissao.sql → DROP da coluna commission_rate (destrutiva)
│       ├── 025_tabela_do_pedido.sql → orders.price_table_id (a tabela DO pedido)
│       ├── 026_preco_da_faixa_maior.sql → product_prices.price_larger (EG/XG/48-54)
│       ├── 027_valor_faturado.sql → orders.invoiced_total (o valor da NOTA)
│       ├── 028_condicoes_de_pagamento.sql → payment_conditions (146 do Control) + orders.payment_condition_id
│       ├── 029_desconto_do_pedido.sql → orders.discount_percent (vai no DESC % da planilha)
│       ├── 030_perfil_financeiro.sql → role 'financeiro' no CHECK de users
│       ├── 031_venda_interna.sql → users.venda_interna (Simone e Nicoli)
│       ├── 032_desconto_em_valor.sql → desconto digitado em reais vira percentual
│       ├── 033_endereco_do_cliente.sql → customers.address (na CS existia só à mão; a Plumene quebrava sem ela)
│       ├── 034_notificacoes_push.sql → push_subscriptions (avisos no celular, Web Push)
│       ├── 035_vitrine_com_cliente.sql → showcase_links.customer_id (link temporário amarrado)
│       ├── 036_historico_de_compra.sql → customers.last_purchase_at/total_purchased/overdue_amount
│       ├── 037_tarefas_do_representante.sql → rep_tasks (o que o escritório pede ao rep; com local e observacoes)
│       ├── 038_perfil_relacionamento.sql → role 'relacionamento' no CHECK de users (a conta da Bruna)
│       ├── 039_controle_de_inatividade.sql → customers.inactivity_* (motivo + observação do cliente vermelho)
│       ├── 040_pedidos_excluidos.sql → deleted_orders (cópia do pedido antes do DELETE; a aba "Excluídos" do admin)
│       ├── 041_cadastro_real.sql → customers.cep/logradouro/numero/complemento/bairro/cidade/uf, inscricao_estadual, observacoes, erp_linked_by/at, cnpj_digits (gerada)
│       ├── 042_numero_do_control_unico.sql → índice único orders(company_id, erp_order_id): dois pedidos nunca com o mesmo número do Control
│       ├── 043_regua_da_carteira.sql → companies.carteira_atencao_dias/carteira_esfriado_dias (o admin muda os 90/180 no Painel)
│       ├── 044_pedido_original.sql → order_originals (a cópia do pedido antes do primeiro corte de peça; o "veio assim, foi faturado assado")
│       ├── (045 NÃO EXISTE — número pulado. Foi reservado por mensagem entre sessões; não assuma que está livre)
│       ├── 046_pedido_atualizado_no_erp.sql → order_erp_sync (o que o Control CONHECE do pedido; o botão "Atualizar no ERP" quando a venda interna edita depois de lançado)
│       ├── 047_cliente_varejo.sql → customers.varejo/varejo_marcado_por/varejo_marcado_em (a venda interna tira o cliente de balcão da cobrança de contato; controle interno, não vai ao ERP)
│       ├── 048_integracao_control_fase_0.sql → base da integração com o Control: erp_sync_log registra as
│       │                           chamadas do parceiro; companies.canal_* (canal oficial de cada fluxo, por
│       │                           empresa; padrão = hoje); orders.erp_order_source/set_at/set_by; order_erp_events
│       │                           (rastro do pedido, sem FK: sobrevive à exclusão); public.codigo_miolo() + trava
│       │                           price_tables.price_column 1-6 + erp_code único pelo miolo; users.updated_at;
│       │                           order_invoices e order_invoice_items (notas e itens faturados). SQL para os dois
│       │                           bancos em _tools/SQL-PARA-RODAR-048.sql. NÃO rerodar depois da 049 (o bloco D
│       │                           recolocaria a lista antiga no CHECK de tipo)
│       ├── 049_integracao_control_respostas.sql → as respostas do Control (decisões de 16/09/2026): orders.erp_requested_at/by
│       │                           (pedido SOLICITADO ao Control com canal 'api'; índice parcial da fila) + users.erp_email
│       │                           + order_invoices.substituida_por/em (nota nova por cima da anterior) +
│       │                           companies.sync_solicitado_em/por ("Sincronizar agora") + customers.erp_updated_at/
│       │                           retrato_referencia_em/pendencia_financeira/pendencia_financeira_em/titulos_vencidos +
│       │                           price_tables.erp_description/erp_updated_at/active + payment_conditions.erp_description/
│       │                           erp_updated_at/valor_minimo + products.erp_updated_at + product_variants.stock_updated_at
│       │                           + product_prices.erp_updated_at/preco_original/desconto_percentual + CHECK de
│       │                           order_erp_events.tipo com solicitado_ao_erp/nota_substituida/excluido_pelo_erp. Exige a
│       │                           048 (para com mensagem se ela faltar). SQL para os dois bancos em
│       │                           _tools/SQL-PARA-RODAR-049.sql. NÃO rerodar depois da 050 (o bloco H recolocaria a
│       │                           lista antiga no CHECK de tipo)
│       ├── 050_cliente_excluido_e_solicitacao.sql → decisões de 16/09/2026 à tarde: deleted_customers (id, company_id FK
│       │                           CASCADE, customer_id sem FK, erp_id, cnpj_digits, juntado_em sem FK = o cadastro que
│       │                           ficou, snapshot = a linha inteira do cliente, pedidos_movidos, deleted_at, deleted_by FK
│       │                           SET NULL, deleted_by_name, motivo, created_at, updated_at; índice (company_id,
│       │                           deleted_at DESC); RLS) — a cópia antes do DELETE do "Excluir cliente", e a tabela que o
│       │                           CRM pode ler para saber de cliente excluído/juntado + CHECK de order_erp_events.tipo
│       │                           com solicitacao_cancelada. Exige a 049 (para com mensagem se ela faltar). SQL para os
│       │                           dois bancos em _tools/SQL-PARA-RODAR-050.sql. Depois dela, NÃO rerodar a 048 nem a
│       │                           049
│       ├── 051_edicao_do_cadastro_do_cliente.sql → editar o cadastro do cliente no app (Yan, 17/09/2026: "quando mudar
│                                   lá tem que mudar no ERP do Fábio também"): customer_changes (id, company_id FK CASCADE,
│                                   customer_id FK CASCADE, alterado_por FK SET NULL, alterado_por_nome, alterado_em,
│                                   campos JSONB = {coluna: {antes, depois}} normalizados, com address quando recalculado,
│                                   erp_pendente = o cliente já tinha erp_id, erp_atualizado_em/por/por_nome,
│                                   erp_atualizado_via 'app'|'api'; índice (company_id, customer_id, alterado_em DESC) e
│                                   parcial das pendentes; RLS). Pendente = erp_pendente AND erp_atualizado_em IS NULL.
│                                   Sem ela a edição NÃO acontece (503 MIGRACAO_PENDENTE) e a API de Parceiro segue como
│                                   antes. Idempotente; SQL para os dois bancos em _tools/SQL-PARA-RODAR-051.sql (termina
│                                   com o NOTIFY)
│       ├── 052_cliente_inativo.sql → customers.inativo/inativo_motivo/inativo_nota/inativo_marcado_por/inativo_marcado_em/inativo_origem (a aba "Inativos": não compra mais, sai da régua; motivo de lista fechada com as chaves do CRM; controle interno, não vai ao Control)
│       ├── 053_pedido_cancelado.sql → order_cancel_reasons (motivos que o admin mantém, nascem os 4 do Yan) + orders.cancel_reason_id/cancel_reason_label/cancel_note/cancelled_at/cancelled_by (cancelar pedido com motivo; status vai a rejected, aba "Cancelados")
│       ├── 054_perfil_visualizador.sql → recria o CHECK de users.role com 'visualizador' (o login que vê tudo e não
│                                   altera nada, pedido do Yan em 15/10/2026). Mesmo padrão da 038 (DO $$ que acha o
│                                   CHECK por pg_get_constraintdef e recria chk_users_role); idempotente, termina com
│                                   NOTIFY pgrst. Sem ela o admin escolhe "Visualizador" na tela de Logins e o banco
│                                   recusa o INSERT — o login não nasce. SQL para os dois bancos em
│                                   _tools/SQL-PARA-RODAR-054.sql; conferência em _tools/conferir-054.mjs (CHECK não se
│                                   lê por GET: o script prova indireto, achando um login já gravado com o papel, e
│                                   imprime o SELECT do SQL Editor quando ainda não existe nenhum).
│       ├── 055_pedido_inativo.sql → orders.inactive/inactive_at/inactive_by (FK SET NULL)/inactive_note + índice parcial
│                                   idx_orders_inativos (company_id) WHERE inactive + CHECK de order_erp_events.tipo com
│                                   pedido_inativado/pedido_reativado. O carimbo "Pedido inativo" (Yan, 15/10/2026: "se o
│                                   pedido for aprovado e depois inativado a pessoa não recebe a bonificação"): outra marca,
│                                   como Faturado — não é status, não é cancelar; financeiro/admin marcam e desmarcam
│                                   (PATCH /orders/:id/inativo); o pedido fica na lista e sai da bonificação do mês do envio.
│                                   Sem ela a leitura segue (ninguém está inativo) e o carimbo responde 503
│                                   MIGRACAO_PENDENTE. SQL para os dois bancos em _tools/SQL-PARA-RODAR-055.sql (DEPOIS da
│                                   050; termina com o NOTIFY); conferir com node _tools/conferir-055.mjs. Depois dela, NÃO
│                                   rerodar a 048, a 049 nem a 050
│       ├── 056_perfil_sac.sql → recria o CHECK de users.role com 'sac' (o atendimento: monta pedido para qualquer
│                                   cliente em nome próprio e vê só os seus, lê a carteira inteira e cadastra cliente
│                                   novo — pedido do Yan em 04/11/2026). Mesmo padrão da 054; idempotente, termina com
│                                   NOTIFY pgrst. Sem ela o admin escolhe "SAC" na tela de Logins e a API responde 503
│                                   MIGRACAO_PENDENTE dizendo qual papel o banco recusou e qual SQL colar. SQL para os
│                                   dois bancos em _tools/SQL-PARA-RODAR-056.sql; conferência em _tools/conferir-056.mjs
│                                   (a mesma prova indireta da 054: acha um login já gravado com o papel)
│       ├── 057_fracionamento_de_pedidos.sql → orders.split_group_id (o grupo = o id do pedido fracionado, SEM FK)/
│                                   split_index/split_count/ship_date/split_at/split_by (FK SET NULL) + trava
│                                   chk_orders_fracionamento + índices parciais idx_orders_fracionados e
│                                   idx_orders_entrega_unica (uma entrega por posição). FRACIONAR o pedido em
│                                   entregas (Yan, 05/11/2026: o pedido que no Control sai em três, cada um com a
│                                   sua data de saída e a sua nota): cada entrega é um PEDIDO próprio (número,
│                                   status, número do Control e faturamento próprios), ligadas pelo grupo; o
│                                   pedido de origem vira a entrega 1. Não mexe no CHECK do rastro — roda em
│                                   qualquer ordem. Sem ela a leitura segue (ninguém é fracionado) e fracionar
│                                   responde 503 MIGRACAO_PENDENTE. SQL para os dois bancos em
│                                   _tools/SQL-PARA-RODAR-057.sql (termina com o NOTIFY); conferir com
│                                   node _tools/conferir-057.mjs
│       ├── 058_cashback.sql → companies.cashback_inicio (DEFAULT now(): só pedido faturado a partir daqui gera
│                                   crédito) + cashback_usos (id, company_id FK CASCADE, order_id FK CASCADE e
│                                   UNIQUE = um uso por pedido, valor > 0, usado_em, usado_por FK SET NULL,
│                                   usado_por_nome; RLS). CASHBACK DA VENDA INTERNA (Yan, 12/11/2026): o cliente
│                                   ganha 3% do valor FATURADO de cada pedido da venda interna, válido 90 dias a
│                                   partir do faturamento; o vendedor interno abate no próximo pedido e a linha
│                                   "Utilizado R$ X do cashback" vai na observação (planilha e API do Control). O
│                                   CRÉDITO não é gravado — é lido dos pedidos faturados; só o USO fica aqui. O
│                                   cliente do uso é o do pedido (troca de cliente e junção levam junto). Sem ela
│                                   a área responde 503 MIGRACAO_PENDENTE e os cartões somem. SQL para os dois
│                                   bancos em _tools/SQL-PARA-RODAR-058.sql (termina com o NOTIFY)
│       └── 059_pedido_vendido_atendido.sql → orders.import_source ('planilha' = "Importar pedido") + índice
│                                   order_originals(company_id, guardado_em). PEDIDO VENDIDO × ATENDIDO (Yan,
│                                   03/12/2026): a foto da 044 passa a ser tirada na APROVAÇÃO (motivo 'aprovacao') e é o
│                                   Vendido; o Atendido é o que volta FATURADO (lançado = em andamento; soma das 057).
│                                   Conta em shared/pedidos/atendimento.ts; painel em GET /reps/atendimento.
│                                   É A ÚLTIMA: o próximo número se combina por mensagem antes do commit
│
├── middleware/
│   └── auth.ts           → authenticate (valida JWT) + requireRole(['manager','admin'])
│                           + requirePermission('faturar_pedidos') — teclas do gerente
│
├── lib/
│   ├── password.ts       → hashPassword (bcrypt) + verifyPassword (aceita sha256 legado)
│   ├── detectarColuna.ts → detectar(tabela, coluna): "esta coluna/tabela já existe?" para
│   │                       código que sobe antes da migração rodar. "sim" vale para sempre,
│   │                       "não" vale 30 s (só 42703/42P01/PGRST204/PGRST205 ou "does not
│   │                       exist"); erro de rede não memoriza. Use ISTO, nunca cache próprio.
│   │                       detectarOuFalhar: igual, mas LANÇA quando o banco não respondeu
│   │                       — para coluna que é FILTRO (o invoiced da fila do parceiro)
│   ├── canais.ts         → lerCanais(company_id) / exigirCanal / corpoCanalFechado: o canal oficial
│   │                       de cada fluxo com o Control (companies.canal_*, 048). Sem a 048 = padrões
│   │                       de hoje (manual/carga); banco sem resposta LANÇA; memória de 30 s
│   ├── paginacao.ts      → buscarTudo / buscarTudoOuFalhar / buscarPorIds /
│   │                       buscarPorIdsOuFalhar / emLotes: o PostgREST corta em 1.000 linhas
│   │                       EM SILÊNCIO; listagem que pode passar disso pagina aqui. buscarTudo
│   │                       ENGOLE erro de página (serve às telas); buscarTudoOuFalhar LANÇA — é
│   │                       a das rotas do parceiro, onde lista pela metade vira "o resto não
│   │                       existe" no ERP; buscarPorIdsOuFalhar é a das fichas de cores do
│   │                       GET /products (erro virava `colors: []` por cima do cache do app)
│   ├── validation.ts     → parseBody(schema zod, body, reply): o 400 padronizado
│   ├── email.ts          → e-mail de confirmação do pedido (Gmail; sem env vira no-op)
│   ├── tokens.ts         → tokens dos links de convite/vitrine (só o SHA-256 vai ao banco)
│   └── nomeDoUsuario.ts  → nome do usuário pelo id (quem cancelou 053 / quem inativou 055): o
│                           pedido guarda só o id, o GET /orders/:id resolve o nome
│
├── modules/              → FEATURES — cada uma tem o trio router → controller → service
│   ├── cashback/         → CASHBACK DA VENDA INTERNA (058): GET /cashback/clientes (a área), /clientes/:id
│   │                       (extrato), /pedidos/:id (o cartão do pedido), /meu (a loja) e POST/DELETE
│   │                       /cashback/pedidos/:id/uso (venda interna, financeiro, admin; a janela é a de
│   │                       mexer na observação — podeMexerNoPedido). Só LÊ os pedidos faturados: nenhum
│   │                       caminho de faturamento chama o cashback. Leituras "OuFalhar" (saldo é dinheiro:
│   │                       banco sem resposta = 503, nunca saldo pela metade). Usar grava o uso e então a
│   │                       observação (falhou = desfaz o uso); desfazer tira a linha e então apaga o uso
│   ├── access/           → convite da loja, vitrine temporária e a área da loja
│   │                       (invites, showcase, loja.service = GET /minha-area)
│   ├── auth/             → login, refresh (auth.service tem findUserByEmail, buildAuthPayload)
│   ├── catalog/          → GET /products (com variantes + preço pela tabela do rep). As listas de
│   │                       escolha de tabela só trazem as ativas (detectar price_tables.active, 049);
│   │                       priceTableBelongsToCompany continua aceitando a inativa já em uso
│   ├── customers/        → GET/POST /customers (rep vê só os dele; gerente vê todos). ?cnpj= filtra
│   │                       pelo documento (cnpj_digits). GET /customers/:id devolve `dono` (quem
│   │                       cadastrou por rep_id + o rep do código do Control pelo miolo).
│   │                       customers.exclusao.service.ts → "Excluir cliente" (SÓ admin, 050):
│   │                       GET /customers/:id/vinculos (as contagens do diálogo) e POST
│   │                       /customers/:id/excluir { juntar_em?, motivo? } — cópia em
│   │                       deleted_customers ANTES; pedidos, convites, vitrines e tarefas vão para
│   │                       juntar_em; login de loja herdado ou desligado (nunca apagado), e o
│   │                       convite pendente do que fica com login é revogado; sem juntar_em,
│   │                       reconta os vínculos logo antes do DELETE; falha no meio desfaz o
│   │                       que já moveu. Sem a 050: 409 MIGRACAO_PENDENTE
│   │                       customers.edicao.service.ts → "Editar cadastro" (051, 17/09/2026):
│   │                       PATCH /customers/:id/cadastro { novo, vistos } — rep/venda interna na
│   │                       carteira, gerente/admin/financeiro em qualquer cliente; CPF/CNPJ só
│   │                       admin/financeiro (403 DOCUMENTO_SO_ESCRITORIO). Só o que mudou
│   │                       (normalizado pelo @csb/shared cadastro/edicao.ts), vistos diferentes
│   │                       ou compare-and-set com 0 linhas = 409 MUDOU_DE_NOVO, address
│   │                       recalculado, histórico em customer_changes (se falhar, desfaz o
│   │                       cliente). Com erp_id fica pendente e avisa financeiro+admin por push
│   │                       (canal de cadastro != 'api'). Sem a 051: 503 MIGRACAO_PENDENTE.
│   │                       WhatsApp é só do app (22/09/2026, CAMPOS_SO_DO_APP no shared): a edição
│   │                       só dele grava o histórico mas nunca fica pendente (sem push, sem fila,
│   │                       fora do alterado_no_app); na mista, pendente pelo outro campo.
│   │                       customers.alteracoes.service.ts → a ficha (`alteracoes` no GET
│   │                       /customers/:id), GET /customers/alteracoes-pendentes (financeiro/admin/
│   │                       gerente; a fila da Minha área), POST /customers/:id/alteracoes/confirmar
│   │                       { ids } ("Já atualizei no Control", financeiro/admin; só os ids vistos
│   │                       e ainda pendentes) e as leituras/marcações em lote da API de Parceiro
│   ├── orders/           → GET/POST /orders, /:id, /status, /invoice, PATCH /orders/:id/inativo
│   │                       (o carimbo "Pedido inativo" da 055: financeiro/admin; só pedido
│   │                       aprovado/lançado e não faturado, o cancelado nem entra nem sai;
│   │                       faturar pedido inativo → 409 PEDIDO_INATIVO), e as
│   │                       alterações em aberto: /desconto, /items, /pagamento
│   │                       (rep nos próprios; gerente em tudo até virar nota).
│   │                       eventosErp.service.ts → registrarEventoErp (order_erp_events) e
│   │                       gravarOrigemDoNumero (erp_order_source no update do número), 048;
│   │                       TIPOS_DE_EVENTO_ERP é a lista do CHECK da 055 (a da 048 + 3 da 049
│   │                       + solicitacao_cancelada da 050 + pedido_inativado/pedido_reativado)
│   │                       notasDoPedido.service.ts → notas fiscais e peças faturadas (048):
│   │                       lerNotasDoPedido (GET /orders/:id → `notas`, com a ativa e o
│   │                       histórico), detectarNotas, cancelarNotasAtivas (desfazer o
│   │                       faturado pela tela) e lerSubstituicoesDoPedido (049: "a 1234
│   │                       foi substituída pela 1260")
│   │                       exclusaoPeloControl.service.ts → o Control excluiu o pedido e
│   │                       avisou (POST /partner/v1/pedidos/:id/excluir): cópia em
│   │                       deleted_orders no formato do deleteOrder, evento
│   │                       'excluido' (origem api); faturado é recusado, e o que o
│   │                       Control nunca recebeu (sem número e não solicitado) também
│   │                       orders.service.ts: solicitarLancamentoNoErp (049) — com
│   │                       canal_pedido_erp='api' o "Lançar" SOLICITA (erp_requested_at)
│   │                       e a tela espera a confirmação do Control; cliente bloqueado
│   │                       NÃO trava o pedido (decisão 8 de 16/09/2026). createOrder segue
│   │                       deleted_customers.juntado_em (050) quando o cliente foi excluído
│   │                       e juntado; o /sync devolve em failed o pedido que não nasceu.
│   │                       cancelarSolicitacaoAoErp → PATCH /orders/:id/cancelar-solicitacao
│   │                       (financeiro/admin): tira da fila do Control o solicitado sem número
│   │                       (UPDATE condicional; número que chega no meio = 409 JA_IMPORTADO);
│   │                       evento solicitacao_cancelada só com a 050; sem a 049, 409.
│   │                       O POST /partner/v1/pedidos/:id/confirmar aceita o pedido de
│   │                       solicitação cancelada (o Control pode tê-lo puxado): o número vence
│   │                       deleteOrder recusa DUAS vezes pelo Control: com número
│   │                       (tem_numero_erp → 409 ORDER_HAS_ERP_NUMBER) e com solicitação em
│   │                       aberto (solicitado_ao_erp → 409 ORDER_REQUESTED_TO_ERP; 049, sonda
│   │                       detectarComCerteza em erp_requested_at — sonda sem resposta =
│   │                       503 SOLICITACAO_INDISPONIVEL e nada é apagado). O porquê: pedido
│   │                       solicitado já saiu na fila do Control e NÃO apareceria em
│   │                       /partner/v1/pedidos/excluidos, que só lista quem tinha número.
│   │                       A saída é cancelar a solicitação e só então excluir
│   │                       (a tela do pedido mostra "Cancelar solicitação" mesmo fora do
│   │                       bloco de "Lançar no Control", senão o cancelado que ficou na fila
│   │                       não teria como sair dela — e não teria como ser excluído)
│   │                       erpSync.service.ts → a foto do que o Control conhece (046):
│   │                       registrarNoErp, garantirFotoDoErp (a primeira foto do pedido
│   │                       lançado antes da 046), atualizarNumeroNaFoto e, desde 19/10/2026,
│   │                       registrarClienteNaFoto — a troca de cliente carimba NA FOTO o
│   │                       cliente ANTIGO (o que o Control conhece), senão a foto velha, que
│   │                       não guarda cliente, nunca acusaria a troca. Foto já com cliente
│   │                       não é tocada, e a trava por confirmado_em devolve 'foto_mais_nova'
│   │                       trocaDeCliente.service.ts → PATCH /orders/:id/cliente: garante a
│   │                       foto antes de gravar e carimba nela o cliente antigo depois
│   │                       paymentConditions.service.ts → GET das condições; com a 049 traz
│   │                       valor_minimo (detectar), que a tela usa só para AVISAR
│   │                       fracionamento.service.ts → FRACIONAR em entregas (057, 05/11/2026):
│   │                       POST /orders/:id/fracionar { entregas: [{ ship_date, itens }] } — o
│   │                       mesmo portão de mexer nas peças (decideOPedido + podeFracionarPedido).
│   │                       O pedido de origem é MARCADO como entrega 1 (UPDATE condicional), as
│   │                       entregas novas nascem com as peças delas e SÓ ENTÃO ele encolhe;
│   │                       qualquer falha desfaz. Nada é reprecificado; as novas herdam cliente,
│   │                       rep, tabela, condição, desconto e a DATA do pedido (a meta do mês não
│   │                       muda), e a que nasce de pedido já lançado nasce 'approved'. Avisa por
│   │                       push o dono e, com o pedido já na fábrica, financeiro e admin.
│   │                       PATCH /orders/:id/data-de-envio { ship_date } muda a data de uma
│   │                       entrega; lerFracionamento monta o bloco `fracionamento` do
│   │                       GET /orders/:id (as entregas do grupo, para os botões da tela).
│   │                       Sem a 057: 503 MIGRACAO_PENDENTE
│   ├── users/            → /usuarios — o admin controla TODOS os logins e as
│   │                       teclas do gerente (só admin entra; o visualizador LÊ a lista).
│   │                       Papel que o banco recusa (CHECK chk_users_role, 23514) não é 500:
│   │                       vira 503 MIGRACAO_PENDENTE dizendo qual SQL falta — é o estado
│   │                       normal enquanto o código já subiu e o SQL dos papéis (hoje a 056) não foi colado
│   ├── reps/             → GET/POST/PATCH /reps + GET /price-tables (gerente/admin). As listas
│   │                       /price-tables e /price-tables/minhas trazem só as ATIVAS no Control;
│   │                       ?incluir_inativas=1 traz também as desligadas (com active=false), para a
│   │                       tela reconhecer a tabela que cliente ou pedido já usa.
│   │                       resolverTabelaEscolhida recusa escolha NOVA de tabela inativa
│   ├── sync/             → POST /sync (fila offline) + controle de sync do ERP
│   ├── partner/          → API DE PARCEIRO (o ERP do Fábio, o "Control"). Sem JWT: header
│   │                       X-API-Key (partner.auth.ts lê PARTNER_API_KEYS direto de
│   │                       process.env; sem a env → 503 PARTNER_API_DISABLED; chave errada
│   │                       → 401 PARTNER_UNAUTHORIZED). VINTE rotas (partner.router.ts):
│   │                         GET  /partner/v1/status                 (+ `canais`, sincronizar_agora — expira em 15 min —, solicitado_em)
│   │                         GET  /partner/v1/pedidos                (a fila: aprovado + SOLICITADO ao Control)
│   │                         GET  /partner/v1/pedidos/excluidos      (excluídos com número; livre)
│   │                         GET  /partner/v1/pedidos/cancelados     (cancelados que o Control pode ter; exige canal; avisos sem a 053)
│   │                         POST /partner/v1/pedidos/:id/confirmar  (o ERP devolve o número)
│   │                         POST /partner/v1/pedidos/:id/conciliar  (sent_erp sem número)
│   │                         POST /partner/v1/pedidos/:id/excluir    (o Control excluiu; partner.cadastros.controller)
│   │                         GET  /partner/v1/conciliacao            (só contagens; livre)
│   │                         POST /partner/v1/faturamento            (partner.faturamento.service; UMA nota por pedido)
│   │                         POST /partner/v1/clientes               (partner.sync.service; casa por CNPJ, depois código)
│   │                         POST /partner/v1/representantes         (partner.sync.service; email → users.erp_email)
│   │                         GET  /partner/v1/clientes?desde=        (o Control PUXA o que mudou no app; + alterado_no_app, 051)
│   │                         GET  /partner/v1/representantes?desde=  (idem; partner.cadastros.controller)
│   │                         POST /partner/v1/tabelas-preco          (partner.catalogo.service)
│   │                         POST /partner/v1/condicoes-pagamento    (idem)
│   │                         POST /partner/v1/produtos               (idem; produtos e tamanhos)
│   │                         POST /partner/v1/precos                 (idem; sobrescreve o preço por tabela)
│   │                         POST /partner/v1/estoque                (idem)
│   │                         POST /partner/v1/retrato                (partner.retrato.service; 1x/dia)
│   │                         POST /partner/v1/sincronizacao          (partner.sincronizacao.controller; livre)
│   │                       Canal por empresa (048, lib/canais.ts): pedidos/cancelados/confirmar/
│   │                       conciliar/excluir exigem canal_pedido_erp='api'; faturamento, canal_faturamento='api';
│   │                       clientes/representantes (POST e GET), canal_cadastro='api'; as cinco do
│   │                       catálogo, canal_catalogo='api'; retrato, canal_retrato='api'. Senão
│   │                       409 CANAL_FECHADO. status/conciliacao/excluidos/sincronizacao são livres.
│   │                       É o CANAL OFICIAL com o Control (decisão de 15/09/2026 — ver
│   │                       _tools/erp-sync/README.md). O contrato vive em docs/API-PARCEIRO.md
│   │                       e apps/web/public/api-parceiro.html — a MESMA especificação.
│   │                       partner.porta.ts → a porta de TODO handler: autenticar, recusouPorCanal,
│   │                       lerLote (INVALID_BODY / BATCH_TOO_LARGE), responder, anotarLote, lerDesde
│   │                       partner.log.ts → registrarChamada: cada chamada em erp_sync_log (048);
│   │                       nunca derruba a resposta; `detalhe` sem dado de cliente.
│   │                       partner.chamada.ts → o resumo que o handler anota em request.partnerLog
│   │                       e o hook onResponse do router grava (401/503 com company_id nulo)
│   │                       partner.controller.ts / partner.service.ts → status, fila, confirmar,
│   │                       conciliar, conciliação (+ aprovados_solicitados_ao_control), excluídos
│   │                       partner.cadastros.controller.ts → GET clientes/representantes ?desde= e
│   │                       a exclusão avisada pelo Control. `servidor_hora` tomado ANTES da
│   │                       consulta (17/09/2026: depois dela, mudança gravada durante a leitura sumia)
│   │                       partner.edicaoNoApp.ts → a edição do cadastro feita no app (051) diante
│   │                       do POST /clientes: coluna pendente com outro valor NÃO é gravada (aviso
│   │                       "mantido o valor do app"); o mesmo valor resolve a edição com via 'api';
│   │                       endereço confere como grupo; o valor do app é o `depois` da edição
│   │                       pendente mais recente. Pendências lidas em lote (uma ida por lote de
│   │                       clientes casados); sem a 051, nada muda. O WhatsApp não é conferido
│   │                       (22/09/2026): o POST só o preenche no cliente que está sem — sem
│   │                       telefone (< 8 dígitos conta como vazio) e sem edição dele no histórico
│   │                       (o que o app apagou fica vazio); `whatsapp` vazio nunca apaga nada
│   │                       partner.catalogo.{controller,service}.ts → decisão 6: o Control manda
│   │                       tabelas, condições, produtos/tamanhos, preços e estoque e sobrescreve;
│   │                       name/description do CRM NUNCA regravados (descrição vai em erp_description)
│   │                       partner.retrato.{controller,service}.ts → retrato do cliente (última
│   │                       compra só para frente, total, vencido, pendência, títulos vencidos)
│   │                       partner.eco.ts → o anti-eco do GET /clientes?desde=: a última mão foi do
│   │                       Control (erp_updated_at com folga para a trigger da 013)? Carimbo só
│   │                       quando já estava em dia — mudança do app não puxada nunca some do GET
│   │                       partner.sincronizacao.controller.ts → o Control avisa que rodou a passada
│   │                       pedida pelo botão da tela (limpa companies.sync_solicitado_em)
│   ├── integracao/       → A TELA DA INTEGRAÇÃO (decisão 7): GET /erp/integracao/status (canais,
│   │                       pedido de sync, última chamada por rota, contagens da fila; financeiro/
│   │                       gerente/admin) e PATCH /erp/integracao/sincronizar (o botão "Pedir
│   │                       sincronização agora", financeiro/admin; grava companies.sync_solicitado_em).
│   │                       lerSolicitacaoDeSync é o que o GET /partner/v1/status usa; ela diz
│   │                       também se o pedido EXPIROU. expiracaoDoSync.ts →
│   │                       EXPIRACAO_DO_PEDIDO_DE_SYNC_MS (15 min, o único lugar da regra):
│   │                       expirado, o /status do parceiro dá sincronizar_agora=false (o
│   │                       solicitado_em continua saindo), o GET da tela devolve sincronizacao:
│   │                       { solicitado_em, expirado } e pedir de novo grava um carimbo novo.
│   ├── company/          → POST /companies/onboard (chave da plataforma) + régua da carteira
│   ├── tarefas/          → /tarefas — o que o escritório pede ao rep (migração 037)
│   ├── push/             → /push/* — Web Push (assinar o aparelho, enviar aviso)
│   └── ia/               → relatório da carteira sob demanda (Anthropic ou OpenAI, por env)
│
├── erp/                  → integração com o ERP (Firebird) — APOSENTADA em 16/09/2026: o Control
│                           manda tudo pela API de Parceiro (modules/partner). Fica como prova de
│                           como a leitura direta funcionava; as travas por canal continuam.
│   ├── adapter.ts        → abstração (troca mock ↔ real sem mexer no resto). sendOrder
│   │                       LANÇA (EnvioAoErpDesligadoError): o número vem do Control
│   └── firebird/         → connection, queries, types, erpSyncService. Além de
│                           ERP_SYNC_ENABLED, cada parte exige o canal da empresa:
│                           catálogo/preço/estoque só com canal_catalogo='firebird',
│                           clientes só com canal_cadastro='firebird' (senão pula; as
│                           rotas /erp/sync respondem 409 CANAL_FECHADO)
│
└── jobs/
    ├── seed.ts           → popula dados de teste (pnpm seed)
    ├── liberacaoDoAmbiente.ts → copia process.env ANTES do dotenv: o "sim" de quem roda
    │                            não pode vir do .env (que aponta para produção)
    ├── seedDemoOrders.ts → pedidos de demonstração: exige --empresa=<uuid> e
    │                       SEED_DEMO_LIBERADO=sim no ambiente, recusa produção, e o
    │                       DELETE de pedido vazio nunca pega pedido com número do Control
    └── erpSyncScheduler.ts → agenda o sync periódico (só empresas com canal 'firebird')
```

**Padrão de cada módulo (siga sempre este trio):**
- `X.router.ts` → define as rotas e os guards (authenticate/requireRole)
- `X.controller.ts` → lê request, valida, chama o service, devolve a resposta
- `X.service.ts` → a lógica de negócio + acesso ao Supabase

> **Fluxo de uma requisição:** `app.ts` → router (guard) → controller → service → Supabase.

---

## 📱 apps/web — Frontend (React + Vite + Tailwind, PWA)

```
apps/web/
├── index.html, vite.config.ts (PWA), tailwind.config.ts, vercel.json
└── src/
    ├── main.tsx          → bootstrap do React
    │
    ├── router/
    │   ├── index.tsx     → todas as rotas (qual URL → qual página)
    │   └── PrivateRoute.tsx → exige login (e papel, ex.: roles=['manager','admin'])
    │
    ├── modules/          → UMA PASTA POR TELA (página). Pastas e arquivos em PT.
    │   ├── login/PaginaLogin           → login (online + offline)
    │   ├── catalogo/PaginaCatalogo     → catálogo, busca, ordenar, + (abre tamanho)
    │   ├── pedidos/
    │   │   ├── PaginaPedidos           → lista de pedidos (busca + filtro status)
    │   │   ├── PaginaNovoPedido        → montar pedido (cliente + itens por tamanho)
    │   │   ├── PaginaImportarPedido    → /importar-pedido (01/12/2026; aba do rep, link no Novo
    │   │   │                             pedido para os outros): sobe o formulário oficial
    │   │   │                             preenchido (uma ou várias partes), acha cliente (CNPJ na
    │   │   │                             carteira), peças, condição, desconto e observações, mostra
    │   │   │                             o que não casou e monta o CARRINHO — salvar é no Novo
    │   │   │                             pedido, como o "Clonar". Nada vai ao servidor; funciona
    │   │   │                             offline. "Cadastrar com os dados da planilha" abre Clientes
    │   │   │                             preenchido (?novo=1&voltar=importar) e volta
    │   │   └── PaginaDetalhePedido     → detalhe (itens, decidir, faturar, WhatsApp; com
    │   │                                 canal api o "Lançar" SOLICITA ao Control e espera o número;
    │   │                                 "Cancelar solicitação" enquanto o número não chega
    │   │                                 [financeiro/admin])
    │   ├── cashback/PaginaCashback     → a área Cashback (058): saldo por cliente, o que vence em 15 dias,
    │   │                                 extrato [venda interna, gerente, admin, financeiro, visualizador].
    │   │                                 Os cartões CartaoCashbackDoPedido (no detalhe do pedido: "Usar
    │   │                                 cashback") e CartaoCashbackDaLoja (Minha área da loja) moram aqui
    │   ├── integracao/PaginaIntegracao → estado da integração com o Control e o botão
    │   │                                 "Pedir sincronização agora" [financeiro/gerente/admin];
    │   │                                 "pedido expirado" depois de 15 min sem o Control responder
    │   ├── clientes/PaginaClientes     → clientes (lista + cadastrar; mostra o aviso da exclusão)
    │   ├── clientes/PaginaCliente      → a ficha: "Representante: NOME (código …)" e "Cadastrado
    │   │                                 por" perto do CNPJ; botão "Excluir cliente" [só admin]
    │   ├── clientes/ExcluirCliente     → o diálogo da exclusão: contagens, o cadastro que fica
    │   │                                 (mesmo documento, ou busca por nome/CNPJ) e confirmação
    │   ├── representantes/PaginaRepresentantes → reps (CRUD, meta) [gerente/admin]
    │   ├── painel/PaginaPainel         → Painel do gerente [gerente/admin]
    │   ├── minha-area/PaginaMinhaArea  → "Minha área" do rep (triagem, faturado, sync)
    │   ├── loja/PaginaMinhaAreaLoja    → "Minha área" da loja (histórico, repetir) [store]
    │   ├── acessos/PaginaAcessos       → gerar convite e vitrine [rep/gerente/admin]
    │   ├── publico/                    → PaginaConvite e PaginaVitrine (sem login)
    │   └── sistema/                    → PaginaNaoEncontrada, PaginaSemAcesso
    │
    ├── components/        → REUTILIZÁVEIS (não são telas)
    │   ├── interface/     → design system (botões/inputs): Button, Input, Select, SearchSelect,
    │   │                    Badge, Card, Toast, Spinner, Skeleton, Textarea, EmptyState,
    │   │                    BotaoTema (claro/escuro/automático)
    │   ├── layout/        → AppLayout (casca), SideNav, BottomNav, navItems (menu por papel — o
    │   │                     fim de navItemsForRole é `return repItems`, então papel SEM ramo
    │   │                     próprio herda o menu do representante; todo papel novo precisa do seu)
    │   └── comercial/     → CartaoProduto, SeletorTamanho, CartaoDecisao (aprovar/recusar),
    │                        LancarNoErp, AtualizarNoErp, ConfirmarFaturamento, SeletorDeTabela
    │                        (nunca oferece tabela inativa), AvisoDeValorMinimo (o pedido mínimo
    │                        da condição; só avisa), PedidoOriginal (o original x o faturado, peça por peça),
    │                        FracionarPedido (a janela: quantas entregas, a data de cada uma e as
    │                        peças já separadas em partes iguais, ajustáveis — a entrega 1 fica com
    │                        o resto), EntregasDoPedido (o aviso "Pedido fracionado · Entrega 2 de
    │                        3" com um botão por entrega do grupo e a data de envio),
    │                        grade.ts (ordem dos tamanhos)
    │
    ├── store/            → estado global (Zustand)
    │   ├── authStore.ts  → usuário logado + token (persistido)
    │   ├── cartStore.ts  → pedido em montagem (linhas por produto+tamanho)
    │   └── importacaoStore.ts → a planilha lida no Importar pedido, SÓ em memória (sobrevive
    │                       à ida ao cadastro do cliente; não fica gravada no aparelho)
    │
    ├── offline/          → funcionamento sem internet (PWA)
    │   ├── db.ts         → Dexie/IndexedDB (cache de produtos, clientes, pedidos, fila)
    │   ├── sync.ts       → fila de pedidos offline + flush ao reconectar
    │   └── authCache.ts  → login offline (hash da senha guardado local)
    │
    ├── services/api.ts   → cliente HTTP (fetch + Bearer token) — fala com a API
    ├── hooks/            → useOnlineStatus, useSyncOnReconnect, useDecidirPedido, useMinhasTabelas
    │                       (`tabelas` = só as ativas, para escolher; `todas` = com as inativas, para
    │                       reconhecer a tabela em uso; `nomeDe` marca "(inativa no Control)")
    ├── lib/
    │   ├── utils.ts      → cn (classes) + formatBRL (R$)
    │   ├── pedido.ts     → nome do comprador, origem, cor do status e
    │   │                   `decisaoDoPedido` (que decisão cada papel pode tomar);
    │   │                   podeCancelarSolicitacao e a frase da confirmação
    │   ├── donoDoCliente.ts → as linhas "Representante" / "Cadastrado por" da ficha
    │   ├── exclusaoDeCliente.ts → as contas e frases do diálogo "Excluir cliente"
    │   ├── exportOrders.ts → gera a planilha do Control (32 linhas por arquivo;
    │   │                   o excedente vira mais planilhas, SOLTAS — sem .zip
    │   │                   desde 27/11/2026) e entrega por download ou pela
    │   │                   folha de compartilhamento do iPhone. Pedido
    │   │                   fracionado (057) leva "ENTREGA 2/3 - ENVIO 23/10/2026."
    │   │                   no rodapé de toda folha (marcaDaEntrega)
    │   └── planilha/     → o formulário oficial da fábrica
    │       ├── colunas.ts      → tamanho → coluna, e o SISTEMA de grade que
    │       │                     impede uma linha de misturar "XG" com "48"
    │       ├── linhas.ts       → itens do pedido → linhas (uma por ref × grade)
    │       ├── modeloOficial.ts → preenche o .xlsx oficial por dentro do zip,
    │       │                     sem reescrever nada além das células da grade
    │       ├── leitura.ts      → a VOLTA: lê o formulário (mesmo mapa de células —
    │       │                     cabeçalho B2…D50, grade A13:AB44, rodapé A45/AB45-48;
    │       │                     DESC % em fração ou digitado "10"); recusa o que não
    │       │                     tem "REF"/"QUANT" na linha 12
    │       └── importacao.ts   → da planilha lida ao carrinho: junta as partes pela
    │                             página, ref → produto do CATÁLOGO (ativo e com foto),
    │                             coluna → tamanho do produto, "Cor 2"/nome → bolinha
    │                             (sem bolinha vira linha de cor nas notas), CNPJ →
    │                             carteira, COND PGTO → condição. Tudo que não casa é aviso
    └── styles/globals.css → Tailwind + TOKENS de cor (claro e escuro).
                              Nenhuma tela escreve cor crua: use `primary`,
                              `positive`, `warn`, `danger`, `subtle`, `sunken`.
```

> **Fluxo de um clique:** página (modules) → store/services → `services/api.ts` → API.
> Offline: lê do `offline/db.ts` (Dexie) e enfileira em `offline/sync.ts`.

---

## 🛠️ _tools — utilitários (rodam na sua máquina, com acesso ao ERP/rede)

```
_tools/
├── tabelas-2027/
│   ├── extrair.py      → lê os 3 PDFs oficiais → tabelas-2027.json (as 2 faixas)
│   ├── carregar.mjs    → substitui as tabelas de preço pelas do PDF
│   └── carregar-faixa-maior.mjs → preenche price_larger (exige a migração 026)
├── erp-sync/     → APOSENTADO em 16/09/2026: o Control manda tudo pela API de Parceiro.
│   │                Nenhum modo roda contra produção; o código fica como registro.
│   ├── README.md  → LEIA ANTES DE RODAR: a DECISÃO de 16/09/2026 (Firebird aposentado), a de
│   │                15/09/2026 sobre o push-orders e o que cada modo fazia, linha por linha
│   ├── sync.py    → Firebird → Supabase. Modos: full, products, prices, customers,
│   │                stock, reconcile (liga/desliga ativo), prices-audit (diagnóstico), test
│   │                e push-orders — o ÚNICO que escreve NO FIREBIRD do Fábio (insere
│   │                PEDIDO + ITENS_PEDIDO, cunha o número por GEN_ID e CRIA o generator
│   │                se faltar). Contradiz o contrato "nada é escrito no seu ERP".
│   │                VETADO em produção até o Yan decidir com o Fábio. prices/full também
│   │                estão vetados (upsert de preço duplicado) — ver o README.
│   │                Trava no código (fase 0): os modos que gravam recusam sem a env
│   │                ERP_SYNC_PY_LIBERADO=sim NA JANELA do terminal (no .env não vale); o
│   │                push-orders exige ainda companies.canal_pedido_erp='sync_py'.
│   ├── photos.py  → fotos da pasta MARKETING → Supabase Storage → products.image_url.
│   │                Também grava no catálogo: mesmas travas do sync.py
│   │                (ERP_SYNC_PY_LIBERADO=sim + canal_catalogo='firebird'); --dry-run é livre
│   └── fbembed25_x64/ (não versionada) → as DLLs do Firebird ficam AQUI, ao lado do script
├── SQL-PARA-RODAR-057.sql         → a 057 (fracionamento: orders.split_group_id/split_index/split_count/ship_date/
│                                    split_at/split_by + trava + dois índices parciais) para colar nos DOIS bancos
│                                    (idempotente; não depende de outra migração; termina com o NOTIFY). Conferir
│                                    depois com node _tools/conferir-057.mjs (sem argumento mede os dois)
├── SQL-PARA-RODAR-054.sql         → a 054 (papel 'visualizador' no CHECK de users.role) para colar nos DOIS bancos
│                                    (idempotente; só troca o CHECK, não mexe em linha nenhuma; termina com o NOTIFY).
│                                    Conferir depois com node _tools/conferir-054.mjs (sem argumento mede os dois) — e
│                                    o CHECK em si só se lê no SQL Editor, com o SELECT que o script imprime
├── SQL-PARA-RODAR-056.sql         → a 056 (papel 'sac' no CHECK de users.role) para colar nos DOIS bancos (idempotente;
│                                    só troca o CHECK, não mexe em linha nenhuma; termina com o NOTIFY). Conferir depois
│                                    com node _tools/conferir-056.mjs (sem argumento mede os dois) — e o CHECK em si só
│                                    se lê no SQL Editor, com o SELECT que o script imprime
├── SQL-PARA-RODAR-055.sql         → a 055 (pedido inativo: orders.inactive/_at/_by/_note + CHECK do rastro) para colar
│                                    nos DOIS bancos, DEPOIS da 050 (idempotente; termina com o NOTIFY). Conferir depois
│                                    com node _tools/conferir-055.mjs (sem argumento mede os dois)
├── SQL-PARA-RODAR-051.sql         → a 051 (customer_changes) para colar nos DOIS bancos (idempotente; termina com o
│                                    NOTIFY). Conferir depois com node _tools/conferir-051.mjs (sem argumento mede os dois)
├── SQL-PARA-RODAR-050.sql         → a 050 para colar nos DOIS bancos, DEPOIS da 049 (termina com o NOTIFY).
│                                    Conferir depois com node _tools/conferir-050.mjs [raiz da PLUMENE]
├── SQL-PARA-RODAR-049.sql         → a 049 para colar nos DOIS bancos, DEPOIS da 048 (termina com o NOTIFY).
│                                    Conferir depois com node _tools/conferir-049.mjs [raiz da PLUMENE]
├── SQL-PARA-RODAR-048.sql         → a 048 para colar nos DOIS bancos (termina com o NOTIFY). Conferir
│                                    depois com node _tools/conferir-048.mjs [raiz da PLUMENE]
├── SQL-PARA-RODAR-013-042-NA-CS.sql → SÓ NA CORPO SENSUAL: a 013 inteira + o índice único da 042.
│                                    Rodar antes a consulta de repetidos que está no cabeçalho
├── SQL-PARA-RODAR-046-047.sql     → 046 e 047 num arquivo só — JÁ APLICADO nos dois bancos (15/09)
├── SQL-PARA-RODAR-046.sql         → a 046 sozinha (substituída pelo 046-047). Medido em 15/09 09:5x com
│                                    node _tools/conferir-046-047.mjs: 046 e 047 visíveis nos DOIS bancos
├── SQL-PARA-RODAR-042-043-044.sql → medido em 15/09: 043/044 nos dois bancos; a 042 estava na
│                                    PLUMENE e FALTAVA na Corpo Sensual. Meça antes de colar.
├── SQL-PARA-RODAR-041-NA-PLUMENE.sql → JÁ APLICADO. Obsoleto; pode ser removido depois.
├── conferir-*.mjs → medem o ESTADO DO BANCO (o que está aplicado de fato), não o arquivo:
│                    conferir-pendencias (quais migrações rodaram; aceita a raiz da PLUMENE),
│                    conferir-046, conferir-048, conferir-049, conferir-050, conferir-051, conferir-055 e conferir-057 (GET com limit=0, nunca HEAD), conferir-fila-e-tabelas (pedidos parados, tabelas sem
│                    erp_code, reps sem código do ERP) e os demais diagnósticos pontuais
├── canal-de-carga.mjs → a trava de canal dos scripts, num lugar só (19/10/2026).
│                        Dez scripts a importam: as cargas de CADASTRO, de CATÁLOGO e de
│                        RETRATO recusam a empresa cujo canal correspondente não é 'carga'
│                        (com o canal em 'api' quem escreve é o Control, e a carga passaria
│                        por cima). tabelas-2027/carregar.mjs exige os DOIS canais.
└── backup.mjs, importar-*.mjs, faturar-retroativo.mjs, reprecificar-pedidos-abertos.mjs
                 → cargas e consertos pontuais direto no Supabase (fora do app).
                   faturar-retroativo.mjs exige --empresa=<uuid>, é ensaio por padrão
                   (--aplicar grava) e recusa empresa com canal_faturamento='api'.
                   apps/api/src/jobs/seedDemoOrders.ts também exige --empresa=<uuid>
                   e SEED_DEMO_LIBERADO=sim no ambiente da execução.
```

> `_tools/firebird-reader/` **não existe no disco** (este mapa a listava). O `sync.py:38-42`
> ainda a procura como segunda opção para as DLLs; a primeira é `_tools/erp-sync/fbembed25_x64/`.

---

## 🧭 "Quero mexer em X — onde vou?"

| Quero… | Vá em |
|---|---|
| Mudar uma **tela** | `apps/web/src/modules/<área>/` |
| Mudar um **botão/input padrão** | `apps/web/src/components/interface/` |
| Mudar o **menu** | `apps/web/src/components/layout/navItems.ts` |
| Mudar **cores/tema** | `apps/web/src/styles/globals.css` + `tailwind.config.ts` |
| Escrever um **teste** | `tests/` na raiz — `pnpm test` (ou `pnpm verify` p/ tudo) |
| Mudar uma **regra de negócio / endpoint** | `apps/api/src/modules/<área>/*.service.ts` |
| Adicionar **rota na API** | `apps/api/src/modules/<área>/*.router.ts` |
| Mudar um **tipo de dado** | `packages/shared/src/types/` |
| Mudar o **banco** (colunas) | nova migration em `apps/api/src/config/migrations/` |
| Mexer na **API de Parceiro** (o que o Control puxa/confirma/manda) | `apps/api/src/modules/partner/` — e os DOIS docs juntos: `docs/API-PARCEIRO.md` + `apps/web/public/api-parceiro.html`. Rota nova entra também em `ROTAS_DO_PARCEIRO` (`modules/integracao/integracao.service.ts`) para a tela dar o título |
| Mexer no **sync do ERP** (Firebird → Supabase) | NÃO. Aposentado em 16/09/2026: o dado chega pela API de Parceiro (`modules/partner/partner.catalogo.service.ts`, `partner.sync.service.ts`, `partner.retrato.service.ts`) — `_tools/erp-sync/README.md` explica |
| Rodar o **push-orders** (app → Firebird) | NÃO. Morto — o Control puxa a fila e confirma o número; `_tools/erp-sync/README.md`, seção "DECISÃO" |
| Mexer no **offline** | `apps/web/src/offline/` |
```
