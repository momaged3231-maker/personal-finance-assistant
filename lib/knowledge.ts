import { requireSupabase } from "./supabase";

// Knowledge base for the assistant (RAG-style retrieval using Postgres
// full-text search — free, no external embedding API needed). The admin
// ingests documents; every unhandled assistant message retrieves the most
// relevant chunks (SQL function search_knowledge_chunks ranks by ts_rank,
// current documents first) and injects them into the system prompt.
//
// Reliability (PR-36): retrieval failures are LOGGED (stage + request id +
// error type only — never question text or financial content) and reported
// to the caller as ok=false so fact-sensitive questions (fees/limits/taxes)
// can state they could not verify instead of the model guessing.

export interface KnowledgeDoc {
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

export interface KnowledgeHit {
  title: string;
  content: string;
  chunkId?: number;
  docId?: number;
  source?: string | null;
  documentRef?: string | null;
  originalFilename?: string | null;
  version?: string | null;
  reviewDate?: string | null;
  effectiveFrom?: string | null;
  effectiveUntil?: string | null;
  isCurrent?: boolean;
  isExpired?: boolean;
  rank?: number;
}

export interface KnowledgeMetadataInput {
  source?: string | null;
  documentRef?: string | null;
  originalFilename?: string | null;
  version?: string | null;
  reviewDate?: string | null;
  effectiveFrom?: string | null;
  effectiveUntil?: string | null;
  supersedesId?: number | null;
}

export interface KnowledgeSearchResult {
  hits: KnowledgeHit[];
  ok: boolean;
  requestId: string;
  fallbackUsed?: boolean;
}

const CHUNK_SIZE = 500;

// Split content into chunks on paragraph boundaries (~CHUNK_SIZE chars each)
export function splitIntoChunks(content: string): string[] {
  const paragraphs = content
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let current = "";
  for (const para of paragraphs) {
    if ((current + "\n\n" + para).length > CHUNK_SIZE && current) {
      chunks.push(current);
      current = para;
    } else {
      current = current ? current + "\n\n" + para : para;
    }
    // A single oversized paragraph gets hard-split
    while (current.length > CHUNK_SIZE * 2) {
      chunks.push(current.slice(0, CHUNK_SIZE));
      current = current.slice(CHUNK_SIZE);
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

// Ingest a document: insert the doc row + its chunks (metadata optional;
// the Egyptian banking/wallets/tax files carry ref/review/source).
export async function ingestKnowledgeDoc(
  title: string,
  content: string,
  source: string | null,
  createdBy: number,
  metadata?: KnowledgeMetadataInput
): Promise<{ docId: number; chunksCount: number }> {
  const client = requireSupabase();
  const chunks = splitIntoChunks(content);
  if (chunks.length === 0) {
    throw new Error("المحتوى فاضي — اكتب نصاً قبل الحفظ");
  }
  const { data: doc, error: docErr } = await client
    .from("knowledge_docs")
    .insert({
      title,
      source: metadata?.source ?? source,
      document_ref: metadata?.documentRef ?? null,
      original_filename: metadata?.originalFilename ?? null,
      version: metadata?.version ?? null,
      review_date: metadata?.reviewDate ?? null,
      effective_from: metadata?.effectiveFrom ?? null,
      effective_until: metadata?.effectiveUntil ?? null,
      supersedes_id: metadata?.supersedesId ?? null,
      created_by: createdBy,
    })
    .select("id")
    .single();
  if (docErr || !doc) throw docErr || new Error("فشل إنشاء المستند");
  const docId = Number((doc as { id: number }).id);
  const rows = chunks.map((c) => ({ doc_id: docId, content: c }));
  const { error: chunkErr } = await client.from("knowledge_chunks").insert(rows);
  if (chunkErr) throw chunkErr;
  return { docId, chunksCount: chunks.length };
}

// Arabic filler words that would break AND-matching in real questions
const AR_STOPWORDS = new Set([
  "في", "من", "على", "عن", "إلى", "الى", "مع", "هو", "هي", "هما", "انا", "أنا", "انت", "أنت",
  "و", "أو", "او", "يا", "هل", "ما", "ماذا", "مش", "لا", "لم", "لن", "كل", "بعد", "قبل", "عند",
  "كام", "إيه", "ايه", "إزاي", "ازاي", "اللي", "التى", "التي", "ده", "دي", "دا", "هذا", "هذه",
  "بالظبط", "بالتفصيل", "رجاء", "لو", "عشان", "بتاع", "بتاعت", "عندي", "عندى", "معايا", "فندم",
]);

export function tokenizeKnowledgeQuery(query: string): string[] {
  return Array.from(
    new Set(
      query
        .trim()
        .split(/[^\p{L}\p{N}]+/u)
        .map((w) => w.trim())
        .filter((w) => w.length >= 2 && !AR_STOPWORDS.has(w))
    )
  ).slice(0, 12);
}

export function buildTsQuery(query: string): string {
  return tokenizeKnowledgeQuery(query).join(" | ");
}

// Questions whose answer must come from a reliable source (fees, limits,
// taxes, rates). When retrieval yields nothing usable for these, the
// assistant must say it could not verify — never guess a number.
export function isFactSensitiveQuestion(query: string): boolean {
  return /(رسوم|عمول|حدود|حد\s+التحويل|سقف|ضرائب|ضريبة|فايدة|فائدة|عائد|نسبة)/i.test(query);
}

export function buildKnowledgeNotice(
  factSensitive: boolean,
  available: boolean
): { promptNotice: string; userNotice: string } | null {
  if (!factSensitive || available) return null;
  return {
    promptNotice:
      "تنبيه معرفة: السؤال يعتمد على معلومة متغيرة (رسوم/حدود/ضرائب/عوائد) ولم تتوفر نتيجة معرفة موثوقة حالياً. صرّح للمستخدم بتعذّر التحقق من مصدر موثوق، ولا تخمّن أي رقم أو حد أو نسبة.",
    userNotice:
      "المعلومة دي محتاجة مصدر رسمي موثوق (رسوم أو حدود أو ضرائب)، ومقدرتش أتحقق منها من قاعدة المعرفة حالياً — فمش هخمّن رقم. جرّب تسألني بصياغة تانية أو راجع المصدر الرسمي للخدمة.",
  };
}

function logRagFailure(stage: string, requestId: string, error: unknown): void {
  // Safe logging: stage + request id + error type/message only. NEVER the
  // question text, chunk content, or any financial/user data.
  const e = error instanceof Error ? error : new Error(String(error));
  console.error(
    JSON.stringify({
      event: "rag_search_failed",
      stage,
      requestId,
      errorName: e.name,
      errorMessage: e.message.slice(0, 200),
    })
  );
}

type RpcHitRow = {
  chunk_id?: number;
  doc_id?: number;
  title?: string;
  source?: string | null;
  document_ref?: string | null;
  version?: string | null;
  original_filename?: string | null;
  review_date?: string | null;
  effective_from?: string | null;
  effective_until?: string | null;
  is_current?: boolean;
  is_expired?: boolean;
  rel_rank?: number;
  content?: string;
};

// Retrieve the most relevant chunks for a query. Primary path is the SQL
// function search_knowledge_chunks (ts_rank + current-first ordering);
// a plain textSearch remains only as a degraded fallback (still logged).
export async function searchKnowledgeDetailed(
  query: string,
  limit = 4,
  opts?: { requestId?: string }
): Promise<KnowledgeSearchResult> {
  const requestId = opts?.requestId || crypto.randomUUID();
  const tsquery = buildTsQuery(query);
  if (!tsquery) return { hits: [], ok: true, requestId };

  try {
    const client = requireSupabase();
    const { data, error } = await client.rpc("search_knowledge_chunks", {
      p_tsquery: tsquery,
      p_limit: limit,
    });
    if (!error && Array.isArray(data)) {
      const hits: KnowledgeHit[] = (data as RpcHitRow[]).map((row) => ({
        title: row.title || "قاعدة المعرفة",
        content: String(row.content || ""),
        chunkId: row.chunk_id,
        docId: row.doc_id,
        source: row.source ?? null,
        documentRef: row.document_ref ?? null,
        originalFilename: row.original_filename ?? null,
        version: row.version ?? null,
        reviewDate: row.review_date ?? null,
        effectiveFrom: row.effective_from ?? null,
        effectiveUntil: row.effective_until ?? null,
        isCurrent: row.is_current,
        isExpired: row.is_expired,
        rank: row.rel_rank,
      }));
      return { hits, ok: true, requestId };
    }

    logRagFailure("rpc", requestId, error || new Error("rpc returned no data"));
    const tokens = tokenizeKnowledgeQuery(query);
    const fallback = await client
      .from("knowledge_chunks")
      .select(
        "content, knowledge_docs(title, source, document_ref, version, original_filename, review_date, effective_from, effective_until)"
      )
      .textSearch("content_tsv", tokens.join(" | "), { config: "simple" })
      .limit(limit);
    if (fallback.error) {
      logRagFailure("fallback_search", requestId, fallback.error);
      return { hits: [], ok: false, requestId, fallbackUsed: true };
    }
    const hits: KnowledgeHit[] = ((fallback.data || []) as Array<Record<string, unknown>>).map((row) => {
      const doc = (row.knowledge_docs || {}) as Record<string, unknown>;
      return {
        title: String(doc.title || "قاعدة المعرفة"),
        content: String(row.content || ""),
        source: (doc.source as string | null) ?? null,
        documentRef: (doc.document_ref as string | null) ?? null,
        originalFilename: (doc.original_filename as string | null) ?? null,
        version: (doc.version as string | null) ?? null,
        reviewDate: (doc.review_date as string | null) ?? null,
        effectiveFrom: (doc.effective_from as string | null) ?? null,
        effectiveUntil: (doc.effective_until as string | null) ?? null,
      };
    });
    return { hits, ok: true, requestId, fallbackUsed: true };
  } catch (error) {
    logRagFailure("client", requestId, error);
    return { hits: [], ok: false, requestId };
  }
}

export async function searchKnowledge(
  query: string,
  limit = 4
): Promise<KnowledgeHit[]> {
  return (await searchKnowledgeDetailed(query, limit)).hits;
}

// List all documents (with chunk counts + provenance metadata) for the admin UI
export async function listKnowledgeDocs(): Promise<KnowledgeDoc[]> {
  const client = requireSupabase();
  const { data, error } = await client
    .from("knowledge_docs")
    .select(
      "id, title, source, document_ref, original_filename, version, review_date, effective_from, effective_until, supersedes_id, created_at, knowledge_chunks(count)"
    )
    .order("id", { ascending: true });
  if (error) throw error;
  return (data || []).map((row: Record<string, unknown>) => {
    const counts = row.knowledge_chunks as Array<{ count?: number }> | null;
    return {
      id: Number(row.id),
      title: String(row.title || ""),
      source: (row.source as string | null) || null,
      document_ref: (row.document_ref as string | null) || null,
      original_filename: (row.original_filename as string | null) || null,
      version: (row.version as string | null) || null,
      review_date: (row.review_date as string | null) || null,
      effective_from: (row.effective_from as string | null) || null,
      effective_until: (row.effective_until as string | null) || null,
      supersedes_id: row.supersedes_id != null ? Number(row.supersedes_id) : null,
      chunks_count: counts?.[0]?.count ?? 0,
      created_at: String(row.created_at || ""),
    };
  });
}

// Delete a document (chunks cascade)
export async function deleteKnowledgeDoc(id: number): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.from("knowledge_docs").delete().eq("id", id);
  if (error) throw error;
}
