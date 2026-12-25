// Every command that a page shows, in one place.

const HOSTED = "https://lynxprompt.com";

/** Another server than the hosted one is named: a login keeps it, and before that it stands in front of the command. */
const named = (origin: string) => (origin === HOSTED ? "" : `LYNXPROMPT_API_URL=${origin} `);

export const login = (origin: string) => `npx lynxprompt login${origin === HOSTED ? "" : ` --server ${origin}`}`;
export const pull = (origin: string, id: string, everywhere = false) => `${named(origin)}npx lynxprompt pull ${id}${everywhere ? " -g" : ""}`;
/** For somebody without an account. The client takes a token only together with the address of its server. */
export const pullWithLink = (origin: string, id: string, secret: string) => `LYNXPROMPT_API_URL=${origin} LYNXPROMPT_TOKEN=${secret} npx lynxprompt pull ${id}`;
