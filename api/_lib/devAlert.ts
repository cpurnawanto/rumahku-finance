const ALERT_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour
const lastAlertSentAt = new Map<string, number>();

export interface DevAlertPayload {
  type: "MODEL_NOT_FOUND";
  model: string;
  status?: number;
  detail: string;
  timestamp: string;
}

/**
 * Emits a structured [DEV_ALERT] log and optional webhook notification,
 * rate-limited to at most once per hour for the same error signature.
 */
export async function notifyDeveloperModelError(
  model: string,
  status: number | undefined,
  detail: string
): Promise<{ notified: boolean; rateLimited: boolean }> {
  const normalized = detail.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 140);
  const dedupeKey = `${model}:${status ?? "unknown"}:${normalized}`;
  const now = Date.now();
  const previous = lastAlertSentAt.get(dedupeKey);

  if (previous !== undefined && now - previous < ALERT_COOLDOWN_MS) {
    return { notified: false, rateLimited: true };
  }

  lastAlertSentAt.set(dedupeKey, now);

  const payload: DevAlertPayload = {
    type: "MODEL_NOT_FOUND",
    model,
    status,
    detail,
    timestamp: new Date(now).toISOString(),
  };

  console.error("[DEV_ALERT]", JSON.stringify(payload));

  const webhookUrl = (process.env.DEV_ALERT_WEBHOOK_URL || "").trim();
  if (webhookUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
      const summary = `[DEV_ALERT] Gemini model "${model}" tidak ditemukan / tidak tersedia (HTTP ${
        status ?? "-"
      }): ${detail}`;
      await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          text: summary,
          content: summary,
          alert: payload,
        }),
      });
    } catch (err) {
      console.error(
        "[DEV_ALERT] Gagal mengirim webhook:",
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      clearTimeout(timer);
    }
  }

  return { notified: true, rateLimited: false };
}

/** Exposed only for unit tests to clear rate-limit state cleanly. */
export function resetDevAlertRateLimitForTests(): void {
  lastAlertSentAt.clear();
}
