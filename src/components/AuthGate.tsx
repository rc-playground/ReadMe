import { useState } from 'react';
import { ExternalLink, LogOut, ShieldAlert } from 'lucide-react';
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
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden">
        <div className="relative h-32 w-full bg-zinc-950">
          <img
            src="/art/library-banner.jpg"
            alt=""
            aria-hidden="true"
            className="w-full h-full object-cover opacity-80"
          />
        </div>
        <div className="px-8 pb-8 -mt-7 relative flex flex-col items-center text-center">
          <div className="w-14 h-14 rounded-xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden flex items-center justify-center mb-4 shadow-md">
            {unauthorizedEmail ? (
              <ShieldAlert className="w-6 h-6 text-[var(--destructive)]" />
            ) : (
              <img
                src="/art/emblem.jpg"
                alt="ReadMe emblem"
                className="w-full h-full object-cover"
              />
            )}
          </div>

          <h1 className="font-brand text-2xl font-bold tracking-tight text-[var(--fg)]">
            ReadMe
          </h1>

          {unauthorizedEmail ? (
            <div className="mt-6 w-full space-y-4 text-left">
              <div className="rounded-lg bg-[var(--destructive)]/10 border border-[var(--destructive)]/25 p-4">
                <p className="text-sm font-semibold text-[var(--destructive)]">
                  Account not authorized
                </p>
                <p className="mt-1 text-xs text-[var(--fg-secondary)] leading-relaxed">
                  Signed in as <span className="font-medium text-[var(--fg)]">{unauthorizedEmail}</span>.
                  Switch to the owner account to open this library.
                </p>
              </div>
              <button
                type="button"
                onClick={() => signOutUser()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] border border-[var(--border)] px-4 py-2.5 text-sm font-medium text-[var(--fg)] transition cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                Sign out
              </button>
            </div>
          ) : (
            <>
              <p className="mt-2 text-sm text-[var(--fg-muted)] leading-relaxed">
                Sign in with your Google account to access your library and reading progress.
              </p>

              {error && (
                <div
                  role="alert"
                  className="mt-4 w-full rounded-md bg-[var(--destructive)]/10 border border-[var(--destructive)]/25 px-3.5 py-2.5 text-xs text-[var(--destructive)] text-left"
                >
                  {error}
                </div>
              )}

              <button
                type="button"
                onClick={handleSignIn}
                disabled={loading}
                className="mt-6 w-full inline-flex items-center justify-center gap-2.5 rounded-md bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-60 px-4 py-2.5 text-sm font-semibold text-[var(--primary-fg)] transition cursor-pointer"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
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
                  className="mt-3 w-full inline-flex items-center justify-center gap-2 rounded-md bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] border border-[var(--border)] px-4 py-2 text-xs font-medium text-[var(--fg-secondary)] transition"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open in new tab to sign in
                </a>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
