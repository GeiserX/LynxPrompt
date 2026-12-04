import { NextResponse } from "next/server";
import { getPublicFlags, getUmamiWebsiteId, runtimeEnv } from "@/lib/feature-flags";

export async function GET(request: Request) {
  return NextResponse.json({
    turnstileSiteKey: runtimeEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY") || null,
    umamiWebsiteId: getUmamiWebsiteId(request.headers.get("host")),
    ...getPublicFlags(),
  });
}
