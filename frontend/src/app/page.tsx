"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch, formatBookingTime } from "@/lib/api";
import type {
  Booking,
  Coach,
  Court,
  CustomerAuthResponse,
  CustomerProfile,
} from "@/types/arena";
import AuthScreen from "@/components/AuthScreen";
import CourtCard from "@/components/CourtCard";
import BookingModal from "@/components/BookingModal";
import ReviewModal from "@/components/ReviewModal";
import ProfileView from "@/components/ProfileView";

type TabId = "home" | "bookings" | "classes" | "profile";

const PROMO_SLIDES = [
  {
    badge: "PADEL SPACE ACADEMY",
    title: "GROUP SESSIONS & 1-ON-1 COACHING",
    subtitle: "MON TO FRI • 5 PM TO 8 PM",
    cta: "CALL/WHATSAPP ON: +92 300 8230382",
    gradient: "from-[#0E6A47] to-[#0A4D33]",
  },
  {
    badge: "PRIME TIME BUNDLE",
    title: "PADEL, FUTSAL, INDOOR CRICKET & TENNIS",
    subtitle: "FLEXIBLE 60 / 90 / 120 MIN SLOTS",
    cta: "OPEN DAILY: 7:00 AM TO 4:00 AM",
    gradient: "from-[#0C5A3E] via-[#0F6E4B] to-[#113D5A]",
  },
];

const SPORTS = ["All", "Padel", "Futsal", "Cricket", "Tennis"] as const;

