/** Where a page of the server goes on a phone after a tap on a file. In a wide window it is not displayed, so there the page starts at its top. */
export const OPEN_FILE = "open-file";

export type Branch<T> = { name: string; path: string; file?: T; inside: Branch<T>[] };

/** Files as folders: first the folders, then the files, each in the order they came. */
export function treeOf<T extends { path: string }>(files: T[]): Branch<T>[] {
  const root: Branch<T> = { name: "", path: "", inside: [] };
  const folders = new Map([["", root]]);
  const folder = (path: string): Branch<T> => {
    const known = folders.get(path);
    if (known) return known;
    const cut = path.lastIndexOf("/");
    const made: Branch<T> = { name: path.slice(cut + 1), path, inside: [] };
    folders.set(path, made);
    folder(path.slice(0, Math.max(0, cut))).inside.push(made);
    return made;
  };
  for (const file of files) {
    const cut = file.path.lastIndexOf("/");
    folder(file.path.slice(0, Math.max(0, cut))).inside.push({ name: file.path.slice(cut + 1), path: file.path, file, inside: [] });
  }
  for (const { inside } of folders.values()) inside.sort((a, b) => Number(!!a.file) - Number(!!b.file));
  return root.inside;
}
