"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

interface AdminUser {
  id: number;
  name: string;
  email: string;
  plan?: string;
  status?: string;
  is_admin?: boolean | number;
  platform_role?: string | null;
  is_blocked?: number;
  expires_at?: string | null;
  created_at?: string;
}

interface AuditRow {
  id: number;
  actor_role?: string | null;
  action: string;
  target_user_id?: number | null;
  reason?: string | null;
  created_at?: string;
}

interface AdminData {
  users: AdminUser[];
  stats: {
    totalUsers: number;
    activeSubscriptions: number;
    paidSubscriptions: number;
    blockedDevicesCount: number;
    liveGuestsCount: number;
    newUsers30d: number;
    byPlan: Record<string, number>;
    byStatus: Record<string, number>;
  };
  myRole?: string;
  auditRecent?: AuditRow[];
  systemSettings?: Record<string, string>;
}

const PLATFORM_ROLES = ["super_admin", "support_admin", "billing_admin", "readonly_admin"] as const;

export default function SuperAdminPage() {
  const router = useRouter();
  const [data, setData] = useState<AdminData | null>(null);
  const [denied, setDenied] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const [query, setQuery] = useState("");
  const [settingsDraft, setSettingsDraft] = useState<Record<string, string>>({});

  const notify = (text: string, type: "success" | "error" = "success") => {
    setMessage({ text, type });
    setTimeout(() => setMessage(null), 4000);
  };

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch("/api/admin");
      if (res.status === 403) {
        setDenied(true);
        return;
      }
      if (!res.ok) throw new Error("load failed");
      const json = (await res.json()) as AdminData;
      setData(json);
      setSettingsDraft(json.systemSettings || {});
    } catch {
      notify("تعذر تحميل بيانات المنصة", "error");
    }
  }, []);

  useEffect(() => {
    // Mount-time fetch of platform data (external system sync on mount).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchData();
  }, [fetchData]);

  function promptReason(defaultText = ""): string | null {
    const r = window.prompt("سبب الإجراء (يُسجل في سجل التدقيق):", defaultText);
    return r && r.trim().length >= 3 ? r.trim() : null;
  }

  async function postAdmin(body: Record<string, unknown>, okMsg: string) {
    try {
      const res = await fetch("/api/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "فشل الإجراء");
      notify(okMsg);
      fetchData();
      return true;
    } catch (e) {
      notify(e instanceof Error ? e.message : "فشل الإجراء", "error");
      return false;
    }
  }

  async function handleImpersonate(u: AdminUser) {
    const reason = promptReason("دعم فني لحساب العميل");
    if (!reason) return;
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "impersonate", targetUserId: u.id, reason, ttlMinutes: 15 }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "فشل التقمص");
      notify(`يتم الآن تصفح حساب "${u.name}" لمدة 15 دقيقة (موثق في سجل التدقيق)`);
      setTimeout(() => router.push("/"), 800);
    } catch (e) {
      notify(e instanceof Error ? e.message : "فشل التقمص", "error");
    }
  }

  async function handleResetPassword(u: AdminUser) {
    const pw = window.prompt(`كلمة مرور جديدة لحساب ${u.name} (8 أحرف على الأقل):`);
    if (!pw || pw.length < 8) return;
    const reason = promptReason("إعادة تعيين كلمة مرور بطلب العميل");
    if (!reason) return;
    await postAdmin({ action: "reset_password", userId: u.id, newPassword: pw, reason }, "تم تعيين كلمة المرور الجديدة");
  }

  async function handleSetRole(u: AdminUser, role: string) {
    const reason = promptReason(`تعيين دور المنصة: ${role || "بدون دور"}`);
    if (!reason) return;
    await postAdmin(
      { action: "set_platform_role", userId: u.id, role: role || null, reason },
      "تم تحديث دور المنصة"
    );
  }

  if (denied) {
    return (
      <div className="mx-auto max-w-xl py-16 text-center">
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-8 text-rose-200">
          <p className="text-lg font-black">غير مصرح</p>
          <p className="mt-2 text-sm text-rose-300/80">ليس لحسابك الحالي صلاحية منصة تسمح بدخول لوحة السوبر أدمن.</p>
          <Link href="/" className="mt-4 inline-block text-sm font-bold text-emerald-300 underline">العودة للرئيسية</Link>
        </div>
      </div>
    );
  }

  if (!data) {
    return <div className="py-20 text-center text-sm text-slate-400">جارٍ تحميل مركز تحكم المنصة…</div>;
  }

  const role = data.myRole || "";
  const canSub = role === "super_admin" || role === "billing_admin";
  const canBlock = role === "super_admin" || role === "support_admin";
  const canImpersonate = role === "super_admin" || role === "support_admin";
  const canSuper = role === "super_admin";

  const filtered = data.users.filter(
    (u) =>
      !query ||
      u.name?.toLowerCase().includes(query.toLowerCase()) ||
      u.email?.toLowerCase().includes(query.toLowerCase())
  );

  const btn = "rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-bold text-slate-200 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer";

  return (
    <div className="space-y-6 py-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-white">مركز تحكم المنصة — Super Admin</h1>
          <p className="mt-1 text-xs text-slate-400">
            دورك الحالي: <span className="font-bold text-emerald-300">{role}</span> · كل إجراء حساس موثق بسبب في سجل التدقيق
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/admin" className={btn}>اللوحة القديمة</Link>
          <Link href="/" className={btn}>واجهة العميل</Link>
        </div>
      </header>

      {message && (
        <div className={`rounded-xl border p-3 text-sm font-bold ${message.type === "error" ? "border-rose-500/40 bg-rose-500/10 text-rose-200" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"}`}>
          {message.text}
        </div>
      )}

      {/* Overview */}
      <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {[
          ["إجمالي العملاء", data.stats.totalUsers],
          ["اشتراكات نشطة", data.stats.activeSubscriptions],
          ["اشتراكات مدفوعة", data.stats.paidSubscriptions],
          ["جدد (30 يوم)", data.stats.newUsers30d],
          ["أجهزة محظورة", data.stats.blockedDevicesCount],
          ["زوّار الآن", data.stats.liveGuestsCount],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-[11px] text-slate-400">{label}</p>
            <p className="mt-1 text-2xl font-black text-white">{value}</p>
          </div>
        ))}
      </section>

      <section className="grid gap-3 md:grid-cols-2">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <h2 className="text-sm font-black text-white">حسب الخطة</h2>
          <div className="mt-2 flex flex-wrap gap-2">
            {Object.entries(data.stats.byPlan || {}).map(([k, v]) => (
              <span key={k} className="rounded-full bg-slate-800 px-3 py-1 text-xs font-bold text-slate-200">{k}: {v}</span>
            ))}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <h2 className="text-sm font-black text-white">حسب الحالة</h2>
          <div className="mt-2 flex flex-wrap gap-2">
            {Object.entries(data.stats.byStatus || {}).map(([k, v]) => (
              <span key={k} className="rounded-full bg-slate-800 px-3 py-1 text-xs font-bold text-slate-200">{k}: {v}</span>
            ))}
          </div>
        </div>
      </section>

      {/* Customers + subscriptions */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-black text-white">العملاء والاشتراكات</h2>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="ابحث بالاسم أو الإيميل…"
            className="w-64 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
          />
        </div>
        <div className="mt-4 space-y-2">
          {filtered.map((u) => (
            <div key={u.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
              <div className="min-w-[180px] flex-1">
                <p className="text-sm font-bold text-white">{u.name} <span className="text-[10px] font-normal text-slate-400">#{u.id}</span></p>
                <p className="text-[11px] text-slate-400">{u.email}</p>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  {u.plan || "free"} · {u.status || "-"} · {u.expires_at ? `ينتهي ${u.expires_at.slice(0, 10)}` : "بدون انتهاء"}
                  {u.is_blocked ? " · محظور" : ""}
                  {u.platform_role ? ` · منصة: ${u.platform_role}` : u.is_admin ? " · منصة: super_admin" : ""}
                </p>
              </div>
              <button disabled={!canSub} className={btn} onClick={async () => {
                const reason = promptReason("تفعيل شهري");
                if (reason) await postAdmin({ action: "quick_grant_plan", userId: u.id, plan: "monthly", days: 30, reason }, "تم تفعيل الخطة الشهرية");
              }}>تفعيل شهري</button>
              <button disabled={!canSub} className={btn} onClick={async () => {
                const reason = promptReason("تفعيل سنوي");
                if (reason) await postAdmin({ action: "quick_grant_plan", userId: u.id, plan: "annual", days: 365, reason }, "تم تفعيل الخطة السنوية");
              }}>تفعيل سنوي</button>
              <button disabled={!canBlock} className={btn} onClick={async () => {
                const reason = promptReason(u.is_blocked ? "إلغاء حظر" : "حظر المستخدم");
                if (reason) await postAdmin({ action: "toggle_block_user", userId: u.id, isBlocked: !u.is_blocked, reason }, u.is_blocked ? "تم إلغاء الحظر" : "تم حظر المستخدم");
              }}>{u.is_blocked ? "إلغاء الحظر" : "حظر"}</button>
              <button disabled={!canImpersonate} className={btn} onClick={() => handleImpersonate(u)}>تقمص (15د)</button>
              <button disabled={!canSuper} className={btn} onClick={() => handleResetPassword(u)}>كلمة مرور</button>
              <select
                disabled={!canSuper}
                defaultValue={u.platform_role || ""}
                onChange={(e) => handleSetRole(u, e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-[11px] font-bold text-slate-200 disabled:opacity-40"
                title="دور المنصة"
              >
                <option value="">بدون دور منصة</option>
                {PLATFORM_ROLES.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </div>
          ))}
          {filtered.length === 0 && <p className="py-6 text-center text-sm text-slate-500">لا نتائج مطابقة</p>}
        </div>
      </section>

      {/* Platform settings */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
        <h2 className="text-base font-black text-white">إعدادات المنصة</h2>
        <p className="mt-1 text-[11px] text-slate-400">القيم السرية مقنّعة من الخادم ولا تُعرض كاملة أبداً. الحفظ للدور super_admin فقط وبسبب موثّق.</p>
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          {Object.entries(settingsDraft).map(([key, value]) => (
            <div key={key} className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-2.5">
              <span className="w-44 shrink-0 truncate text-[11px] font-bold text-slate-300" title={key}>{key}</span>
              <input
                value={value}
                disabled={!canSuper || value === "[redacted]"}
                onChange={(e) => setSettingsDraft((s) => ({ ...s, [key]: e.target.value }))}
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white outline-none focus:border-emerald-500 disabled:opacity-50"
              />
              <button
                disabled={!canSuper || value === "[redacted]"}
                className={btn}
                onClick={async () => {
                  const reason = promptReason(`تحديث إعداد ${key}`);
                  if (reason) await postAdmin({ action: "update_system_setting", key, value: settingsDraft[key], description: key, reason }, `تم حفظ ${key}`);
                }}
              >حفظ</button>
            </div>
          ))}
        </div>
      </section>

      {/* Audit log */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
        <h2 className="text-base font-black text-white">سجل التدقيق (الأحدث)</h2>
        {(data.auditRecent || []).length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">لا إجراءات مدققة بعد — أو دورك لا يسمح بقراءة السجل.</p>
        ) : (
          <div className="mt-3 space-y-1.5">
            {(data.auditRecent || []).map((row) => (
              <div key={row.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-300">
                <span className="font-bold text-white">{row.action}</span>
                <span className="rounded bg-slate-800 px-2 py-0.5">{row.actor_role || "-"}</span>
                <span>هدف: {row.target_user_id ?? "-"}</span>
                <span className="text-slate-500">{row.reason || "—"}</span>
                <span className="mr-auto text-slate-500">{row.created_at ? new Date(row.created_at).toLocaleString("ar-EG") : ""}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
