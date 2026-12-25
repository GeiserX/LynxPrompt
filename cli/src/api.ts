import { getToken, getApiUrl } from "./config.js";
import { isSameServer } from "./utils/server-origin.js";

export interface ApiError {
  error: string;
  message?: string;
  expired_at?: string;
  // Set on a 422 when PUBLIC content looks like it holds secrets
  requires_acknowledgment?: boolean;
  sensitive_data?: { type: string; line: number; snippet?: string }[];
}

export interface Blueprint {
  id: string;
  name: string;
  description: string | null;
  type: string;
  tier: string;
  category: string;
  tags: string[];
  visibility: "PRIVATE" | "TEAM" | "PUBLIC";
  downloads: number;
  favorites: number;
  created_at: string;
  updated_at: string;
  content?: string;
  // Hierarchy fields for monorepo AGENTS.md support
  hierarchy_id?: string | null;
  parent_id?: string | null;
  repository_path?: string | null;
  content_checksum?: string | null;
}

export interface Hierarchy {
  id: string;
  name: string;
  description: string | null;
  repository_root: string;
  blueprint_count?: number;
  created_at: string;
  updated_at: string;
}

export interface HierarchyDetail extends Hierarchy {
  blueprints: Blueprint[];
  tree: BlueprintTreeNode[];
  total_blueprints: number;
}

export interface BlueprintTreeNode extends Blueprint {
  children: BlueprintTreeNode[];
}

