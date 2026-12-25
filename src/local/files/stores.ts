// P16 lane D (local files + voice) owns this file. Pure constant, imported by db/migrations/v13.ts.
export const LOCAL_FILE_STORES: Record<string, string> = {
  localFiles: "id, [ownerType+ownerId], folderId, updatedAt, removedUntil",
  localFileBlobs: "id, fileId",
  localFileFolders: "id, projectId, updatedAt",
  localTaskFileLinks: "id, taskId, fileId",
  localVoiceCaptures: "id, fileId, createdAt",
};
