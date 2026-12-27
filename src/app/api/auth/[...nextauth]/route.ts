import NextAuth from "next-auth";
import type { NextRequest } from "next/server";
import { logError } from "@/server/log";
import { runtime } from "@/server/runtime";
import { takeStep } from "@/server/sign-in";

type Context = { params: Promise<{ nextauth: string[] }> };

async function handle(request: NextRequest, context: Context): Promise<Response> {
  const rt = await runtime().catch((error) => logError("not ready", error));
  if (!rt) return Response.json({ message: "The server is not ready." }, { status: 503 });
  const step = await takeStep(rt, request);
  return step instanceof Response ? step : NextAuth(step[0], context, step[1]);
}

export { handle as GET, handle as POST };
