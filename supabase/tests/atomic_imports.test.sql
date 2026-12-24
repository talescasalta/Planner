BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = extensions, public;
SELECT plan(3);

-- Mirror hosted table privileges in the local CLI, only until ROLLBACK.
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.household_members, public.transactions,
  public.transaction_access, public.transaction_imports, public.investment_assets,
  public.investment_snapshots, public.investment_quotes, public.investment_events TO service_role;

INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('11111111-1111-1111-1111-111111111111', 'imports@example.test', '{}');
INSERT INTO public.households (id, name) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Grupo de teste');
INSERT INTO public.household_members (household_id, user_id, role) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111', 'admin');

DO $permissions$
DECLARE
  signature text;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.persist_bank_import(uuid,uuid,text,text,text,text,jsonb)',
    'public.persist_b3_import(uuid,uuid,text,text,date,jsonb)'
  ] LOOP
    IF has_function_privilege('anon', signature, 'EXECUTE')
       OR has_function_privilege('authenticated', signature, 'EXECUTE')
       OR NOT has_function_privilege('service_role', signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected grant for %', signature;
    END IF;
  END LOOP;
END;
$permissions$;
SELECT pass('Apenas service_role entre os papéis da API executa as importações');

SET LOCAL ROLE service_role;
DO $bank$
DECLARE
  h uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  u uuid := '11111111-1111-1111-1111-111111111111';
  rows_json jsonb;
  result jsonb;
BEGIN
  SELECT jsonb_agg(jsonb_build_object(
    'date','2026-01-01','description','Teste','amount',-1,'currency','BRL',
    'reference_month','2026-01','import_dedup_key',n::text,
    'classification_method','imported','review_status','needs_review'
  )) INTO rows_json FROM generate_series(1,1001) AS n;
  BEGIN
    PERFORM public.persist_bank_import(h,gen_random_uuid(),'test.csv','bank_account','Conta','2026-01',rows_json);
    RAISE EXCEPTION 'Non-member was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    -- Missing filename fails after both transaction and access inserts.
    PERFORM public.persist_bank_import(h,u,NULL,'bank_account','Conta','2026-01',rows_json);
    RAISE EXCEPTION 'Invalid filename was accepted';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM transactions WHERE household_id=h) THEN
    RAISE EXCEPTION 'Bank rollback failed';
  END IF;
  result := public.persist_bank_import(h,u,'test.csv','bank_account','Conta','2026-01',rows_json);
  IF jsonb_array_length(result->'transaction_ids') IS DISTINCT FROM 1001 OR
    NOT EXISTS (SELECT 1 FROM transaction_imports WHERE id=(result->>'import_id')::uuid
      AND household_id=h AND created_by_user_id=u AND row_count=1001 AND status='parsed') OR
    (SELECT count(*) FROM transaction_access WHERE user_id=u AND can_edit AND can_read) <> 1001 THEN
    RAISE EXCEPTION 'Missing rows or access';
  END IF;
  result := public.persist_bank_import(h,u,'test.csv','bank_account','Conta','2026-01',rows_json);
  IF result->'transaction_ids' IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'Bank duplicate'; END IF;
  -- Another spelling is the same account; another account is another purchase.
  result := public.persist_bank_import(h,u,'test.csv','bank_account','CONTA','2026-01',rows_json);
  IF result->'transaction_ids' IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'Account case duplicate'; END IF;
  result := public.persist_bank_import(h,u,'test.csv','bank_account','Outra conta','2026-01',rows_json);
  IF jsonb_array_length(result->'transaction_ids') IS DISTINCT FROM 1001 THEN
    RAISE EXCEPTION 'Other account was dropped';
  END IF;
END;
$bank$;
RESET ROLE;
SELECT pass('Banco reverte falha tardia, grava 1.001 acessos e aceita reenvio sem duplicar');

SET LOCAL ROLE service_role;
DO $b3$
DECLARE
  h uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  u uuid := '11111111-1111-1111-1111-111111111111';
  row_data jsonb := '{"spec":{"productKey":"TEST3","assetClass":"acao","name":"Teste",
    "taxBucket":"acoes","classGuessed":false},"quantity":2,"closePrice":5}';
  result jsonb;
BEGIN
  BEGIN
    PERFORM public.persist_b3_import(h,gen_random_uuid(),'p.xlsx','posicao','2026-01-02','[]');
    RAISE EXCEPTION 'Non-member was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    -- Missing netValue fails after the import header and asset writes.
    PERFORM public.persist_b3_import(h,u,'p.xlsx','posicao','2026-01-02',jsonb_build_array(row_data));
    RAISE EXCEPTION 'Invalid position was accepted';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM investment_assets WHERE household_id=h)
     OR EXISTS (SELECT 1 FROM transaction_imports WHERE household_id=h AND source_type='b3_posicao') THEN
    RAISE EXCEPTION 'B3 rollback failed';
  END IF;
  row_data := row_data || '{"netValue":10}';
  result := public.persist_b3_import(h,u,'p.xlsx','posicao','2026-01-02',jsonb_build_array(row_data));
  IF result->>'assets_created' <> '1' OR result->>'inserted' <> '1' OR
     (SELECT count(*) FROM investment_quotes WHERE household_id=h AND price=5) <> 1 THEN
    RAISE EXCEPTION 'Missing position or quote';
  END IF;
  UPDATE investment_assets SET index_type='cdi' WHERE household_id=h AND owner_user_id=u;
  result := public.persist_b3_import(h,u,'p.xlsx','posicao','2026-01-02',
    jsonb_build_array(row_data || '{"closePrice":6,"indexType":"pre"}'));
  IF result->>'inserted' IS DISTINCT FROM '0'
    OR NOT EXISTS (SELECT 1 FROM investment_assets WHERE household_id=h AND owner_user_id=u AND index_type='cdi')
    OR NOT EXISTS (SELECT 1 FROM investment_quotes WHERE household_id=h AND price=5) THEN
    RAISE EXCEPTION 'Reimport changed a declared index or quote';
  END IF;
  row_data := row_data || '{"eventDate":"2026-01-01","eventType":"Compra","direction":"credit",
    "rawProduct":"Teste","dedupKey":"teste-1"}';
  result := public.persist_b3_import(h,u,'m.xlsx','movimentacao',NULL,jsonb_build_array(row_data));
  IF result->>'inserted' <> '1' OR result->>'assets_created' <> '0' THEN
    RAISE EXCEPTION 'Event should reuse the existing asset';
  END IF;
END;
$b3$;
RESET ROLE;
SELECT pass('B3 exige vínculo, reverte falhas, reutiliza ativos e preserva cotações');
SELECT * FROM finish();
ROLLBACK;
