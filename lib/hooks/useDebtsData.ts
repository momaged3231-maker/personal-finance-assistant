"use client";

// Debts data hook (extracted from app/debts/page.tsx in the Phase-2 split):
// fetch + cache + gam'eya meta/schedules maps. The page keeps all form/modal
// state; mutations call refetch() after success as before.

import { useCallback, useEffect, useState } from "react";
import { DebtItem, GamEyaInstallment, GamEyaMeta } from "@/lib/types";
import { getCached, setCached } from "@/lib/client-cache";

interface DebtsPayload {
  debts?: DebtItem[];
  gamEyaMeta?: Record<string, GamEyaMeta>;
  gamEyaSchedules?: Record<string, GamEyaInstallment[]>;
}

export function useDebtsData() {
  // Instant paint: initialize from the client cache (revalidation in
  // fetchDebts refreshes a moment later — no synchronous setState here).
  const [debts, setDebts] = useState<DebtItem[]>(
    () => getCached<DebtsPayload>("debts-view", 60_000)?.debts || []
  );
  const [gamMeta, setGamMeta] = useState<Record<number, GamEyaMeta>>(() => {
    const src = getCached<DebtsPayload>("debts-view", 60_000)?.gamEyaMeta;
    if (!src) return {};
    const map: Record<number, GamEyaMeta> = {};
    for (const [id, meta] of Object.entries(src)) map[Number(id)] = meta;
    return map;
  });
  const [gamSchedules, setGamSchedules] = useState<Record<number, GamEyaInstallment[]>>(() => {
    const src = getCached<DebtsPayload>("debts-view", 60_000)?.gamEyaSchedules;
    if (!src) return {};
    const map: Record<number, GamEyaInstallment[]> = {};
    for (const [id, sched] of Object.entries(src)) map[Number(id)] = sched;
    return map;
  });
  const [loading, setLoading] = useState(() => !getCached<DebtsPayload>("debts-view", 60_000));

  const fetchDebts = useCallback(async () => {
    const applyPayload = (data: DebtsPayload) => {
      if (data.debts) setDebts(data.debts);
      if (data.gamEyaMeta) {
        const map: Record<number, GamEyaMeta> = {};
        for (const [id, meta] of Object.entries(data.gamEyaMeta)) {
          map[Number(id)] = meta;
        }
        setGamMeta(map);
      }
      if (data.gamEyaSchedules) {
        const map: Record<number, GamEyaInstallment[]> = {};
        for (const [id, sched] of Object.entries(data.gamEyaSchedules)) {
          map[Number(id)] = sched;
        }
        setGamSchedules(map);
      }
    };
    try {
      const res = await fetch("/api/finance?view=debts");
      const data = await res.json();
      setCached("debts-view", data);
      applyPayload(data);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDebts();
  }, [fetchDebts]);

  return { debts, gamMeta, gamSchedules, loading, fetchDebts };
}
