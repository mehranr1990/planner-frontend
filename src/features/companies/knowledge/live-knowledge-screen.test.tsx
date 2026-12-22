import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type {
  KnowledgeAckReport,
  KnowledgeContext,
  KnowledgeDocumentRow,
  KnowledgeFileVersion,
  KnowledgeFolderRow,
  KnowledgePageState,
} from "@/data/company-knowledge-repo";
import { createMockCompanies } from "@/data/mock/mock-companies";
import { RepositoryError } from "@/data/repositories";
import { renderCompanyScreen } from "../test-utils";
import { KnowledgeScreen } from "./knowledge-screen";

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => resetToasts());

const T0 = "2026-12-01T00:00:00.000Z";
const folder = (over: Partial<KnowledgeFolderRow> = {}): KnowledgeFolderRow => ({ id: "f1", departmentId: null, parentId: null, title: "Policies", archived: false, revision: 2, ...over });
const doc = (over: Partial<KnowledgeDocumentRow> = {}): KnowledgeDocumentRow => ({
  id: "d1", departmentId: null, folderId: "f1", title: "Handbook", description: "Read first", archived: false, publishedVersionId: null, revision: 3, updatedAt: T0, ...over,
});
const page = (over: Partial<KnowledgePageState> = {}): KnowledgePageState => ({
  documentId: "d1", title: "Handbook", number: 2, body: "Be kind.", note: null, publishedNumber: 2,
  versions: [{ number: 2, at: T0, by: "Sara", note: "Second" }, { number: 1, at: T0, by: "Sara", note: "First" }],
  ackRequired: true, acknowledged: false, remindedNumber: null, canEdit: true, revision: 5, ...over,
});
const file = (over: Partial<KnowledgeFileVersion> = {}): KnowledgeFileVersion => ({
  id: "v1", documentId: "d1", filename: "policy.pdf", mimeType: "application/pdf", expectedSize: 2048, actualSize: 2048, status: "ready", published: false, publishedAt: null, createdAt: T0, revision: 4, current: false, ...over,
});
const report: KnowledgeAckReport = {
  number: 2, audience: 3, acknowledged: 1,
  members: [{ accessId: "m1", name: "Sara", acknowledgedAt: "2026-12-02T10:00:00.000Z" }, { accessId: "m2", name: "Omid", acknowledgedAt: null }, { accessId: "m3", name: "Lena", acknowledgedAt: null }],
};

interface State {
  manages?: boolean;
  folders?: KnowledgeFolderRow[];
  docs?: KnowledgeDocumentRow[];
  page?: KnowledgePageState | null;
  files?: KnowledgeFileVersion[];
  report?: KnowledgeAckReport | null;
  failFolders?: boolean;
  failWith?: Partial<Record<"updateKnowledgeFolder" | "uploadKnowledgeFile" | "acknowledgeKnowledgePage", unknown>>;
}