export interface HierarchiesResponse {
  hierarchies: Hierarchy[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface BlueprintsResponse {
  blueprints: Blueprint[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface UserResponse {
  user: {
    id: string;
    email: string;
    name: string | null;
    display_name: string | null;
    persona: string | null;
    skill_level: string | null;
    stats: {
      blueprints_count: number;
    };
    created_at: string;
  };
}

export interface CliSessionResponse {
  session_id: string;
  auth_url: string;
  expires_at: string;
}

export interface CliPollResponse {
  status: "pending" | "completed" | "expired";
  token?: string;
  user?: {
    id: string;
    email: string;
    name: string | null;
  };
}

export interface SearchResult {
  id: string;
  name: string;
  description: string;
  author: string;
  authorId?: string;
  downloads: number;
  likes: number;
  tags: string[];
  tier: string;
  category: string;
  isOfficial: boolean;
  aiAssisted: boolean;
}

export interface SearchResponse {
  templates: SearchResult[];
  popularTags: string[];
  total: number;
  hasMore: boolean;
}

const MAX_REDIRECTS = 5;

/**
 * fetch that follows a redirect only while it stays on the same server, so a
 * login, a sign-in verifier or file content never reaches another one.
 */
async function fetchFromServer(url: string, init: RequestInit): Promise<Response> {
  let current = url;
  let options = init;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetch(current, { ...options, redirect: "manual" });
    const location = [301, 302, 303, 307, 308].includes(response.status) ? response.headers.get("location") : null;
    if (!location) return response;
    await response.body?.cancel().catch(() => {}); // Only the address is used
    const next = new URL(location, current);
    if (!isSameServer(url, next.href)) {
      throw new ApiRequestError(
        `${new URL(url).origin} redirects to ${next.origin}, and your login is not sent to another server. ` +
          `If that is your server's address, run 'lynxp config set-url ${next.origin}'`,
        response.status,
        { error: "redirect" }
      );
    }
    // As browsers do: 303, and 301 or 302 after a POST, continue as a GET
    if (response.status === 303 || (response.status < 303 && options.method === "POST")) {
      options = { ...options, method: "GET", body: undefined };
    }
    current = next.href;
  }
  throw new ApiRequestError("Too many redirects", 310, { error: "redirect" });
}

class ApiClient {
  private getHeaders(baseUrl: string): Record<string, string> {
    const token = getToken(baseUrl);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    return headers;
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
    // Read once, so the token below is the one of this server
    baseUrl: string = getApiUrl()
  ): Promise<T> {
    const url = `${baseUrl}${endpoint}`;

    const response = await fetchFromServer(url, {
      ...options,
      headers: {
        ...this.getHeaders(baseUrl),
        ...options.headers,
      },
    });

    // A proxy or WAF can answer with an HTML page; report that as an API error
    // with the status instead of crashing on JSON.parse
    const text = await response.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new ApiRequestError(
        `Unexpected response from server (HTTP ${response.status})`,
        response.status,
        { error: "invalid_response" }
      );
    }

    if (!response.ok) {
      const error = data as ApiError;
      throw new ApiRequestError(
        error.message || error.error || "Request failed",
        response.status,
        error
      );
    }

    return data as T;
  }

  // Auth endpoints
  // codeChallenge is the SHA-256 of a verifier that never leaves this process;
  // polling sends the verifier, so the session ID in the sign-in URL is not
  // enough to collect the token. Every step of a login names its server.
  async initCliSession(codeChallenge: string, apiUrl: string): Promise<CliSessionResponse> {
    return this.request<CliSessionResponse>(
      "/api/cli-auth/init",
      { method: "POST", body: JSON.stringify({ code_challenge: codeChallenge }) },
      apiUrl
    );
  }

  async pollCliSession(sessionId: string, verifier: string, apiUrl: string): Promise<CliPollResponse> {
    return this.request<CliPollResponse>(
      `/api/cli-auth/poll?session=${encodeURIComponent(sessionId)}`,
      { headers: { "X-CLI-Verifier": verifier } },
      apiUrl
    );
  }

  /**
   * Revoke a stored token on the server that issued it. Best effort: logout
   * clears the local copy whatever this returns.
   */
  async revokeToken(apiUrl: string, token: string): Promise<boolean> {
    try {
      const response = await fetchFromServer(`${apiUrl}/api/cli-auth/revoke`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  /**
   * Ask the current server whether the token saved for it still works.
   * `rejected` means the server refused it (expired or revoked).
   */
  async checkLogin(): Promise<
    { ok: true; email: string } | { ok: false; rejected: boolean; reason: string }
  > {
    try {
      const { user } = await this.request<UserResponse>("/api/v1/user", {
        signal: AbortSignal.timeout(10_000),
      });
      return { ok: true, email: user.email };
    } catch (error) {
      if (error instanceof ApiRequestError) {
        const rejected = error.statusCode === 401 || error.statusCode === 403;
        return { ok: false, rejected, reason: error.message };
      }
      return { ok: false, rejected: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  // User endpoints
  async getUser(apiUrl?: string): Promise<UserResponse> {
    return this.request<UserResponse>("/api/v1/user", {}, apiUrl);
  }

  // Blueprint endpoints
  async listBlueprints(options: {
    limit?: number;
    offset?: number;
    visibility?: string;
  } = {}): Promise<BlueprintsResponse> {
    const params = new URLSearchParams();
    if (options.limit) params.set("limit", options.limit.toString());
    if (options.offset) params.set("offset", options.offset.toString());
    if (options.visibility) params.set("visibility", options.visibility);

    const query = params.toString();
    return this.request<BlueprintsResponse>(
      `/api/v1/blueprints${query ? `?${query}` : ""}`
    );
  }

  /** Every blueprint of the user, following has_more across pages. */
  async listAllBlueprints(): Promise<Blueprint[]> {
    const all: Blueprint[] = [];
    const limit = 50;
    for (let offset = 0; ; offset += limit) {
      const page = await this.listBlueprints({ limit, offset });
      all.push(...page.blueprints);
      if (!page.has_more || page.blueprints.length === 0) return all;
    }
  }

  async getBlueprint(id: string): Promise<{ blueprint: Blueprint }> {
    // IDs can be:
    // - bp_xxx (standard blueprint IDs)
    // - usr_xxx (legacy prefix, still supported)
    // - plain ID (needs bp_ prefix for v1 API)
    
    // Ensure bp_ prefix for v1 API (supports both bp_ and usr_ on server)
    let apiId = id;
    if (!id.startsWith("bp_") && !id.startsWith("usr_")) {
      apiId = `bp_${id}`;
    }
    return this.request<{ blueprint: Blueprint }>(`/api/v1/blueprints/${encodeURIComponent(apiId)}`);
  }

  async searchBlueprints(query: string, limit: number = 20): Promise<SearchResponse> {
    const params = new URLSearchParams({
      q: query,
      limit: limit.toString(),
    });
    return this.request<SearchResponse>(`/api/blueprints?${params}`);
  }

  async createBlueprint(data: {
    name: string;
    description: string;
    content: string;
    visibility: "PRIVATE" | "TEAM" | "PUBLIC";
    tags?: string[];
    type?: string; // Blueprint type (AGENTS_MD, CURSOR_COMMAND, CLAUDE_COMMAND, etc.)
    // Hierarchy fields for monorepo AGENTS.md support
    hierarchy_id?: string | null;
    parent_id?: string | null;
    repository_path?: string | null;
    sensitive_data_acknowledged?: boolean; // Publish PUBLIC content the server flagged as possible secrets
  }): Promise<{ blueprint: Blueprint }> {
    // Base64-encode content to bypass WAF false positives on markdown/code blocks
    const payload = { ...data, content: undefined, content_base64: Buffer.from(data.content).toString("base64") };
    return this.request<{ blueprint: Blueprint }>("/api/v1/blueprints", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  async updateBlueprint(
    id: string,
    data: {
      name?: string;
      description?: string;
      content?: string;
      visibility?: "PRIVATE" | "TEAM" | "PUBLIC";
      tags?: string[];
      expected_checksum?: string; // For optimistic locking
      sensitive_data_acknowledged?: boolean; // Publish PUBLIC content the server flagged as possible secrets
    }
  ): Promise<{ blueprint: Blueprint }> {
    const apiId = id.startsWith("bp_") ? id : `bp_${id}`;
    // Base64-encode content to bypass WAF false positives on markdown/code blocks
    const payload = data.content
      ? { ...data, content: undefined, content_base64: Buffer.from(data.content).toString("base64") }
      : data;
    return this.request<{ blueprint: Blueprint }>(`/api/v1/blueprints/${encodeURIComponent(apiId)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  }

  // Hierarchy endpoints
  async listHierarchies(options: {
    limit?: number;
    offset?: number;
  } = {}): Promise<HierarchiesResponse> {
    const params = new URLSearchParams();
    if (options.limit) params.set("limit", options.limit.toString());
    if (options.offset) params.set("offset", options.offset.toString());

    const query = params.toString();
    return this.request<HierarchiesResponse>(
      `/api/v1/hierarchies${query ? `?${query}` : ""}`
    );
  }

  async listAllHierarchies(): Promise<Hierarchy[]> {
    const all: Hierarchy[] = [];
    const limit = 50;
    for (let offset = 0; ; offset += limit) {
      const page = await this.listHierarchies({ limit, offset });
      all.push(...page.hierarchies);
      if (!page.has_more || page.hierarchies.length === 0) return all;
    }
  }

  /**
   * A hierarchy and its blueprints. With includeContent the server returns each
   * blueprint's content in the list; a server older than that leaves it out.
   */
  async getHierarchy(
    id: string,
    { includeContent = false }: { includeContent?: boolean } = {}
  ): Promise<{ hierarchy: Hierarchy; blueprints: Blueprint[]; tree: BlueprintTreeNode[]; total_blueprints: number }> {
    // Ensure ha_ prefix for hierarchy IDs
    let apiId = id;
    if (!id.startsWith("ha_")) {
      apiId = `ha_${id}`;
    }
    const query = includeContent ? "?include=content" : "";
    return this.request<{ hierarchy: Hierarchy; blueprints: Blueprint[]; tree: BlueprintTreeNode[]; total_blueprints: number }>(`/api/v1/hierarchies/${encodeURIComponent(apiId)}${query}`);
  }

  async createHierarchy(data: {
    name: string;
    repository_root: string;
    description?: string;
  }): Promise<{ hierarchy: Hierarchy }> {
    return this.request<{ hierarchy: Hierarchy }>("/api/v1/hierarchies", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async deleteHierarchy(id: string): Promise<{ success: boolean; message: string }> {
    const apiId = id.startsWith("ha_") ? id : `ha_${id}`;
    return this.request<{ success: boolean; message: string }>(`/api/v1/hierarchies/${encodeURIComponent(apiId)}`, {
      method: "DELETE",
    });
  }

  // User preferences endpoints
  async saveWizardPreferences(data: {
    commands?: Record<string, string | string[]>;
    codeStyle?: {
      naming?: string;
      errorHandling?: string;
      loggingConventions?: string;
      loggingConventionsOther?: string;
      notes?: string;
    };
    boundaries?: {
      always?: string[];
      never?: string[];
      ask?: string[];
    };
    testing?: {
      levels?: string[];
      frameworks?: string[];
      coverage?: number;
      notes?: string;
    };
  }): Promise<{ saved: number }> {
    // Convert structured data to the array format expected by the API
    const preferences: Array<{ category: string; key: string; value: string; isDefault?: boolean }> = [];

    // Commands
    if (data.commands) {
      for (const [key, value] of Object.entries(data.commands)) {
        const strValue = Array.isArray(value) ? value.join(", ") : value;
        if (strValue) {
          preferences.push({ category: "commands", key, value: strValue, isDefault: true });
        }
      }
    }

    // Code style
    if (data.codeStyle) {
      if (data.codeStyle.naming) {
        preferences.push({ category: "code_style", key: "naming", value: data.codeStyle.naming, isDefault: true });
      }
      if (data.codeStyle.errorHandling) {
        preferences.push({ category: "code_style", key: "errorHandling", value: data.codeStyle.errorHandling, isDefault: true });
      }
      if (data.codeStyle.loggingConventions) {
        preferences.push({ category: "code_style", key: "loggingConventions", value: data.codeStyle.loggingConventions, isDefault: true });
      }
      if (data.codeStyle.loggingConventionsOther) {
        preferences.push({ category: "code_style", key: "loggingConventionsOther", value: data.codeStyle.loggingConventionsOther, isDefault: true });
      }
      if (data.codeStyle.notes) {
        preferences.push({ category: "code_style", key: "notes", value: data.codeStyle.notes, isDefault: true });
      }
    }

    // Boundaries
    if (data.boundaries) {
      if (data.boundaries.always?.length) {
        preferences.push({ category: "boundaries", key: "always", value: JSON.stringify(data.boundaries.always), isDefault: true });
      }
      if (data.boundaries.never?.length) {
        preferences.push({ category: "boundaries", key: "never", value: JSON.stringify(data.boundaries.never), isDefault: true });
      }
      if (data.boundaries.ask?.length) {
        preferences.push({ category: "boundaries", key: "ask", value: JSON.stringify(data.boundaries.ask), isDefault: true });
      }
    }

    // Testing
    if (data.testing) {
      if (data.testing.levels?.length) {
        preferences.push({ category: "testing", key: "levels", value: JSON.stringify(data.testing.levels), isDefault: true });
      }
      if (data.testing.frameworks?.length) {
        preferences.push({ category: "testing", key: "frameworks", value: JSON.stringify(data.testing.frameworks), isDefault: true });
      }
      if (data.testing.coverage !== undefined) {
        preferences.push({ category: "testing", key: "coverage", value: String(data.testing.coverage), isDefault: true });
      }
      if (data.testing.notes) {
        preferences.push({ category: "testing", key: "notes", value: data.testing.notes, isDefault: true });
      }
    }

    if (preferences.length === 0) {
      return { saved: 0 };
    }

    return this.request<{ saved: number }>("/api/user/wizard-preferences", {
      method: "POST",
      body: JSON.stringify(preferences),
    });
  }
}

export class ApiRequestError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public response: ApiError
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

export const api = new ApiClient();


