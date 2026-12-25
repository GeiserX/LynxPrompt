import { describe, it, expect } from "vitest";
import { fillBlueprintVariables } from "../../cli/src/utils/variables";

describe("CLI blueprint variables", () => {
  it("fills given values, falls back to defaults and reports the rest", () => {
    const { content, missing } = fillBlueprintVariables(
      "# [[PROJECT_NAME|demo]]\nRepo: [[repo_url]]\nTeam: [[TEAM]]\nIndex: [[IDX|items[0]]]",
      { PROJECT_NAME: "acme", REPO_URL: "https://git.example/acme" }
    );
    expect(content).toBe("# acme\nRepo: https://git.example/acme\nTeam: [[TEAM]]\nIndex: items[0]");
    expect(missing).toEqual(["TEAM"]);
  });
});
