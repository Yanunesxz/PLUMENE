-- ─────────────────────────────────────────────────────────────────────────────
-- Migração 059 — PEDIDO VENDIDO × PEDIDO ATENDIDO
-- Executar no Supabase SQL Editor, nos DOIS bancos (CS e PLUMENE). Idempotente
-- e aditiva: nenhuma coluna existente muda, nenhuma linha é gravada ou apagada.
--
-- Pedido do Yan (03/12/2026): ver as duas versões do pedido — a que CHEGOU
-- (Vendido) e a que foi lançada no Control (Atendido), com o % entre elas.
--
-- O Vendido é a foto de `order_originals` (044), que passa a ser tirada na
-- APROVAÇÃO (motivo 'aprovacao'), não mais só no primeiro corte. O Atendido
-- fecha quando o pedido volta FATURADO. A tabela não muda:
-- `motivo` é TEXT sem CHECK. O que esta migração acrescenta é só o "de onde
-- veio" que o pedido ainda não guardava: a planilha.
--
-- A API sobe ANTES deste SQL: sem a coluna, o pedido importado continua
-- entrando, só não fica marcado como "importado da planilha".
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS import_source TEXT;

ALTER TABLE orders DROP CONSTRAINT IF EXISTS chk_orders_import_source;
ALTER TABLE orders ADD CONSTRAINT chk_orders_import_source
  CHECK (import_source IS NULL OR import_source IN ('planilha'));

COMMENT ON COLUMN orders.import_source IS
  'Como o pedido entrou (migração 059): ''planilha'' = "Importar pedido" (modelo oficial). NULL = montado à mão no app.';

-- O painel de atendimento lê o mês inteiro de fotos de uma vez.
CREATE INDEX IF NOT EXISTS idx_order_originals_company_guardado
  ON order_originals (company_id, guardado_em);

-- Recarrega o cache do Supabase (sem isto a coluna pode ficar invisível para a
-- API — erro PGRST204).
NOTIFY pgrst, 'reload schema';

-- ─── Conferência ─────────────────────────────────────────────────────────────
-- SELECT o.order_number, o.import_source, oo.motivo, oo.pecas AS vendido_pecas,
--        oo.total AS vendido_total, o.total AS hoje_total, o.status
--   FROM orders o LEFT JOIN order_originals oo ON oo.order_id = o.id
--  ORDER BY o.created_at DESC LIMIT 20;
