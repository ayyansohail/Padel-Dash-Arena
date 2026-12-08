"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  apiFetch,
  formatBookingTime,
  getKarachiOperatingDate,
} from "@/lib/api";
import type {
  Coach,
  PendingCashPayment,
  StaffAuthResponse,
  StaffScheduleCourt,
  StaffScheduleResponse,
} from "@/types/arena";

export default function StaffDeskPortalPage() {
  const [staffToken, setStaffToken] = useState<string | null>(null);
  const [email, setEmail] = useState<string>("desk@example.test");
  const [password, setPassword] = useState<string>("");
  const [loginError, setLoginError] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);

  const [operatingDate, setOperatingDate] = useState<string>(
    getKarachiOperatingDate(0)
  );
  const [schedule, setSchedule] = useState<StaffScheduleResponse | null>(null);
  const [currentTime, setCurrentTime] = useState(() => Date.now());
  const [pendingCash, setPendingCash] = useState<PendingCashPayment[]>([]);
  const [coaches, setCoaches] = useState<Coach[]>([]);
  const [bannerMsg, setBannerMsg] = useState<string>("");

  const [walkIn, setWalkIn] = useState({
    courtId: 1,
    durationMinutes: 60,
    guestName: "",
    guestPhone: "+923001112233",
    coachId: "",
    operatingDate: "",
    startTime: "",
  });

  useEffect(() => {
    const saved = localStorage.getItem("pd_staff_token");
    if (saved) setStaffToken(saved);
  }, []);

  const refreshDeskData = useCallback(
    async (tok: string | null, dateStr: string) => {
      if (!tok) return;
      try {
        const [schedRes, cashRes, coachRes] = await Promise.all([
          apiFetch<StaffScheduleResponse>(
            `/api/staff/schedule?operatingDate=${dateStr}`,
            {},
            tok
          ),
          apiFetch<PendingCashPayment[] | { payments: PendingCashPayment[] }>(
            "/api/staff/payments/cash/pending",
            {},
            tok
          ),
          apiFetch<Coach[] | { coaches: Coach[] }>("/api/coaches"),
        ]);
        setSchedule(schedRes);
        setPendingCash(
          Array.isArray(cashRes) ? cashRes : cashRes?.payments || []
        );
        setCoaches(
          Array.isArray(coachRes) ? coachRes : coachRes?.coaches || []
        );
      } catch (err) {
        if (
          typeof err === "object" &&
          err !== null &&
          "status" in err &&
          ((err as { status: number }).status === 401 ||
            (err as { status: number }).status === 403)
        ) {
          localStorage.removeItem("pd_staff_token");
          setStaffToken(null);
        }
        setBannerMsg(
          err instanceof Error ? err.message : "Failed to load desk data"
        );
      }
    },
    []
  );

  useEffect(() => {
    refreshDeskData(staffToken, operatingDate);
  }, [staffToken, operatingDate, refreshDeskData]);

  useEffect(() => {
    if (!staffToken || !schedule) return;
    const upcomingEnds = schedule.courts
      .flatMap((court) => court.bookings)
      .filter((booking) => booking.status === "Confirmed")
      .map((booking) => Date.parse(booking.ends_at))
      .filter((end) => end > currentTime);
    if (upcomingEnds.length === 0) return;

    const delay = Math.max(0, Math.min(...upcomingEnds) - Date.now());
    const timer = window.setTimeout(
      () => setCurrentTime(Date.now()),
      Math.min(delay, 2_147_483_647)
    );
    return () => window.clearTimeout(timer);
  }, [currentTime, schedule, staffToken]);

  async function handleStaffLogin(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLoginError("");
    setLoading(true);
    try {
      const res = await apiFetch<StaffAuthResponse>("/api/auth/staff/login", {
        method: "POST",
        body: JSON.stringify({ email: email.trim(), password }),
      });
      localStorage.setItem("pd_staff_token", res.token);
      setStaffToken(res.token);
    } catch (err) {
      setLoginError(
        err instanceof Error ? err.message : "Invalid staff credentials"
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateWalkIn(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBannerMsg("");
    try {
      const payload = {
        courtId: Number(walkIn.courtId),
        durationMinutes: Number(walkIn.durationMinutes),
        guestName: walkIn.guestName.trim(),
        ...(walkIn.guestPhone.trim()
          ? { guestPhone: walkIn.guestPhone.trim() }
          : {}),
        ...(walkIn.coachId ? { coachId: Number(walkIn.coachId) } : {}),
        ...(walkIn.operatingDate && walkIn.startTime
          ? {
              operatingDate: walkIn.operatingDate,
              startTime: walkIn.startTime,
            }
          : {}),
      };
      await apiFetch(
        "/api/staff/bookings/walk-in",
        { method: "POST", body: JSON.stringify(payload) },
        staffToken
      );
      setWalkIn({ ...walkIn, guestName: "" });
      setBannerMsg("Walk-in / WhatsApp reservation created.");
      refreshDeskData(staffToken, operatingDate);
    } catch (err) {
      setBannerMsg(
        err instanceof Error ? err.message : "Failed to create walk-in"
      );
    }
  }

  async function handleMarkCashPaid(paymentId: number) {
    try {
      await apiFetch(
        `/api/staff/payments/${paymentId}/mark-cash-paid`,
        { method: "POST" },
        staffToken
      );
      setBannerMsg(`Payment #${paymentId} marked Paid & booking Confirmed.`);
      refreshDeskData(staffToken, operatingDate);
    } catch (err) {
      setBannerMsg(
        err instanceof Error ? err.message : "Could not settle payment"
      );
    }
  }

  async function handleCompleteBooking(bookingId: number) {
    try {
      await apiFetch(
        `/api/staff/bookings/${bookingId}/complete`,
        { method: "POST" },
        staffToken
      );
      setBannerMsg(`Booking #${bookingId} marked Completed.`);
      refreshDeskData(staffToken, operatingDate);
    } catch (err) {
      setBannerMsg(
        err instanceof Error ? err.message : "Could not complete booking"
      );
    }
  }

  async function handleToggleCourtStatus(court: StaffScheduleCourt) {
    const nextStatus = court.status === "Active" ? "Maintenance" : "Active";
    try {
      await apiFetch(
        `/api/staff/courts/${court.court_id}/status`,
        { method: "PATCH", body: JSON.stringify({ status: nextStatus }) },
        staffToken
      );
      setBannerMsg(`${court.court_name} status updated to ${nextStatus}.`);
      refreshDeskData(staffToken, operatingDate);
    } catch (err) {
      setBannerMsg(
        err instanceof Error ? err.message : "Could not update court status"
      );
    }
  }

  async function handleDeleteCancelled(bookingId: number) {
    try {
      await apiFetch(
        `/api/staff/bookings/${bookingId}`,
        { method: "DELETE" },
        staffToken
      );
      setBannerMsg(`Cancelled booking #${bookingId} deleted.`);
      refreshDeskData(staffToken, operatingDate);
    } catch (err) {
      setBannerMsg(
        err instanceof Error ? err.message : "Could not delete booking"
      );
    }
  }

  if (!staffToken) {
    return (
      <div className="min-h-screen bg-[#1298DC] text-white flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white text-slate-900 rounded-3xl p-6 shadow-xl space-y-4">
          <div className="flex justify-between items-center">
            <h1 className="text-xl font-black text-[#1298DC]">
              Padel Space Staff Cash Desk
            </h1>
            <Link href="/" className="text-xs font-bold text-slate-500">
              ← Customer App
            </Link>
          </div>
          <p className="text-xs text-slate-500">
            Sign in with a provisioned Admin or FrontDesk account.
          </p>

          <form onSubmit={handleStaffLogin} className="space-y-3">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Staff Email"
              className="w-full border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm"
            />
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Staff Password"
              className="w-full border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm"
            />
            {loginError && (
              <p className="text-xs font-semibold text-rose-600">{loginError}</p>
            )}
            <button
              type="submit"
              disabled={loading}
              className="w-full bg-[#1298DC] text-white font-extrabold py-3 rounded-xl"
            >
              {loading ? "SIGNING IN..." : "OPEN FRONT DESK"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F3F5F7] pb-12">
      <header className="bg-[#1298DC] text-white px-4 py-3.5 shadow-sm">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="text-2xl font-black">Padel Space</span>
            <span className="text-xs font-extrabold uppercase tracking-wider bg-white/15 px-3 py-1 rounded-full">
              FrontDesk &amp; Operations Portal
            </span>
          </div>
          <div className="flex items-center gap-3">
            <Link href="/" className="text-xs font-bold underline">
              Customer View
            </Link>
            <button
              type="button"
              onClick={() => {
                localStorage.removeItem("pd_staff_token");
                setStaffToken(null);
              }}
              className="text-xs bg-white text-[#1298DC] font-bold px-3 py-1.5 rounded-full"
            >
              Logout
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 pt-6 space-y-6">
        {bannerMsg && (
          <div className="bg-slate-900 text-white text-xs font-semibold px-4 py-3 rounded-xl flex justify-between">
            <span>{bannerMsg}</span>
            <button type="button" onClick={() => setBannerMsg("")}>
              ✕
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 space-y-3">
            <h2 className="text-base font-extrabold text-slate-900">
              Quick Walk-In / WhatsApp Booking
            </h2>
            <form onSubmit={handleCreateWalkIn} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <select
                  value={walkIn.courtId}
                  onChange={(e) =>
                    setWalkIn({ ...walkIn, courtId: Number(e.target.value) })
                  }
                  className="border border-slate-200 rounded-xl px-3 py-2 text-sm"
                >
                  {(schedule?.courts || []).map((c) => (
                    <option key={c.court_id} value={c.court_id}>
                      {c.court_name} ({c.sport_type})
                    </option>
                  ))}
                </select>
                <select
                  value={walkIn.durationMinutes}
                  onChange={(e) =>
                    setWalkIn({
                      ...walkIn,
                      durationMinutes: Number(e.target.value),
                    })
                  }
                  className="border border-slate-200 rounded-xl px-3 py-2 text-sm"
                >
                  <option value={60}>60 mins</option>
                  <option value={90}>90 mins</option>
                  <option value={120}>120 mins</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  placeholder="Guest / WhatsApp Name"
                  value={walkIn.guestName}
                  onChange={(e) =>
                    setWalkIn({ ...walkIn, guestName: e.target.value })
                  }
                  className="border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  placeholder="+923001112233"
                  value={walkIn.guestPhone}
                  onChange={(e) =>
                    setWalkIn({ ...walkIn, guestPhone: e.target.value })
                  }
                  className="border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <select
                  value={walkIn.coachId}
                  onChange={(e) =>
                    setWalkIn({ ...walkIn, coachId: e.target.value })
                  }
                  className="border border-slate-200 rounded-xl px-2.5 py-2 text-xs"
                >
                  <option value="">No Coach</option>
                  {coaches.map((c) => (
                    <option key={c.coach_id} value={c.coach_id}>
                      {c.full_name}
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  value={walkIn.operatingDate}
                  onChange={(e) =>
                    setWalkIn({ ...walkIn, operatingDate: e.target.value })
                  }
                  className="border border-slate-200 rounded-xl px-2.5 py-2 text-xs"
                  title="Leave blank to start immediately"
                />
                <input
                  type="time"
                  value={walkIn.startTime}
                  onChange={(e) =>
                    setWalkIn({ ...walkIn, startTime: e.target.value })
                  }
                  className="border border-slate-200 rounded-xl px-2.5 py-2 text-xs"
                />
              </div>

              <button
                type="submit"
                className="w-full bg-[#1298DC] hover:bg-[#0E7FB9] text-white font-bold py-2.5 rounded-xl text-sm"
              >
                Create Walk-In Reservation
              </button>
            </form>
          </section>

          <section className="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 space-y-3">
            <h2 className="text-base font-extrabold text-slate-900">
              Pending Cash Settlements ({pendingCash.length})
            </h2>
            <div className="space-y-2.5 max-h-64 overflow-y-auto">
              {pendingCash.length === 0 ? (
                <p className="text-xs text-slate-500">
                  All cash payments are currently settled.
                </p>
              ) : (
                pendingCash.map((p) => (
                  <div
                    key={p.payment_id}
                    className="flex items-center justify-between bg-amber-50/70 border border-amber-200 rounded-xl p-3"
                  >
                    <div>
                      <p className="text-xs font-extrabold text-slate-900">
                        Payment #{p.payment_id} • Booking #{p.booking_id}
                      </p>
                      <p className="text-xs text-slate-600">
                        {p.customer_name || p.guest_name || "Customer"} • Rs.{" "}
                        {Number(p.amount).toLocaleString()}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleMarkCashPaid(p.payment_id)}
                      className="text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-lg"
                    >
                      Mark Cash Paid
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>

        <section className="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold text-slate-900">
                Master Arena Schedule
              </h2>
              <p className="text-xs text-slate-500">
                Karachi Operating Day: 07:00 AM to 04:00 AM Next Morning
              </p>
            </div>
            <input
              type="date"
              value={operatingDate}
              onChange={(e) => setOperatingDate(e.target.value)}
              className="border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(schedule?.courts || []).map((court) => (
              <div
                key={court.court_id}
                className="border border-slate-200 rounded-2xl p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-[11px] font-bold uppercase text-[#1298DC]">
                      {court.sport_type}
                    </span>
                    <h3 className="text-sm font-extrabold text-slate-900">
                      {court.court_name}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleToggleCourtStatus(court)}
                    className={`text-xs font-bold px-3 py-1 rounded-full ${
                      court.status === "Active"
                        ? "bg-emerald-100 text-emerald-700"
                        : "bg-amber-200 text-amber-900"
                    }`}
                  >
                    {court.status} (Toggle)
                  </button>
                </div>

                {(court.bookings || []).length === 0 ? (
                  <p className="text-xs text-slate-400">
                    No bookings for this operating date.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {court.bookings.map((b) => (
                      <div
                        key={b.booking_id}
                        className="bg-slate-50 rounded-xl p-2.5 text-xs flex items-center justify-between gap-2"
                      >
                        <div>
                          <p className="font-bold text-slate-800">
                            {formatBookingTime(b.starts_at)} –{" "}
                            {formatBookingTime(b.ends_at)} ({b.status})
                          </p>
                          <p className="text-slate-500">
                            {b.customer_name || b.guest_name || "Guest"} •{" "}
                            {b.booking_source} •{" "}
                            {b.payment
                              ? `${b.payment.payment_status} Cash`
                              : "No Payment"}
                          </p>
                        </div>

                        <div className="flex gap-1.5 shrink-0">
                          {b.payment?.payment_status === "Pending" &&
                            b.status !== "Cancelled" && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleMarkCashPaid(b.payment!.payment_id)
                                }
                                className="bg-emerald-600 text-white px-2 py-1 rounded font-bold"
                              >
                                Paid
                              </button>
                            )}
                          {b.status === "Confirmed" && Date.parse(b.ends_at) <= currentTime && (
                            <button
                              type="button"
                              onClick={() =>
                                handleCompleteBooking(b.booking_id)
                              }
                              className="bg-sky-600 text-white px-2 py-1 rounded font-bold"
                            >
                              Complete
                            </button>
                          )}
                          {b.status === "Cancelled" && (
                            <button
                              type="button"
                              onClick={() =>
                                handleDeleteCancelled(b.booking_id)
                              }
                              className="bg-rose-600 text-white px-2 py-1 rounded font-bold"
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
