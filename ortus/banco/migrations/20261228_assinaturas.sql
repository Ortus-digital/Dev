-- =====================================================================
-- 20261228_assinaturas.sql
--
-- O link de pagamento lembra qual Access Token do Mercado Pago o abriu.
-- Trocado o token, o link pode levar a outra conta: a API não o entrega
-- mais, e o próximo pedido cria um novo.
--
-- Fica só o resumo, nunca o token. Vazio é link de antes desta coluna, e
-- também não é entregue. Não apaga nem muda dado nenhum. Idempotente.
-- =====================================================================

BEGIN;

ALTER TABLE public.faturas ADD COLUMN IF NOT EXISTS link_token TEXT;
ALTER TABLE public.assinatura_pedidos ADD COLUMN IF NOT EXISTS link_token TEXT;

COMMENT ON COLUMN public.faturas.link_token IS 'Resumo do Access Token do Mercado Pago que abriu link_pagamento. Com outro token em uso, o link não é mais entregue.';
COMMENT ON COLUMN public.assinatura_pedidos.link_token IS 'Resumo do Access Token do Mercado Pago que abriu link_pagamento. Com outro token em uso, o link não é mais entregue.';

INSERT INTO public.ortus_schema_migrations (id) VALUES ('20261228_assinaturas')
ON CONFLICT (id) DO NOTHING;

COMMIT;
