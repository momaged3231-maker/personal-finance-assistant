
import OpenAI from "openai";
import { requireSupabase } from "../supabase";
import { getSettings, getSystemSettings } from "../finance";
import { requireTenantUserId } from "../user-session";

export interface AiProviderConfig {
  provider: string;
  apiKey: string;
  baseURL?: string;
  model: string;
}

// AI provider settings are PLATFORM config (Phase 3 / F5): resolved from
// system_settings FIRST so they are not owned by whichever tenant row happens
// to be an admin. The legacy admin-row settings remain as a fallback until
// platform settings are fully migrated (Providers tab still writes there).
export async function getAiProviderConfig(userId: number): Promise<AiProviderConfig> {
  userId = requireTenantUserId(userId);
  const client = requireSupabase();
  const sys = await getSystemSettings().catch(() => ({} as Record<string, string>));
  const { data: adminRow } = await client
    .from("users")
    .select("id")
    .eq("is_admin", true)
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
  const configOwnerId = ((adminRow?.id as number | undefined) ?? userId) as number;
  const settings = await getSettings(configOwnerId);
  const provider = sys.ai_provider || settings.ai_provider || "openai";
  const apiKey =
    sys[`ai_key_${provider}`] ||
    sys.ai_api_key ||
    settings[`ai_key_${provider}`] ||
    settings.ai_api_key ||
    settings.openai_key ||
    (provider === "openrouter" ? process.env.OPENROUTER_API_KEY : "") ||
    process.env.OPENAI_API_KEY ||
    "";
  const baseURL =
    sys.ai_base_url ||
    settings.ai_base_url ||
    (provider === "openrouter" ? "https://openrouter.ai/api/v1" : undefined);
  const model =
    sys.ai_model ||
    settings.ai_model ||
    (provider === "openrouter" ? "openrouter/auto" : "gpt-4o-mini");
  return { provider, apiKey, baseURL, model };
}

// A fallback assistant the admin configures: when the primary provider's
// credits/quota run out, the chain tries these in order.
export interface FallbackProvider {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

// Resolve the admin settings owner id (AI provider KEYS legacy fallback).
// Deterministic: smallest admin id wins — never an unordered "first row".
// NOTE: this is ONLY for legacy provider-key storage. Persona/settings of
// identity come exclusively from system_settings (lib/ai/persona.ts).
export async function getAiConfigOwnerId(userId: number): Promise<number> {
  const client = requireSupabase();
  const { data: adminRow } = await client
    .from("users")
    .select("id")
    .eq("is_admin", true)
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
  return ((adminRow?.id as number | undefined) ?? userId) as number;
}

// Build the provider chain: primary first, then admin-configured fallbacks.
// Entries without an API key are skipped.
export async function getProviderChain(userId: number): Promise<Array<AiProviderConfig>> {
  userId = requireTenantUserId(userId);
  const chain: AiProviderConfig[] = [];
  const primary = await getAiProviderConfig(userId);
  if (primary.apiKey) chain.push(primary);
  try {
    const sys = await getSystemSettings().catch(() => ({} as Record<string, string>));
    const settings = await getSettings(await getAiConfigOwnerId(userId));
    const raw = sys.ai_fallbacks || settings.ai_fallbacks;
    if (raw) {
      const parsed = JSON.parse(raw) as FallbackProvider[];
      for (const fb of Array.isArray(parsed) ? parsed : []) {
        if (!fb || !fb.provider || !fb.baseUrl || !fb.model) continue;
        // Keys live on the server: prefer the stored platform key for this
        // provider; fall back to any key embedded in legacy chain entries.
        const fbKey =
          sys[`ai_key_${fb.provider}`] ||
          (sys.ai_provider === fb.provider ? sys.ai_api_key || "" : "") ||
          fb.apiKey ||
          settings[`ai_key_${fb.provider}`] ||
          (settings.ai_provider === fb.provider ? settings.ai_api_key || "" : "");
        if (!fbKey) continue;
        if (chain.some((c) => c.apiKey === fbKey && c.model === fb.model)) continue;
        chain.push({ provider: fb.provider, apiKey: fbKey, baseURL: fb.baseUrl, model: fb.model });
      }
    }
  } catch {
    // Malformed fallbacks config — primary only.
  }
  return chain;
}

export interface ChatFallbackResult {
  content: string;
  usedProvider: string;
  usedModel: string;
  attempts: Array<{ provider: string; model: string; error: string }>;
}

// Run a chat completion across the provider chain: primary first, then each
// fallback in order when the previous one fails (credits/quota/rate limit).
export async function chatWithFallback(opts: {
  userId: number;
  messages: Array<{ role: "system" | "user" | "assistant"; content: unknown }>;
  maxTokens?: number;
  temperature?: number;
}): Promise<ChatFallbackResult> {
  const chain = await getProviderChain(opts.userId);
  const attempts: ChatFallbackResult["attempts"] = [];
  for (const cfg of chain) {
    const openai = new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseURL });
    const params: Record<string, unknown> = {
      model: cfg.model,
      messages: opts.messages,
      max_tokens: opts.maxTokens ?? 800,
    };
    // O-series reasoning models (o1/o3/o4) don't accept temperature
    if (opts.temperature !== undefined && !/\/?o[134](-|$)/i.test(cfg.model)) {
      params.temperature = opts.temperature;
    }
    try {
      const completion = await openai.chat.completions.create(params as never);
      const content = completion.choices[0]?.message?.content || "";
      return { content, usedProvider: cfg.provider, usedModel: cfg.model, attempts };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      attempts.push({ provider: cfg.provider, model: cfg.model, error: msg.slice(0, 200) });
      // Whether or not the failure looks retryable, move on to the next
      // provider in the chain — a dead primary should never block a healthy
      // fallback.
    }
  }
  const summary = attempts.length
    ? attempts.map((a) => `${a.provider} (${a.model}): ${a.error}`).join(" | ")
    : "لا يوجد مزود مهيأ بالإعدادات";
  throw new Error(`كل المساعدين فشلوا — ${summary}`);
}