export default function PadelSpacePage() {
  const [token, setToken] = useState<string | null>(null);
  const [customer, setCustomer] = useState<CustomerProfile | null>(null);

  const [activeTab, setActiveTab] = useState<TabId>("home");
  const [selectedSport, setSelectedSport] = useState<string>("All");
  const [promoIdx, setPromoIdx] = useState<number>(0);
  const [toast, setToast] = useState<{
    message: string;
    type: "success" | "error";
  } | null>(null);

  const [courts, setCourts] = useState<Court[]>([]);
  const [courtsLoading, setCourtsLoading] = useState<boolean>(true);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [coaches, setCoaches] = useState<Coach[]>([]);

  const [bookingCourt, setBookingCourt] = useState<Court | null>(null);
  const [reviewTarget, setReviewTarget] = useState<Booking | null>(null);

  const showToast = useCallback(
    (message: string, type: "success" | "error" = "success") => {
      setToast({ message, type });
      setTimeout(() => setToast(null), 4000);
    },
    []
  );

  useEffect(() => {
    const savedToken = localStorage.getItem("pd_customer_token");
    const savedUser = localStorage.getItem("pd_customer_user");
    if (savedToken && savedUser) {
      setToken(savedToken);
      setCustomer(JSON.parse(savedUser) as CustomerProfile);
    }
  }, []);

  const loadCourts = useCallback(
    async (sport: string) => {
      setCourtsLoading(true);
      try {
        const query =
          sport && sport !== "All" ? `?sport=${encodeURIComponent(sport)}` : "";
        const data = await apiFetch<Court[] | { courts: Court[] }>(
          `/api/courts${query}`
        );
        setCourts(Array.isArray(data) ? data : data?.courts || []);
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to load courts",
          "error"
        );
      } finally {
        setCourtsLoading(false);
      }
    },
    [showToast]
  );

  const loadBookings = useCallback(async (authToken: string | null) => {
    if (!authToken) {
      setBookings([]);
      return;
    }
    try {
      const data = await apiFetch<Booking[] | { bookings: Booking[] }>(
        "/api/bookings",
        {},
        authToken
      );
      setBookings(Array.isArray(data) ? data : data?.bookings || []);
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        "status" in err &&
        (err as { status: number }).status === 401
      ) {
        localStorage.removeItem("pd_customer_token");
        localStorage.removeItem("pd_customer_user");
        setToken(null);
        setCustomer(null);
      }
    }
  }, []);

  const loadAllCoaches = useCallback(async () => {
    try {
      const data = await apiFetch<Coach[] | { coaches: Coach[] }>(
        "/api/coaches"
      );
      setCoaches(Array.isArray(data) ? data : data?.coaches || []);
    } catch {
      // Optional roster fetch
    }
  }, []);

  useEffect(() => {
    loadCourts(selectedSport);
  }, [selectedSport, loadCourts]);

  useEffect(() => {
    loadBookings(token);
  }, [token, loadBookings]);

  useEffect(() => {
    loadAllCoaches();
  }, [loadAllCoaches]);

  function handleAuthSuccess(auth: CustomerAuthResponse) {
    localStorage.setItem("pd_customer_token", auth.token);
    localStorage.setItem("pd_customer_user", JSON.stringify(auth.customer));
    setToken(auth.token);
    setCustomer(auth.customer);
    setActiveTab("home");
    showToast(`Welcome back, ${auth.customer.fullName}!`);
  }

  function handleLogout() {
    localStorage.removeItem("pd_customer_token");
    localStorage.removeItem("pd_customer_user");
    setToken(null);
    setCustomer(null);
    setBookings([]);
    setActiveTab("home");
    showToast("Signed out");
  }

  async function handleCancelBooking(bookingId: number) {
    try {
      await apiFetch(
        `/api/bookings/${bookingId}/cancel`,
        { method: "POST" },
        token
      );
      await loadBookings(token);
      showToast("Booking cancelled and slot released.");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Could not cancel booking",
        "error"
      );
    }
  }

  if (!token && activeTab === "profile") {
    return (
      <AuthScreen
        onSuccess={handleAuthSuccess}
        onBackToExplore={() => setActiveTab("home")}
      />
    );
  }

  const activeCourtsCount = courts.filter((c) => c.status === "Active").length;
  const upcomingBookings = bookings.filter(
    (b) => b.status === "Reserved" || b.status === "Confirmed"
  );
  const initials = customer?.fullName
    ? customer.fullName
        .split(" ")
        .map((p) => p[0])
        .join("")
        .slice(0, 2)
        .toUpperCase()
    : "OK";

  return (
    <div className="min-h-screen bg-[#F3F5F7] pb-24">
      <header className="bg-[#1298DC] text-white sticky top-0 z-30 shadow-sm">
        <div className="max-w-4xl mx-auto px-4 py-3.5 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="text-xl sm:text-3xl font-black tracking-tight leading-none">
              Padel Space
            </span>
            <div className="border-l border-white/30 pl-3">
              <p className="text-xs font-extrabold tracking-wider uppercase">
                MULTI-SPORT ARENA
              </p>
              <p className="text-[11px] text-white/85">
                Padel • Futsal • Indoor Cricket • Tennis
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/staff"
              className="text-xs bg-white/15 hover:bg-white/25 px-3 py-1.5 rounded-full font-semibold transition"
            >
              Staff Desk
            </Link>
            {!token ? (
              <button
                type="button"
                onClick={() => setActiveTab("profile")}
                className="text-xs bg-white text-[#1298DC] px-3.5 py-1.5 rounded-full font-bold shadow-sm"
              >
                Login
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab("profile")}
                className="w-8 h-8 rounded-full bg-[#7A4950] text-white text-xs font-bold flex items-center justify-center border border-white/40"
                title={customer?.fullName}
              >
                {initials}
              </button>
            )}
          </div>
        </div>
      </header>

      {!courtsLoading && activeCourtsCount === 0 && (
        <div className="bg-[#F2A91E] text-white">
          <div className="max-w-4xl mx-auto px-4 py-3 flex items-center gap-3">
            <div className="w-8 h-8 rounded-full bg-white text-[#F2A91E] font-black flex items-center justify-center shrink-0">
              ✕
            </div>
            <div>
              <p className="font-bold text-sm">
                There is no court available at the moment
              </p>
              <p className="text-xs text-white/90">
                Try selecting another sport or check back later
              </p>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 max-w-sm w-[92%]">
          <div
            className={`px-4 py-3 rounded-2xl shadow-lg text-sm font-semibold text-white flex items-center justify-between ${
              toast.type === "error" ? "bg-rose-600" : "bg-emerald-600"
            }`}
          >
            <span>{toast.message}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="ml-3 opacity-80"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      <main className="max-w-4xl mx-auto px-4 pt-4 space-y-6">
        {activeTab === "home" && (
          <>
            <section
              className={`rounded-2xl bg-gradient-to-r ${PROMO_SLIDES[promoIdx].gradient} text-white p-5 shadow-sm relative overflow-hidden`}
            >
              <div className="flex justify-between items-start gap-4">
                <div className="space-y-1.5">
                  <span className="inline-block text-[11px] font-extrabold tracking-widest uppercase bg-white/15 px-2.5 py-0.5 rounded-full text-[#D9ED34]">
                    {PROMO_SLIDES[promoIdx].badge}
                  </span>
                  <h2 className="text-lg sm:text-xl font-black leading-snug">
                    {PROMO_SLIDES[promoIdx].title}
                  </h2>
                  <p className="text-xs sm:text-sm font-bold text-[#D9ED34]">
                    {PROMO_SLIDES[promoIdx].subtitle}
                  </p>
                  <p className="text-xs text-white/90 pt-1 font-medium">
                    {PROMO_SLIDES[promoIdx].cta}
                  </p>
                </div>
                <div className="text-right shrink-0 hidden sm:block">
                  <span className="text-2xl font-black text-white/25">Padel Space</span>
                </div>
              </div>

              <div className="flex justify-center gap-2 mt-4">
                {PROMO_SLIDES.map((_, idx) => (
                  <button
                    type="button"
                    key={idx}
                    onClick={() => setPromoIdx(idx)}
                    aria-label={`Promo slide ${idx + 1}`}
                    className={`h-2 rounded-full transition-all ${
                      promoIdx === idx ? "w-5 bg-white" : "w-2 bg-white/45"
                    }`}
                  />
                ))}
              </div>
            </section>

            <section>
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-base font-bold text-slate-800">
                  Padel Space Multi-Sport Courts
                </h3>
                <span className="text-xs text-slate-500 font-medium">
                  Karachi • 7 AM – 4 AM
                </span>
              </div>

              <div className="flex gap-2 overflow-x-auto pb-2">
                {SPORTS.map((sport) => (
                  <button
                    type="button"
                    key={sport}
                    onClick={() => setSelectedSport(sport)}
                    className={`px-4 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition ${
                      selectedSport === sport
                        ? "bg-[#1298DC] text-white shadow-sm"
                        : "bg-white text-slate-600 border border-slate-200 hover:border-[#1298DC]"
                    }`}
                  >
                    {sport}
                  </button>
                ))}
              </div>

              {courtsLoading ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-3">
                  {[1, 2, 3, 4].map((n) => (
                    <div
                      key={n}
                      className="h-44 rounded-2xl bg-white animate-pulse border border-slate-100"
                    />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-3">
                  {courts.map((court) => (
                    <CourtCard
                      key={court.court_id}
                      court={court}
                      onBook={(c) => setBookingCourt(c)}
                    />
                  ))}
                </div>
              )}
            </section>

            <section>
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-base font-bold text-slate-800">
                  Upcoming schedule
                </h3>
                <button
                  type="button"
                  onClick={() => setActiveTab("bookings")}
                  className="text-xs font-bold bg-white px-3 py-1.5 rounded-lg border border-slate-200 text-slate-700 hover:border-[#1298DC]"
                >
                  See all
                </button>
              </div>

              {upcomingBookings.length === 0 ? (
                <div className="bg-[#E9ECEF] rounded-2xl py-10 px-6 text-center">
                  <div className="text-3xl mb-2 opacity-60">📦</div>
                  <p className="text-sm font-semibold text-slate-600">
                    You do not have any upcoming booking in your schedule
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {upcomingBookings.slice(0, 2).map((b) => (
                    <div
                      key={b.booking_id}
                      className="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm flex items-center justify-between"
                    >
                      <div>
                        <p className="text-xs font-bold text-[#1298DC] uppercase">
                          {b.court_name || `Court #${b.court_id}`}
                        </p>
                        <p className="text-sm font-bold text-slate-800">
                          {b.operating_date} • {formatBookingTime(b.starts_at)} –{" "}
                          {formatBookingTime(b.ends_at)}
                        </p>
                        <p className="text-xs text-slate-500">
                          Rs. {Number(b.total_amount).toLocaleString()} •{" "}
                          {b.payment?.payment_status || "Pending"} Cash
                        </p>
                      </div>
                      <span className="text-xs font-bold px-3 py-1 rounded-full bg-sky-50 text-[#1298DC]">
                        {b.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {activeTab === "bookings" && (
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-extrabold text-slate-800">
                My Bookings
              </h2>
              <button
                type="button"
                onClick={() => setActiveTab("home")}
                className="text-xs font-bold bg-[#1298DC] text-white px-3.5 py-2 rounded-full"
              >
                + New Booking
              </button>
            </div>

            {!token ? (
              <div className="bg-white rounded-2xl p-8 text-center space-y-3">
                <p className="text-sm text-slate-600">
                  Sign in to view your court reservations and submit verified
                  reviews.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab("profile")}
                  className="bg-[#1298DC] text-white text-xs font-bold px-5 py-2.5 rounded-full"
                >
                  Login / Signup
                </button>
              </div>
            ) : bookings.length === 0 ? (
              <div className="bg-[#E9ECEF] rounded-2xl py-12 px-6 text-center">
                <div className="text-3xl mb-2 opacity-60">📦</div>
                <p className="text-sm font-semibold text-slate-600">
                  No bookings found yet. Reserve a court from Home!
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {bookings.map((b) => (
                  <div
                    key={b.booking_id}
                    className="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm space-y-3"
                  >
                    <div className="flex justify-between items-start">
                      <div>
                        <span className="text-[11px] font-bold uppercase text-[#1298DC]">
                          Booking #{b.booking_id}
                        </span>
                        <h3 className="text-base font-extrabold text-slate-900">
                          {b.court_name || `Court #${b.court_id}`}
                        </h3>
                        <p className="text-xs text-slate-600 mt-0.5">
                          Date: <strong>{b.operating_date}</strong> •{" "}
                          {formatBookingTime(b.starts_at)} –{" "}
                          {formatBookingTime(b.ends_at)}
                        </p>
                        {b.coach_name && (
                          <p className="text-xs text-emerald-700 font-medium mt-0.5">
                            Coach: {b.coach_name}
                          </p>
                        )}
                      </div>

                      <div className="text-right">
                        <span
                          className={`inline-block text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                            b.status === "Confirmed"
                              ? "bg-emerald-100 text-emerald-700"
                              : b.status === "Completed"
                              ? "bg-slate-200 text-slate-700"
                              : b.status === "Cancelled"
                              ? "bg-rose-100 text-rose-700"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {b.status}
                        </span>
                        <p className="text-sm font-extrabold text-slate-900 mt-1">
                          Rs. {Number(b.total_amount).toLocaleString()}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Cash: {b.payment?.payment_status || "Pending"}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
                      {b.can_cancel && (
                        <button
                          type="button"
                          onClick={() => handleCancelBooking(b.booking_id)}
                          className="text-xs font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 px-3 py-1.5 rounded-lg"
                        >
                          Cancel Reservation
                        </button>
                      )}

                      {b.can_review && (
                        <button
                          type="button"
                          onClick={() => setReviewTarget(b)}
                          className="text-xs font-bold text-white bg-[#1298DC] hover:bg-[#0E7FB9] px-3 py-1.5 rounded-lg"
                        >
                          ★ Rate &amp; Review
                        </button>
                      )}

                      {b.review && (
                        <div className="text-xs bg-amber-50 text-amber-900 px-3 py-1.5 rounded-lg w-full">
                          <strong>Your Review ({b.review.rating}/5 ★):</strong>{" "}
                          {b.review.comment || "Verified Rating"}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {activeTab === "classes" && (
          <section className="space-y-4">
            <div className="bg-gradient-to-r from-[#0E6A47] to-[#0A4D33] text-white rounded-2xl p-5">
              <h2 className="text-lg font-black">
                Padel Space Coaching &amp; Academy
              </h2>
              <p className="text-xs text-white/85 mt-1">
                Assign an available coach when booking any court slot, or
                contact our WhatsApp concierge for group academy sessions.
              </p>
            </div>

            <h3 className="text-sm font-bold text-slate-700">
              Certified Arena Coaches
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {coaches.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Select a court slot on Home to view real-time coach
                  availability.
                </p>
              ) : (
                coaches.map((c) => (
                  <div
                    key={c.coach_id}
                    className="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm flex items-center justify-between"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-sky-100 text-[#1298DC] font-extrabold flex items-center justify-center">
                        {c.full_name?.[0] || "C"}
                      </div>
                      <div>
                        <p className="text-sm font-bold text-slate-800">
                          {c.full_name}
                        </p>
                        <p className="text-xs text-slate-500">
                          1-on-1 &amp; Group Coach
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab("home")}
                      className="text-xs font-bold text-[#1298DC] bg-sky-50 px-3 py-1.5 rounded-full"
                    >
                      Book Slot
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        {token && customer && activeTab === "profile" && (
          <ProfileView
            customer={customer}
            initials={initials}
            bookings={bookings}
            onLogout={handleLogout}
          />
        )}
      </main>

      {bookingCourt && (
        <BookingModal
          court={bookingCourt}
          token={token}
          onClose={() => setBookingCourt(null)}
          onRequireLogin={() => {
            setBookingCourt(null);
            setActiveTab("profile");
            showToast("Please sign in to reserve a court", "error");
          }}
          onBooked={async () => {
            setBookingCourt(null);
            await loadBookings(token);
            setActiveTab("bookings");
            showToast("Court reserved! Pay cash at the desk to confirm.");
          }}
        />
      )}

      {reviewTarget && token && (
        <ReviewModal
          booking={reviewTarget}
          token={token}
          onClose={() => setReviewTarget(null)}
          onSubmitted={async () => {
            setReviewTarget(null);
            await Promise.all([loadBookings(token), loadCourts(selectedSport)]);
            showToast("Verified review published!");
          }}
        />
      )}

      <nav className="fixed bottom-0 inset-x-0 bg-white border-t border-slate-200 z-40">
        <div className="max-w-4xl mx-auto grid grid-cols-4 py-2">
          {[
            { id: "home" as TabId, label: "Home", icon: "🏠", isAvatar: false },
            {
              id: "bookings" as TabId,
              label: "Bookings",
              icon: "📅",
              isAvatar: false,
            },
            {
              id: "classes" as TabId,
              label: "Classes",
              icon: "🎾",
              isAvatar: false,
            },
            {
              id: "profile" as TabId,
              label:
                customer?.fullName?.split(" ")[0]?.toLowerCase() || "Account",
              icon: initials,
              isAvatar: true,
            },
          ].map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                type="button"
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold ${
                  active ? "text-[#1298DC]" : "text-slate-500"
                }`}
              >
                {item.isAvatar ? (
                  <span className="w-6 h-6 rounded-full bg-[#7A4950] text-white text-[10px] font-bold flex items-center justify-center">
                    {item.icon}
                  </span>
                ) : (
                  <span className="text-lg leading-none">{item.icon}</span>
                )}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
