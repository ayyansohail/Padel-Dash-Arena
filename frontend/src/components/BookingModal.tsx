"use client";

import React, { useEffect, useState } from "react";
import {
  apiFetch,
  ARENA_SLOTS,
  formatTime12h,
  getKarachiOperatingDate,
  isSlotOccupied,
} from "@/lib/api";
import type {
  Coach,
  Court,
  CourtAvailabilityResponse,
} from "@/types/arena";

interface BookingModalProps {
  court: Court;
  token: string | null;
  onClose: () => void;
  onRequireLogin: () => void;
  onBooked: () => void;
}

export default function BookingModal({
  court,
  token,
  onClose,
  onRequireLogin,
  onBooked,
}: BookingModalProps) {
  const [operatingDate, setOperatingDate] = useState<string>(
    getKarachiOperatingDate(1)
  );
  const [selectedSlot, setSelectedSlot] = useState<string>("19:00");
  const [durationMinutes, setDurationMinutes] = useState<number>(60);
  const [availability, setAvailability] = useState<CourtAvailabilityResponse | null>(null);
  const [slotCoaches, setSlotCoaches] = useState<Coach[]>([]);
  const [selectedCoachId, setSelectedCoachId] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string>("");

  const availabilityForDay = availability?.court_id === court.court_id
    && availability.operating_date === operatingDate ? availability : null;
  const slotUnavailable = (slot: string) => !availabilityForDay
    || availabilityForDay.status !== "Active"
    || isSlotOccupied(slot, durationMinutes, availabilityForDay);

  useEffect(() => {
    let cancelled = false;

    async function loadAvailabilityAndCoaches() {
      try {
        const avail = await apiFetch<CourtAvailabilityResponse>(
          `/api/courts/${court.court_id}/availability?operatingDate=${operatingDate}`
        );
        if (!cancelled) {
          setAvailability(avail);
        }
      } catch {
        if (!cancelled) setAvailability(null);
      }

      try {
        const coachData = await apiFetch<Coach[] | { coaches: Coach[] }>(
          `/api/coaches?operatingDate=${operatingDate}&startTime=${selectedSlot}&durationMinutes=${durationMinutes}`
        );
        if (!cancelled) {
          const list = Array.isArray(coachData)
            ? coachData
            : coachData?.coaches || [];
          setSlotCoaches(list);
          if (
            selectedCoachId &&
            !list.some((c) => String(c.coach_id) === selectedCoachId)
          ) {
            setSelectedCoachId("");
          }
        }
      } catch {
        if (!cancelled) setSlotCoaches([]);
      }
    }

    loadAvailabilityAndCoaches();
    return () => {
      cancelled = true;
    };
  }, [court.court_id, operatingDate, selectedSlot, durationMinutes, selectedCoachId]);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (slotUnavailable(selectedSlot)) return;
    if (!token) {
      onRequireLogin();
      return;
    }

    setError("");
    setSubmitting(true);

    try {
      await apiFetch(
        "/api/bookings",
        {
          method: "POST",
          body: JSON.stringify({
            courtId: court.court_id,
            operatingDate,
            startTime: selectedSlot,
            durationMinutes,
            paymentMethod: "Cash",
            ...(selectedCoachId ? { coachId: Number(selectedCoachId) } : {}),
          }),
        },
        token
      );
      onBooked();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not reserve this slot."
      );
    } finally {
      setSubmitting(false);
    }
  }

  const estimatedTotal = (Number(court.hourly_rate) * durationMinutes) / 60;

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white w-full max-w-lg rounded-t-3xl sm:rounded-3xl p-5 max-h-[90vh] overflow-y-auto space-y-4">
        <div className="flex justify-between items-center border-b border-slate-100 pb-3">
          <div>
            <span className="text-[11px] font-bold uppercase text-[#1298DC]">
              {court.sport_type}
            </span>
            <h3 className="text-lg font-black text-slate-900">
              {court.court_name}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-100 text-slate-600 font-bold"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Operating Date (Karachi 7:00 AM – 4:00 AM)
            </label>
            <input
              type="date"
              value={operatingDate}
              min={getKarachiOperatingDate(0)}
              onChange={(e) => setOperatingDate(e.target.value)}
              className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Session Duration
            </label>
            <div className="grid grid-cols-3 gap-2">
              {[60, 90, 120].map((mins) => (
                <button
                  type="button"
                  key={mins}
                  onClick={() => setDurationMinutes(mins)}
                  className={`py-2 rounded-xl text-xs font-bold border transition ${
                    durationMinutes === mins
                      ? "bg-[#1298DC] text-white border-[#1298DC]"
                      : "bg-white text-slate-700 border-slate-200"
                  }`}
                >
                  {mins} mins
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Start Time (12:00 AM – 3:00 AM = Next Morning)
            </label>
            <div className="grid grid-cols-4 gap-1.5 max-h-40 overflow-y-auto p-1">
              {ARENA_SLOTS.map((slot) => {
                const busy = slotUnavailable(slot);
                return (
                  <button
                    type="button"
                    key={slot}
                    disabled={busy}
                    onClick={() => setSelectedSlot(slot)}
                    className={`py-2 rounded-lg text-xs font-bold border transition ${
                      busy
                        ? "bg-slate-100 text-slate-400 border-slate-100 line-through cursor-not-allowed"
                        : selectedSlot === slot
                        ? "bg-emerald-600 text-white border-emerald-600"
                        : "bg-white text-slate-700 border-slate-200 hover:border-[#1298DC]"
                    }`}
                  >
                    {formatTime12h(slot)}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Optional Coach ({slotCoaches.length} available for this slot)
            </label>
            <select
              value={selectedCoachId}
              onChange={(e) => setSelectedCoachId(e.target.value)}
              className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white"
            >
              <option value="">No Coach (Court Only)</option>
              {slotCoaches.map((c) => (
                <option key={c.coach_id} value={c.coach_id}>
                  {c.full_name}
                </option>
              ))}
            </select>
          </div>

          <div className="bg-slate-50 rounded-2xl p-3.5 flex items-center justify-between gap-2">
            <div>
              <p className="text-xs text-slate-500">Total Payable</p>
              <p className="text-lg font-black text-slate-900">
                Rs. {estimatedTotal.toLocaleString()}
              </p>
              <p className="text-[11px] text-emerald-700 font-semibold">
                Payment Method: Cash at Arena Desk
              </p>
            </div>

            <a
              href={`https://wa.me/923008230382?text=${encodeURIComponent(
                `Hi Padel Space! I want to confirm ${court.court_name} (${court.sport_type}) on ${operatingDate} at ${selectedSlot} (${durationMinutes} mins).`
              )}`}
              target="_blank"
              rel="noreferrer"
              className="text-xs font-bold bg-[#25D366] text-white px-3 py-2 rounded-xl shrink-0"
            >
              WhatsApp Desk
            </a>
          </div>

          {error && (
            <div className="bg-rose-50 text-rose-700 text-xs font-semibold p-3 rounded-xl">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || slotUnavailable(selectedSlot)}
            className="w-full bg-[#1298DC] hover:bg-[#0E7FB9] text-white font-extrabold py-3.5 rounded-2xl shadow-md disabled:opacity-60"
          >
            {submitting
              ? "RESERVING SLOT..."
              : "RESERVE COURT (CASH AT DESK)"}
          </button>
        </form>
      </div>
    </div>
  );
}
