import { z } from "zod";
import { LIMITS } from "../../../packages/core/src";
import { getClientIP } from "@/lib/client-ip";
import { clearedCookie, type Who } from "../access";
import * as accounts from "../accounts";
import * as admin from "../admin";
import * as cli from "../cli-logins";
import * as collections from "../collections";
import { exportMe, plainName } from "../export";
import * as items from "../items";
import { limitRate } from "../rate";
import type { Runtime } from "../runtime";
import * as tokens from "../tokens";
import * as is from "./input";

// Every operation of spec/openapi.yaml: its address, the shape of its request
// and the call that answers it. No rule about access stands here.

type Ask<P, Q, B> = { rt: Runtime; who: Who; request: Request; params: P; query: Q; body: B; archive?: Uint8Array };
export type Operation = {
  id: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  /** Takes requests without a credential. All others answer `sign_in_required` before they read a row. */
  anonymous?: true;
  /** Has no session to protect, so a request may come without `Origin`. */
  fromTerminal?: true;
  /** A page links to it, so the account that is meant can stand in the address, and a session has to name it. */
  download?: true;
  params: z.ZodType;
  query: z.ZodType;
  body?: z.ZodType;
  /** The body is an upload. Says whether this one needs an archive, from `meta` as it was sent. */
  upload?: (meta: any) => boolean;
  run(ask: Ask<any, any, any>): Promise<Response>;
};

const none = z.strictObject({});
function operation<P extends z.ZodType = typeof none, Q extends z.ZodType = typeof none, B extends z.ZodType = z.ZodUndefined>(
  id: string, at: `${Operation["method"]} /${string}`,
  shape: { anonymous?: true; fromTerminal?: true; download?: true; params?: P; query?: Q; body?: B; upload?: Operation["upload"] },
  run: (ask: Ask<z.output<P>, z.output<Q>, z.output<B>>) => Promise<Response>
): Operation {
  const [method, path] = at.split(" ") as [Operation["method"], string];
  return { id, method, path, ...shape, params: shape.params ?? none, query: shape.query ?? none, run };
}

