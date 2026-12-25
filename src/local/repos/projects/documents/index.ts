import type { DocumentVersion, ProjectDocument, ProjectWorkRepository } from "@/data/project-work-domain";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { createRow, getOwned, localPerson, notFound, payloadOf, projectWrite, SELF_ID, staleRow } from "../extras/common";
import { requireReadableProject } from "../extras/task-source";
import { documentsTable, documentVersionsTable, type DocumentRow, type DocumentVersionRow } from "./rows";

/*
 * Project documents (Markdown pages) for the one local person. Semantics follow the API adapter: every save is a new
 * version, save/retire carry the revision the editor loaded (stale => "conflict"), "restore a version" = saving that
 * version's text again (a NEW version), retire hides the page from the list but keeps it and its versions by id.
 * Outbox payloads carry ids, versions and sizes only: titles and Markdown bodies never leave the rows.
 */
export const DOCUMENT_TITLE_MAX = 300;
/** Local guard (characters): keeps one page from exhausting device storage. */
export const DOCUMENT_BODY_MAX = 200_000;

const documentOf = (row: DocumentRow): ProjectDocument => ({
  id: row.id,
  title: row.title,
  body: row.body,
  revision: row.rev,
  createdAt: row.createdAt,
  retired: row.retiredAt !== null,
});

const PRIVATE = ["body", "title"] as const;
const sizes = (row: { body: string; title: string }) => ({ bodyChars: row.body.length, titleChars: row.title.length });
const docPayload = (row: DocumentRow) => ({ ...payloadOf(row, PRIVATE), ...sizes(row) });

function checkInput(input: { title: string; body: string }): { title: string; body: string } {
  const title = (input.title ?? "").trim();
  if (!title || title.length > DOCUMENT_TITLE_MAX) throw new RepositoryError("invalid", "title");
  if (typeof input.body !== "string" || input.body.length > DOCUMENT_BODY_MAX) throw new RepositoryError("invalid", "body");
  return { title, body: input.body };
}

export function createProjectDocumentMethods(db: LocalDb, ctx: LocalRepoContext): Partial<ProjectWorkRepository> {
  const tables = () => [documentsTable(db), documentVersionsTable(db)];

  const addVersion = async (doc: DocumentRow, emit: Parameters<typeof createRow>[3]) => {
    const row: DocumentVersionRow = {
      id: `${doc.id}:${doc.version}`,
      projectId: doc.projectId,
      documentId: doc.id,
      version: doc.version,
      title: doc.title,
      body: doc.body,
      at: ctx.now(),
      actorId: SELF_ID,
      rev: 1,
      updatedAt: ctx.clock(),
    };
    await documentVersionsTable(db).add(row);
    emit({ entityType: "projectDocumentVersion", entityId: row.id, op: "create", payload: { ...payloadOf(row, PRIVATE), ...sizes(row) } });
  };

  return {
    async documents(projectId) {
      await requireReadableProject(db, projectId);
      const rows = await documentsTable(db).where("projectId").equals(projectId).toArray();
      return rows
        .filter((row) => row.retiredAt === null)
        .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
        .map(documentOf);
    },
    async document(projectId, documentId) {
      await requireReadableProject(db, projectId);
      return documentOf(await getOwned(documentsTable(db), projectId, documentId, "document"));
    },
    createDocument(projectId, input) {
      return projectWrite(db, projectId, tables(), async (emit) => {
        const { title, body } = checkInput(input);
        const doc: DocumentRow = { id: ctx.newId(), projectId, title, body, createdAt: ctx.now(), retiredAt: null, version: 1, rev: 1, updatedAt: ctx.clock() };
        await documentsTable(db).add(doc);
        emit({ entityType: "projectDocument", entityId: doc.id, op: "create", payload: docPayload(doc) });
        await addVersion(doc, emit);
        return documentOf(doc);
      });
    },
    saveDocument(projectId, documentId, input, revision) {
      return projectWrite(db, projectId, tables(), async (emit) => {
        const { title, body } = checkInput(input);
        const current = await getOwned(documentsTable(db), projectId, documentId, "document");
        if (current.rev !== revision) throw staleRow("document", documentId);
        if (current.retiredAt !== null) throw new RepositoryError("invalid", "document-retired");
        const next: DocumentRow = { ...current, title, body, version: current.version + 1, rev: current.rev + 1, updatedAt: ctx.clock() };
        await documentsTable(db).put(next);
        emit({ entityType: "projectDocument", entityId: next.id, op: "update", baseRev: current.rev, payload: docPayload(next) });
        await addVersion(next, emit);
        return documentOf(next);
      });
    },
    retireDocument(projectId, documentId, revision) {
      return projectWrite(db, projectId, tables(), async (emit) => {
        const current = await getOwned(documentsTable(db), projectId, documentId, "document");
        if (current.rev !== revision) throw staleRow("document", documentId);
        if (current.retiredAt !== null) throw notFound("document", documentId);
        const next: DocumentRow = { ...current, retiredAt: ctx.now(), rev: current.rev + 1, updatedAt: ctx.clock() };
        await documentsTable(db).put(next);
        emit({ entityType: "projectDocument", entityId: next.id, op: "update", baseRev: current.rev, payload: docPayload(next) });
      });
    },
    async documentVersions(projectId, documentId) {
      await requireReadableProject(db, projectId);
      await getOwned(documentsTable(db), projectId, documentId, "document");
      const person = await localPerson(db);
      const rows = await documentVersionsTable(db).where("documentId").equals(documentId).toArray();
      return rows
        .sort((a, b) => b.version - a.version)
        .map((row): DocumentVersion => ({ version: row.version, title: row.title, body: row.body, at: row.at, actor: row.actorId === person.id ? person : null }));
    },
  };
}
