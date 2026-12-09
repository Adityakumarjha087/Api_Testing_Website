"use client";

// Password gate screen for accessing the Orbit workbench.

import { useState } from "react";
import Scene3D, { type SceneMode } from "./Scene3D";
import ThemeToggle from "./ThemeToggle";

export default function LoginScreen() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [mode, setMode] = useState<SceneMode>("idle");

  const submit = async () => {
    if (!password || checking) return;
    setChecking(true);
    setError(null);
    setMode("busy");
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setMode("pass");
        window.location.reload();
        return;
      }
      setError(data?.error?.message ?? `The server answered with ${res.status}.`);
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    }
    setMode("fail");
    setChecking(false);
  };

  return (
    <div className="grid h-dvh place-items-center px-4">
      <Scene3D mode={mode} centered />
      <ThemeToggle className="fixed top-3 right-3" />
      <form
        className="glass animate-rise w-full max-w-sm rounded-2xl p-6"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p className="label !text-ion">Orbit · AI API test lab</p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">This lab is locked</h1>
        <p className="mt-1.5 text-sm text-dim">Enter the access password to continue.</p>

        <label htmlFor="password" className="label mt-5 block">
          Password
        </label>
        <input
          id="password"
          type="password"
          autoFocus
          autoComplete="current-password"
          value={password}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "login-error" : undefined}
          className="field mt-1.5"
          onChange={(event) => setPassword(event.target.value)}
        />
        {error ? (
          <p id="login-error" role="alert" className="animate-fade mt-2 text-sm text-fail">
            {error}
          </p>
        ) : null}

        <button type="submit" className="btn btn-primary mt-4 w-full !py-2.5" disabled={!password || checking}>
          {checking ? "Checking…" : "Unlock"}
        </button>
      </form>
    </div>
  );
}
