"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMemo } from "react";
import { Icon } from "@/components/icons";
import { IconButton } from "@/components/ui";
import { countIn, folderPath, outline } from "@/lib/folders";
import { set } from "@/lib/store";
import { useStats } from "../library/stats";
import { useStore } from "../shared/useStore";

/** The sidebar's folders, subfolders indented under the one that holds them. */
export function FolderList() {
  const path = usePathname();
  const folders = useStore((s) => s.folders);
  const ready = useStore((s) => s.ready);
  const counts = useStats()?.folders;
  const all = useMemo(() => outline(folders), [folders]);
  return (
    <nav aria-label="Folders" className="px-3 pb-3">
      <div className="flex h-10 items-center justify-between pl-3 pointer-coarse:h-11">
        <h2 className="text-sm font-[650] tracking-normal text-muted">Folders</h2>
        <IconButton
          icon="plus"
          size="sm"
          label="New folder"
          tooltipSide="right"
          disabled={!ready}
          aria-haspopup="dialog"
          onClick={() => set({ drawer: false, folderPanel: { mode: "new", parentId: null } })}
        />
      </div>
      <ul className="flex flex-col gap-0.5">
        {all.map(({ folder, depth }) => (
          <li key={folder.id}>
            <Link
              href={folderPath(folder.id)}
              aria-current={path === folderPath(folder.id) ? "page" : undefined}
              onClick={() => set({ drawer: false })}
              style={{ paddingLeft: `${0.75 + depth}rem` }}
              className="here relative flex h-9 items-center gap-3 rounded-control pr-3 transition-transform duration-100 [--here-at:-0.5rem] hover:bg-fill active:scale-[0.97] pointer-coarse:h-11"
            >
              <Icon name="folder" size={18} />
              <span dir="auto" className="min-w-0 flex-1 truncate text-left">
                {folder.name}
              </span>
              {/* Always there, so a number arriving moves nothing. */}
              <span className="min-w-6 shrink-0 text-right text-xs text-muted tabular-nums">{counts ? countIn(folders, counts, folder.id) || "" : ""}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
