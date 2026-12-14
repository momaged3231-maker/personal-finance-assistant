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
  const [debts, setDebts] = useState<DebtItem[]>([]);
  const [gamMeta, setGamMeta] = useState<Record<number, GamEyaMeta>>({});
  const [gamSchedules, setGamSchedules] = useState<Record<number, GamEyaInstallment[]>>({});
  const [loading, setLoading] = useState(true);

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
    // Instant paint from cache on revisit; revalidate in background.
    const cached = getCached<DebtsPayload>("debts-view", 60_000);
    if (cached) {
      applyPayload(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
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
