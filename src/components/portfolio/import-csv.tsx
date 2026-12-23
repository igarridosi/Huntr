"use client";

import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { FeedbackToastVariant } from "@/components/ui/feedback-toast";
import { ImportHistory, type ChosenTickers } from "@/components/portfolio/import-history";
import { Notice } from "@/components/portfolio/notice";
import { isBrokerHistory, readBrokerHistory, type BrokerHistory } from "@/lib/portfolio/broker-history";
import { brokerCompanies, identifyCompanies } from "@/lib/portfolio/identify";
import { MarketDataUnavailableError } from "@/lib/stock-snapshots";
import { cn } from "@/lib/utils";
import type { Portfolio, PortfolioImportResult } from "@/types/portfolio";

export type ImportNotice = { title: string; message?: string; variant: FeedbackToastVariant };

const NO_MARKET_DATA = "Market data is unavailable right now, so nothing was changed. Please try again in a few minutes.";

/**
 * The "CSV file" side of the import. Huntr's own export is saved as soon as it
 * has been read; a broker's history, in one file or several, is shown first.
 */
export function ImportCsv({
  portfolio,
  onImportFile,
  onImportHistory,
  onPasteInstead,
  onNotify,
  onClose,
}: {
  portfolio: Portfolio;
  onImportFile: (file: File) => Promise<PortfolioImportResult>;
  onImportHistory: (history: BrokerHistory, tickers: ChosenTickers) => void;
  onPasteInstead: () => void;
  onNotify: (notice: ImportNotice) => void;
  onClose: () => void;
}) {
  const [isDragActive, setIsDragActive] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ history: BrokerHistory; tickers: ChosenTickers } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isEmpty = portfolio.positions.length === 0;

  const importHuntrFile = async (file: File) => {
    const result = await onImportFile(file);
    if (result.mode === "unknown-format") {
      setFailure("This file is neither Huntr's export nor a Trading 212 history.");
      return;
    }
    const unknown = result.skippedUnknownTickers.join(", ");
    onNotify(
      result.importedCount === 0
        ? {
            title: "No positions imported",
            message: `No valid rows were found.${unknown ? ` Unknown tickers: ${unknown}.` : ""}`,
            variant: "warning",
          }
        : {
            title: "CSV imported correctly",
            message: `${result.importedCount} positions imported.${unknown ? ` Not found in Huntr: ${unknown}.` : ""}`,
            variant: unknown ? "warning" : "success",
          }
    );
    onClose();
  };

  const handleFiles = async (files: File[]) => {
    if (files.length === 0 || busy) return;
    setFailure(null);
    if (files.some((f) => !f.name.toLowerCase().endsWith(".csv"))) {
      setFailure("Only .csv files can be imported.");
      return;
    }
    setBusy("Reading…");
    try {
      const texts = await Promise.all(files.map((f) => f.text()));
      const brokers = texts.filter(isBrokerHistory).length;
      if (brokers === 0 && files.length === 1) {
        await importHuntrFile(files[0]);
        return;
      }
      const history = brokers === files.length ? readBrokerHistory(texts) : null;
      if (!history) {
        setFailure("Not every file is a Trading 212 history. Choose only those, or a single Huntr export.");
        return;
      }
      if (isEmpty) {
        setFailure("Your portfolio is empty. Paste your current positions first: the history is worked back from them.");
        return;
      }
      if (history.trades.length === 0 && history.splits.length === 0) {
        setFailure("There are no purchases or sales in these files.");
        return;
      }
      setBusy("Looking up companies…");
      const tickers = await identifyCompanies(
        brokerCompanies(history.trades),
        portfolio.positions.map((p) => p.ticker),
        portfolio.isin_tickers ?? {}
      );
      setPreview({ history, tickers });
    } catch (error) {
      setFailure(error instanceof MarketDataUnavailableError ? NO_MARKET_DATA : "The file could not be read. Nothing was changed.");
    } finally {
      setBusy(null);
    }
  };

  if (preview) {
    return (
      <ImportHistory
        portfolio={portfolio}
        history={preview.history}
        tickers={preview.tickers}
        onTickersChange={(tickers) => setPreview({ ...preview, tickers })}
        onBack={() => setPreview(null)}
        onImport={() => {
          onImportHistory(preview.history, preview.tickers);
          onNotify({
            title: "History imported",
            message: `${preview.history.trades.length} operations read. The chart now shows your own return.`,
            variant: "success",
          });
          onClose();
        }}
      />
    );
  }

  return (
    <div className="scroll-quiet min-h-0 space-y-4 overflow-y-auto py-5 pl-5 pr-3">
      <input
        ref={inputRef}
        type="file"
        accept=".csv"
        multiple
        className="hidden"
        aria-label="Select CSV files to import"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void handleFiles(files);
        }}
      />

      <div
        className={cn(
          "rounded-xl border-2 border-dashed p-8 text-center transition-colors",
          isDragActive ? "border-sunset-orange bg-sunset-orange/10" : "border-wolf-border/60 bg-snow-peak/[0.03]"
        )}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragActive(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          setIsDragActive(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragActive(false);
          void handleFiles([...e.dataTransfer.files]);
        }}
      >
        <Upload className="mx-auto mb-3 h-7 w-7 text-sunset-orange" aria-hidden />
        <p className="text-sm font-semibold text-snow-peak">Drop your CSV files here</p>
        <p className="mt-1 text-xs text-mist">You can choose several at once: one per year, for example</p>
        <Button type="button" variant="ghost" className="mt-3" onClick={() => inputRef.current?.click()} disabled={busy !== null}>
          {busy ? <Spinner size="sm" /> : <Upload className="h-3.5 w-3.5" aria-hidden />}
          {busy ?? "Select files"}
        </Button>
      </div>

      {failure ? (
        <Notice
          action={
            isEmpty ? (
              <Button type="button" variant="outline" size="sm" onClick={onPasteInstead}>
                Paste positions
              </Button>
            ) : undefined
          }
        >
          {failure}
        </Notice>
      ) : null}

      <div className="space-y-2 rounded-lg bg-snow-peak/[0.04] p-4 text-[11px] leading-relaxed text-mist ring-1 ring-inset ring-wolf-border/40">
        <p className="text-xs font-semibold text-snow-peak">What you can import</p>
        <p>
          <span className="text-snow-peak">Trading 212 history.</span> Adds your purchases and sales, to show your real return.
          Your positions have to be here already, and do not change. You will see everything before it is saved. Notes in the
          file are not read.
        </p>
        <p>
          <span className="text-snow-peak">Huntr export.</span> Adds its positions to yours, as soon as you choose it:{" "}
          <span className="font-mono">Ticker,Shares,Avg Cost,Added At,Notes</span>
        </p>
      </div>
    </div>
  );
}
