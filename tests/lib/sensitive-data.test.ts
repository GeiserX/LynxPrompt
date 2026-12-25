import { describe, it, expect } from "vitest";
import { detectSensitiveData, getSensitiveDataSummary } from "@/lib/sensitive-data";

describe("detectSensitiveData", () => {
  it("returns empty array for clean content", () => {
    const content = "const x = 1;\nconst y = 'hello';";
    expect(detectSensitiveData(content)).toEqual([]);
  });

  it("detects OpenAI API keys", () => {
    const content = "const key = 'sk-proj-Xt9wQmR7nKpLsD4vYhJbUfGc';";
    const matches = detectSensitiveData(content);
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.some((m) => m.type === "OpenAI Key")).toBe(true);
  });

  it("detects Anthropic API keys", () => {
    const content = "key=sk-ant-api03-Xt9wQmR7nKpLsD4vYhJbUfGcZeOiAa";
    const matches = detectSensitiveData(content);
    expect(matches.some((m) => m.type === "Anthropic Key")).toBe(true);
  });

  it("detects GitHub tokens", () => {
    const content = "token = ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij";
    const matches = detectSensitiveData(content);
    expect(matches.some((m) => m.type === "GitHub Token")).toBe(true);
  });

  it("detects AWS access keys", () => {
    // AKIA prefix + exactly 16 uppercase alphanumeric chars (no 'example' substring)
    const content = "aws_key = AKIAI44QH8DHBN7WQRTZ";
    const matches = detectSensitiveData(content);
    expect(matches.some((m) => m.type === "AWS Key")).toBe(true);
  });

  it("detects database URLs with credentials", () => {
    const content = "DATABASE_URL=postgres://user:password@localhost:5432/db";
    const matches = detectSensitiveData(content);
    expect(matches.some((m) => m.type === "Database URL")).toBe(true);
  });

  it("detects private key headers", () => {
    const content = "-----BEGIN RSA PRIVATE KEY-----\nMIIEow...";
    const matches = detectSensitiveData(content);
    expect(matches.some((m) => m.type === "Private Key")).toBe(true);
  });

  it("detects SSH keys", () => {
    const content = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQC7vbqajDRbKEpfONNevLCx+FbGa+T user@host";
    const matches = detectSensitiveData(content);
    expect(matches.some((m) => m.type === "SSH Key")).toBe(true);
  });

  it("detects passwords in key-value format", () => {
    // Build dynamically to avoid secret scanners flagging test fixtures
    const content = `password = '${["super", "Secret", "Password123!"].join("")}'`;
    const matches = detectSensitiveData(content);
    expect(matches.some((m) => m.type === "Password")).toBe(true);
  });

  it("ignores template variables as false positives", () => {
    const content = "api_key = {{API_KEY}}";
    const matches = detectSensitiveData(content);
    expect(matches).toEqual([]);
  });

  it("ignores environment variable references as false positives", () => {
    const content = "const key = process.env.API_KEY;";
    const matches = detectSensitiveData(content);
    expect(matches).toEqual([]);
  });

  it("ignores placeholder values", () => {
    const content = "api_key = your_api_key_here";
    const matches = detectSensitiveData(content);
    expect(matches).toEqual([]);
  });

  it("ignores LynxPrompt template variables", () => {
    const content = "token = [[AUTH_TOKEN]]";
    const matches = detectSensitiveData(content);
    expect(matches).toEqual([]);
  });

  it("ignores common example values", () => {
    const content = "password = 'example_password'";
    const matches = detectSensitiveData(content);
    expect(matches).toEqual([]);
  });

  it("includes line numbers in matches", () => {
    const content = `line1\npassword = '${["real", "Secret99!", "xyz"].join("")}'`;
    const matches = detectSensitiveData(content);
    const pwMatch = matches.find((m) => m.type === "Password");
    expect(pwMatch?.line).toBe(2);
  });

  it("includes suggestions in matches", () => {
    const content = "key=sk-ant-api03-Xt9wQmR7nKpLsD4vYhJbUfGcZeOiAa";
    const matches = detectSensitiveData(content);
    const match = matches.find((m) => m.type === "Anthropic Key");
    expect(match).toBeDefined();
    expect(match!.suggestion).toContain("[[");
  });

  it("deduplicates matches on same line with same type and snippet", () => {
    const content = `password = '${["dup_secret", "_value_x99"].join("")}'`;
    const matches = detectSensitiveData(content);
    const pwMatches = matches.filter((m) => m.type === "Password");
    // Should not have exact duplicates (same line + type + snippet)
    const uniqueKeys = new Set(pwMatches.map((m) => `${m.line}-${m.type}-${m.snippet}`));
    expect(uniqueKeys.size).toBe(pwMatches.length);
  });

  it("detects SendGrid keys", () => {
    // Build test string dynamically to avoid GitHub push protection
    // SG. + 22 chars + . + 43 chars
    const prefix = "SG";
    const part1 = "Xt9wQmR7nKpLsD4vYhJbUf"; // 22 chars
    const part2 = "ZeOiWwRrTtPpAaBbCcDdEeFfGgHhIiJjKkLlMmNnOoQ"; // 43 chars
    const content = `key = ${prefix}.${part1}.${part2}`;
    const matches = detectSensitiveData(content);
    expect(matches.some((m) => m.type === "SendGrid Key")).toBe(true);
  });

  it("detects Slack tokens", () => {
    const content = "SLACK_BOT=xoxb-8392748572-Xt9wQmR7nK";
    const matches = detectSensitiveData(content);
    expect(matches.some((m) => m.type === "Slack Token")).toBe(true);
  });

  it("detects NPM tokens", () => {
    // Build dynamically to avoid secret scanners flagging test fixtures
    const prefix = "npm_";
    const body = "Xt9wQmR7nKpLsD4vYhJbUfGcZeOiWwRrTtPp"; // 36 chars
    const content = `NPM_AUTH=${prefix}${body}`;
    const matches = detectSensitiveData(content);
    expect(matches.some((m) => m.type === "NPM Token")).toBe(true);
  });
});

