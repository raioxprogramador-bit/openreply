import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { context, sync, set, evalLock } = vi.hoisted(() => ({
  context: vi.fn(), sync: vi.fn(), set: vi.fn(), evalLock: vi.fn(),
}));
vi.mock("@/lib/workspace-access", () => ({
  getCurrentWorkspaceContext: context,
  canManageWorkspace: (role: string) => role === "OWNER" || role === "ADMIN",
}));
vi.mock("@/lib/polling/comment-reconciler", () => ({ syncCampaignComments: sync }));
vi.mock("@/lib/queue/client", () => ({
  getRedisConnection: () => ({ set, eval: evalLock }),
}));
import { POST } from "../app/api/automations/[id]/sync-comments/route";

function request(body: unknown = { confirmed: true }) {
  return POST(new NextRequest("https://example.test/api/automations/campaign/sync-comments", {
    method: "POST", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  }), { params: Promise.resolve({ id: "campaign" }) });
}
beforeEach(() => {
  vi.clearAllMocks();
  context.mockResolvedValue({ workspaceId: "workspace", role: "ADMIN" });
  set.mockResolvedValue("OK");
  evalLock.mockResolvedValue(1);
  sync.mockResolvedValue({ enqueued: 2, partial: false });
});

describe("comment sync authorization and confirmation", () => {
  it("rejects signed-out users", async () => {
    context.mockResolvedValue(null);
    expect((await request()).status).toBe(401);
    expect(sync).not.toHaveBeenCalled();
  });
  it("rejects members", async () => {
    context.mockResolvedValue({ workspaceId: "workspace", role: "MEMBER" });
    expect((await request()).status).toBe(403);
    expect(sync).not.toHaveBeenCalled();
  });
  it("requires explicit confirmation", async () => {
    expect((await request({})).status).toBe(400);
    expect(sync).not.toHaveBeenCalled();
  });
  it("scopes recovery to the authenticated workspace", async () => {
    expect((await request()).status).toBe(200);
    expect(sync).toHaveBeenCalledWith("workspace", "campaign");
    expect(evalLock).toHaveBeenCalled();
  });
  it("does not start an overlapping scan", async () => {
    set.mockResolvedValue(null);
    expect((await request()).status).toBe(429);
    expect(sync).not.toHaveBeenCalled();
  });
  it.each([["not_found", 404], ["inactive", 409]])("handles %s", async (error, status) => {
    sync.mockResolvedValue({ error });
    expect((await request()).status).toBe(status);
  });
  it("sanitizes unexpected failures and releases its lease", async () => {
    sync.mockRejectedValue(new Error("secret provider details"));
    const response = await request();
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("secret");
    expect(evalLock).toHaveBeenCalled();
  });
});
