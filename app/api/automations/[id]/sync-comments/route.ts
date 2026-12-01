import { NextRequest, NextResponse } from "next/server";
import { canManageWorkspace, getCurrentWorkspaceContext } from "@/lib/workspace-access";
import { syncCampaignComments } from "@/lib/polling/comment-reconciler";
import { getRedisConnection } from "@/lib/queue/client";
import { randomUUID } from "node:crypto";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const context = await getCurrentWorkspaceContext();
  if (!context) return NextResponse.json({ success: false }, { status: 401 });
  if (!canManageWorkspace(context.role)) {
    return NextResponse.json({ success: false }, { status: 403 });
  }
  // This action may send real messages; require an explicit confirmation body.
  const body = await request.json().catch(() => null);
  if (body?.confirmed !== true) {
    return NextResponse.json({ success: false }, { status: 400 });
  }
  const { id } = await params;
  const key = `comment-sync:${context.workspaceId}:${id}`;
  const token = randomUUID();
  const redis = getRedisConnection();
  try {
    // Avoid overlapping requests and rapid repeated scans. The bounded lease
    // also recovers if the web process stops while reading the provider.
    if (!(await redis.set(key, token, "EX", 300, "NX"))) {
      return NextResponse.json({ success: false, error: "busy" }, { status: 429 });
    }
    const result = await syncCampaignComments(context.workspaceId, id);
    if ("error" in result) {
      return NextResponse.json({ success: false, error: result.error }, {
        status: result.error === "not_found" ? 404 : 409,
      });
    }
    return NextResponse.json({ success: true, data: result });
  } catch {
    // A partial enqueue may have happened; retry remains protected by DmLog.
    return NextResponse.json({ success: false, error: "sync_failed" }, { status: 502 });
  } finally {
    await redis.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1, key, token,
    ).catch(() => {});
  }
}
