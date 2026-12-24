-- Undoes 017. It deletes the stored transcripts, which cost a request each,
-- and the summaries: export them first if they matter.
BEGIN;
DROP FUNCTION IF EXISTS public.transcript_finish(UUID, DATE, TEXT, INT, INT, UUID, JSONB, BOOLEAN);
DROP FUNCTION IF EXISTS public.transcript_open(UUID, TEXT, INT, INT, INT, INT, INT);
DROP FUNCTION IF EXISTS public.transcript_allowance(UUID);
DROP TABLE IF EXISTS public.transcript_api_usage, public.transcript_credits, public.transcript_summaries, public.transcripts;
COMMIT;
