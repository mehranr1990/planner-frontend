// P16 lane G (project documents, Markdown) owns this file. Pure constant, spread into migration v12 (P16-unshipped).
export const PROJECT_DOCUMENT_STORES: Record<string, string> = {
  projectDocuments: "id, projectId, updatedAt",
  // Append-only history, id = `${documentId}:${version}`.
  projectDocumentVersions: "id, projectId, documentId, [documentId+version]",
};
