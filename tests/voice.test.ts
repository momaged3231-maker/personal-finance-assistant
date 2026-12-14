import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

test("voice: pickArabicVoice prefers ar-EG, then ar-SA, then any Arabic, then default", async () => {
  const { pickArabicVoice } = await import("../lib/voice");
  const en = { lang: "en-US", default: true, name: "EN" };
  const sa = { lang: "ar-SA", name: "SA" };
  const eg = { lang: "ar-EG", name: "EG" };
  const otherAr = { lang: "ar-MA", name: "MA" };

  assert.equal(pickArabicVoice([en, sa, eg])?.name, "EG");
  assert.equal(pickArabicVoice([en, sa])?.name, "SA");
  assert.equal(pickArabicVoice([en, otherAr])?.name, "MA");
  assert.equal(pickArabicVoice([en])?.name, "EN", "falls back to the device default voice");
  assert.equal(pickArabicVoice([]), null);
});

test("voice: chunkForSpeech bounds chunk length and preserves content", async () => {
  const { chunkForSpeech } = await import("../lib/voice");

  assert.deepEqual(chunkForSpeech("تمام."), ["تمام."]);

  const long =
    "مصاريفك النهاردة كانت كبيرة شوية. أكتر بند اتصرف كان البنزين. " +
    "راجع التصنيفات في لوحة التحكم عشان تشوف التفاصيل. تحب أعملك تقرير أسبوعي؟";
  const chunks = chunkForSpeech(long, 40);
  assert.equal(chunks.length > 1, true);
  for (const c of chunks) assert.equal(c.length <= 40, true, c);
  const joined = chunks.join(" ");
  for (const fragment of ["مصاريفك النهاردة", "البنزين", "تقرير أسبوعي"]) {
    assert.equal(joined.includes(fragment), true, fragment);
  }

  // A single very long sentence is hard-split, not dropped.
  const huge = "x".repeat(500);
  const hugeChunks = chunkForSpeech(huge, 180);
  assert.equal(hugeChunks.every((c) => c.length <= 180), true);
  assert.equal(hugeChunks.join("").replace(/ /g, "").length, 500);
});

test("voice: recognition errors map to visible Arabic messages (aborted stays silent)", async () => {
  const { recognitionErrorMessage } = await import("../lib/voice");
  assert.match(recognitionErrorMessage("not-allowed"), /الميكروفون/);
  assert.match(recognitionErrorMessage("no-speech"), /لم يُسمع/);
  assert.match(recognitionErrorMessage("audio-capture"), /ميكروفون/);
  assert.match(recognitionErrorMessage("network"), /الإنترنت/);
  assert.equal(recognitionErrorMessage("aborted"), "");
  assert.match(recognitionErrorMessage("something-else"), /حدث خطأ/);
});

test("voice: microphone permission failures name the exact remedy", async () => {
  const { microphoneErrorMessage } = await import("../lib/voice");
  assert.match(microphoneErrorMessage("NotAllowedError"), /أيقونة القفل/);
  assert.match(microphoneErrorMessage("PermissionDeniedError"), /القفل/);
  assert.match(microphoneErrorMessage("NotFoundError"), /لا يوجد ميكروفون/);
  assert.match(microphoneErrorMessage("OverconstrainedError"), /ميكروفون/);
  assert.match(microphoneErrorMessage("NotReadableError"), /مشغول/);
  assert.match(microphoneErrorMessage("AbortError"), /مشغول/);
  assert.match(microphoneErrorMessage("SomethingElse"), /ميكروفون/);
});

test("regression: proxy Permissions-Policy must allow same-origin microphone (voice input)", () => {
  // Root cause of "المايك مش شغال" with the Chrome site toggle ON: the proxy
  // sent microphone=() — a document policy block that makes getUserMedia and
  // SpeechRecognition fail instantly ("Permissions policy violation:
  // microphone is not allowed in this document") regardless of the
  // browser-level site permission.
  const proxy = readFileSync(join(root, "proxy.ts"), "utf8");
  assert.equal(proxy.includes("microphone=(self)"), true, "same-origin mic allowed for voice input");
  assert.equal(
    proxy.includes('"camera=(), microphone=(), geolocation=()"'),
    false,
    "the old policy-disabled header value must be gone"
  );
  assert.equal(proxy.includes("camera=()"), true, "camera remains locked (file-input capture only)");
});

test("regression: ChatBox uses device Arabic voice + chunked queue + visible voice notices", () => {
  const chat = readFileSync(join(root, "components/assistant/ChatBox.tsx"), "utf8");
  const hook = readFileSync(join(root, "components/assistant/useAssistantVoice.ts"), "utf8");
  assert.equal(chat.includes("useAssistantVoice"), true, "ChatBox delegates voice to the hook");
  assert.equal(hook.includes("pickArabicVoice"), true, "selects a real Arabic device voice");
  assert.equal(hook.includes("voiceschanged"), true, "refreshes async-loaded voices");
  assert.equal(hook.includes("chunkForSpeech"), true, "long replies are chunked");
  assert.equal(hook.includes("speakTokenRef"), true, "cancelled speech cannot resume stale chunks");
  assert.equal(hook.includes("recognitionErrorMessage"), true, "mic errors are mapped for the user");
  assert.equal(hook.includes("getUserMedia"), true, "mic permission preflight before recognition.start()");
  assert.equal(hook.includes("microphoneErrorMessage"), true, "permission failures show the lock-icon remedy");
  assert.equal(chat.includes("voiceNotice"), true, "voice problems render in the UI");
  assert.equal(chat.includes('alert("خاصية التعرف'), false, "voice-unsupported uses the inline notice, not alert()");
  // The old naive pattern (lang tag only, single utterance) must not return.
  assert.equal(hook.includes('utterance.lang = "ar-SA";\n        utterance.rate'), false);
});
