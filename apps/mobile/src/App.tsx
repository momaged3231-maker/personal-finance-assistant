import { useEffect, useState } from "react";
import { apiFetch, apiJson } from "./lib/api";
import { getOrCreateDeviceId } from "./lib/device";
import {
  enqueueConfirmAction,
  listPendingConfirms,
  syncPendingConfirms,
} from "./lib/offlineQueue";
import { ensureAccessToken, getCurrentUserId, loginWithPassword, logoutMobile } from "./lib/session";
import { getSessionVault } from "./lib/vault";

// Vertical-slice prototype (PR-41): login -> balances -> assistant ask ->
// confirm (online | queued-encrypted offline) -> native capability probes.
// Every failure surfaces as a visible status line — nothing fails silently.

interface AccountRow {
  id: number;
  name: string;
  balance: number;
}

interface PendingAction {
  type?: string;
  description?: string;
  category?: string;
  accountName?: string;
  toAccountName?: string;
  amountEgp?: number;
  amount?: number;
  idempotencyKey?: string;
  confirmationMessage?: string;
  [key: string]: unknown;
}

function fmtEgp(piastres: number): string {
  return `${(piastres / 100).toLocaleString("ar-EG")} ج.م`;
}

export default function App() {
  const [screen, setScreen] = useState<"loading" | "login" | "app">("loading");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [vaultKind, setVaultKind] = useState("");
  const [online, setOnline] = useState(navigator.onLine);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [input, setInput] = useState("");
  const [answer, setAnswer] = useState("");
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [queuedCount, setQueuedCount] = useState(0);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  async function refreshCounts() {
    try {
      setQueuedCount(listPendingConfirms(window.localStorage).length);
    } catch {
      setQueuedCount(0);
    }
  }

  async function loadAccounts() {
    const data = (await apiJson("/api/finance")) as { accounts?: AccountRow[] };
    setAccounts(Array.isArray(data.accounts) ? data.accounts : []);
  }

  async function queueDeps() {
    const vault = await getSessionVault();
    return {
      storage: window.localStorage,
      getKeyMaterial: () => vault.getQueueKeyMaterial(),
      ownerUserId: String(getCurrentUserId() ?? ""),
    };
  }

  useEffect(() => {
    (async () => {
      let vault;
      try {
        vault = await getSessionVault();
      } catch (err) {
        // Fail-closed on native: no secure vault, no login screen pretense.
        setVaultKind("unavailable");
        setStatus(err instanceof Error ? err.message : "خزنة الجهاز غير متاحة");
        setScreen("login");
        return;
      }
      setVaultKind(vault.kind);
      await refreshCounts();
      const token = await ensureAccessToken().catch(() => null);
      if (token) {
        try {
          await loadAccounts();
          setScreen("app");
          return;
        } catch {
          // fall through to login
        }
      }
      setScreen("login");
    })();
  }, []);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus("");
    try {
      await loginWithPassword(email.trim(), password);
      setPassword("");
      await loadAccounts();
      setScreen("app");
      setStatus("تم تسجيل الدخول ✓");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "فشل تسجيل الدخول");
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    await logoutMobile().catch(() => undefined);
    setScreen("login");
    setAccounts([]);
    setAnswer("");
    setPendingAction(null);
    setStatus("تم تسجيل الخروج من هذا الجهاز");
  }

  async function handleAsk(e: React.FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    setBusy(true);
    setStatus("");
    try {
      const data = (await apiJson("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      })) as { text?: string; action?: PendingAction; actions?: PendingAction[] };
      setAnswer(data.text || "");
      const action = data.action || data.actions?.[0] || null;
      setPendingAction(action);
      setInput("");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "تعذر إرسال الرسالة (تحقق من الشبكة)");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirm() {
    if (!pendingAction || busy) return;
    setBusy(true);
    setStatus("");
    const action: PendingAction = {
      ...pendingAction,
      idempotencyKey:
        pendingAction.idempotencyKey || `mobile-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    };
    try {
      const res = await apiFetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmAction: action }),
      });
      const json = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
      if (!res.ok) throw Object.assign(new Error(json.error || `HTTP ${res.status}`), { status: res.status });
      setStatus(json.text || "تم حفظ العملية ✓");
      setPendingAction(null);
      await loadAccounts().catch(() => undefined);
    } catch (err) {
      const statusCode = (err as { status?: number }).status;
      if (typeof statusCode === "number") {
        // Server answered (e.g. AMBIG 409): surface it, never queue.
        setStatus(err instanceof Error ? err.message : "رفض السيرفر العملية");
      } else {
        // Network failure: encrypt + queue with the SAME idempotency key.
        try {
          const key = await enqueueConfirmAction(action as Record<string, unknown>, await queueDeps());
          await refreshCounts();
          setStatus(`لا شبكة — العملية محفوظة مشفرة وهتتزامن أول ما ترجع (مفتاح ${key})`);
          setPendingAction(null);
        } catch (queueErr) {
          setStatus(queueErr instanceof Error ? queueErr.message : "تعذر حفظ العملية أوفلاين");
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSync() {
    setBusy(true);
    setStatus("");
    try {
      const result = await syncPendingConfirms({
        ...(await queueDeps()),
        postConfirm: async (action) => {
          const res = await apiFetch("/api/assistant", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ confirmAction: action }),
          });
          return { ok: res.ok, status: res.status };
        },
      });
      await refreshCounts();
      setStatus(
        result.syncedIdempotencyKeys.length
          ? `تمت مزامنة ${result.syncedIdempotencyKeys.length} عملية ✓`
          : result.remaining > 0
            ? "لسه في عمليات معلقة — الشبكة أو الجلسة محتاجة تتظبط"
            : "مفيش حاجة متعلقة"
      );
      await loadAccounts().catch(() => undefined);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "فشلت المزامنة");
    } finally {
      setBusy(false);
    }
  }

  async function probeCamera() {
    setStatus("جاري فتح الكاميرا…");
    try {
      const { Camera, CameraResultType, CameraSource } = await import("@capacitor/camera");
      const photo = await Camera.getPhoto({ source: CameraSource.Camera, resultType: CameraResultType.Uri });
      setStatus(`اتاخدت صورة: ${(photo.webPath || photo.path || "").slice(0, 60)}`);
    } catch (err) {
      setStatus(`الكاميرا: ${err instanceof Error ? err.message : "غير متاحة في هذا السياق"}`);
    }
  }

  async function probeSpeech() {
    setStatus("جاري تشغيل التعرف الصوتي…");
    try {
      const { SpeechRecognition } = await import("@capacitor-community/speech-recognition");
      const available = await SpeechRecognition.available();
      setStatus(`التعرف الصوتي متاح: ${available ? "نعم — جرّب تتكلم بعد بدء الاستماع من المايك" : "لا"}`);
    } catch (err) {
      setStatus(`المايك/التعرف الصوتي: ${err instanceof Error ? err.message : "غير متاح"}`);
    }
  }

  async function probeTts() {
    const text = answer || "أهلاً بيك، أنا صاحبي مساعدك المالي";
    try {
      const { TextToSpeech } = await import("@capacitor-community/text-to-speech");
      await TextToSpeech.speak({ text, lang: "ar-EG", rate: 1.0 });
      setStatus("بيتكلم بالعربي (ar-EG)…");
    } catch (err) {
      setStatus(`النطق: ${err instanceof Error ? err.message : "غير متاح"}`);
    }
  }

  async function probePush() {
    setStatus("جاري فحص الإشعارات…");
    try {
      const { PushNotifications } = await import("@capacitor/push-notifications");
      const perm = await PushNotifications.requestPermissions();
      setStatus(`إذن الإشعارات: ${perm.receive} (تسجيل FCM يحتاج google-services.json من مشروع Firebase)`);
    } catch (err) {
      setStatus(`Push: ${err instanceof Error ? err.message : "غير متاح"}`);
    }
  }

  if (screen === "loading") {
    return <div className="screen center"><p>جاري فتح صحبي…</p></div>;
  }

  if (screen === "login") {
    return (
      <div className="screen">
        <h1>صحبي 📱</h1>
        <p className="muted">سجّل دخولك مرة واحدة — جلستك بتتخزن مشفرة على الجهاز، وكلمة المرور ما بتتخزنش أبداً.</p>
        <form onSubmit={handleLogin} className="card">
          <label>البريد الإلكتروني<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" /></label>
          <label>كلمة المرور<input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></label>
          <button type="submit" disabled={busy}>{busy ? "جاري الدخول…" : "دخول"}</button>
        </form>
        {status && <p className="status" role="alert">{status}</p>}
        <p className="muted small">الجهاز: {getOrCreateDeviceId().slice(0, 8)}… • الخزنة: {vaultKind || "…"}</p>
      </div>
    );
  }

  return (
    <div className="screen">
      <header className="topbar">
        <span>صحبي</span>
        <button type="button" className="ghost" onClick={handleLogout}>خروج</button>
      </header>

      {!online && <p className="banner">أنت أوفلاين — البيانات المعروضة قد تكون قديمة، والعمليات المؤكدة هتتحفظ وتتزامن لاحقاً.</p>}

      <section className="card">
        <h2>أرصدتي</h2>
        {accounts.length === 0 ? <p className="muted">لا توجد حسابات ظاهرة</p> : accounts.map((a) => (
          <div key={a.id} className="row"><span>{a.name}</span><strong>{fmtEgp(a.balance)}</strong></div>
        ))}
      </section>

      <section className="card">
        <h2>اسأل صاحبي</h2>
        <form onSubmit={handleAsk} className="askform">
          <textarea value={input} onChange={(e) => setInput(e.target.value)} rows={2} placeholder="اكتب بالعامية… مثال: سجل مصروف 50 جنيه بنزين" />
          <button type="submit" disabled={busy || !input.trim()}>إرسال</button>
        </form>
        {answer && <p className="answer">{answer}</p>}
        {pendingAction && (
          <div className="actioncard">
            <p><strong>طلب تسجيل:</strong> {pendingAction.type || "عملية"}</p>
            <p>الوصف: {pendingAction.description || "—"}</p>
            <p>المبلغ: {pendingAction.amountEgp != null ? fmtEgp(pendingAction.amountEgp * 100) : pendingAction.amount != null ? fmtEgp(pendingAction.amount) : "—"}</p>
            <p>التصنيف: {pendingAction.category || "—"} • الحساب: {pendingAction.accountName || "—"}{pendingAction.toAccountName ? ` ← ${pendingAction.toAccountName}` : ""}</p>
            {pendingAction.confirmationMessage && <p className="muted">{pendingAction.confirmationMessage}</p>}
            <button type="button" onClick={handleConfirm} disabled={busy}>تأكيد وتسجيل الآن</button>
          </div>
        )}
      </section>

      <section className="card">
        <h2>المزامنة والقدرات</h2>
        <p className="muted">عمليات معلقة أوفلاين: {queuedCount}</p>
        <div className="btnrow">
          <button type="button" onClick={handleSync} disabled={busy}>زامن المعلّق</button>
          <button type="button" onClick={probeCamera}>كاميرا</button>
          <button type="button" onClick={probeSpeech}>مايك/تعرف صوتي</button>
          <button type="button" onClick={probeTts}>نطق عربي</button>
          <button type="button" onClick={probePush}>إشعارات</button>
        </div>
      </section>

      {status && <p className="status" role="alert">{status}</p>}
      <p className="muted small">خزنة الجلسة: {vaultKind} • الجهاز: {getOrCreateDeviceId().slice(0, 8)}…</p>
    </div>
  );
}
