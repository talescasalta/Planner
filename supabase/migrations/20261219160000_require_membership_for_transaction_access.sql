-- Repair and import use service_role, so RLS alone cannot enforce membership.
CREATE FUNCTION private.require_transaction_access_membership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Serialize grants with member removal. If the grant wins, the existing
  -- AFTER DELETE trigger revokes it. If removal wins, reject the stale grant.
  PERFORM 1
  FROM public.transactions t
  JOIN public.household_members hm ON hm.household_id = t.household_id
  WHERE t.id = NEW.transaction_id AND hm.user_id = NEW.user_id
  FOR SHARE OF t, hm;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction access requires household membership'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.require_transaction_access_membership()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER require_transaction_access_membership
  AFTER INSERT OR UPDATE OF transaction_id, user_id ON public.transaction_access
  FOR EACH ROW EXECUTE FUNCTION private.require_transaction_access_membership();

-- Remove any grants recreated by older repairs after the member left.
DELETE FROM public.transaction_access ta
USING public.transactions t
WHERE t.id = ta.transaction_id
  AND NOT EXISTS (
    SELECT 1 FROM public.household_members hm
    WHERE hm.household_id = t.household_id AND hm.user_id = ta.user_id
  );
