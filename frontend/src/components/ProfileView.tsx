"use client";

import React, { useState } from "react";
import type { Booking, CustomerProfile } from "@/types/arena";

interface ProfileViewProps {
  customer: CustomerProfile;
  initials: string;
  bookings: Booking[];
  onLogout: () => void;
}

type TileId =
  | "account"
  | "balance"
  | "vouchers"
  | "membership"
  | "debts"
  | "charges";

const PROFILE_TILES: { id: TileId; label: string; icon: string }[] = [
  { id: "account", label: "Account", icon: "👤" },
  { id: "balance", label: "Balance", icon: "💵" },
  { id: "vouchers", label: "Vouchers", icon: "🎟️" },
  { id: "membership", label: "Membership", icon: "🏷️" },
  { id: "debts", label: "Debts", icon: "⏱️" },
  { id: "charges", label: "Charges", icon: "🪙" },
];

export default function ProfileView({
  customer,
  initials,
  bookings,
  onLogout,
}: ProfileViewProps) {
  const [selectedTile, setSelectedTile] = useState<TileId | null>(null);

  const pendingDebts = bookings.filter(
    (b) => b.status !== "Cancelled" && b.payment?.payment_status === "Pending"
  );
  const totalPendingPKR = pendingDebts.reduce(
    (sum, b) => sum + Number(b.total_amount || 0),
    0
  );
  const totalPaidPKR = bookings
    .filter((b) => b.payment?.payment_status === "Paid")
    .reduce((sum, b) => sum + Number(b.total_amount || 0), 0);

  return (
    <section className="space-y-5">
      <div className="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <div className="w-16 h-16 rounded-full bg-[#7A4950] text-white text-xl font-bold flex items-center justify-center">
            {initials}
          </div>
          <div>
            <h2 className="text-lg font-black uppercase text-slate-900">
              {customer.fullName}
            </h2>
            <p className="text-sm text-slate-500">You</p>
          </div>
        </div>

        <button
          type="button"
          onClick={onLogout}
          className="text-xs font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 px-3.5 py-2 rounded-full"
        >
          Logout
        </button>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {PROFILE_TILES.map((tile) => (
          <button
            type="button"
            key={tile.id}
            onClick={() => setSelectedTile(tile.id)}
            className={`bg-white rounded-2xl p-4 shadow-sm border flex flex-col items-center justify-center gap-2 transition aspect-square ${
              selectedTile === tile.id
                ? "border-[#1298DC] ring-2 ring-[#1298DC]/20"
                : "border-slate-100 hover:border-[#1298DC]"
            }`}
          >
            <span className="text-2xl">{tile.icon}</span>
            <span className="text-xs font-semibold text-slate-700">
              {tile.label}
            </span>
          </button>
        ))}
      </div>

      {selectedTile && (
        <div className="bg-white rounded-2xl p-4 border border-sky-200 shadow-sm text-sm space-y-1.5">
          <div className="flex justify-between items-center">
            <strong className="uppercase text-xs text-[#1298DC]">
              {selectedTile}
            </strong>
            <button
              type="button"
              onClick={() => setSelectedTile(null)}
              className="text-xs text-slate-400 hover:text-slate-600"
            >
              Close
            </button>
          </div>

          {selectedTile === "account" && (
            <p className="text-slate-700 text-xs">
              <strong>{customer.fullName}</strong> • {customer.email} •{" "}
              {customer.phone}
            </p>
          )}
          {selectedTile === "balance" && (
            <p className="text-slate-700 text-xs">
              Total Settled Cash Payments: Rs. {totalPaidPKR.toLocaleString()}
            </p>
          )}
          {selectedTile === "debts" && (
            <p className="text-slate-700 text-xs">
              Pending Cash Due at Desk: Rs. {totalPendingPKR.toLocaleString()} (
              {pendingDebts.length} reservation
              {pendingDebts.length === 1 ? "" : "s"})
            </p>
          )}
          {selectedTile === "vouchers" && (
            <p className="text-slate-700 text-xs">
              Prime Time Bundle: Book 5 hours of Padel at Rs. 6,000/hr (Redeem
              at FrontDesk).
            </p>
          )}
          {selectedTile === "membership" && (
            <p className="text-slate-700 text-xs">
              Verified Arena Player • Eligible for Padel, Futsal, Cricket &amp;
              Tennis bookings.
            </p>
          )}
          {selectedTile === "charges" && (
            <p className="text-slate-700 text-xs">
              Total Reservations on Record: {bookings.length}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
