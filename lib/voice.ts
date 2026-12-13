// Pure Web-Speech helpers (client-safe, unit-tested).
// The assistant's voice features run entirely in the browser:
// SpeechRecognition (input) and speechSynthesis (read-back). These helpers
// fix the two classic silent failures: (1) utterances with only a lang tag
// but no matching device voice produce no audio at all, and (2) very long
// utterances are cut off by Chromium — replies are chunked and queued.

export interface VoiceLike {
  lang: string;
  default?: boolean;
  name?: string;
}

/** Prefer an Egyptian Arabic voice, then Saudi, then any Arabic voice. */
export function pickArabicVoice<T extends VoiceLike>(voices: T[]): T | null {
  const norm = (v: T) => (v.lang || "").toLowerCase();
  return (
    voices.find((v) => norm(v) === "ar-eg") ||
    voices.find((v) => norm(v) === "ar-sa") ||
    voices.find((v) => norm(v).startsWith("ar")) ||
    voices.find((v) => v.default) ||
    voices[0] ||
    null
  );
}

/**
 * Split text into speakable chunks (<= maxLen chars) at sentence boundaries
 * so long assistant replies are queued sequentially instead of being cut
 * off mid-utterance (Chromium long-utterance bug).
 */
export function chunkForSpeech(text: string, maxLen = 180): string[] {
  const normalized = text.replace(/\s*\n\s*/g, ". ").trim();
  const pieces = normalized.split(/([.!؟?])\s+/);
  const sentences: string[] = [];
  for (const piece of pieces) {
    if (/^[.!؟?]$/.test(piece) && sentences.length > 0) {
      sentences[sentences.length - 1] += piece;
    } else if (piece && piece.trim()) {
      sentences.push(piece.trim());
    }
  }

  const chunks: string[] = [];
  let cur = "";
  const pushPart = (part: string) => {
    if (!cur) {
      cur = part;
    } else if ((cur + " " + part).length <= maxLen) {
      cur += " " + part;
    } else {
      chunks.push(cur);
      cur = part;
    }
  };
  for (const sentence of sentences) {
    if (sentence.length <= maxLen) {
      pushPart(sentence);
    } else {
      for (let i = 0; i < sentence.length; i += maxLen) {
        const part = sentence.slice(i, i + maxLen).trim();
        if (part) pushPart(part);
      }
    }
  }
  if (cur) chunks.push(cur);
  return chunks.length ? chunks : [text];
}

/**
 * Arabic, user-visible messages for getUserMedia (mic permission) failures.
 * A previously-denied site permission makes SpeechRecognition fail with
 * "not-allowed" and NEVER re-prompts — the explicit getUserMedia preflight
 * in the click handler surfaces the real reason and its remedy.
 */
export function microphoneErrorMessage(name: string): string {
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "تم رفض إذن الميكروفون لهذا الموقع — اضغط أيقونة القفل 🔒 بجانب العنوان في شريط المتصفح، ثم فعّل «الميكروفون» (سماح) لهذا الموقع وحدّث الصفحة";
    case "NotFoundError":
    case "OverconstrainedError":
      return "لا يوجد ميكروفون متاح على هذا الجهاز — وصّل ميكروفوناً أو سماعة بمايك ثم حاول مرة أخرى";
    case "NotReadableError":
    case "AbortError":
      return "الميكروفون مشغول الآن في تطبيق آخر — اقفل التطبيق الآخر ثم حاول مرة أخرى";
    default:
      return "تعذر الوصول للميكروفون — تأكد من إذن المتصفح والجهاز ثم حاول مرة أخرى";
  }
}

/** Arabic, user-visible messages for SpeechRecognition error codes. */
export function recognitionErrorMessage(code: string): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "تم رفض إذن الميكروفون — اسمح بالوصول للميكروفون من إعدادات المتصفح ثم حاول مرة أخرى";
    case "no-speech":
      return "لم يُسمع أي صوت — قرّب الميكروفون منك وحاول مرة أخرى";
    case "audio-capture":
      return "لا يوجد ميكروفون متاح على هذا الجهاز";
    case "network":
      return "التعرف على الصوت يحتاج اتصالاً بالإنترنت — تحقق من الاتصال (يعمل بالكامل في Chrome وEdge)";
    case "aborted":
      return ""; // user stopped intentionally — stay silent
    default:
      return "حدث خطأ أثناء التعرف على الصوت — حاول مرة أخرى";
  }
}
