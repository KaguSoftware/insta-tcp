"use client";

import { Dialog } from "@/components/ui";
import { set } from "@/lib/store";
import { SHORTCUTS, showKeys, useMac } from "./shortcuts";
import { useStore } from "./useStore";

type Shortcut = (typeof SHORTCUTS)[keyof typeof SHORTCUTS];

const groups = new Map<string, Shortcut[]>();
for (const shortcut of Object.values(SHORTCUTS)) groups.set(shortcut.group, [...(groups.get(shortcut.group) ?? []), shortcut]);

export function ShortcutsDialog() {
  const open = useStore((s) => s.panel === "shortcuts");
  const mac = useMac() ?? false;
  return (
    <Dialog open={open} onOpenChange={(next) => set({ panel: next ? "shortcuts" : null })} title="Keyboard shortcuts">
      <div className="pb-4">
        {[...groups].map(([group, list]) => (
          <section key={group} aria-label={group}>
            <h3 className="pt-3 pb-1 text-sm font-[650] tracking-normal text-muted">{group}</h3>
            <dl>
              {list.map((shortcut) => (
                <div key={shortcut.label} className="flex min-h-9 items-center justify-between gap-4 border-t border-line first:border-t-0">
                  <dt className="text-sm">{shortcut.label}</dt>
                  <dd className="flex shrink-0 items-center gap-1.5 text-sm text-muted">
                    {shortcut.keys.map((keys, i) => (
                      <span key={keys} className="flex items-center gap-1.5">
                        {i ? <span>or</span> : null}
                        <kbd className="min-w-7 rounded-chip bg-fill px-2 py-0.5 text-center font-body text-xs whitespace-nowrap text-text">{showKeys(keys, mac)}</kbd>
                      </span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
