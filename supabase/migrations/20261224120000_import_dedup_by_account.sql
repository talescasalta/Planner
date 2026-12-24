-- The same purchase on the same day in two accounts (two people, two cards) is
-- two transactions. The old index ignored the account, so the second one was
-- dropped without a word. The new one is strictly looser: it cannot fail on
-- existing rows, and every key already stored stays valid.
CREATE UNIQUE INDEX transactions_import_dedup_account_unique_idx
  ON public.transactions (
    household_id, reference_month, import_dedup_key, (lower(COALESCE(source_name, '')))
  );
DROP INDEX public.transactions_import_dedup_unique_idx;

-- Same function as in 20261219161000, with the conflict target above.
CREATE OR REPLACE FUNCTION public.persist_bank_import(
  p_household_id uuid,
  p_user_id uuid,
  p_source_filename text,
  p_source_type text,
  p_account_name text,
  p_reference_month text,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_import_id uuid;
  v_transaction_ids uuid[];
BEGIN
  -- Serialize a member's removal against the initial access grant.
  PERFORM 1
  FROM public.household_members AS member
  WHERE member.household_id = p_household_id AND member.user_id = p_user_id
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import creator must belong to the household' USING ERRCODE = '42501';
  END IF;

  IF p_source_type IS NULL OR p_source_type NOT IN (
    'bank_account', 'credit_card', 'vale_alimentacao', 'vale_refeicao'
  ) OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid bank import' USING ERRCODE = '22023';
  END IF;

  WITH inserted AS (
    INSERT INTO public.transactions (
      household_id, created_by_user_id, source_type, source_name,
      date, description, clean_description, amount, currency, reference_month,
      import_dedup_key, installment_number, installment_total, installment_group_key,
      classification_method, review_status, classification_suggestion
    )
    SELECT
      p_household_id, p_user_id, p_source_type, p_account_name,
      input.date, input.description, input.clean_description, input.amount, input.currency, input.reference_month,
      input.import_dedup_key, input.installment_number, input.installment_total, input.installment_group_key,
      input.classification_method, input.review_status, input.classification_suggestion
    FROM jsonb_to_recordset(p_rows) AS input (
      date date, description text, clean_description text, amount numeric, currency text,
      reference_month text, import_dedup_key text, installment_number smallint,
      installment_total smallint, installment_group_key text, classification_method text,
      review_status text, classification_suggestion jsonb
    )
    ORDER BY input.reference_month, input.import_dedup_key
    ON CONFLICT (household_id, reference_month, import_dedup_key, (lower(COALESCE(source_name, '')))) DO NOTHING
    RETURNING id
  )
  SELECT COALESCE(array_agg(id), ARRAY[]::uuid[]) INTO v_transaction_ids FROM inserted;

  -- A failed grant rolls back the transactions as well as the batch metadata.
  INSERT INTO public.transaction_access (transaction_id, user_id, can_read, can_edit)
  SELECT id, p_user_id, true, true FROM unnest(v_transaction_ids) AS inserted(id);

  INSERT INTO public.transaction_imports (
    household_id, created_by_user_id, source_filename, source_type, account_name,
    reference_month, status, row_count
  ) VALUES (
    p_household_id, p_user_id, p_source_filename, p_source_type, p_account_name,
    p_reference_month,
    CASE WHEN cardinality(v_transaction_ids) = 0 THEN 'classified' ELSE 'parsed' END,
    cardinality(v_transaction_ids)
  )
  RETURNING id INTO v_import_id;

  RETURN jsonb_build_object('import_id', v_import_id, 'transaction_ids', v_transaction_ids);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.persist_bank_import(uuid, uuid, text, text, text, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.persist_bank_import(uuid, uuid, text, text, text, text, jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.persist_bank_import(uuid, uuid, text, text, text, text, jsonb) TO service_role;
