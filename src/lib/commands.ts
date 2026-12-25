// Every command that a page shows, in one place.

const HOSTED = "https://lynxprompt.com";

/** Another server than the hosted one is named in front of the command. */
const run = (origin: string, rest: string, front = "") => `${origin === HOSTED ? "" : `LYNXPROMPT_API_URL=${origin} `}${front}npx lynxprompt ${rest}`;

export const login = (origin: string) => run(origin, "login");
export const pull = (origin: string, id: string, everywhere = false) => run(origin, `pull ${id}${everywhere ? " -g" : ""}`);
/** For somebody without an account. `$LYNXPROMPT_TOKEN` holds the part of the read link after #. */
export const pullWithLink = (origin: string, id: string, secret: string) => run(origin, `pull ${id}`, `LYNXPROMPT_TOKEN=${secret} `);
