-- One transaction per B3 file. Never accept asset/owner IDs from spreadsheet rows.
CREATE FUNCTION public.persist_b3_import(
  p_household_id uuid, p_user_id uuid, p_filename text, p_kind text,
  p_snapshot_date date, p_rows jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public
AS $$
DECLARE
  v_import uuid;
  v_created integer;
  v_inserted integer;
BEGIN
  PERFORM 1 FROM public.household_members
    WHERE household_id = p_household_id AND user_id = p_user_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membership required' USING ERRCODE = '42501';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('posicao','movimentacao','negociacao')
     OR (p_kind = 'posicao' AND p_snapshot_date IS NULL)
     OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid B3 file' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.transaction_imports
    (household_id, created_by_user_id, source_filename, source_type, status, row_count)
  VALUES (p_household_id, p_user_id, p_filename, 'b3_' || p_kind, 'parsed', jsonb_array_length(p_rows))
  RETURNING id INTO v_import;

  INSERT INTO public.investment_assets
    (household_id, owner_user_id, product_key, asset_class, ticker, name, issuer, tax_bucket)
  SELECT DISTINCT ON (spec->>'productKey')
    p_household_id, p_user_id, spec->>'productKey', spec->>'assetClass',
    spec->>'ticker', spec->>'name', spec->>'issuer', spec->>'taxBucket'
  FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS r(item, ord)
  CROSS JOIN LATERAL (SELECT item->'spec' AS spec) s
  ORDER BY spec->>'productKey', ord DESC
  ON CONFLICT (household_id, owner_user_id, product_key) DO NOTHING;
  GET DIAGNOSTICS v_created = ROW_COUNT;

  IF p_kind = 'posicao' THEN
    -- Position sheets correct guessed classifications. Never overwrite declared rates.
    WITH last_position AS (
      SELECT DISTINCT ON (item #>> '{spec,productKey}') item, item->'spec' AS spec,
        (item #>> '{spec,classGuessed}')::boolean AS guessed
      FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS r(item, ord)
      ORDER BY item #>> '{spec,productKey}', ord DESC
    )
    UPDATE public.investment_assets a SET
      asset_class = CASE WHEN guessed THEN a.asset_class ELSE spec->>'assetClass' END,
      tax_bucket = CASE WHEN guessed THEN a.tax_bucket ELSE spec->>'taxBucket' END,
      name = CASE WHEN guessed THEN a.name ELSE spec->>'name' END,
      issuer = CASE WHEN guessed THEN a.issuer ELSE spec->>'issuer' END,
      issue_date = coalesce(a.issue_date, (item->>'issueDate')::date),
      maturity_date = coalesce(a.maturity_date, (item->>'maturityDate')::date),
      index_type = coalesce(a.index_type, item->>'indexType')
    FROM last_position
    WHERE a.household_id = p_household_id AND a.owner_user_id = p_user_id
      AND a.product_key = spec->>'productKey';

    INSERT INTO public.investment_snapshots
      (household_id, asset_id, snapshot_date, institution, quantity,
       close_price, gross_value, net_value, applied_value, import_id)
    SELECT p_household_id, a.id, p_snapshot_date, item->>'institution',
      (item->>'quantity')::numeric, (item->>'closePrice')::numeric,
      (item->>'grossValue')::numeric, (item->>'netValue')::numeric,
      (item->>'appliedValue')::numeric, v_import
    FROM jsonb_array_elements(p_rows) item
    LEFT JOIN public.investment_assets a ON a.household_id = p_household_id
      AND a.owner_user_id = p_user_id AND a.product_key = item #>> '{spec,productKey}'
    ON CONFLICT (household_id, asset_id, snapshot_date) DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    INSERT INTO public.investment_quotes (household_id, asset_id, quote_date, price, source)
    SELECT p_household_id, a.id, p_snapshot_date, (item->>'closePrice')::numeric, 'snapshot'
    FROM jsonb_array_elements(p_rows) item
    JOIN public.investment_assets a ON a.household_id = p_household_id
      AND a.owner_user_id = p_user_id AND a.product_key = item #>> '{spec,productKey}'
    WHERE item->>'closePrice' IS NOT NULL
    ON CONFLICT (asset_id, quote_date) DO NOTHING;
  ELSE
    INSERT INTO public.investment_events
      (household_id, asset_id, event_date, event_type, direction, quantity, unit_price,
       total_value, institution, raw_product, source, dedup_key, import_id)
    SELECT p_household_id, a.id, (item->>'eventDate')::date, item->>'eventType',
      item->>'direction', (item->>'quantity')::numeric, (item->>'unitPrice')::numeric,
      (item->>'totalValue')::numeric, item->>'institution', item->>'rawProduct',
      'b3_' || p_kind, item->>'dedupKey', v_import
    FROM jsonb_array_elements(p_rows) item
    LEFT JOIN public.investment_assets a ON a.household_id = p_household_id
      AND a.owner_user_id = p_user_id AND a.product_key = item #>> '{spec,productKey}'
    ON CONFLICT (household_id, dedup_key) DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;
  END IF;
  RETURN jsonb_build_object('import_id', v_import, 'assets_created', v_created, 'inserted', v_inserted);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.persist_b3_import(uuid, uuid, text, text, date, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.persist_b3_import(uuid, uuid, text, text, date, jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.persist_b3_import(uuid, uuid, text, text, date, jsonb) TO service_role;
