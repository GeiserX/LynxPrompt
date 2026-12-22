import { StrictMode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SignInPage from "@/app/auth/signin/page";
import VerifyPasskeyPage from "@/app/auth/verify-passkey/page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams("cli_session=fixture"),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "user", email: "dev@example.test" } },
    status: "authenticated",
  }),
}));
vi.mock("@/components/providers/feature-flags-provider", () => ({
  useFeatureFlags: () => ({}),
}));
vi.mock("@/components/logo", () => ({ Logo: () => null }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("submits CLI consent once and only after the user approves", async () => {
  const request = vi.fn().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", request);
  render(<StrictMode><SignInPage /></StrictMode>);
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Authorize CLI" }));
  expect(await screen.findByText("CLI Authentication Complete!")).toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith("/api/cli-auth/callback", expect.objectContaining({
    method: "POST",
    body: JSON.stringify({ session_id: "fixture" }),
  }));
});

it.each([true, false])("starts one passkey prompt with manual start = %s", async (manual) => {
  vi.useFakeTimers();
  const request = vi.fn(() => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", request);
  render(<StrictMode><VerifyPasskeyPage /></StrictMode>);
  expect(request).not.toHaveBeenCalled();
  if (manual) fireEvent.click(screen.getByRole("button", { name: /verify with passkey/i }));
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith("/api/auth/passkey/authenticate/options", expect.anything());
});
