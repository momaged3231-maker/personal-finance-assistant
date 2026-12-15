import type { AssistantResponse, ParsedAction } from "../../types";

// Request Planner (owner spec): multi-request messages are planned first.
// - Line-by-line sequential execution (deterministic order; ordering bugs
//   from concurrent balance reads/writes are impossible by construction).
// - Failure isolation: one segment throwing never loses the others.
// - Every request keeps its own segment/status/text/actions — no merging
//   into a single opaque response, and confirmed successes are never
//   re-executed when a later segment fails (cards confirm independently).

export interface PlannedRequest {
  segment: string;
  status: "action" | "answered" | "unhandled" | "failed";
  text: string;
  actions: ParsedAction[];
  error?: string;
}

export async function executePlannedRequests(
  segments: string[],
  run: (segment: string) => Promise<AssistantResponse>
): Promise<PlannedRequest[]> {
  const planned: PlannedRequest[] = [];
  for (const segment of segments) {
    try {
      const r = await run(segment);
      const actions = r.actions || (r.action ? [r.action] : []);
      planned.push({
        segment,
        status: actions.length > 0 ? "action" : r.unhandledByLocal ? "unhandled" : "answered",
        text: r.text || "",
        actions,
      });
    } catch (e) {
      planned.push({
        segment,
        status: "failed",
        text: "",
        actions: [],
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return planned;
}
