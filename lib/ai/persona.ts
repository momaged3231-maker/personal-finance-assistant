import { getSystemSettings } from "../finance";

// Persona source of truth (PR-36): platform `system_settings` ONLY.
// assistant_name / assistant_persona / ai_tone are read fresh on every
// LLM-bound request (no cache), so super-admin edits apply immediately.
//
// Migration policy: the legacy per-admin-row copies in `settings` are
// RETAINED untouched in the database but are intentionally NOT consulted
// for persona anymore — platform settings have been authoritative since
// Phase 3, and picking "the first admin row" was an undefined dependency.
// If system_settings has no persona keys, explicit defaults below apply.
//
// Failures are logged (stage + error type only, never persona financial
// context) and degrade to those same explicit defaults — never silent,
// never a random tenant/admin row.

export const DEFAULT_ASSISTANT_NAME = "صاحبي";
export const DEFAULT_AI_TONE = "egyptian";

export interface PersonaSettings {
  assistantName: string;
  customPersona: string;
  aiTone: string;
}

export const DEFAULT_PERSONA: PersonaSettings = {
  assistantName: DEFAULT_ASSISTANT_NAME,
  customPersona: "",
  aiTone: DEFAULT_AI_TONE,
};

export async function loadPersonaSettings(
  reader: () => Promise<Record<string, string>> = getSystemSettings
): Promise<PersonaSettings> {
  try {
    const sys = await reader();
    return {
      assistantName: String(sys.assistant_name || "").trim() || DEFAULT_ASSISTANT_NAME,
      customPersona: String(sys.assistant_persona || "").trim(),
      aiTone: String(sys.ai_tone || "").trim() || DEFAULT_AI_TONE,
    };
  } catch (error) {
    const e = error instanceof Error ? error : new Error(String(error));
    console.error(
      JSON.stringify({
        event: "persona_load_failed",
        stage: "system_settings_read",
        errorName: e.name,
        errorMessage: e.message.slice(0, 200),
      })
    );
    return { ...DEFAULT_PERSONA };
  }
}
