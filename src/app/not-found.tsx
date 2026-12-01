import Link from "next/link";

/**
 * Themed 404 — replaces Next's default stark-white not-found page, which
 * broke the dark world for every bad admin URL and stale bookmark
 * (design-audit P2). Renders inside the root layout, so the night palette
 * tokens from globals.css apply; copy stays English to match the public
 * page chrome convention.
 */
export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-background px-6 text-center text-foreground">
      <p className="font-heading text-6xl font-semibold text-violet">404</p>
      <h1 className="text-lg font-semibold">Page not found</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        The page you are looking for does not exist, moved, or never belonged
        to this instance.
      </p>
      <div className="mt-2 flex items-center gap-3">
        <Link
          href="/dashboard"
          className="rounded-lg bg-violet px-4 py-2 text-sm font-medium text-white transition-colors hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          Go to dashboard
        </Link>
        <Link
          href="/"
          className="rounded-lg border border-border px-4 py-2 text-sm font-medium transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          Home
        </Link>
      </div>
    </div>
  );
}
