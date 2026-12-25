import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CenterNotification, NotificationCenterPage } from "@/data/personal-services";
import { preferencesForLocale } from "@/features/preferences/preferences-store";
import { renderWithProviders } from "@/test/render";
import { centerDestination } from "./center-destination";
import { NotificationCenterScreen } from "./center-screen";

const state = vi.hoisted(() => ({
  pages: [] as NotificationCenterPage[],
  pending: false,
  hasNext: false,
  query: undefined as unknown,
  mark: vi.fn(),
  fetchNext: vi.fn(),
}));

vi.mock("@/data/personal-services-queries", () => ({
  useNotificationCenter: (query: unknown) => {
    state.query = query;
    return { data: state.pending ? undefined : { pages: state.pages }, isPending: state.pending, isError: false, hasNextPage: state.hasNext, isFetchingNextPage: false, fetchNextPage: state.fetchNext, refetch: vi.fn() };
  },
  useMarkCenterRead: () => ({ mutate: state.mark, isPending: false }),
}));
vi.mock("@/data/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/data/provider")>()),
  useRepositories: () => ({ notificationCenter: { canMarkRead: (item: CenterNotification) => item.unread && item.resourceType === "TEAM_NOTIFICATION" } }),
}));

const item = (over: Partial<CenterNotification> = {}): CenterNotification => ({
  key: "TEAM_NOTIFICATION:n1", id: "n1", resourceKind: "NOTIFICATION", resourceType: "TEAM_NOTIFICATION", sourceKind: "TEAM", contextId: "c1", spaceId: "t1", sourceName: "Platform",
  title: "Reminder for you", revision: 1, state: "UNREAD", unread: true, actionRequired: false, at: "2026-12-20T08:00:00.000Z", communication: null, ...over,
});
const page = (items: CenterNotification[], over: Partial<NotificationCenterPage> = {}): NotificationCenterPage => ({ items, next: null, unreadCount: items.length, truncated: false, ...over });

beforeEach(() => {
  state.pages = [];
  state.pending = false;
  state.hasNext = false;
  state.mark.mockReset();
  state.fetchNext.mockReset();
});

describe("FND-2 · Notification center", () => {
  it("shows source, title and the server's unread count; Mark as read only where a read operation exists", async () => {
    state.pages = [page([item(), item({ key: "TASK:t", id: "t", resourceType: "TASK", sourceKind: "PERSONAL", title: "Pay rent", sourceName: null })])];
    renderWithProviders(<NotificationCenterScreen />);
    expect(await screen.findByText("2 unread")).toBeInTheDocument();
    const rows = screen.getAllByRole("listitem").filter((row) => row.textContent?.includes("Reminder for you") || row.textContent?.includes("Pay rent"));
    expect(within(rows[0]!).getByText(/Team/)).toBeInTheDocument();
    expect(within(rows[0]!).getByRole("button", { name: "Mark as read" })).toBeInTheDocument();
    expect(within(rows[1]!).queryByRole("button", { name: "Mark as read" })).not.toBeInTheDocument();
    await userEvent.setup().click(within(rows[0]!).getByRole("button", { name: "Mark as read" }));
    expect(state.mark).toHaveBeenCalledWith(expect.objectContaining({ id: "n1" }), expect.any(Object));
  });

  it("an empty center reads 'Nothing unread' (the unread count goes to the plural as a number: never NaN, whatever the digit style)", async () => {
    state.pages = [page([], { unreadCount: 0 })];
    renderWithProviders(<NotificationCenterScreen />);
    expect(await screen.findByText("Nothing unread")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/NaN/);
  });

  it("never presents a truncated count as a global total", async () => {
    state.pages = [page([item()], { unreadCount: 100, truncated: true })];
    renderWithProviders(<NotificationCenterScreen />);
    expect(await screen.findByText(/At least 100 unread/)).toBeInTheDocument();
    expect(screen.queryByText("100 unread")).not.toBeInTheDocument();
    expect(screen.getByText(/Only the most recent notifications are gathered here/)).toBeInTheDocument();
  });

  it("filters are the server's: unread and source are sent as query, pagination loads the next page", async () => {
    const user = userEvent.setup();
    state.pages = [page([item()], { next: "c2" })];
    state.hasNext = true;
    renderWithProviders(<NotificationCenterScreen />);
    await user.click(await screen.findByRole("radio", { name: "Unread" }));
    expect(state.query).toMatchObject({ unread: true });
    await user.click(screen.getByRole("radio", { name: "Team" }));
    expect(state.query).toMatchObject({ unread: true, sourceKind: "TEAM" });
    await user.click(screen.getByRole("button", { name: "Show more" }));
    expect(state.fetchNext).toHaveBeenCalled();
  });

  it("renders Persian copy", async () => {
    state.pages = [page([item()])];
    renderWithProviders(<NotificationCenterScreen />, { preferences: preferencesForLocale("fa") });
    expect(await screen.findByRole("heading", { name: "مرکز اعلان‌ها" })).toBeInTheDocument();
  });
});

describe("FND-2 · destinations never dead-end", () => {
  it("maps a source to an existing route, or none (platform)", () => {
    expect(centerDestination(item())).toBe("/teams/t1");
    expect(centerDestination(item({ resourceType: "TEAM_TASK_ASSIGNMENT" }))).toBe("/teams/t1/work");
    expect(centerDestination(item({ resourceType: "TEAM_NOTIFICATION", spaceId: null }))).toBe("/teams");
    expect(centerDestination(item({ sourceKind: "COMPANY", resourceType: "COMPANY_FINANCIAL_APPROVAL", spaceId: "c9" }))).toBe("/companies/c9/approvals");
    expect(centerDestination(item({ sourceKind: "MEETING", contextId: "m1", spaceId: null }))).toBe("/messages/meetings/m1");
    expect(centerDestination(item({ sourceKind: "CONVERSATION", contextId: "v1", spaceId: null, communication: { conversationId: "v2", messageId: null } }))).toBe("/messages/v2");
    expect(centerDestination(item({ sourceKind: "SOCIAL", resourceType: "SOCIAL_ACTIVITY", id: "a1" }))).toBe("/social/activities/a1");
    expect(centerDestination(item({ sourceKind: "PLATFORM" }))).toBeNull();
  });
});
