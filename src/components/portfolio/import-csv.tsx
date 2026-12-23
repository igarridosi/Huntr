"use client";

import { useCallback, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { FeedbackToastVariant } from "@/components/ui/feedback-toast";
import { MarketDataUnavailableError } from "@/lib/stock-snapshots";
import { cn } from "@/lib/utils";
import type { PortfolioImportResult } from "@/types/portfolio";

export type ImportNotice = { title: string; message?: string; variant: FeedbackToastVariant };

/** The "CSV file" side of the import: a file saves as soon as it has been read. */
export function ImportCsv({
  onImportFile,
  onNotify,
  onClose,
}: {
  onImportFile: (file: File) => Promise<PortfolioImportResult>;
  onNotify: (notice: ImportNotice) => void;
  onClose: () => void;
}) {
  const [isDragActive, setIsDragActive] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFile = useCallback(
    async (file: File) => {
      if (!file.name.toLowerCase().endsWith(".csv")) {
        onNotify({ title: "Import failed", message: "Please upload a .csv file.", variant: "error" });
        onClose();
        return;
      }
      setIsImporting(true);
      try {
        const result = await onImportFile(file);

        if (result.mode === "unknown-format") {
          onNotify({
            title: "Unsupported CSV structure",
            message: "Use Huntr export format or Trading 212 transaction export.",
            variant: "error",
          });
          return;
        }

        const unknown = result.skippedUnknownTickers.join(", ");
        if (result.importedCount === 0) {
          onNotify({
            title: "No positions imported",
            message: `No valid rows were found.${unknown ? ` Unknown tickers: ${unknown}.` : ""}`,
            variant: "warning",
          });
          return;
        }

        onNotify({
          title: "CSV imported correctly",
          message: `${result.importedCount} positions imported.${unknown ? ` Not found in Huntr: ${unknown}.` : ""}`,
          variant: unknown ? "warning" : "success",
        });
      } catch (error) {
        onNotify({
          title: "Import failed",
          message:
            error instanceof MarketDataUnavailableError
              ? "Market data is unavailable right now, so nothing was changed. Please try again in a few minutes."
              : "Please verify the CSV format and try again.",
          variant: "error",
        });
      } finally {
        setIsImporting(false);
        onClose();
      }
    },
    [onImportFile, onNotify, onClose]
  );

  return (
    <div className="scroll-quiet min-h-0 space-y-4 overflow-y-auto py-5 pl-5 pr-3">
      <input
        ref={inputRef}
        type="file"
        accept=".csv"
        className="hidden"
        aria-label="Select CSV file to import"
        onChange={async (e) => {
          const input = e.target;
          const file = input.files?.[0];
          if (!file) return;
          await handleFile(file);
          input.value = "";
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
        onDrop={async (e) => {
          e.preventDefault();
          setIsDragActive(false);
          const file = e.dataTransfer.files?.[0];
          if (file) await handleFile(file);
        }}
      >
        <Upload className="mx-auto mb-3 h-7 w-7 text-sunset-orange" aria-hidden />
        <p className="text-sm font-semibold text-snow-peak">Drop your CSV here</p>
        <p className="mt-1 text-xs text-mist">or click to browse files</p>
        <Button type="button" variant="ghost" className="mt-3" onClick={() => inputRef.current?.click()} disabled={isImporting}>
          {isImporting ? <Spinner size="sm" /> : <Upload className="h-3.5 w-3.5" aria-hidden />}
          Select CSV
        </Button>
      </div>

      <div className="space-y-2 rounded-lg bg-snow-peak/[0.04] p-4 text-[11px] text-mist ring-1 ring-inset ring-wolf-border/40">
        <p className="text-xs font-semibold text-snow-peak">Supported CSV structures</p>
        <p>
          1. Huntr export format: <span className="font-mono">Ticker,Shares,Avg Cost,Added At,Notes</span>
        </p>
        <p>2. Broker transactions format:</p>
        <p>Action,Time,ISIN,Ticker,Name,ID,No. of shares,Price / share</p>
        <p className="font-mono">
          Buy,2024-03-05 14:20:00,US67066G1040,NVDA,NVIDIA Corporation,TXN-0008,10,822.10
          Sell,2024-03-10 11:05:00,NL0010273215,ASML,ASML Holding N.V.,TXN-0009,2,910.00
          Buy,2024-03-15 15:45:00,US88160R1014,TSLA,Tesla Inc.,TXN-0010,25,175.30
        </p>
        <p className="text-golden-hour">
          Broker exports (Trading 212 included): tickers from European exchanges and prices in other currencies may not be
          recognized correctly. If you hold any, paste your positions instead.
        </p>
      </div>
    </div>
  );
}
