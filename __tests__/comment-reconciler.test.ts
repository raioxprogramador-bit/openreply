/**
 * Comment reconciliation — ad copies of a boosted post.
 *
 * Comments left on an ad carry the ad's own media id, so the sweep has to look
 * at those media too or a webhook Meta never delivers is lost for good.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma, queueAdd, readComments } = vi.hoisted(() => ({
  mockPrisma: {
    $queryRaw: vi.fn(),
    automation: { findMany: vi.fn(), findFirst: vi.fn() },
    dmLog: { findMany: vi.fn() },
    operationalEvent: { create: vi.fn() },
  },
  queueAdd: vi.fn(),
  readComments: vi.fn(),
}));
vi.mock("@/lib/queue/client", () => ({
  getDMQueue: () => ({ add: queueAdd }),
}));
vi.mock("@/lib/instagram/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/instagram/provider")>()),
  createInstagramContext: async () => ({
    provider: "META",
    accessToken: "local-test",
  }),
  getRecentMediaComments: readComments,
}));

vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));

import {
  adMediaFor,
  reconcileComments,
  syncCampaignComments,
} from "../lib/polling/comment-reconciler";

const POST = "18023946917554990";
const AD = "17899788633163100";

describe("adMediaFor", () => {
  beforeEach(() => {
    mockPrisma.$queryRaw.mockReset();
  });

  it("returns the ad media ids seen for the post", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([{ mediaId: AD }]);
    await expect(adMediaFor(POST)).resolves.toEqual([AD]);
  });

  it("never returns the post itself, so it is not swept twice", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { mediaId: AD },
      { mediaId: POST },
    ]);
    await expect(adMediaFor(POST)).resolves.toEqual([AD]);
  });

  it("drops rows without a media id", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { mediaId: null },
      { mediaId: AD },
    ]);
    await expect(adMediaFor(POST)).resolves.toEqual([AD]);
  });

  it("returns nothing when the post was never boosted", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([]);
    await expect(adMediaFor(POST)).resolves.toEqual([]);
  });

  it("swallows a query failure, leaving the post itself still swept", async () => {
    mockPrisma.$queryRaw.mockRejectedValue(new Error("connection lost"));
    await expect(adMediaFor(POST)).resolves.toEqual([]);
  });
});

describe("explicit comment recovery", () => {
  const campaign = {
    id: "campaign",
    name: "Campaign",
    workspaceId: "workspace",
    postId: POST,
    isActive: true,
    pendingNextReel: false,
    matchAnyPost: false,
    matchAnyWord: false,
    wholeWordMatch: true,
    keywords: ["AI"],
    publicReplyEnabled: true,
    instagramAccount: {
      id: "connection", instagramId: "owner", username: "owner",
      provider: "META", accessToken: "test", workspaceId: "workspace",
    },
  };
  function comment(id: string, days = 4) {
    return {
      id, text: "AI", from: { id: `reader-${id}` },
      timestamp: new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString(),
    };
  }
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.automation.findFirst.mockResolvedValue(campaign);
    mockPrisma.$queryRaw.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([]);
    mockPrisma.operationalEvent.create.mockResolvedValue({});
    readComments.mockResolvedValue([comment("before-activation")]);
  });

  it("recovers pre-activation comments and scopes delivery to this campaign", async () => {
    const result = await syncCampaignComments("workspace", "campaign");
    expect(result).toMatchObject({ enqueued: 1, partial: false });
    expect(mockPrisma.automation.findFirst).toHaveBeenCalledWith({
      where: { id: "campaign", workspaceId: "workspace" },
      include: { instagramAccount: true },
    });
    expect(queueAdd).toHaveBeenCalledWith("process-comment", expect.objectContaining({
      automationId: "campaign", commentId: "before-activation",
      accountConnectionId: "connection",
      commentTimestamp: expect.any(String),
    }));
    expect(readComments.mock.calls[0][0].sinceMs).toBeCloseTo(
      Date.now() - 7 * 24 * 60 * 60 * 1000, -3,
    );
  });

  it("does not recover paused or unbound campaigns", async () => {
    for (const patch of [
      { isActive: false }, { pendingNextReel: true }, { postId: null },
    ]) {
      mockPrisma.automation.findFirst.mockResolvedValue({ ...campaign, ...patch });
      expect(await syncCampaignComments("workspace", "campaign")).toEqual({ error: "inactive" });
    }
    expect(readComments).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it("does not read another workspace's campaign", async () => {
    mockPrisma.automation.findFirst.mockResolvedValue(null);
    expect(await syncCampaignComments("other", "campaign")).toEqual({ error: "not_found" });
    expect(readComments).not.toHaveBeenCalled();
  });

  it("skips all existing attempts, owner replies, non-matches and invalid dates", async () => {
    readComments.mockResolvedValue([
      comment("sent"), comment("pending"), comment("failed"), comment("uncertain"),
      { ...comment("owner"), from: { id: "owner" } },
      { ...comment("replied"), replies: { data: [{ from: { id: "owner" } }] } },
      { ...comment("no-match"), text: "hello" },
      { ...comment("no-author"), from: undefined },
      { ...comment("no-date"), timestamp: "" },
      comment("expired", 8), comment("future", -1), comment("eligible"),
    ]);
    mockPrisma.dmLog.findMany.mockResolvedValue([
      { commentId: "sent", status: "SENT" },
      { commentId: "pending", status: "PENDING" },
      { commentId: "failed", status: "FAILED" },
      { commentId: "uncertain", dmDeliveryUnconfirmed: true },
    ]);
    expect(await syncCampaignComments("workspace", "campaign")).toMatchObject({ enqueued: 1 });
    expect(queueAdd.mock.calls[0][1].commentId).toBe("eligible");
  });

  it("caps a batch across organic and ad media, not per media", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([{ mediaId: AD }]);
    readComments.mockImplementation(async ({ mediaId }) =>
      Array.from({ length: 20 }, (_, i) => comment(`${mediaId}-${i}`)));
    expect(await syncCampaignComments("workspace", "campaign")).toMatchObject({ enqueued: 30 });
    expect(queueAdd).toHaveBeenCalledTimes(30);
  });

  it("reports partial failures without exposing provider errors", async () => {
    readComments.mockRejectedValue(new Error("private provider details"));
    const result = await syncCampaignComments("workspace", "campaign");
    expect(result).toMatchObject({ enqueued: 0, partial: true });
    expect(JSON.stringify(result)).not.toContain("private");
  });
});

describe("comment polling does not recreate unsafe sends", () => {
  beforeEach(() => {
    queueAdd.mockReset();
    mockPrisma.operationalEvent.create.mockResolvedValue({});
    mockPrisma.$queryRaw.mockResolvedValue([]);
    mockPrisma.automation.findMany.mockResolvedValue([
      {
        id: "campaign",
        name: "Campaign",
        workspaceId: "workspace",
        postId: POST,
        matchAnyWord: false,
        keywords: ["AI"],
        publicReplyEnabled: true,
        instagramAccount: {
          id: "connection",
          instagramId: "owner",
          provider: "META",
          accessToken: "test",
        },
      },
    ]);
    readComments.mockResolvedValue([
      {
        id: "old",
        text: "AI",
        from: { id: "reader" },
        timestamp: new Date().toISOString(),
      },
      {
        id: "new",
        text: "AI",
        from: { id: "another-reader" },
        timestamp: new Date().toISOString(),
      },
    ]);
  });
  it.each([
    { status: "FAILED", attempts: 1, dmDeliveryUnconfirmed: true },
    { status: "FAILED", attempts: 3, dmDeliveryUnconfirmed: false },
    {
      status: "FAILED",
      attempts: 1,
      errorMessage: "MetaApiError 1: An unknown error has occurred.",
    },
    { status: "PENDING", attempts: 1, dmDeliveryUnconfirmed: true },
  ])(
    "leaves an unsafe old comment alone while continuing new comments: %j",
    async (state) => {
      mockPrisma.dmLog.findMany.mockResolvedValue([
        { commentId: "old", publicReplySentAt: new Date(), ...state },
      ]);
      await reconcileComments();
      await reconcileComments();
      expect(queueAdd).toHaveBeenCalledTimes(2);
      for (const [, data] of queueAdd.mock.calls)
        expect(data.commentId).toBe("new");
    },
  );
});
