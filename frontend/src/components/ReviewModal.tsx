"use client";

import React, { useState } from "react";
import { apiFetch } from "@/lib/api";
import type { Booking } from "@/types/arena";

interface ReviewModalProps {
  booking: Booking;
  token: string;
  onClose: () => void;
  onSubmitted: () => void;
}

export default function ReviewModal({
  booking,
  token,
  onClose,
  onSubmitted,
}: ReviewModalProps) {
  const [rating, setRating] = useState<number>(5);
  const [comment, setComment] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string>("");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setSubmitting(true);

    try {
      await apiFetch(
        `/api/bookings/${booking.booking_id}/review`,
        {
          method: "POST",
          body: JSON.stringify({
            rating,
            ...(comment.trim() ? { comment: comment.trim() } : {}),
          }),
        },
        token
      );
      onSubmitted();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to submit review."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white w-full max-w-md rounded-3xl p-5 space-y-4">
        <div className="flex justify-between items-center">
          <div>
            <h3 className="text-base font-extrabold text-slate-900">
              Rate Your Completed Match
            </h3>
            <p className="text-xs text-slate-500">
              {booking.court_name || `Court #${booking.court_id}`} •{" "}
              {booking.operating_date}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 font-bold"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="flex gap-2 justify-center py-2">
            {[1, 2, 3, 4, 5].map((star) => (
              <button
                type="button"
                key={star}
                onClick={() => setRating(star)}
                className={`text-3xl transition ${
                  star <= rating ? "text-amber-400 scale-110" : "text-slate-200"
                }`}
              >
                ★
              </button>
            ))}
          </div>

          <textarea
            rows={3}
            maxLength={1000}
            placeholder="Share feedback on court surface, lighting, and gear (optional)..."
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            className="w-full border border-slate-200 rounded-xl p-3 text-sm"
          />

          {error && (
            <p className="text-xs font-semibold text-rose-600">{error}</p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full bg-[#1298DC] hover:bg-[#0E7FB9] text-white font-bold py-3 rounded-xl disabled:opacity-60"
          >
            {submitting ? "SUBMITTING..." : "SUBMIT VERIFIED REVIEW"}
          </button>
        </form>
      </div>
    </div>
  );
}
