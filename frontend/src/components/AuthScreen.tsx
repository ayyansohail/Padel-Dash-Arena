"use client";

import React, { useState } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/api";
import type { CustomerAuthResponse } from "@/types/arena";

interface AuthScreenProps {
  onSuccess: (auth: CustomerAuthResponse) => void;
  onBackToExplore: () => void;
}

export default function AuthScreen({
  onSuccess,
  onBackToExplore,
}: AuthScreenProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("+923001234567");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      if (mode === "register") {
        await apiFetch("/api/auth/register", {
          method: "POST",
          body: JSON.stringify({
            fullName: fullName.trim(),
            email: email.trim(),
            phone: phone.trim(),
            password,
          }),
        });
      }

      const loginData = await apiFetch<CustomerAuthResponse>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: email.trim(),
          password,
        }),
      });

      onSuccess(loginData);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#1298DC] text-white flex flex-col justify-between px-6 py-10">
      <div className="max-w-md w-full mx-auto flex-1 flex flex-col justify-center">
        <div className="flex justify-between items-center mb-6">
          <button
            type="button"
            onClick={onBackToExplore}
            className="text-white/95 text-sm font-semibold hover:underline"
          >
            ← Explore Courts
          </button>
          <Link
            href="/staff"
            className="text-xs bg-white/15 hover:bg-white/25 px-3.5 py-1.5 rounded-full font-bold transition"
          >
            Staff Desk →
          </Link>
        </div>

        <div className="text-center mb-10">
          <div className="text-4xl sm:text-6xl font-black tracking-tight leading-none mb-2">
            Padel Space
          </div>
          <div className="text-xs uppercase tracking-[0.28em] text-white/85 font-semibold">
            MULTI-SPORT ARENA
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === "register" && (
            <>
              <div className="flex items-center border border-white/60 bg-white/10 rounded-full px-4 py-3">
                <span className="mr-3 opacity-85">👤</span>
                <input
                  type="text"
                  required
                  placeholder="Full Name (e.g. Omar Khan)"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="bg-transparent w-full text-white placeholder-white/75 focus:outline-none text-sm"
                />
              </div>

              <div className="flex items-center border border-white/60 bg-white/10 rounded-full px-4 py-3">
                <span className="mr-3 opacity-85">📱</span>
                <input
                  type="text"
                  required
                  pattern="^\+92[0-9]{10}$"
                  title="Pakistani number in +92 format followed by 10 digits (e.g. +923001234567)"
                  placeholder="+923001234567"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="bg-transparent w-full text-white placeholder-white/75 focus:outline-none text-sm"
                />
              </div>
            </>
          )}

          <div className="flex items-center border border-white/60 bg-white/10 rounded-full px-4 py-3">
            <span className="mr-3 opacity-85">✉️</span>
            <input
              type="email"
              required
              placeholder="omar.kn.2006@gmail.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="bg-transparent w-full text-white placeholder-white/75 focus:outline-none text-sm"
            />
          </div>

          <div className="flex items-center border border-white/60 bg-white/10 rounded-full px-4 py-3">
            <span className="mr-3 opacity-85">🔒</span>
            <input
              type="password"
              required
              minLength={mode === "register" ? 15 : 1}
              maxLength={128}
              placeholder={
                mode === "register"
                  ? "Password (15–128 characters required)"
                  : "Password"
              }
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="bg-transparent w-full text-white placeholder-white/75 focus:outline-none text-sm"
            />
          </div>

          {mode === "register" && (
            <p className="text-[11px] text-white/85 px-3">
              Use +92 followed by 10 digits and a password of at least 15 characters.
            </p>
          )}

          {error && (
            <div className="bg-amber-400 text-slate-900 text-xs font-bold px-4 py-2.5 rounded-2xl">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between text-xs text-white/90 px-2 pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                defaultChecked
                className="accent-white rounded"
              />
              <span>Remember password</span>
            </label>
            <span className="opacity-85">Pay Cash at Desk</span>
          </div>

          <div className="pt-3 space-y-3">
            <button
              type="submit"
              disabled={loading}
              className="w-full bg-white text-[#1298DC] font-extrabold tracking-wide py-3.5 rounded-full shadow-md hover:bg-slate-50 transition disabled:opacity-60"
            >
              {loading
                ? "PLEASE WAIT..."
                : mode === "login"
                ? "LOGIN"
                : "CREATE ACCOUNT"}
            </button>

            <button
              type="button"
              onClick={() => {
                setError("");
                setMode(mode === "login" ? "register" : "login");
              }}
              className="w-full bg-white/95 text-[#1298DC] font-extrabold tracking-wide py-3.5 rounded-full shadow-sm hover:bg-white transition"
            >
              {mode === "login" ? "SIGNUP" : "BACK TO LOGIN"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
