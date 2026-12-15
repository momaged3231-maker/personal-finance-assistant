"use client";

// Platform knowledge-base curation (super-admin only, owner directive).
// Extracted from the customer Settings page during the simplification pass:
// the corpus shapes every tenant's assistant answers, so it lives in the
// Super Admin console alongside provider configuration. Customer settings
// keep only their own assistant-memory notes (Personal tab).

import { useEffect, useState } from "react";
import { Tags, Trash2 } from "lucide-react";

type Notify = (text: string, type?: "success" | "error") => void;

interface KnowledgeDoc {
  id: number;
  title: string;
  source: string | null;
  chunks_count?: number;
  created_at: string;
  document_ref?: string | null;
  original_filename?: string | null;
  version?: string | null;
  review_date?: string | null;
  effective_from?: string | null;
  effective_until?: string | null;
  supersedes_id?: number | null;
}

export default function KnowledgeManager({ notify }: { notify: Notify }) {
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [source, setSource] = useState("");
  const [documentRef, setDocumentRef] = useState("");
  const [version, setVersion] = useState("");
  const [reviewDate, setReviewDate] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [effectiveUntil, setEffectiveUntil] = useState("");
  const [supersedesId, setSupersedesId] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/knowledge");
        if (res.ok && active) {
          const data = await res.json();
          if (active) setDocs(data.docs || []);
        }
      } catch {
        // ignore — section shows empty state
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function handleSave() {
    if (!title.trim() || !content.trim()) {
      notify("العنوان والمحتوى مطلوبان", "error");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          content: content.trim(),
          source: source.trim() || undefined,
          document_ref: documentRef.trim() || undefined,
          version: version.trim() || undefined,
          review_date: reviewDate || undefined,
          effective_from: effectiveFrom || undefined,
          effective_until: effectiveUntil || undefined,
          supersedes_id: supersedesId ? Number(supersedesId) : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "فشل الحفظ");
      notify(`تم حفظ المستند في قاعدة المعرفة (${data.chunksCount} مقطع) — المساعد يستخدمه تلقائياً!`);
      setTitle("");
      setContent("");
      setSource("");
      setDocumentRef("");
      setVersion("");
      setReviewDate("");
      setEffectiveFrom("");
      setEffectiveUntil("");
      setSupersedesId("");
      const refresh = await fetch("/api/knowledge");
      if (refresh.ok) {
        const fresh = await refresh.json();
        setDocs(fresh.docs || []);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "فشل الحفظ", "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: number) {
    if (!confirm("هل تريد حذف هذا المستند من قاعدة المعرفة؟")) return;
    try {
      const res = await fetch(`/api/knowledge?id=${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("فشل الحذف");
      notify("تم حذف المستند");
      setDocs((prev) => prev.filter((d) => d.id !== id));
    } catch (err) {
      notify(err instanceof Error ? err.message : "فشل الحذف", "error");
    }
  }

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
      <h2 className="text-base font-black text-white flex items-center gap-2">
        <Tags className="w-5 h-5 text-purple-400" />
        قاعدة المعرفة (RAG)
        {docs.length > 0 && (
          <span className="px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-300 text-[10px]">{docs.length}</span>
        )}
      </h2>
      <p className="text-[11px] text-slate-400 mt-1">
        ارفع قواعد ونصائح ومعلومات (قواعد مالية مصرية، شروط الخدمة، أسئلة شائعة...) — المساعد يسترجع المناسب تلقائياً مع كل سؤال.
      </p>

      {docs.length > 0 && (
        <div className="space-y-2 mt-3">
          {docs.map((doc) => (
            <div
              key={doc.id}
              className="p-3 rounded-xl bg-slate-950/60 border border-slate-800 flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <span className="text-xs font-bold text-white block">{doc.title}</span>
                <span className="text-[10px] text-slate-500">
                  {doc.chunks_count ?? 0} مقطع · {new Date(doc.created_at).toLocaleDateString("ar-EG")}
                  {doc.document_ref ? ` · ${doc.document_ref}` : ""}
                  {doc.version ? ` · إصدار ${doc.version}` : ""}
                  {doc.review_date ? ` · مراجعة ${doc.review_date}` : ""}
                  {doc.effective_from || doc.effective_until
                    ? ` · سريان ${doc.effective_from || "…"} ← ${doc.effective_until || "…"}`
                    : ""}
                  {` · ${
                    docs.some((other) => other.supersedes_id === doc.id)
                      ? "مستبدَل بإصدار أحدث"
                      : doc.effective_until && doc.effective_until < new Date().toISOString().slice(0, 10)
                        ? "منتهي السريان"
                        : "ساري"
                  }`}
                  {doc.source ? ` · ${doc.source}` : ""}
                </span>
              </div>
              <button
                onClick={() => handleDelete(doc.id)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors shrink-0 cursor-pointer"
                title="حذف المستند"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="pt-3 mt-3 border-t border-slate-800 space-y-2.5">
        <span className="text-xs font-bold text-slate-300 block">إضافة مستند جديد</span>
        <input
          type="text"
          placeholder="عنوان المستند (مثال: قواعد الجمعيات والديون)"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-white text-sm focus:outline-none focus:border-purple-500"
        />
        <div className="grid grid-cols-2 gap-2">
          <input type="text" placeholder="المصدر الرسمي (اختياري)" value={source} onChange={(e) => setSource(e.target.value)} className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 rounded-xl text-white text-xs focus:outline-none focus:border-purple-500" />
          <input type="text" placeholder="رقم المستند (اختياري)" value={documentRef} onChange={(e) => setDocumentRef(e.target.value)} className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 rounded-xl text-white text-xs focus:outline-none focus:border-purple-500" />
          <input type="text" placeholder="الإصدار (اختياري)" value={version} onChange={(e) => setVersion(e.target.value)} className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 rounded-xl text-white text-xs focus:outline-none focus:border-purple-500" />
          <input type="date" placeholder="تاريخ المراجعة" value={reviewDate} onChange={(e) => setReviewDate(e.target.value)} className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 rounded-xl text-white text-xs focus:outline-none focus:border-purple-500" />
          <input type="date" placeholder="سريان من" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 rounded-xl text-white text-xs focus:outline-none focus:border-purple-500" />
          <input type="date" placeholder="سريان إلى" value={effectiveUntil} onChange={(e) => setEffectiveUntil(e.target.value)} className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 rounded-xl text-white text-xs focus:outline-none focus:border-purple-500" />
          <input type="number" placeholder="يستبدل مستند رقم (اختياري)" value={supersedesId} onChange={(e) => setSupersedesId(e.target.value)} className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 rounded-xl text-white text-xs focus:outline-none focus:border-purple-500 col-span-2" />
        </div>
        <textarea
          placeholder="المحتوى — اكتب أو الصق النص هنا (تُقسم لمقاطع تلقائياً)..."
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={6}
          className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-white text-sm focus:outline-none focus:border-purple-500 resize-y"
        />
        <button
          onClick={handleSave}
          disabled={saving}
          className="py-2 px-4 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white text-xs font-bold shadow-md shadow-purple-600/20 transition-all cursor-pointer"
        >
          {saving ? "جارٍ الحفظ..." : "+ حفظ في قاعدة المعرفة"}
        </button>
      </div>
    </section>
  );
}
