"use client";

import { Printer } from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";

const AboutPrintDialog = lazy(() =>
  import("./about-print-dialog").then((module) => ({ default: module.AboutPrintDialog })),
);

export function AboutPrint() {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        className="curation-home__about-trigger"
        onClick={() => {
          setMounted(true);
          setOpen(true);
        }}
        ref={triggerRef}
        type="button"
      >
        <Printer aria-hidden="true" />
        关于我
      </button>
      {mounted ? (
        <Suspense fallback={null}>
          <AboutPrintDialog onClose={() => setOpen(false)} open={open} triggerRef={triggerRef} />
        </Suspense>
      ) : null}
    </>
  );
}
