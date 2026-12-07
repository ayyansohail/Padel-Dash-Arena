import type { OccupiedInterval } from "@/types/arena";

export const ARENA_SLOTS: string[] = [
  "07:00", "08:00", "09:00", "10:00", "11:00", "12:00",
  "13:00", "14:00", "15:00", "16:00", "17:00", "18:00",
  "19:00", "20:00", "21:00", "22:00", "23:00", "23:30",
  "00:00", "01:00", "02:00", "03:00",
];

/**
 * Computes the current Karachi operating date (07:00 AM to 04:00 AM next morning).
 * Times from 00:00 through 03:59 belong to the previous calendar date's operating day.
 */
export function getKarachiOperatingDate(offsetDays = 0): string {
  const now = new Date();
  const pkNow = new Date(
    now.toLocaleString("en-US", { timeZone: "Asia/Karachi" })
  );
  if (pkNow.getHours() < 4) {
    pkNow.setDate(pkNow.getDate() - 1);
  }
  pkNow.setDate(pkNow.getDate() + offsetDays);
  const y = pkNow.getFullYear();
  const m = String(pkNow.getMonth() + 1).padStart(2, "0");
  const d = String(pkNow.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Converts HH:MM (or HH:MM:SS) into operating-day minutes where 07:00 = 420
 * and overnight 00:00..04:00 = 1440..1680 so intervals compare monotonically.
 */
export function toOperatingMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.slice(0, 5).split(":");
  const h = parseInt(hStr, 10);
  const m = parseInt(mStr, 10);
  const base = h * 60 + m;
  return h <= 4 ? base + 24 * 60 : base;
}

export function isSlotOccupied(
  slotHHMM: string,
  durationMinutes: number,
  intervals: OccupiedInterval[]
): boolean {
  const candidateStart = toOperatingMinutes(slotHHMM);
  const candidateEnd = candidateStart + durationMinutes;

  // Arena closes at 04:00 (1680 operating minutes)
  if (candidateEnd > 28 * 60) {
    return true;
  }

  return intervals.some((iv) => {
    const rawStart = iv.start_time || iv.startTime || "";
    const rawEnd = iv.end_time || iv.endTime || "";
    if (!rawStart || !rawEnd) return false;
    const busyStart = toOperatingMinutes(rawStart);
    const busyEnd = toOperatingMinutes(rawEnd);
    return candidateStart < busyEnd && candidateEnd > busyStart;
  });
}

export function formatTime12h(hhmm: string): string {
  if (!hhmm) return "";
  const [hStr, mStr] = hhmm.slice(0, 5).split(":");
  let h = parseInt(hStr, 10);
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${mStr} ${ampm}`;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token: string | null = null
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...((options.headers as Record<string, string>) || {}),
  };

  const res = await fetch(path, {
    ...options,
    headers,
  });

  if (res.status === 204) {
    return null as T;
  }

  const text = await res.text();
  let data: Record<string, unknown> | null = null;
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    data = { message: text };
  }

  if (!res.ok) {
    const errMsg =
      (typeof data?.error === "string" && data.error) ||
      (typeof data?.message === "string" && data.message) ||
      `Request failed (${res.status})`;
    const code = typeof data?.code === "string" ? data.code : undefined;
    throw new ApiError(errMsg, res.status, code);
  }

  return data as T;
}
