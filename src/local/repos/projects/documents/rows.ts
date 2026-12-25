import type { Table } from "dexie";
import type { LocalDb } from "../../../db";

export interface DocumentRow {
  id: string;
  projectId: string;
  title: string;
  /** Markdown. Stays in the row; never in an outbox payload. */
  body: string;
  /** ISO instant of creation. */
  createdAt: string;
  /** ISO instant when retired (soft delete: page and versions stay readable by id, the list hides it). */
  retiredAt: string | null;
  /** Latest version number (1 = created). */
  version: number;
  rev: number;
  updatedAt: number;
}

export interface DocumentVersionRow {
  id: string;
  projectId: string;
  documentId: string;
  version: number;
  title: string;
  body: string;
  /** ISO instant of the save. */
  at: string;
  actorId: string;
  rev: number;
  updatedAt: number;
}

export const documentsTable = (db: LocalDb): Table<DocumentRow, string> => db.table("projectDocuments");
export const documentVersionsTable = (db: LocalDb): Table<DocumentVersionRow, string> => db.table("projectDocumentVersions");