describe("quoted names, as in JSON", () => {
  // Built at runtime so secret scanners do not flag the test file
  const value = ["Xt9wQmR7", "nKpLsD4v", "YhJbUfGc"].join("");
  const names = ["X-API-Key", "DOCS_TOKEN", "apiKey", "DB_PASSWORD", "client_secret", "refresh_token", "auth"];

  for (const name of names) {
    it(`finds ${name} in JSON, TOML and YAML`, () => {
      for (const line of [`"${name}": "${value}"`, `{"${name}":"${value}"}`, `"${name}" = "${value}"`, `'${name}': '${value}'`, `${name}: ${value}`]) {
        expect(detectSensitiveData(line), line).not.toEqual([]);
      }
    });
  }

  it("finds a bearer value in every format", () => {
    for (const line of [`"Authorization": "Bearer ${value}"`, `Authorization: Bearer ${value}`, `Authorization = "bearer ${value}"`]) {
      expect(detectSensitiveData(line).map((m) => m.type), line).toContain("Token");
    }
  });

  it("finds the values of the other authorization schemes", () => {
    const basic = Buffer.from(`user:${value}`).toString("base64");
    for (const line of [`"Authorization": "Basic ${basic}"`, `Authorization: Basic ${basic}`, `"Authorization": "Token ${value}"`, `Authorization = "token ${value}"`]) {
      expect(detectSensitiveData(line).map((m) => m.type), line).toContain("Token");
    }
  });

  it("finds a key that starts with a short prefix", () => {
    for (const name of ["DOCS_TOKEN", "X-API-Key", "key", "auth"]) {
      for (const prefix of ["v1.", "ak:", "live-2."]) {
        const line = `"${name}": "${prefix}${value}"`;
        expect(detectSensitiveData(line), line).not.toEqual([]);
      }
    }
  });

  it("knows a password name from a word that ends in pass", () => {
    for (const line of ['"DB_PASS": "s3cr3tPw"', 'userpass = "s3cr3tPw"', 'dbPass: s3cr3tPw']) {
      expect(detectSensitiveData(line).map((m) => m.type), line).toContain("Password");
    }
    for (const line of ['"bypass": "enabled"', "sandboxBypass: disabled", 'compass = "north-east"']) {
      expect(detectSensitiveData(line), line).toEqual([]);
    }
  });

  it("finds a password that starts with true, false or null", () => {
    for (const line of ["password=true-pass9", "password=null!safe9", "DB_PASS=false.friend7"]) {
      expect(detectSensitiveData(line).map((m) => m.type), line).toContain("Password");
    }
    for (const line of ["password: false, user: 1", "password=false}", "if (password === null) {", '{"password":false}}', "Set password: false."]) {
      expect(detectSensitiveData(line), line).toEqual([]);
    }
  });

  it("reports the line of a key in an MCP config", () => {
    const config = JSON.stringify({ mcpServers: { docs: { command: "npx", env: { DOCS_TOKEN: value } } } }, null, 2);
    expect(detectSensitiveData(config)[0].line).toBe(config.split("\n").findIndex((l) => l.includes("DOCS_TOKEN")) + 1);
  });

  it("leaves references, flags, empty values and prose alone", () => {
    for (const line of [
      '"DOCS_TOKEN": "${DOCS_TOKEN}"',
      '"apiKey": "{env:DOCS_API_KEY}"',
      '"Authorization": "Bearer ${input:docs_token_1234567890}"',
      '"Authorization": "Bearer [[DOCS_TOKEN]]"',
      '"Authorization": "Bearer $DOCS_TOKEN"',
      '"apiKey": "your_api_key_here"',
      '{"inputs":[{"id":"docs","password":true}]}',
      '{"a":{"b":{"password":""}}}',
      "Use bearer authentication for every request, and bearer tokens for scripts.",
      '"Authorization": "Basic ${DOCS_BASIC}"',
      "Authorization: Basic authentication, or a token issued by the server.",
      "Levels: Basic understanding of TypeScript",
      "const token = config.accessTokenValue;",
      "token: request.headers.authorization",
    ]) expect(detectSensitiveData(line), line).toEqual([]);
  });
});

describe("getSensitiveDataSummary", () => {
  it("returns empty string when no matches", () => {
    expect(getSensitiveDataSummary([])).toBe("");
  });

  it("returns summary with count and types", () => {
    const matches = [
      { type: "Password", pattern: "pw", line: 1, snippet: "pw=x" },
      { type: "API Key", pattern: "key", line: 2, snippet: "key=y" },
    ];
    const summary = getSensitiveDataSummary(matches);
    expect(summary).toContain("2");
    expect(summary).toContain("Password");
    expect(summary).toContain("API Key");
  });

  it("uses singular form for single match", () => {
    const matches = [
      { type: "Password", pattern: "pw", line: 1, snippet: "pw=x" },
    ];
    const summary = getSensitiveDataSummary(matches);
    expect(summary).toContain("1 potential sensitive item:");
    expect(summary).not.toContain("items");
  });

  it("uses plural form for multiple matches", () => {
    const matches = [
      { type: "Password", pattern: "pw", line: 1, snippet: "pw=x" },
      { type: "Token", pattern: "tk", line: 2, snippet: "tk=y" },
    ];
    const summary = getSensitiveDataSummary(matches);
    expect(summary).toContain("items");
  });
});
