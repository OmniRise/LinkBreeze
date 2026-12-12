import Image from "next/image";
import Link from "next/link";
import {
  BookOpen,
  Coffee,
  ExternalLink,
  Globe,
  Heart,
  MessagesSquare,
} from "lucide-react";
import { getTranslations } from "next-intl/server";
import { version } from "@/lib/version";
import { Card, CardContent } from "@/components/ui/card";

// GitHub brand mark (lucide dropped brand icons) — official octicon mark-github path.
function GithubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

export function AboutCard({ latestVersion }: { latestVersion: string | null }) {
  return <AboutCardContent latestVersion={latestVersion} />;
}

async function AboutCardContent({ latestVersion }: { latestVersion: string | null }) {
  const t = await getTranslations("settings.about");
  // Show the LATEST release version, not the installed instance version —
  // the Data tab's UpdateStatusCard already covers installed-vs-latest detail.
  const displayVersion = latestVersion ?? version;

  const explore = [
    { href: "https://linkbreeze.omnirise.dev", label: t("website"), desc: t("websiteDesc"), icon: Globe },
    { href: "https://linkbreeze.omnirise.dev/docs", label: t("docs"), desc: t("docsDesc"), icon: BookOpen },
    { href: "https://github.com/OmniRise/LinkBreeze", label: "GitHub", desc: t("githubDesc"), icon: GithubMark },
    { href: "https://discord.gg/bAJMW3bAJa", label: "Discord", desc: t("discordDesc"), icon: MessagesSquare },
  ];

  return (
    <Card>
      <CardContent className="flex flex-col gap-6">
        {/* Brand block: logo row, name row — centered, logo without background */}
        <div className="flex flex-col items-center gap-3 pt-2 text-center">
          <Image src="/logo-mark.svg" alt="LinkBreeze" width={80} height={80} unoptimized className="size-20" />
          <p className="font-heading text-xl font-semibold leading-none">LinkBreeze</p>
        </div>

        {/* Explore tiles */}
        <div className="grid gap-2 sm:grid-cols-2">
          {explore.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              target="_blank"
              rel="noopener noreferrer"
              className="group flex items-start gap-3 rounded-lg border border-border p-3 transition-colors hover:border-lavender/50 hover:bg-violet/5"
            >
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-violet/10 text-lavender">
                <item.icon className="size-4" aria-hidden="true" />
              </span>
              <span className="flex flex-col gap-0.5">
                <span className="flex items-center gap-1 text-sm font-medium">
                  {item.label}
                  <ExternalLink className="size-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true" />
                </span>
                <span className="text-xs text-muted-foreground">{item.desc}</span>
              </span>
            </Link>
          ))}
        </div>

        {/* Support block */}
        <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
          <div className="flex items-center gap-2">
            <Heart className="size-4 text-[#ff5e5b]" aria-hidden="true" />
            <p className="text-sm font-medium">{t("supportTitle")}</p>
          </div>
          <p className="text-xs text-muted-foreground">{t("supportDesc")}</p>
          <a
            href="https://ko-fi.com/linkbreeze"
            target="_blank"
            rel="noopener noreferrer"
            className="flex w-fit items-center gap-2 rounded-lg bg-[#ff5e5b] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#e94f4c]"
          >
            <Coffee className="size-4" aria-hidden="true" />
            {t("support")}
          </a>
        </div>

        {/* Last row: latest release version, centered */}
        <div className="flex items-center justify-center gap-2">
          <span className="rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground">
            {t("versionLabel")} {displayVersion}
          </span>
          <span className="rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground">MIT</span>
        </div>
      </CardContent>
    </Card>
  );
}
