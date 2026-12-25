"use client";

// The existing command palette (destinations + offline content search over this device's records) mounted in the
// local frame. The real ShellProvider is not used (it feeds sample workspaces/profile and a sign-out menu), so this
// is only the palette, its Ctrl/Cmd+K shortcut and one visible entry point. Content search is served by
// PaletteSearchContext (local-providers), never by the network.
import { useCallback, useEffect, useState } from "react";
import { CommandPalette } from "@/components/shell/command-palette";
import { useReturnFocus } from "@/components/shell/use-shell-ui";
import { bootMessages as m, bt } from "./messages";
import { useBootLang } from "./use-lang";

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/** Same rule as ShellProvider: `code` keeps it working on Persian layouts. */
function isPaletteShortcut(event: KeyboardEvent): boolean {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false;
  return event.code === "KeyK" || event.key.toLowerCase() === "k";
}

export function LocalSearchPalette() {
  const lang = useBootLang();
  const [open, setOpen] = useState(false);
  const { capture, onCloseAutoFocus } = useReturnFocus();
  const openPalette = useCallback(() => {
    capture();
    setOpen(true);
  }, [capture]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !isPaletteShortcut(event)) return;
      const inPalette = event.target instanceof Element && event.target.closest("[data-command-palette]") !== null;
      // Typing elsewhere keeps the field's own Ctrl+K.
      if (isEditable(event.target) && !inPalette) return;
      event.preventDefault();
      if (open) setOpen(false);
      else openPalette();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, openPalette]);

  return (
    <>
      <button type="button" data-local-ignore onClick={openPalette} aria-keyshortcuts="Control+K" className="rounded border border-outline bg-surface px-2 py-0.5 text-sm">
        {bt(m.search, lang)}
      </button>
      <CommandPalette open={open} onOpenChange={setOpen} onCloseAutoFocus={onCloseAutoFocus} />
    </>
  );
}
