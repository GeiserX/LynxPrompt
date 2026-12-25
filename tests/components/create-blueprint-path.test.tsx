import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { repositoryPathError } from "@/lib/repository-path";

vi.mock("next/navigation", () => {
  const router = { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() };
  const params = new URLSearchParams();
  return { useRouter: () => router, usePathname: () => "/blueprints/create", useSearchParams: () => params };
});
vi.mock("next-auth/react", () => ({
  useSession: () => ({ status: "authenticated", data: { user: { id: "user_1" } } }),
}));
vi.mock("@/components/logo", () => ({ Logo: () => null }));
vi.mock("@/components/footer", () => ({ Footer: () => null }));
vi.mock("@/components/user-menu", () => ({ UserMenu: () => null }));
vi.mock("@/components/theme-toggle", () => ({ ThemeToggle: () => null }));
vi.mock("@/components/code-editor", () => ({ CodeEditor: () => null }));

beforeEach(() => {
  sessionStorage.setItem("wizardBlueprintName", "My AI Config");
  sessionStorage.setItem("wizardBlueprintContent", "# AGENTS.md\n\nUse pnpm and keep functions small.");
  // The API answers a path with the rule it breaks (tests/api/blueprints)
  vi.spyOn(global, "fetch").mockImplementation(async (url, init) => {
    if (url !== "/api/blueprints") return new Response("{}", { status: 200 });
    const error = repositoryPathError(JSON.parse(String(init?.body)).repositoryPath);
    return new Response(JSON.stringify({ error }), { status: error ? 400 : 500 });
  });
});
afterEach(() => vi.restoreAllMocks());

describe("Create blueprint page", () => {
  it("shows why the server refused the file path", async () => {
    const { default: CreateBlueprintPage } = await import("@/app/blueprints/create/page");
    render(<CreateBlueprintPage />);
    fireEvent.click(await screen.findByText("Monorepo Hierarchy"));
    fireEvent.change(screen.getByLabelText("File Path"), { target: { value: "../AGENTS.md" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Blueprint/ }));
    expect(await screen.findByText(/^Repository path must be a relative path/)).toBeTruthy();
  });
});
