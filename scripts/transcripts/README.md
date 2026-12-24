# Transcript summaries

Huntr calls no AI. A summary is written outside, from the transcripts, and
imported after a check. Both scripts use the Supabase and Alpha Vantage
variables in `.env.local`, and need migration 017 applied.

## 1. Export

```bash
npm run transcripts:export -- ELF 2027Q2
```

The quarter is the company's **fiscal** one: e.l.f.'s call of November 2026
is `2027Q2`. It writes that transcript and the one before to `.transcripts/`:

```
.transcripts/ELF-2027Q2.json
.transcripts/ELF-2027Q1.json
```

Git ignores the folder; the text belongs to its provider, so keep it out of
the repository. What Huntr has stored is read from there. What is missing is
downloaded and counts against the day's requests (`TRANSCRIPTS_DAILY_API_CAP`).

Each file is a list of turns. **`turn` is the number a summary cites.**

```json
{ "ticker": "ACME", "quarter": "2027Q2", "turns": [{ "turn": 1, "speaker": "Operator", "title": "Operator", "text": "…" }] }
```

## 2. Write the summary

One JSON file, in English. [`example-summary.json`](example-summary.json) is
a full one for an invented company.

| Field | What goes in it |
|---|---|
| `ticker`, `quarter` | `"ELF"`, `"2027Q2"` |
| `previousQuarter` | `"2027Q1"`, or `null` if there is no transcript of it |
| `conclusion` | One or two sentences |
| `metrics` | 1 to 15 rows: `name`, `previous`, `current`. A side the calls do not give is `null` |
| `beneathTheSurface` | 1 to 10: what matters and is easy to miss |
| `openQuestions` | 0 to 10: questions left without a clear answer, and contradictions |
| `watchNext.good`, `watchNext.bad` | 1 to 10 each: signals for next quarter |

Everything but `name` is a point:

```json
{
  "text": "Sales rose 10% from one quarter to the next.",
  "cites": [{ "quarter": "2027Q1", "turn": 2 }, { "quarter": "2027Q2", "turn": 2 }],
  "calculated": [{ "value": "10%", "operation": "(220 - 200) / 200 * 100" }]
}
```

- **Every point cites** one to six turns, of either quarter.
- **Every figure must be in the turns it cites**, with the same unit:
  "$0.3 billion" is "$300 million", but "5 million" is not "5%".
- **A figure you worked out goes in `calculated`**, written as in the text.
  The operation takes `+ - * /` and parentheses, its numbers must be in the
  cited turns (1, 100 and 1000 are free), and it must give that figure. The
  page marks it "Calculated" and shows the operation.
- **No advice**: nothing about buying or selling, price targets, or anyone's
  portfolio.

## 3. Import

```bash
npm run transcripts:import -- .transcripts/ELF-2027Q2.summary.json
```

It lists everything to fix, or saves the summary. Importing the same quarter
again replaces it.

**What the check cannot see:** that a figure is about what the text says it
is about, or that the turn supports the point. It proves a number was said in
that turn, not that it was understood. Read it before importing.
