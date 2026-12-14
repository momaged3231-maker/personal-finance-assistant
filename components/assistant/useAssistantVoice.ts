"use client";

// Assistant voice hook (extracted from ChatBox in the Phase-2 split):
// SpeechRecognition input (ar-EG, with explicit mic-permission preflight)
// and chunked Arabic TTS read-back with a real device voice. All failures
// surface as `voiceNotice` — never swallowed silently.

import { useEffect, useRef, useState } from "react";
import {
  chunkForSpeech,
  microphoneErrorMessage,
  pickArabicVoice,
  recognitionErrorMessage,
} from "@/lib/voice";

export function useAssistantVoice(opts: { onTranscript: (text: string) => void }) {
  const [isListening, setIsListening] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  // Invalidates queued utterance callbacks when speech is cancelled/replaced.
  const speakTokenRef = useRef(0);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recognitionRef = useRef<any>(null);

  // Initialize Speech Recognition (Web Speech API)
  useEffect(() => {
    if (typeof window !== "undefined") {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (SpeechRecognition) {
        const recognition = new SpeechRecognition();
        recognition.continuous = false;
        recognition.interimResults = true;
        recognition.lang = "ar-EG"; // Arabic (Egypt)

        recognition.onstart = () => {
          setIsListening(true);
        };

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        recognition.onresult = (event: any) => {
          let transcript = "";
          for (let i = 0; i < event.results.length; i++) {
            transcript += event.results[i][0].transcript;
          }
          opts.onTranscript(transcript);
        };

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        recognition.onerror = (event: any) => {
          console.error("Speech recognition error:", event.error);
          setIsListening(false);
          const message = recognitionErrorMessage(String(event.error || ""));
          if (message) setVoiceNotice(message);
        };

        recognition.onend = () => {
          setIsListening(false);
        };

        recognitionRef.current = recognition;
      }
    }
    // opts.onTranscript intentionally omitted: recognition is created once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Device voices load asynchronously — refresh the cache when they arrive.
  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const loadVoices = () => {
      voicesRef.current = window.speechSynthesis.getVoices();
    };
    loadVoices();
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
  }, []);

  async function toggleListening() {
    if (!recognitionRef.current) {
      setVoiceNotice("الإدخال الصوتي غير مدعوم في هذا المتصفح — استخدم Chrome أو Edge للتعرف على الصوت");
      return;
    }
    setVoiceNotice(null);

    if (isListening) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    try {
      // Mic-permission preflight: a site whose permission was previously
      // denied fails SpeechRecognition silently ("not-allowed", no prompt).
      // Requesting the mic explicitly in this click handler reliably
      // re-prompts when allowed, and names the exact remedy when blocked.
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
      }
      recognitionRef.current.start();
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      console.error("Failed to start speech recognition", err);
      if (name === "InvalidStateError") return; // already listening
      setVoiceNotice(microphoneErrorMessage(name));
    }
  }

  // Text to Speech: pick a real Arabic device voice (a lang tag alone often
  // yields silence) and queue the reply in chunks (Chromium cuts off very
  // long single utterances). Failures are shown to the user, not swallowed.
  function speakText(text: string, msgId?: string) {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setVoiceNotice("النطق الصوتي غير مدعوم في هذا المتصفح — جرّب Chrome أو Edge");
      return;
    }

    if (speakingId && speakingId === msgId) {
      speakTokenRef.current += 1;
      window.speechSynthesis.cancel();
      setSpeakingId(null);
      return;
    }
    if (speakingId) {
      speakTokenRef.current += 1;
      window.speechSynthesis.cancel();
      setSpeakingId(null);
    }

    const clean = text
      .replace(/[*_#•]/g, "")
      .replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, "")
      .trim();
    if (!clean) return;

    const freshVoices = window.speechSynthesis.getVoices();
    if (freshVoices.length) voicesRef.current = freshVoices;
    const voice = pickArabicVoice(voicesRef.current);
    const chunks = chunkForSpeech(clean);
    const token = ++speakTokenRef.current;

    if (msgId) setSpeakingId(msgId);
    setVoiceNotice(null);

    let idx = 0;
    const speakNext = () => {
      if (token !== speakTokenRef.current) return; // cancelled or replaced
      if (idx >= chunks.length) {
        setSpeakingId(null);
        return;
      }
      const utterance = new SpeechSynthesisUtterance(chunks[idx]);
      idx += 1;
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      } else {
        utterance.lang = "ar-SA";
      }
      utterance.rate = 1.0;
      utterance.onend = () => {
        if (token === speakTokenRef.current) speakNext();
      };
      utterance.onerror = () => {
        if (token !== speakTokenRef.current) return;
        setSpeakingId(null);
        setVoiceNotice(
          "تعذر تشغيل الصوت على هذا الجهاز — تأكد من تثبيت صوت عربي (إعدادات الجهاز ← النطق/اللغة) ثم حاول مرة أخرى"
        );
      };
      window.speechSynthesis.speak(utterance);
    };
    speakNext();
  }

  return {
    isListening,
    setIsListening,
    speakingId,
    voiceNotice,
    setVoiceNotice,
    toggleListening,
    speakText,
    recognitionRef,
  };
}
