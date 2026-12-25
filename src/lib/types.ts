import type { Kind } from "../../packages/core/src/kinds";

// What a page and the API hand to the browser. A date is text once it has travelled as JSON.

type When = Date | string;
export type ItemSummary = {
  id: string; collectionId: string; kind: Kind; name: string; description: string | null; version: number; size: number; fileCount: number;
  createdAt: When; updatedAt: When; mine?: boolean;
};
export type PublicItem = ItemSummary & { collectionName: string };
export type FileEntry = { path: string; size: number; sha256: string; executable: boolean };
export type ItemDetail = ItemSummary & { manifest: { files: FileEntry[] }; repositoryPath?: string | null };
export type CollectionSummary = {
  id: string; name: string; description: string | null; visibility: string; personal: boolean; itemCount: number; createdAt: When; updatedAt: When;
};
export type CollectionDetail = CollectionSummary & { mine: boolean; repositoryRoot?: string | null };
export type Finding = { path: string; line: number | null; fact: string };
export type Review = { itemId: string | null; version: number | null; files: { path: string; size: number; executable: boolean }[]; findings: Finding[] };
export type Token = {
  id: string; name: string; role: "read" | "write" | "read_link"; scope: "all" | "collection"; collectionId: string | null; lastFour: string;
  createdAt: When; expiresAt: When; lastUsedAt: When | null; revokedAt: When | null;
};
export type Listed<T> = { data: T[]; nextCursor: string | null };
