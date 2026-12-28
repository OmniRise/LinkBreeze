import { getSession } from "@/lib/auth";
import { redirect } from "next/navigation";
import {
  listShortLinkChannels,
  listShortLinks,
} from "@/server/queries/short-links";
import { ShortLinkManager } from "./short-link-manager";

/**
 * /shortener (roadmap "Next"): standalone short links. Instance-admin
 * gated server-side via the actions' own gates; the surface lists
 * aggregate clicks and per-link QR codes.
 */
export const dynamic = "force-dynamic";

export default async function ShortenerPage({
  searchParams,
}: {
  searchParams: Promise<{ channel?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const sp = await searchParams;
  const channel = sp.channel?.trim() ?? "";
  const [links, channels] = await Promise.all([
    listShortLinks(channel),
    listShortLinkChannels(),
  ]);

  return (
    <ShortLinkManager
      links={links}
      channels={channels}
      activeChannel={channel}
    />
  );
}
