"use client";

import { useState } from "react";
import { useI18n } from "@/lib/i18n/provider";

export default function SyncCommentsButton({ campaignId, disabled }: {
  campaignId: string;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  async function sync() {
    if (pending || !window.confirm(t("Find comments from the last 7 days, including before activation, and send this campaign's configured messages and replies? Recorded comments and owner replies are skipped. Up to 30 comments are queued per batch, reading up to 800 per post. Any-post campaigns check the latest 10 posts; known ad copies may also be checked. The campaign must be active. Delivery depends on the worker and Instagram limits. Wait for processing before syncing again."))) return;
    setPending(true);
    setMessage("");
    try {
      const response = await fetch(`/api/automations/${encodeURIComponent(campaignId)}/sync-comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmed: true }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        setMessage(result.error === "busy" ? t("A comment sync is already running. Please try again later.") : t("Sync could not complete. Some comments may already be queued; check the logs before retrying. Requires admin access and an active campaign."));
        return;
      }
      setMessage(t("{count} comment(s) queued, not delivered. Up to 30 per batch; wait for processing before repeating.", { count: result.data.enqueued }) +
        (result.data.partial ? ` ${t("The scan was incomplete. Check the logs and try again later.")}` : ""));
    } catch {
      setMessage(t("Sync could not complete. Some comments may already be queued; check the logs before retrying. Requires admin access and an active campaign."));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="max-w-64">
      <button
        type="button"
        disabled={disabled || pending}
        onClick={() => void sync()}
        className="rounded-full border border-border px-2.5 py-1 text-xs font-medium text-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
      >
        {pending ? t("Syncing comments") : t("Sync comments")}
      </button>
      <p role="status" className="mt-1 text-xs text-muted">{message}</p>
    </div>
  );
}