function knowledgeRepository(state: State = {}) {
  const calls = {
    createFolder: vi.fn(), updateFolder: vi.fn(), publish: vi.fn(), save: vi.fn(), ack: vi.fn(), remind: vi.fn(), upload: vi.fn(), removeFile: vi.fn(), publishFile: vi.fn(), updateDoc: vi.fn(), create: vi.fn(),
  };
  const folders = state.folders ?? [folder()];
  let current = state.page === undefined ? page() : state.page;
  const manages = state.manages ?? true;
  const repository = {
    ...createMockCompanies(),
    async knowledgeContexts(): Promise<KnowledgeContext[]> {
      return [{ departmentId: null, name: "Euroly", manages }];
    },
    async knowledgeFolders() {
      if (state.failFolders) throw new RepositoryError("not-found", "boom");
      return structuredClone(folders);
    },
    async knowledgeDocuments() {
      return structuredClone(state.docs ?? [doc()]);
    },
    async knowledgeDocument() {
      return null;
    },
    async createKnowledgeFolder(_id: string, _d: string | null, input: unknown) {
      calls.createFolder(input);
      return folder({ id: "f-new" });
    },
    async updateKnowledgeFolder(_id: string, _d: string | null, row: KnowledgeFolderRow, change: unknown) {
      calls.updateFolder(row.id, change);
      if (state.failWith?.updateKnowledgeFolder) throw state.failWith.updateKnowledgeFolder;
      return row;
    },
    async createKnowledgeDocument(_id: string, _d: string | null, input: unknown) {
      calls.create(input);
      return { documentId: "d-new", page: "published" as const };
    },
    async updateKnowledgeDocument(_id: string, _d: string | null, documentId: string, change: unknown) {
      calls.updateDoc(documentId, change);
      return doc();
    },
    async knowledgePage(_id: string, _d: string | null, _doc: string, number?: number) {
      if (number !== undefined && current) return { ...current, number, body: `Body of v${number}` };
      return current ? structuredClone(current) : null;
    },
    async saveKnowledgePageDraft(_id: string, _d: string | null, documentId: string, body: string, note: string) {
      calls.save(documentId, body, note);
      current = page({ number: 3, body, publishedNumber: 2 });
      return current;
    },
    async publishKnowledgePage(_id: string, _d: string | null, documentId: string, number: number, ackRequired: boolean) {
      calls.publish(documentId, number, ackRequired);
      current = page({ number, publishedNumber: number, ackRequired });
      return current;
    },
    async acknowledgeKnowledgePage(_id: string, _d: string | null, documentId: string) {
      calls.ack(documentId);
      if (state.failWith?.acknowledgeKnowledgePage) throw state.failWith.acknowledgeKnowledgePage;
      current = page({ acknowledged: true });
      return current;
    },
    async knowledgeAcknowledgements() {
      return state.report === undefined ? report : state.report;
    },
    async remindKnowledgePage(_id: string, _d: string | null, documentId: string) {
      calls.remind(documentId);
      return { delivered: 2 };
    },
    async knowledgeFileVersions() {
      return structuredClone(state.files ?? []);
    },
    async uploadKnowledgeFile(_id: string, _d: string | null, _doc: string, picked: File, actionId: string) {
      calls.upload(picked.name, actionId);
      if (state.failWith?.uploadKnowledgeFile) throw state.failWith.uploadKnowledgeFile;
      return file({ status: "ready" });
    },
    async completeKnowledgeFile() {
      return file();
    },
    async publishKnowledgeFile(_id: string, _d: string | null, _doc: string, versionId: string) {
      calls.publishFile(versionId);
      return file({ published: true });
    },
    async removeKnowledgeFile(_id: string, _d: string | null, _doc: string, versionId: string) {
      calls.removeFile(versionId);
      return file({ status: "deleted" });
    },
    async downloadKnowledgeFile() {
      return { file: new Blob(["x"]), name: "policy.pdf" };
    },
  };
  return { repository: repository as unknown as ReturnType<typeof createMockCompanies>, calls };
}

const PATH = "/companies/euroly/knowledge/d1";

