import type { Folder } from "./types";

const byName = (a: Folder, b: Folder) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) || a.id.localeCompare(b.id);

export const folderPath = (id: string) => `/f/${id}`;

/** The folders directly inside one, or at the top level for null. */
export const foldersIn = (folders: readonly Folder[], parentId: string | null) => folders.filter((f) => f.parentId === parentId).sort(byName);

/** Every folder as an outline: each one followed by what is inside it. `without` leaves out that one and all it holds. */
export function outline(folders: readonly Folder[], without?: string): { folder: Folder; depth: number }[] {
  const out: { folder: Folder; depth: number }[] = [];
  const add = (parentId: string | null, depth: number) => {
    for (const folder of foldersIn(folders, parentId)) {
      if (folder.id === without) continue;
      out.push({ folder, depth });
      add(folder.id, depth + 1);
    }
  };
  add(null, 0);
  return out;
}

/** The folders around one, outermost first. */
export function foldersAround(folders: readonly Folder[], folder: Folder): Folder[] {
  const out: Folder[] = [];
  let at = folders.find((f) => f.id === folder.parentId);
  while (at && !out.includes(at)) {
    out.unshift(at);
    const { parentId } = at;
    at = folders.find((f) => f.id === parentId);
  }
  return out;
}

/** How many transcripts a folder holds, those in its subfolders included. `counts` is what is directly in each. */
export function countIn(folders: readonly Folder[], counts: Readonly<Record<string, number>>, id: string): number {
  return foldersIn(folders, id).reduce((sum, folder) => sum + countIn(folders, counts, folder.id), counts[id] ?? 0);
}
