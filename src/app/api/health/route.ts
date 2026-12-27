import { NextResponse } from "next/server";
import { runtime } from "@/server/runtime";
import packageJson from "../../../../package.json";

// Readiness: a server that passed the checks of its start and reaches the database
export async function GET() {
  const ready = await runtime()
    .then((rt) => rt.db.$queryRaw`SELECT 1`)
    .then(() => true, () => false);
  return NextResponse.json(
    { status: ready ? "ok" : "error", db: ready ? "connected" : "disconnected", version: packageJson.version, revision: process.env.APP_REVISION ?? "unknown" },
    { status: ready ? 200 : 503 },
  );
}