describe("P06-C · Knowledge (live flow)", () => {
  it("an empty context offers the first folder to a manager and creates it", async () => {
    const user = userEvent.setup();
    const { repository, calls } = knowledgeRepository({ folders: [] });
    renderCompanyScreen(<KnowledgeScreen />, { path: "/companies/euroly/knowledge", repository });
    await user.click(await screen.findByRole("button", { name: "Create the first folder" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Folder name"), "Policies");
    await user.click(within(dialog).getByRole("button", { name: "Create folder" }));
    await waitFor(() => expect(calls.createFolder).toHaveBeenCalledTimes(1));
    expect(calls.createFolder.mock.calls[0]![0]).toMatchObject({ parentId: null, title: "Policies" });
    expect(calls.createFolder.mock.calls[0]![0].actionId).toBeTruthy();
  });

  it("a member with nothing readable sees an honest empty state and no manage controls", async () => {
    const { repository } = knowledgeRepository({ folders: [], manages: false });
    renderCompanyScreen(<KnowledgeScreen />, { path: "/companies/euroly/knowledge", repository });
    expect(await screen.findByText("No knowledge you can read yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New folder" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create the first folder" })).not.toBeInTheDocument();
  });

  it("a read failure is an error state, never an empty list", async () => {
    const { repository } = knowledgeRepository({ failFolders: true });
    renderCompanyScreen(<KnowledgeScreen />, { path: "/companies/euroly/knowledge", repository });
    expect(await screen.findByRole("button", { name: /try again|retry/i })).toBeInTheDocument();
  });

  it("a manager sees the served acknowledgement totals and per-member status, and reminds with the delivered count", async () => {
    const user = userEvent.setup();
    const { repository, calls } = knowledgeRepository();
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    const ack = await screen.findByRole("region", { name: "Acknowledgement" });
    expect(await within(ack).findByText("1 of 3 people acknowledged v2")).toBeInTheDocument();
    const list = within(ack).getByRole("list", { name: "Acknowledgement status" });
    expect(within(list).getByText("Sara")).toBeInTheDocument();
    expect(within(list).getAllByText("Not yet")).toHaveLength(2);
    await user.click(within(ack).getByRole("button", { name: "Remind" }));
    await waitFor(() => expect(calls.remind).toHaveBeenCalledWith("d1"));
    expect(await screen.findByText("Reminder sent to 2 people")).toBeInTheDocument();
  });

  it("a reader acknowledges the published version, and no tracking list is requested for them", async () => {
    const user = userEvent.setup();
    const { repository, calls } = knowledgeRepository({ manages: false, page: page({ canEdit: false }) });
    const spy = vi.spyOn(repository as unknown as { knowledgeAcknowledgements: () => Promise<unknown> }, "knowledgeAcknowledgements");
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    const ack = await screen.findByRole("region", { name: "Acknowledgement" });
    expect(screen.queryByRole("button", { name: "Edit (new version)" })).not.toBeInTheDocument();
    await user.click(within(ack).getByRole("button", { name: "I have read this" }));
    await waitFor(() => expect(calls.ack).toHaveBeenCalledWith("d1"));
    expect(await screen.findByText("You acknowledged v2")).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it("an acknowledgement refused by the server is shown as refused", async () => {
    const user = userEvent.setup();
    const { repository } = knowledgeRepository({ manages: false, page: page({ canEdit: false }), failWith: { acknowledgeKnowledgePage: new RepositoryError("conflict", "ack-not-required") } });
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    await user.click(await screen.findByRole("button", { name: "I have read this" }));
    expect(await screen.findByText("This page does not require acknowledgement (or has no published version).")).toBeInTheDocument();
  });

  it("an unreadable document is not available (no discovery)", async () => {
    const { repository } = knowledgeRepository({ manages: false, docs: [], page: null });
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    expect(await screen.findByText("This page is not available")).toBeInTheDocument();
  });

  it("editing saves a draft and publishing sends the explicit acknowledgement choice", async () => {
    const user = userEvent.setup();
    const { repository, calls } = knowledgeRepository({ page: page({ ackRequired: false }) });
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    await user.click(await screen.findByRole("button", { name: "Edit (new version)" }));
    const body = await screen.findByLabelText("Text (Markdown)");
    await user.clear(body);
    await user.type(body, "New rules");
    await user.click(screen.getByRole("switch", { name: /Require acknowledgement for this version/ }));
    await user.click(screen.getByRole("button", { name: "Save and publish" }));
    await waitFor(() => expect(calls.publish).toHaveBeenCalledWith("d1", 3, true));
    expect(calls.save).toHaveBeenCalledWith("d1", "New rules", "");
  });

  it("a draft ahead of the published version is labelled, and publishing it asks for the acknowledgement choice", async () => {
    const user = userEvent.setup();
    const { repository, calls } = knowledgeRepository({ page: page({ number: 3, publishedNumber: 2, ackRequired: true }) });
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    expect(await screen.findByText("Version 3 is a draft")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Publish v3" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("switch"));
    await user.click(within(dialog).getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(calls.publish).toHaveBeenCalledWith("d1", 3, false));
  });

  it("renames a folder; a stale refusal is reported", async () => {
    const user = userEvent.setup();
    const { repository } = knowledgeRepository({ failWith: { updateKnowledgeFolder: new RepositoryError("conflict", "stale") } });
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    await user.click(await screen.findByRole("button", { name: "Rename folder Policies" }));
    const dialog = await screen.findByRole("dialog");
    await user.clear(within(dialog).getByLabelText("Folder name"));
    await user.type(within(dialog).getByLabelText("Folder name"), "Rules");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText(/changed elsewhere/)).toBeInTheDocument();
  });

  it("archives a folder only after a confirmation, and there is no Move control", async () => {
    const user = userEvent.setup();
    const { repository, calls } = knowledgeRepository();
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    await user.click(await screen.findByRole("button", { name: "Archive folder Policies" }));
    expect(calls.updateFolder).not.toHaveBeenCalled();
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(calls.updateFolder).toHaveBeenCalledWith("f1", { archived: true }));
    expect(screen.queryByRole("button", { name: /move/i })).not.toBeInTheDocument();
  });

  it("an archived document is read-only until restored", async () => {
    const user = userEvent.setup();
    const { repository, calls } = knowledgeRepository({ docs: [doc({ archived: true })] });
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    expect(await screen.findByText(/This page is archived/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit (new version)" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Attach file" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(calls.updateDoc).toHaveBeenCalledWith("d1", { archived: false }));
  });

  it("files: INITIATED and REJECTED read honestly, REJECTED cannot be published, READY publishes", async () => {
    const user = userEvent.setup();
    const { repository, calls } = knowledgeRepository({
      files: [file({ id: "r", filename: "bad.pdf", status: "rejected", actualSize: null }), file({ id: "i", filename: "wait.pdf", status: "initiated", actualSize: null }), file({ id: "ok", filename: "ok.pdf" })],
    });
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    const files = await screen.findByRole("region", { name: "Files" });
    expect(await within(files).findByText("Rejected")).toBeInTheDocument();
    expect(within(files).getByText("Waiting for the file")).toBeInTheDocument();
    expect(within(files).getByText(/The server refused this file/)).toBeInTheDocument();
    const items = within(files).getAllByRole("listitem");
    const rejected = items.find((item) => within(item).queryByText("bad.pdf"))!;
    expect(within(rejected).queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    const ready = items.find((item) => within(item).queryByText("ok.pdf"))!;
    await user.click(within(ready).getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(calls.publishFile).toHaveBeenCalledWith("ok"));
  });

  it("files: a type outside the allowed list is refused before any request", async () => {
    const { repository, calls } = knowledgeRepository();
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    const input = await screen.findByLabelText("Choose a file to attach");
    fireEvent.change(input, { target: { files: [new File(["x"], "run.exe", { type: "application/x-msdownload" })] } });
    expect(await screen.findByText("Only text, PDF, PNG and JPEG files can be attached.")).toBeInTheDocument();
    expect(calls.upload).not.toHaveBeenCalled();
  });

  it("files: with scanning unavailable the refusal is said plainly and nothing is shown as attached", async () => {
    const { repository, calls } = knowledgeRepository({ failWith: { uploadKnowledgeFile: new RepositoryError("forbidden", "scanner-unavailable") } });
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    const input = await screen.findByLabelText("Choose a file to attach");
    fireEvent.change(input, { target: { files: [new File(["hello"], "a.txt", { type: "text/plain" })] } });
    expect(await screen.findByText(/File scanning is unavailable/)).toBeInTheDocument();
    expect(calls.upload).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("File attached and ready")).not.toBeInTheDocument();
  });

  it("a reader sees no attach, publish or remove controls for files", async () => {
    const { repository } = knowledgeRepository({ manages: false, page: page({ canEdit: false, ackRequired: false }), files: [file({ published: true, current: true })] });
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    const files = await screen.findByRole("region", { name: "Files" });
    expect(await within(files).findByRole("button", { name: "Download" })).toBeInTheDocument();
    expect(within(files).queryByRole("button", { name: "Attach file" })).not.toBeInTheDocument();
    expect(within(files).queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
    expect(within(files).queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
  });

  it("version history views an older version and restores it as a new draft version", async () => {
    const user = userEvent.setup();
    const { repository, calls } = knowledgeRepository();
    renderCompanyScreen(<KnowledgeScreen />, { path: PATH, repository });
    await user.click(await screen.findByRole("button", { name: "View version 1" }));
    expect(await screen.findByText("Body of v1")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Restore v1 as a new version" }));
    await waitFor(() => expect(calls.save).toHaveBeenCalledWith("d1", "Body of v1", "Restored v1"));
  });
});
