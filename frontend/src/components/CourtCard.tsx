"use client";

import React from "react";
import type { Court } from "@/types/arena";

interface CourtCardProps {
  court: Court;
  onBook: (court: Court) => void;
}

const SPORT_GRADIENTS: Record<string, string> = {
  Padel: "from-[#0E7490] to-[#1298DC]",
  Futsal: "from-[#065F46] to-[#10B981]",
  Cricket: "from-[#1E3A8A] to-[#2563EB]",
  Tennis: "from-[#115E59] to-[#0D9488]",
};

export default function CourtCard({ court, onBook }: CourtCardProps) {
  const isMaintenance = court.status === "Maintenance";
  const bannerGradient =
    SPORT_GRADIENTS[court.sport_type] || "from-[#0E7490] to-[#1298DC]";

  return (
    <div className="bg-white rounded-2xl overflow-hidden shadow-sm border border-slate-100 flex flex-col justify-between transition hover:shadow-md">
      <div>
        <div
          className={`h-24 px-4 py-3 flex flex-col justify-between text-white bg-gradient-to-r ${bannerGradient}`}
        >
          <div className="flex justify-between items-center">
            <span className="text-[11px] font-extrabold uppercase tracking-wider bg-black/25 px-2.5 py-0.5 rounded-full">
              {court.sport_type}
            </span>
            <span
              className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                isMaintenance
                  ? "bg-amber-400 text-slate-900"
                  : "bg-white text-emerald-700"
              }`}
            >
              {court.status}
            </span>
          </div>
          <h4 className="text-lg font-black tracking-tight">
            {court.court_name}
          </h4>
        </div>

        <div className="p-4 space-y-2.5">
          <div className="flex items-center justify-between text-sm">
            <span className="font-extrabold text-slate-900">
              Rs. {Number(court.hourly_rate).toLocaleString()}{" "}
              <span className="text-xs font-normal text-slate-500">/ hour</span>
            </span>
            <span className="text-xs font-semibold text-amber-500">
              ★{" "}
              {Number(court.average_rating) > 0
                ? `${Number(court.average_rating).toFixed(1)} (${court.review_count})`
                : "New Court"}
            </span>
          </div>

          {court.equipment && court.equipment.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {court.equipment.map((eq) => (
                <span
                  key={eq.equipment_id}
                  className="text-[11px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md"
                >
                  {eq.item_name}
                  {eq.is_included
                    ? " (Included)"
                    : ` (+Rs. ${Number(eq.rental_rate).toLocaleString()})`}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="px-4 pb-4">
        <button
          type="button"
          disabled={isMaintenance}
          onClick={() => onBook(court)}
          className={`w-full py-2.5 rounded-xl text-xs font-extrabold uppercase tracking-wide transition ${
            isMaintenance
              ? "bg-slate-100 text-slate-400 cursor-not-allowed"
              : "bg-[#1298DC] hover:bg-[#0E7FB9] text-white shadow-sm"
          }`}
        >
          {isMaintenance ? "Under Maintenance" : "Book Slot"}
        </button>
      </div>
    </div>
  );
}
