"use client";

import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { ImportCsv, type ImportNotice } from "@/components/portfolio/import-csv";
import { EMPTY_PASTE, ImportPaste, type PasteForm } from "@/components/portfolio/import-paste";
import type { ImportedPosition, ImportMode } from "@/lib/portfolio/apply-import";
import type { ChosenTickers } from "@/components/portfolio/import-history";
import type { BrokerHistory } from "@/lib/portfolio/broker-history";
import type { Portfolio, PortfolioImportResult } from "@/types/portfolio";

const TABS = [
  { key: "paste" as const, label: "Paste" },
  { key: "csv" as const, label: "CSV file" },
];

/**
 * Keeps the keyboard inside the dialog while it is open and hands it back to
 * whatever opened it. The shared Dialog does neither.
 */
function useKeepFocus(panelRef: RefObject<HTMLElement | null>) {
  // Read while rendering: by the time effects run the dialog has taken focus.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const stops = [
        ...panel.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled)"),
      ].filter((el) => el.offsetParent !== null);
      if (stops.length === 0) return;
      const first = stops[0];
      const last = stops[stops.length - 1];
      const active = document.activeElement;
      const outside = !panel.contains(active);
      if (event.shiftKey ? outside || active === first : outside || active === last) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      // Still in the page means React is only re-running the effect.
      if (!panel.isConnected) opener?.focus();
    };
  }, [opener, panelRef]);
}

interface ImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  portfolio: Portfolio;
  onImportPositions: (positions: ImportedPosition[], mode: ImportMode) => void;
  onImportFile: (file: File) => Promise<PortfolioImportResult>;
  onImportHistory: (history: BrokerHistory, tickers: ChosenTickers) => void;
  onNotify: (notice: ImportNotice) => void;
}

export function ImportDialog({ open, onOpenChange, ...props }: ImportDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Kept out here so that closing by mistake does not lose what was pasted.
  const [form, setForm] = useState<PasteForm>(EMPTY_PASTE);
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-[calc(100dvh-2rem)] max-w-4xl flex-col overflow-hidden p-0"
      >
        <ImportPanel {...props} panelRef={panelRef} titleId={titleId} form={form} onFormChange={setForm} onClose={close} />
      </DialogContent>
    </Dialog>
  );
}

function ImportPanel({
  panelRef,
  titleId,
  form,
  onFormChange,
  portfolio,
  onImportPositions,
  onImportFile,
  onImportHistory,
  onNotify,
  onClose,
}: Omit<ImportDialogProps, "open" | "onOpenChange"> & {
  panelRef: RefObject<HTMLDivElement | null>;
  titleId: string;
  form: PasteForm;
  onFormChange: (form: PasteForm) => void;
  onClose: () => void;
}) {
  useKeepFocus(panelRef);
  const [tab, setTab] = useState<"paste" | "csv">("paste");

  return (
    <>
      <DialogHeader className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1 space-y-0 border-b border-wolf-border/40 px-5 py-4">
        <DialogTitle id={titleId} className="text-base">
          Import
        </DialogTitle>
        <div className="flex items-center gap-1">
          <SegmentedTabs items={TABS} value={tab} onChange={setTab} ariaLabel="Import from" size="sm" />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-2 flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-mist transition-colors hover:text-snow-peak focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sunset-orange/60"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <DialogDescription className="w-full text-xs">
          {tab === "paste"
            ? "You will see every position before anything is saved."
            : "Your broker\u2019s history, or a file exported from Huntr."}
        </DialogDescription>
      </DialogHeader>

      {/* Hidden rather than removed: a look at the other tab keeps the corrections made in the preview. */}
      <div className={tab === "paste" ? "contents" : "hidden"}>
        <ImportPaste
          form={form}
          onFormChange={onFormChange}
          positions={portfolio.positions}
          onImport={(imported, mode, notice) => {
            onImportPositions(imported, mode);
            onFormChange(EMPTY_PASTE);
            onNotify(notice);
            onClose();
          }}
        />
      </div>
      <div className={tab === "csv" ? "contents" : "hidden"}>
        <ImportCsv
          portfolio={portfolio}
          onImportFile={onImportFile}
          onImportHistory={onImportHistory}
          onPasteInstead={() => setTab("paste")}
          onNotify={onNotify}
          onClose={onClose}
        />
      </div>
    </>
  );
}
