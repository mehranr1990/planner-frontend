/*
 * For the Backup lane (E): which tables belong to local files/voice, which hold raw bytes, and where the sha256 lives.
 * Backup never deletes or moves files. Restore must re-verify sha256 per blob and write rows + bytes in one transaction per file.
 */
export interface FileTableForBackup {
  table: string;
  /** True when rows carry raw bytes (`bytes: ArrayBuffer`). */
  holdsBytes: boolean;
  /** Field with the hex sha256 of the bytes (null: metadata-only table). */
  sha256Field: string | null;
  /** Field holding the bytes, when `holdsBytes`. */
  bytesField: string | null;
  /** Primary key field. */
  key: string;
  /** Field linking a table to its file (restore order: localFiles, localFileBlobs, then the rest). */
  fileRef?: string;
  note: string;
}

export function listFileTablesForBackup(): readonly FileTableForBackup[] {
  return [
    { table: "localFiles", holdsBytes: false, sha256Field: "sha256", bytesField: null, key: "id", note: "versions[] carry blobId + sha256 per version; rows with `removed` are inside their Undo window" },
    { table: "localFileBlobs", holdsBytes: true, sha256Field: "sha256", bytesField: "bytes", key: "id", fileRef: "fileId", note: "ArrayBuffer; verify sha256 on export and import" },
    { table: "localFileFolders", holdsBytes: false, sha256Field: null, bytesField: null, key: "id", note: "one level per Project" },
    { table: "localTaskFileLinks", holdsBytes: false, sha256Field: null, bytesField: null, key: "id", fileRef: "fileId", note: "task <-> file" },
    { table: "localVoiceCaptures", holdsBytes: false, sha256Field: null, bytesField: null, key: "id", fileRef: "fileId", note: "bytes live in localFileBlobs through the localFiles row (ownerType voice); always included in a backup" },
  ];
}