const ok = async (value: Promise<unknown>, status = 200) => Response.json(await value, { status });
const done = async (work: Promise<unknown>, headers?: Record<string, string>) => {
  await work;
  return new Response(null, { status: 204, headers });
};
/** The name of the download. A header holds ASCII only, so any other name stands beside one that every client can read (RFC 6266). */
const fileName = (item: { id: string; name: string }, version: number) => {
  const [name, plain] = [`${plainName(item.name) || item.id}-${version}.zip`, `${item.id}-${version}.zip`];
  return /^[\w.-]+$/.test(name) ? `filename="${name}"` : `filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};
const zip = (body: BodyInit, file: string, more: Record<string, string> = {}) =>
  new Response(body, {
    headers: {
      "Content-Type": "application/zip", "Content-Disposition": `attachment; ${file}`,
      "Content-Security-Policy": "default-src 'none'; sandbox", ...more,
    },
  });

const collectionId = z.strictObject({ collectionId: is.id });
/** `checkAccount` has compared it by then. */
const forAccount = { forAccount: z.string().optional() };
const itemId = z.strictObject({ itemId: is.id });
const oneVersion = z.strictObject({ itemId: is.id, number: is.versionInPath });
const loginId = z.strictObject({ loginId: is.id });
const texts = { description: is.description.optional(), repositoryRoot: is.repositoryRoot.optional() };
const based = { baseVersion: is.version, baseCollectionId: is.id };
const newContent = { note: is.note.optional(), publicReviewed: z.boolean().default(false) };
const life = is.days.default(LIMITS.tokenDaysDefault);

// Rules between fields. They run beside the ones of each field, so any value can be missing or wrong here.
/** A collection is named exactly when the scope says so. */
const scoped = (v: { scope?: unknown; collectionId?: unknown }, ctx: z.RefinementCtx) => {
  if (v.scope === (v.collectionId === undefined ? "collection" : "all")) ctx.addIssue({ code: "custom", path: ["collectionId"] });
};
const scope = { scope: z.enum(["all", "collection"]), collectionId: is.id.optional() };
const machineRole = z.enum(["read", "write"]);
const noPathForSkill = (v: { kind?: unknown; repositoryPath?: unknown }, ctx: z.RefinementCtx) => {
  if (v.kind === "skill" && v.repositoryPath !== undefined) ctx.addIssue({ code: "custom", path: ["repositoryPath"] });
};
const eachOnce = ({ items }: { items?: unknown }, ctx: z.RefinementCtx) => {
  const seen = new Set<string>();
  (Array.isArray(items) ? items : []).forEach((item, i) => {
    if (seen.has(item?.itemId)) ctx.addIssue({ code: "custom", path: ["items", i, "itemId"] });
    if (typeof item?.itemId === "string") seen.add(item.itemId);
  });
};
const listOf = <T extends z.ZodType>(item: T, limit: "itemsPerUser" | "filesPerVersion") =>
  z.array(item).refine((v) => v.length <= LIMITS[limit], { params: { limit }, abort: true });
/** Every item with the state that a person has seen. */
const reviewed = listOf(z.strictObject({ itemId: is.id, version: is.version, updatedAt: is.time.transform((time) => time.toISOString()) }), "itemsPerUser");

export const OPERATIONS: Operation[] = [
  // ---- account
  operation("getMe", "GET /me", {}, ({ rt, who }) => ok(accounts.getMe(rt, who))),
  operation("updateMe", "PATCH /me", { body: z.strictObject({ name: is.name }) }, ({ rt, who, body }) => ok(accounts.updateMe(rt, who, body.name))),
  operation("deleteMe", "POST /me/delete", { body: z.strictObject({ confirm: z.string() }) }, ({ rt, who, body }) =>
    done(accounts.deleteMe(rt, who, body.confirm), clearedCookie())),
  operation("exportMe", "GET /me/export", { download: true, query: z.strictObject({ versions: z.enum(["all", "current"]).default("all"), ...forAccount }) }, async ({ rt, who, query }) =>
    zip(exportMe(rt, who, query.versions), 'filename="lynxprompt-export.zip"')),
  operation("signOutEverywhere", "DELETE /me/sessions", {}, ({ rt, who }) => done(accounts.signOutEverywhere(rt, who), clearedCookie())),

  // ---- tokens
  operation("listTokens", "GET /tokens", { query: z.strictObject({ live: is.fromText.boolean.default(false), ...is.paging }) }, ({ rt, who, query: { live, ...paging } }) =>
    ok(tokens.listTokens(rt, who, live, paging))),
  operation(
    "createToken", "POST /tokens",
    {
      body: z
        .strictObject({ name: is.name, role: z.enum(["read", "write", "read_link"]), ...scope, expiresInDays: life })
        .superRefine(scoped, is.always)
        .superRefine((v, ctx) => { if (v.role === "read_link" && v.scope === "all") ctx.addIssue({ code: "custom", path: ["scope"] }); }, is.always),
    },
    ({ rt, who, body }) => ok(tokens.createToken(rt, who, body), 201)
  ),
  operation("revokeToken", "DELETE /tokens/{tokenId}", { params: z.strictObject({ tokenId: is.id }) }, ({ rt, who, params }) => done(tokens.revokeToken(rt, who, params.tokenId))),
  operation("revokeThisToken", "DELETE /token", {}, ({ rt, who }) => done(tokens.revokeThisToken(rt, who))),

  // ---- CLI login
  operation(
    "startCliLogin", "POST /cli/logins",
    {
      anonymous: true, fromTerminal: true,
      body: z.strictObject({ codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/), machine: is.name, role: machineRole, ...scope, expiresInDays: life }).superRefine(scoped, is.always),
    },
    ({ rt, who, request, body }) => {
      const address = getClientIP(request);
      limitRate("cliLoginsPerMinute", { address });
      return ok(cli.startCliLogin(rt, who, address, body), 201);
    }
  ),
  operation("getCliLogin", "GET /cli/logins/{loginId}", { params: loginId }, ({ rt, who, params }) => ok(cli.getCliLogin(rt, who, params.loginId))),
  operation(
    "approveCliLogin", "POST /cli/logins/{loginId}/approve",
    { params: loginId, body: z.strictObject({ code: z.string(), name: is.name.optional(), role: machineRole, ...scope, expiresInDays: is.days }).superRefine(scoped, is.always) },
    ({ rt, who, params, body }) => done(cli.approveCliLogin(rt, who, params.loginId, body))
  ),
  operation("denyCliLogin", "POST /cli/logins/{loginId}/deny", { params: loginId }, ({ rt, who, params }) => done(cli.denyCliLogin(rt, who, params.loginId))),
  operation(
    "collectCliLogin", "POST /cli/logins/{loginId}/token",
    { anonymous: true, fromTerminal: true, params: loginId, body: z.strictObject({ codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/) }) },
    async ({ rt, who, params, body }) => {
      const result = await cli.collectCliLogin(rt, who, params.loginId, body.codeVerifier);
      return result.pending ? Response.json(result.pending, { status: 202 }) : Response.json(result);
    }
  ),

  // ---- collections
  operation("listCollections", "GET /collections", { query: z.strictObject(is.paging) }, ({ rt, who, query }) => ok(collections.listCollections(rt, who, query))),
  operation("createCollection", "POST /collections", { body: z.strictObject({ name: is.name, ...texts }) }, ({ rt, who, body }) => ok(collections.createCollection(rt, who, body), 201)),
  operation("getCollection", "GET /collections/{collectionId}", { anonymous: true, params: collectionId }, ({ rt, who, params }) => ok(collections.getCollection(rt, who, params.collectionId))),
  operation("updateCollection", "PATCH /collections/{collectionId}", { params: collectionId, body: z.strictObject({ baseUpdatedAt: is.time, name: is.name.optional(), ...texts }) }, ({ rt, who, params, body }) =>
    ok(collections.updateCollection(rt, who, params.collectionId, body))),
  operation("deleteCollection", "DELETE /collections/{collectionId}", { params: collectionId, query: z.strictObject({ baseUpdatedAt: is.time }) }, ({ rt, who, params, query }) =>
    done(collections.deleteCollection(rt, who, params.collectionId, query.baseUpdatedAt))),
  operation(
    "publishCollection", "POST /collections/{collectionId}/publish",
    { params: collectionId, body: z.strictObject({ baseUpdatedAt: is.time, reviewed }) },
    ({ rt, who, params, body }) => ok(collections.publishCollection(rt, who, params.collectionId, body.baseUpdatedAt, body.reviewed))
  ),
  operation("unpublishCollection", "POST /collections/{collectionId}/unpublish", { params: collectionId, body: z.strictObject({ baseUpdatedAt: is.time }) }, ({ rt, who, params, body }) =>
    ok(collections.unpublishCollection(rt, who, params.collectionId, body.baseUpdatedAt))),

  // ---- items
  operation(
    "listItems", "GET /items",
    { anonymous: true, query: z.strictObject({ collection: is.id.optional(), kind: is.kind.optional(), q: is.search.optional(), sort: z.enum(["updated", "name"]).default("updated"), ...is.paging }) },
    ({ rt, who, query: { limit, cursor, ...filter } }) => ok(items.listItems(rt, who, filter, { limit, cursor }))
  ),
  operation(
    "createItem", "POST /items",
    {
      upload: () => true,
      body: z
        .strictObject({ collectionId: is.id, kind: is.kind, name: is.name.optional(), description: is.description.optional(), repositoryPath: is.repositoryPath.optional(), ...newContent })
        .superRefine(noPathForSkill, is.always),
    },
    ({ rt, who, body, archive }) => ok(items.createItem(rt, who, body, archive!), 201)
  ),
  operation(
    "moveItems", "POST /items/move",
    {
      body: z
        .strictObject({
          items: listOf(z.strictObject({ itemId: is.id, ...based }), "itemsPerUser").refine((v) => v.length > 0),
          toCollectionId: is.id, reviewed: reviewed.optional(),
        })
        .superRefine(eachOnce, is.always),
    },
    ({ rt, who, body }) => ok(items.moveItems(rt, who, body))
  ),
  operation("getItem", "GET /items/{itemId}", { anonymous: true, params: itemId }, ({ rt, who, params }) => ok(items.getItem(rt, who, params.itemId))),
  operation(
    "updateItem", "PATCH /items/{itemId}",
    { params: itemId, body: z.strictObject({ baseUpdatedAt: is.time, baseVisibility: z.enum(["private", "public"]).optional(), name: is.name.optional(), description: is.description.optional(), repositoryPath: is.repositoryPath.optional() }) },
    ({ rt, who, params, body }) => ok(items.updateItem(rt, who, params.itemId, body))
  ),
  operation("deleteItem", "DELETE /items/{itemId}", { params: itemId, query: z.strictObject({ baseVersion: is.fromText.number(is.version), baseCollectionId: is.id }) }, ({ rt, who, params, query }) =>
    done(items.deleteItem(rt, who, params.itemId, query))),
  operation("downloadItem", "GET /items/{itemId}/archive", { anonymous: true, download: true, params: itemId, query: z.strictObject(forAccount) }, async ({ rt, who, params }) => {
    const { zip: bytes, version, name } = await items.downloadItem(rt, who, params.itemId);
    return zip(new Uint8Array(bytes), fileName({ id: params.itemId, name }, version), { "X-Item-Version": String(version) });
  }),
  operation("reviewItem", "GET /items/{itemId}/review", { params: itemId }, ({ rt, who, params }) => ok(items.reviewItem(rt, who, params.itemId))),

  // ---- versions
  operation(
    "saveVersion", "POST /items/{itemId}/versions",
    { upload: (meta) => (meta?.deleted ?? []).length === 0, params: itemId, body: z.strictObject({ ...based, deleted: listOf(z.string(), "filesPerVersion").default([]), ...newContent }) },
    async ({ rt, who, params, body, archive }) => saved(await items.saveVersion(rt, who, params.itemId, body, archive))
  ),
  operation("listVersions", "GET /items/{itemId}/versions", { params: itemId, query: z.strictObject(is.paging) }, ({ rt, who, params, query }) => ok(items.listVersions(rt, who, params.itemId, query))),
  operation("getVersion", "GET /items/{itemId}/versions/{number}", { params: oneVersion }, ({ rt, who, params }) => ok(items.getVersion(rt, who, params.itemId, params.number))),
  operation("deleteVersion", "DELETE /items/{itemId}/versions/{number}", { params: oneVersion, query: z.strictObject({ baseVersion: is.fromText.number(is.version) }) }, ({ rt, who, params, query }) =>
    done(items.deleteVersion(rt, who, params.itemId, params.number, query))),
  operation("downloadVersion", "GET /items/{itemId}/versions/{number}/archive", { params: oneVersion }, async ({ rt, who, params }) => {
    const { zip: bytes, name } = await items.namedVersion(rt, who, params.itemId, params.number);
    return zip(new Uint8Array(bytes), fileName({ id: params.itemId, name }, params.number));
  }),
  operation("restoreVersion", "POST /items/{itemId}/versions/{number}/restore", { params: oneVersion, body: z.strictObject({ ...based, ...newContent }) }, async ({ rt, who, params, body }) =>
    saved(await items.restoreVersion(rt, who, params.itemId, params.number, body))),

  // ---- public
  operation("searchPublic", "GET /public/items", { anonymous: true, query: z.strictObject({ q: is.search.optional(), kind: is.kind.optional(), ...is.paging }) }, ({ rt, query: { limit, cursor, ...filter } }) =>
    ok(items.searchPublic(rt, filter, { limit, cursor }))),

  // ---- admin
  operation("adminListUsers", "GET /admin/users", { query: z.strictObject({ q: is.search.optional(), ...is.paging }) }, ({ rt, who, query: { q, ...paging } }) => ok(admin.listUsers(rt, who, q, paging))),
  operation("adminUpdateUser", "PATCH /admin/users/{userId}", { params: z.strictObject({ userId: is.id }), body: z.strictObject({ canPublish: z.boolean() }) }, ({ rt, who, params, body }) =>
    ok(admin.setCanPublish(rt, who, params.userId, body.canPublish))),
  operation("adminGetSettings", "GET /admin/settings", {}, ({ rt, who }) => ok(admin.getSettings(rt, who))),
  operation("adminUpdateSettings", "PATCH /admin/settings", { body: z.strictObject({ signupOpen: z.boolean() }) }, ({ rt, who, body }) => ok(admin.updateSettings(rt, who, body.signupOpen))),
];

const saved = (result: { created: boolean }) => Response.json(result, { status: result.created ? 201 : 200 });
