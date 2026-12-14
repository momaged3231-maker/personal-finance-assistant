
import { requireSupabase } from "../supabase";
import { getSettings, getSystemSettings } from "../finance";
import { getUserRecordById, requireTenantUserId } from "../user-session";
import { evaluateAiDailyAllowance, isPaidPlanActive } from "../subscription";
import { chatWithFallback, getAiProviderConfig } from "./providers";

export interface AiMessageRow {
  id: number;
  role: "user" | "assistant" | "system";
  content: string;
  created_at: string;
}

// Load the last N conversation messages for a user (oldest → newest)
export async function getConversationHistory(userId: number, limit = 20): Promise<AiMessageRow[]> {
  userId = requireTenantUserId(userId);
  const client = requireSupabase();
  const { data, error } = await client
    .from("ai_messages")
    .select("id, role, content, created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return ((data || []) as AiMessageRow[]).reverse();
}

export interface AiDailyLimitResult {
  allowed: boolean;
  /** Free-tier limit applied today, or null for paid-active users. */
  limit: number | null;
  usedToday: number;
  paidActive: boolean;
}

/**
 * Enforces the admin-configured `free_ai_daily_limit` (system setting,
 * default 15) for everyone without an active paid plan. Counts today's
 * user turns in ai_messages (UTC day). Paid-active users are unlimited.
 */
export async function checkAiDailyLimit(userId: number): Promise<AiDailyLimitResult> {
  const user = await getUserRecordById(userId);
  const paidActive = user ? isPaidPlanActive(user) : false;

  const startOfToday = new Date();
  startOfToday.setUTCHours(0, 0, 0, 0);
  const client = requireSupabase();
  const { count, error } = await client
    .from("ai_messages")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("role", "user")
    .gte("created_at", startOfToday.toISOString());
  if (error) throw error;

  const usedToday = count || 0;
  if (paidActive) return { allowed: true, limit: null, usedToday, paidActive };

  let freeLimit = 15;
  try {
    const settings = await getSystemSettings();
    const parsed = parseInt(settings.free_ai_daily_limit || "", 10);
    if (Number.isFinite(parsed)) freeLimit = parsed;
  } catch {
    // Fall back to the default limit if system settings are unavailable.
  }

  const allowance = evaluateAiDailyAllowance({ paidActive, usedToday, freeLimit });
  return { allowed: allowance.allowed, limit: allowance.limit, usedToday, paidActive };
}

// ------------------------------------------------------------------
// Long-term memory: rolling summaries + the user's own memory notes
// ------------------------------------------------------------------

// The latest rolling summary for a user (older conversations condensed)
export async function getLatestMemorySummary(userId: number): Promise<{ summary: string; upToMessageId: number } | null> {
  try {
    const client = requireSupabase();
    const { data, error } = await client
      .from("ai_memory_summaries")
      .select("summary, up_to_message_id")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return {
      summary: String(data.summary || ""),
      upToMessageId: Number(data.up_to_message_id || 0),
    };
  } catch {
    return null;
  }
}

// Save/replace the rolling summary for a user (one row per user)
async function saveMemorySummary(userId: number, summary: string, upToMessageId: number): Promise<void> {
  try {
    const client = requireSupabase();
    await client
      .from("ai_memory_summaries")
      .upsert(
        { user_id: userId, summary, up_to_message_id: upToMessageId },
        { onConflict: "user_id" }
      );
  } catch {
    // non-fatal
  }
}

// When enough un-summarized turns pile up (and an LLM key exists), condense
// them into the rolling summary — big long-term memory at zero extra cost
// per message (one background call every ~40 turns).
export async function maybeSummarizeMemory(userId: number): Promise<void> {
  try {
    const config = await getAiProviderConfig(userId);
    if (!config.apiKey) return;
    const client = requireSupabase();
    const { data: latest } = await client
      .from("ai_messages")
      .select("id")
      .eq("user_id", userId)
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    const latestId = Number((latest as { id?: number } | null)?.id || 0);
    if (!latestId) return;
    const existing = await getLatestMemorySummary(userId);
    const unsummarizedFrom = (existing?.upToMessageId || 0) + 1;
    if (latestId - unsummarizedFrom < 40) return;

    const { data: rows } = await client
      .from("ai_messages")
      .select("role, content")
      .eq("user_id", userId)
      .gt("id", existing?.upToMessageId || 0)
      .order("id", { ascending: true })
      .limit(60);
    const transcript = (rows || [])
      .map((r: Record<string, unknown>) => `${r.role === "assistant" ? "المساعد" : "المستخدم"}: ${String(r.content || "").slice(0, 300)}`)
      .join("\n")
      .slice(0, 8000);
    if (!transcript) return;

    const { content } = await chatWithFallback({
      userId,
      messages: [
        {
          role: "user",
          content:
            "لخص المحادثة دي في نقاط قصيرة (مصري): القرارات المالية، تفضيلات المستخدم، عاداته، أي التزامات أو أهداف ذكرها، وأي معلومات مهمة عنه. خليها سياق دائم يفيد مساعد مالي يفهم صاحبه:\n\n" +
            transcript,
        },
      ],
      maxTokens: 400,
      temperature: 0.2,
    });

    const merged = existing ? `${existing.summary}\n${content}`.slice(-4000) : content;
    await saveMemorySummary(userId, merged, latestId);
  } catch {
    // Summarization is best-effort — never block the conversation
  }
}

// The user's own memory notes (per-user settings key: assistant_memory) —
// things they told the assistant about themselves once, remembered forever.
export async function getUserMemoryNotes(userId: number): Promise<string> {
  try {
    const settings = await getSettings(userId);
    return String(settings.assistant_memory || "").trim();
  } catch {
    return "";
  }
}

// Persist a conversation turn into ai_messages (silently ignore failures)
export async function saveAiMessage(userId: number, role: "user" | "assistant" | "system", content: string): Promise<void> {
  try {
    const client = requireSupabase();
    await client.from("ai_messages").insert({ user_id: userId, role, content });
  } catch (e) {
    console.error("Failed to save ai message:", e instanceof Error ? e.message : e);
  }
}

// Map stored history rows into chat completions messages
export function mapHistoryToMessages(history: AiMessageRow[]): Array<{ role: "system" | "user" | "assistant"; content: string }> {
  return history
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({ role: m.role, content: m.content }));
}

// Normalize Arabic letters (hamza variants, taa marbuta, alef maqsura) for robust pattern matching
