-- ─────────────────────────────────────────────────────────
-- 017 — earnings call transcripts, their summaries and who opened what
--
-- The provider gives few requests a day and the text is not for the public,
-- so nothing here goes in stock_cache, which anyone can read. Every table
-- has RLS on and no policy, and the API roles hold no privilege: only the
-- server, with the service role, reads or writes them.
--
-- The limits are decided in transcript_open, under locks, so two tabs or two
-- Vercel instances cannot both take the last credit or send the same request
-- twice. Its order, from the reader's side:
--
--   1. The company must be one already opened today, or a credit must be left.
--   2. A stored transcript is handed over: the credit is spent.
--   3. Known not to exist (asked in the last 24 hours): nothing is spent.
--   4. Someone is downloading it right now: the caller waits and asks again.
--   5. Otherwise the credit and the request are reserved together, and the
--      caller downloads. transcript_finish stores the answer and settles the
--      credit. The request stays counted whatever comes back.
--
-- A day is a UTC day everywhere.
-- ─────────────────────────────────────────────────────────

BEGIN;

-- One row per company and fiscal quarter. Found: kept for good. Missing and
-- fetching: only until expires_at.
CREATE TABLE IF NOT EXISTS public.transcripts (
  ticker          TEXT        NOT NULL CHECK (ticker = upper(ticker) AND ticker <> ''),
  fiscal_year     SMALLINT    NOT NULL CHECK (fiscal_year BETWEEN 2000 AND 2100),
  fiscal_quarter  SMALLINT    NOT NULL CHECK (fiscal_quarter BETWEEN 1 AND 4),
  status          TEXT        NOT NULL CHECK (status IN ('found', 'missing', 'fetching')),
  -- [{ speaker, title, content, sentiment }], as the provider sends them.
  turns           JSONB,
  -- Whoever holds it is the one downloading.
  lease           UUID,
  expires_at      TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ticker, fiscal_year, fiscal_quarter),
  CHECK ((status = 'found') = (turns IS NOT NULL)),
  CHECK ((status = 'found') = (expires_at IS NULL)),
  CHECK ((status = 'fetching') = (lease IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS public.transcript_summaries (
  ticker          TEXT        NOT NULL CHECK (ticker = upper(ticker) AND ticker <> ''),
  fiscal_year     SMALLINT    NOT NULL CHECK (fiscal_year BETWEEN 2000 AND 2100),
  fiscal_quarter  SMALLINT    NOT NULL CHECK (fiscal_quarter BETWEEN 1 AND 4),
  summary         JSONB       NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ticker, fiscal_year, fiscal_quarter)
);

-- One row per account, day and company. It takes one of the day's credits
-- once delivered, or while a download is under way; a row that is neither was
-- given back, and stays only to remember its downloads.
CREATE TABLE IF NOT EXISTS public.transcript_credits (
  user_id         UUID        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  day             DATE        NOT NULL,
  ticker          TEXT        NOT NULL,
  delivered       BOOLEAN     NOT NULL DEFAULT FALSE,
  pending         SMALLINT    NOT NULL DEFAULT 0 CHECK (pending >= 0),
  -- A download that never came back stops holding the credit here.
  reserved_until  TIMESTAMPTZ,
  downloads       SMALLINT    NOT NULL DEFAULT 0 CHECK (downloads >= 0),
  PRIMARY KEY (user_id, day, ticker)
);

-- Requests sent to the provider, everyone's together.
CREATE TABLE IF NOT EXISTS public.transcript_api_usage (
  day   DATE    PRIMARY KEY,
  used  INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0)
);

ALTER TABLE public.transcripts          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transcript_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transcript_credits   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transcript_api_usage ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.transcripts, public.transcript_summaries, public.transcript_credits, public.transcript_api_usage
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.transcripts, public.transcript_summaries, public.transcript_credits, public.transcript_api_usage
  TO service_role;

-- What the account has used today.
CREATE OR REPLACE FUNCTION public.transcript_allowance(p_user UUID)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'companies', coalesce(jsonb_agg(c.ticker ORDER BY c.ticker)
                   FILTER (WHERE c.delivered OR (c.pending > 0 AND c.reserved_until > now())), '[]'::jsonb),
    'downloads', coalesce(sum(c.downloads), 0)
  )
  FROM public.transcript_credits c
  WHERE c.user_id = p_user AND c.day = (now() AT TIME ZONE 'utc')::date;
$$;

