-- Ledger guarantees that live in the database, not the app (PLAN §D1, CLAUDE.md money rules 2 and 3).
--
-- Functions use `SET search_path = ''` and reach tables through TG_TABLE_SCHEMA, so they behave the
-- same in Supabase's `public` schema and in the per-test schemas.

-- The chart of accounts (PLAN §D2).
INSERT INTO "ledger_accounts" ("code", "name", "kind", "description") VALUES
  ('cust_posted',  'Customer posted cash',      'customer', 'Posted money. Mirrors Increase''s current balance.'),
  ('cust_holds',   'Customer holds',            'customer', 'Holds against available balance (always <= 0). Mirrors negative Pending Transactions.'),
  ('hold_contra',  'Hold contra',               'system',   'Offsets holds. A hold is not a money movement, so this keeps hold journals balanced.'),
  ('card_network', 'Card network clearing',     'system',   'Merchants on the other side of card settlements and refunds.'),
  ('ach_network',  'ACH network',               'system',   'ACH counterparties: inbound senders and outbound payees.'),
  ('adjustments',  'Ops adjustments',           'system',   'Offset for ops corrections approved by a second ops user.'),
  ('suspense',     'Suspense',                  'system',   'Increase categories we have not mapped. Posting here opens a discrepancy.')
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint

-- Append-only: journal_entries, ledger_lines and audit_log reject UPDATE, DELETE and TRUNCATE.
-- Corrections are new journals linked through corrects_journal_id.
CREATE OR REPLACE FUNCTION "reject_ledger_mutation"() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'integrity_constraint_violation',
          HINT = 'Post a new journal linked through corrects_journal_id instead.';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "journal_entries_append_only" BEFORE UPDATE OR DELETE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION "reject_ledger_mutation"();
--> statement-breakpoint
CREATE TRIGGER "journal_entries_no_truncate" BEFORE TRUNCATE ON "journal_entries"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_ledger_mutation"();
--> statement-breakpoint
CREATE TRIGGER "ledger_lines_append_only" BEFORE UPDATE OR DELETE ON "ledger_lines"
  FOR EACH ROW EXECUTE FUNCTION "reject_ledger_mutation"();
--> statement-breakpoint
CREATE TRIGGER "ledger_lines_no_truncate" BEFORE TRUNCATE ON "ledger_lines"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_ledger_mutation"();
--> statement-breakpoint
CREATE TRIGGER "audit_log_append_only" BEFORE UPDATE OR DELETE ON "audit_log"
  FOR EACH ROW EXECUTE FUNCTION "reject_ledger_mutation"();
--> statement-breakpoint
CREATE TRIGGER "audit_log_no_truncate" BEFORE TRUNCATE ON "audit_log"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_ledger_mutation"();
--> statement-breakpoint

-- Zero-sum: at commit, every journal touched in the transaction has at least two lines summing to 0.
-- Deferred, so a journal and its lines can be inserted in separate statements of one transaction.
-- Fired by both tables: by journal_entries so a journal with no lines can't commit, and by ledger_lines
-- so lines can't be added to an existing journal. (Lines can never be updated or deleted.)
CREATE OR REPLACE FUNCTION "assert_journal_balanced"() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  jid bigint;
  n bigint;
  total numeric;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    jid := NEW.id;
  ELSE
    jid := NEW.journal_id;
  END IF;
  EXECUTE format('SELECT count(*), coalesce(sum(amount_cents), 0) FROM %I.ledger_lines WHERE journal_id = $1', TG_TABLE_SCHEMA)
    INTO n, total USING jid;
  IF n < 2 OR total <> 0 THEN
    RAISE EXCEPTION 'journal % is unbalanced: % line(s) summing to % cents', jid, n, total
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "journal_entries_balanced" AFTER INSERT ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "assert_journal_balanced"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ledger_lines_balanced" AFTER INSERT ON "ledger_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "assert_journal_balanced"();
--> statement-breakpoint

-- Supabase's Data API roles get nothing. RLS is enabled with no policies on every table, and the
-- grants are revoked too, so the API is locked twice. The app connects as the table owner, which
-- bypasses RLS. Docker Postgres has no such roles, so this is a no-op there.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM %I', current_schema(), r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM %I', current_schema(), r);
    END IF;
  END LOOP;
END;
$$;
