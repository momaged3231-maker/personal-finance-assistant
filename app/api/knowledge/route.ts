import { NextRequest, NextResponse } from "next/server";
import { requirePlatformAccess } from "@/lib/auth";
import { isRateLimited } from "@/lib/rate-limit";
import {
  ingestKnowledgeDoc,
  listKnowledgeDocs,
  deleteKnowledgeDoc,
} from "@/lib/knowledge";

/**
 * Knowledge-base curation is platform configuration (super admin only,
 * owner directive): the corpus shapes every tenant's assistant answers.
 * Mapped to the "system_setting" platform action (super_admin only).
 */
async function requireSuperAdmin(): Promise<number> {
  const { userId } = await requirePlatformAccess("system_setting");
  return userId;
}

export async function GET() {
  try {
    await requireSuperAdmin();
    const docs = await listKnowledgeDocs();
    return NextResponse.json({ docs });
  } catch (error: unknown) {
    if (error instanceof Response) return error;
    const msg = error instanceof Error ? error.message : "تعذر تحميل قاعدة المعرفة";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const userId = await requireSuperAdmin();
    if (isRateLimited(`knowledge:${userId}`, 20, 60 * 1000)) {
      return NextResponse.json({ error: "طلبات كثيرة جداً. حاول بعد قليل." }, { status: 429 });
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "بيانات غير صالحة" }, { status: 400 });
    }

    const title = String(body.title || "").trim().slice(0, 200);
    const content = String(body.content || "").trim().slice(0, 60_000);
    const source = String(body.source || "").trim().slice(0, 200) || null;

    if (!title || !content) {
      return NextResponse.json({ error: "العنوان والمحتوى مطلوبان" }, { status: 400 });
    }

    // Optional provenance metadata (PR-36): original filename, document
    // ref/version, review + validity dates, and the superseded edition.
    const optionalDate = (v: unknown): string | null => {
      const s = String(v || "").trim();
      return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
    };
    const optionalText = (v: unknown, max = 200): string | null => {
      const s = String(v || "").trim().slice(0, max);
      return s || null;
    };
    const supersedesRaw = Number(body.supersedes_id);
    const { docId, chunksCount } = await ingestKnowledgeDoc(title, content, source, userId, {
      source,
      documentRef: optionalText(body.document_ref),
      originalFilename: optionalText(body.original_filename),
      version: optionalText(body.version, 50),
      reviewDate: optionalDate(body.review_date),
      effectiveFrom: optionalDate(body.effective_from),
      effectiveUntil: optionalDate(body.effective_until),
      supersedesId: Number.isFinite(supersedesRaw) && supersedesRaw > 0 ? supersedesRaw : null,
    });
    return NextResponse.json({ success: true, docId, chunksCount });
  } catch (error: unknown) {
    if (error instanceof Response) return error;
    const msg = error instanceof Error ? error.message : "تعذر حفظ المستند";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    await requireSuperAdmin();
    const id = Number(new URL(req.url).searchParams.get("id"));
    if (!id || isNaN(Number(id))) {
      return NextResponse.json({ error: "معرّف المستند مطلوب" }, { status: 400 });
    }
    await deleteKnowledgeDoc(id);
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    if (error instanceof Response) return error;
    const msg = error instanceof Error ? error.message : "تعذر حذف المستند";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
