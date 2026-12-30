import { UPLOAD_MAX_BYTES } from "@/data/file-limits";
import type { FileFolder, FileLibrary, FileRemoval, ProjectFile, ProjectPerson } from "@/data/project-domain";
import type { FileRepository } from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../db";
import { createFileStore, T } from "../../files/file-store";
import type { LocalFileRow } from "../../files/types";
import { LOCAL_USER_ID, readProjectGate } from "../projects/shared";
import type { LocalRepoContext } from "../shared/context";
import { projectScope } from "./scopes";

/** The single local person (names are presentation only). */
const LOCAL_PERSON: ProjectPerson = { id: LOCAL_USER_ID, name: "Me", initials: "M" };
const iso = (ms: number) => new Date(ms).toISOString();

const mediaOf = (mime: string): ProjectFile["media"] => (mime.startsWith("image/") ? "image" : mime === "application/pdf" ? "pdf" : mime === "text/plain" ? "doc" : "other");

function toProjectFile(row: LocalFileRow, taskIds: readonly string[]): ProjectFile {
  return {
    id: row.id,
    name: row.name,
    folderId: row.folderId,
    sizeBytes: row.sizeBytes,
    media: mediaOf(row.mime),
    state: "ready",
    version: row.version,
    versions: row.versions.map((v) => ({ version: v.version, by: LOCAL_PERSON, at: iso(v.at), ...(v.note ? { note: v.note } : {}), ...(v.restoredFrom ? { restoredFrom: v.restoredFrom } : {}) })),
    uploadedBy: LOCAL_PERSON,
    updatedAt: iso(row.updatedAt),
    taskIds,
    ...(row.target ? { target: row.target } : {}),
  };
}

/** Individual-Project file library (one folder level, versions, Undo on delete). Bytes never leave the device from here. */
export function createLocalFileRepository(db: LocalDb, ctx: LocalRepoContext): FileRepository {
  const store = createFileStore(db, ctx);

  const owned = async (projectId: string, fileId: string): Promise<LocalFileRow> => {
    const row = await store.get(fileId);
    if (!row || row.ownerType !== "project" || row.ownerId !== projectId || row.removed) throw new RepositoryError("not-found", `No file ${fileId}`);
    return row;
  };

  const requireProject = async (projectId: string) => {
    if (!(await readProjectGate(db, projectId))) throw new RepositoryError("not-found", `No project ${projectId}`);
  };

  /** The goal or (not retired) document must be this Project's own. */
  const requireTarget = async (projectId: string, target: NonNullable<LocalFileRow["target"]>) => {
    const found = (await db.table(target.kind === "GOAL" ? "projectGoals" : "projectDocuments").get(target.id)) as { projectId: string; retiredAt?: string | null } | undefined;
    if (!found || found.projectId !== projectId || found.retiredAt) throw new RepositoryError("not-found", `No ${target.kind.toLowerCase()} ${target.id}`);
  };

  return {
    recordTargets: true,
    async list(projectId) {
      await requireProject(projectId);
      const [rows, folders, allRows] = await Promise.all([store.list("project", projectId), store.listFolders(projectId), T.files(db).where("[ownerType+ownerId]").equals(["project", projectId]).toArray()]);
      const links = rows.length ? await T.links(db).where("fileId").anyOf(rows.map((r) => r.id)).toArray() : [];
      const files = rows.map((row) =>
        toProjectFile(
          row,
          links.filter((l) => l.fileId === row.id).map((l) => l.taskId),
        ),
      );
      const now = ctx.clock();
      const removed: FileRemoval[] = allRows
        .filter((row) => row.removed && row.removed.undoUntil > now)
        .map((row) => ({ fileId: row.id, name: row.name, undoUntil: iso(row.removed!.undoUntil), clockOffsetMs: 0, revision: row.rev, target: { kind: "project", id: projectId } }));
      const library: FileLibrary = {
        folders: folders.map((f): FileFolder & { count: number } => ({ id: f.id, name: f.name, count: files.filter((file) => file.folderId === f.id).length })),
        files,
        total: files.length,
        removed,
      };
      return library;
    },

    // Limits are the app's own (file-limits.ts); the type allow-list is enforced by checkUpload at upload time.
    config: async (projectId) => {
      await requireProject(projectId);
      return { maxBytes: UPLOAD_MAX_BYTES, blockedExtensions: [] };
    },

    async upload(projectId, input) {
      if (!input.file) throw new RepositoryError("invalid", "The file's bytes are needed to upload");
      if (input.target) await requireTarget(projectId, input.target);
      const row = await store.put({
        ...(input.target ? { target: input.target } : {}),
        scope: projectScope(db, projectId),
        name: input.name,
        blob: input.file,
        folderId: input.folderId,
        ...(input.asNewVersionOf ? { asNewVersionOf: input.asNewVersionOf } : {}),
      });
      return toProjectFile(row, []);
    },

    // A local upload is one atomic write: it is either stored or it left nothing. There is never an unfinished upload to cancel or retry.
    async cancel() {
      throw new RepositoryError("invalid", "Only unfinished uploads can be cancelled");
    },
    async retry() {
      throw new RepositoryError("invalid", "Only failed uploads retry");
    },

    async restoreVersion(projectId, fileId, version) {
      await owned(projectId, fileId);
      const row = await store.restoreVersion(projectScope(db, projectId), fileId, version);
      const links = await T.links(db).where("fileId").equals(fileId).toArray();
      return toProjectFile(
        row,
        links.map((l) => l.taskId),
      );
    },

    async download(projectId, fileId) {
      await owned(projectId, fileId);
      return store.getBytes(fileId);
    },

    async remove(projectId, fileId) {
      await owned(projectId, fileId);
      const { row, undoUntil } = await store.remove(projectScope(db, projectId), fileId);
      return { fileId, name: row.name, undoUntil: iso(undoUntil), clockOffsetMs: 0, revision: row.rev, target: { kind: "project", id: projectId } };
    },

    async undoRemove(projectId, removal) {
      await store.undoRemove(projectScope(db, projectId), removal.fileId);
    },

    createFolder: async (projectId, name) => {
      const row = await store.createFolder(projectScope(db, projectId), name);
      return { id: row.id, name: row.name };
    },
    renameFolder: (projectId, folderId, name) => store.renameFolder(projectScope(db, projectId), folderId, name),
    removeFolder: (projectId, folderId) => store.removeFolder(projectScope(db, projectId), folderId),
    moveFile: (projectId, fileId, folderId) => store.moveFile(projectScope(db, projectId), fileId, folderId),
    renameFile: (projectId, fileId, name) => store.rename(projectScope(db, projectId), fileId, name),
  };
}
