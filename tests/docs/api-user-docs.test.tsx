import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import ApiDocsPage from "@/app/docs/api/page";
import { ROLE_DESCRIPTIONS } from "@/lib/api-tokens";

describe("/docs/api", () => {
  it("never promises a profile update endpoint", () => {
    const text = (render(<ApiDocsPage />).container.textContent || "") + ROLE_DESCRIPTIONS.PROFILE_FULL;
    expect(text).not.toMatch(/update (user|your) profile/i);
  });
});
