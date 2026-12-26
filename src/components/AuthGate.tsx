import { useState } from 'react';
import { BookOpen, ExternalLink, Lock, LogOut, ShieldAlert } from 'lucide-react';
import { getStandaloneUrl, signInWithGoogle, signOutUser } from '../firebase';

interface AuthGateProps {
  unauthorizedEmail?: string | null;
}

export function AuthGate({ unauthorizedEmail }: AuthGateProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showExternalLink, setShowExternalLink] = useState(
    () => typeof window !== 'undefined' && window.self !== window.top
  );

  const handleSignIn = async () => {
    setLoading(true);
    setError(null);
    const result = await signInWithGoogle();
    setLoading(false);
    if (result.error) setError(result.error);
    if (result.needsExternalBrowser) setShowExternalLink(true);
  };

  return (
    <div className="min-h-screen bg-[#0e0e11] text-[#ececf1] flex items-center justify-center p-6 relative overflow-hidden">
      {/* Subtle atmospheric glow */}
      <div
        className="pointer-events-none absolute top-[-180px] left-1/2 -translate-x-1/2 w-[620px] h-[360px] rounded-full opacity-20 blur-[120px]"
        style={{ background: 'radial-gradient(circle, #7c5cff 0%, transparent 70%)' }}
      />

      <div className="relative w-full max-w-md rounded-2xl bg-[#15151b] border border-[#262633] p-8 shadow-2xl">
        <div className="flex flex-col items-center text-center">
          <div className="w-14 h-14 rounded-2xl bg-[#7c5cff]/15 border border-[#7c5cff]/30 flex items-center justify-center mb-5">
            {unauthorizedEmail ? (
              <ShieldAlert className="w-7 h-7 text-rose-400" />
            ) : (
              <BookOpen className="w-7 h-7 text-[#a78bfa]" />
            )}
          </div>

          <h1 className="text-2xl font-bold tracking-tight text-white">ReadMe</h1>
          <p className="mt-1.5 text-sm text-[#9ca3af]">
            Private Personal Reading Sanctuary
          </p>

          {unauthorizedEmail ? (
            <div className="mt-6 w-full rounded-xl bg-rose-500/10 border border-rose-500/25 p-4 text-left">
              <p className="text-sm font-medium text-rose-300">Access Restricted</p>
              <p className="mt-1 text-xs text-rose-200/80 leading-relaxed">
                Signed in as <span className="font-semibold text-white">{unauthorizedEmail}</span>.
                This private library is locked to the owner&apos;s account only.
              </p>
              <button
                type="button"
                onClick={() => signOutUser()}
                className="mt-4 w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#23232e] hover:bg-[#2d2d3b] border border-[#343445] px-4 py-2.5 text-sm font-medium text-white transition cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                Sign Out &amp; Switch Account
              </button>
            </div>
          ) : (
            <>
              <div className="mt-6 w-full rounded-xl bg-[#1b1b24] border border-[#282836] p-4 flex items-start gap-3 text-left">
                <Lock className="w-4 h-4 text-[#a78bfa] shrink-0 mt-0.5" />
                <p className="text-xs text-[#a1a1b5] leading-relaxed">
                  Sign in with your authorized Google account to access your books, chapters,
                  bookmarks, and reading progress.
                </p>
              </div>

              {error && (
                <div
                  role="alert"
                  className="mt-4 w-full rounded-lg bg-rose-500/10 border border-rose-500/25 px-3.5 py-2.5 text-xs text-rose-300 text-left"
                >
                  {error}
                </div>
              )}

              <button
                type="button"
                onClick={handleSignIn}
                disabled={loading}
                className="mt-6 w-full inline-flex items-center justify-center gap-2.5 rounded-xl bg-[#7c5cff] hover:bg-[#6b48ff] disabled:opacity-60 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-[#7c5cff]/20 transition cursor-pointer"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.24-.92 2.29-1.97 3v2.49h3.18c1.86-1.71 2.93-4.23 2.93-7.22 0-.43-.04-.85-.11-1.25z"
                  />
                  <path
                    fill="currentColor"
                    d="M12.17 21c2.66 0 4.89-.88 6.52-2.39l-3.18-2.49c-.88.59-2.01.94-3.34.94-2.57 0-4.74-1.73-5.52-4.06H3.36v2.57C4.98 18.79 8.32 21 12.17 21z"
                  />
                  <path
                    fill="currentColor"
                    d="M6.65 13c-.2-.59-.31-1.22-.31-1.87s.11-1.28.31-1.87V6.69H3.36A8.99 8.99 0 0 0 2.4 11.13c0 1.45.35 2.82.96 4.04L6.65 13z"
                  />
                  <path
                    fill="currentColor"
                    d="M12.17 5.2c1.45 0 2.75.5 3.77 1.48l2.83-2.83C17.05 2.25 14.82 1.26 12.17 1.26c-3.85 0-7.19 2.21-8.81 5.43l3.29 2.57c.78-2.33 2.95-4.06 5.52-4.06z"
                  />
                </svg>
                {loading ? 'Signing in…' : 'Sign in with Google'}
              </button>

              {showExternalLink && (
                <a
                  href={getStandaloneUrl()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-3 w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#1e1e28] hover:bg-[#272736] border border-[#2f2f40] px-4 py-2.5 text-xs font-medium text-[#d4d4e0] transition"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open in Browser to Sign In
                </a>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