-- p_user is NULL for the maintenance scripts: no credits, but the same
-- ceiling on requests.
CREATE OR REPLACE FUNCTION public.transcript_open(
  p_user UUID, p_ticker TEXT, p_year INT, p_quarter INT,
  p_max_companies INT, p_max_downloads INT, p_api_cap INT
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_day    DATE := (now() AT TIME ZONE 'utc')::date;
  v_used   JSONB;
  v_row    public.transcripts%ROWTYPE;
  v_lease  UUID;
BEGIN
  -- Always in this order (account, transcript, day's counter): no deadlocks.
  IF p_user IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('transcripts:user:' || p_user, 0));
    v_used := public.transcript_allowance(p_user);
    IF NOT v_used->'companies' ? p_ticker AND jsonb_array_length(v_used->'companies') >= p_max_companies THEN
      RETURN jsonb_build_object('outcome', 'no_credits');
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(format('transcripts:doc:%s:%s:%s', p_ticker, p_year, p_quarter), 0));
  SELECT * INTO v_row FROM public.transcripts t
    WHERE t.ticker = p_ticker AND t.fiscal_year = p_year AND t.fiscal_quarter = p_quarter;

  IF v_row.status = 'found' THEN
    IF p_user IS NOT NULL THEN
      INSERT INTO public.transcript_credits AS c (user_id, day, ticker, delivered) VALUES (p_user, v_day, p_ticker, TRUE)
        ON CONFLICT (user_id, day, ticker) DO UPDATE SET delivered = TRUE;
    END IF;
    RETURN jsonb_build_object('outcome', 'ready', 'turns', v_row.turns);
  END IF;
  IF v_row.status = 'missing' AND v_row.expires_at > now() THEN
    RETURN jsonb_build_object('outcome', 'missing');
  END IF;
  IF v_row.status = 'fetching' AND v_row.expires_at > now() THEN
    RETURN jsonb_build_object('outcome', 'busy');
  END IF;

  IF p_user IS NOT NULL AND (v_used->>'downloads')::int >= p_max_downloads THEN
    RETURN jsonb_build_object('outcome', 'no_downloads');
  END IF;
  INSERT INTO public.transcript_api_usage (day) VALUES (v_day) ON CONFLICT DO NOTHING;
  UPDATE public.transcript_api_usage u SET used = u.used + 1 WHERE u.day = v_day AND u.used < p_api_cap;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'cap_reached');
  END IF;

  -- Longer than a request is allowed to live (60 seconds), so a lease only
  -- runs out when whoever held it is gone.
  v_lease := gen_random_uuid();
  INSERT INTO public.transcripts AS t (ticker, fiscal_year, fiscal_quarter, status, lease, expires_at)
    VALUES (p_ticker, p_year, p_quarter, 'fetching', v_lease, now() + interval '2 minutes')
    ON CONFLICT (ticker, fiscal_year, fiscal_quarter)
    DO UPDATE SET status = 'fetching', lease = v_lease, expires_at = excluded.expires_at, updated_at = now();
  IF p_user IS NOT NULL THEN
    INSERT INTO public.transcript_credits AS c (user_id, day, ticker, pending, reserved_until, downloads)
      VALUES (p_user, v_day, p_ticker, 1, now() + interval '2 minutes', 1)
      ON CONFLICT (user_id, day, ticker) DO UPDATE SET
        pending = CASE WHEN c.reserved_until > now() THEN c.pending + 1 ELSE 1 END,
        reserved_until = excluded.reserved_until,
        downloads = c.downloads + 1;
  END IF;
  RETURN jsonb_build_object('outcome', 'download', 'lease', v_lease, 'day', v_day);
END;
$$;

-- p_turns: the transcript. Without it, p_missing says whether it does not
-- exist (remembered 24 hours) or could not be had (not remembered at all).
CREATE OR REPLACE FUNCTION public.transcript_finish(
  p_user UUID, p_day DATE, p_ticker TEXT, p_year INT, p_quarter INT,
  p_lease UUID, p_turns JSONB, p_missing BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_user IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('transcripts:user:' || p_user, 0));
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(format('transcripts:doc:%s:%s:%s', p_ticker, p_year, p_quarter), 0));

  IF p_turns IS NOT NULL THEN
    -- Kept even if the lease ran out: it was paid for.
    UPDATE public.transcripts t
      SET status = 'found', turns = p_turns, lease = NULL, expires_at = NULL, updated_at = now()
      WHERE t.ticker = p_ticker AND t.fiscal_year = p_year AND t.fiscal_quarter = p_quarter AND t.status <> 'found';
  ELSIF p_missing THEN
    UPDATE public.transcripts t
      SET status = 'missing', lease = NULL, expires_at = now() + interval '24 hours', updated_at = now()
      WHERE t.ticker = p_ticker AND t.fiscal_year = p_year AND t.fiscal_quarter = p_quarter AND t.lease = p_lease;
  ELSE
    DELETE FROM public.transcripts t
      WHERE t.ticker = p_ticker AND t.fiscal_year = p_year AND t.fiscal_quarter = p_quarter AND t.lease = p_lease;
  END IF;

  IF p_user IS NOT NULL THEN
    UPDATE public.transcript_credits c
      SET pending = greatest(c.pending - 1, 0), delivered = c.delivered OR p_turns IS NOT NULL
      WHERE c.user_id = p_user AND c.day = p_day AND c.ticker = p_ticker;
  END IF;
END;
$$;

-- Functions are open to everyone unless told otherwise.
REVOKE EXECUTE ON FUNCTION public.transcript_allowance(UUID) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.transcript_open(UUID, TEXT, INT, INT, INT, INT, INT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.transcript_finish(UUID, DATE, TEXT, INT, INT, UUID, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transcript_allowance(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.transcript_open(UUID, TEXT, INT, INT, INT, INT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.transcript_finish(UUID, DATE, TEXT, INT, INT, UUID, JSONB, BOOLEAN) TO service_role;

COMMIT;
