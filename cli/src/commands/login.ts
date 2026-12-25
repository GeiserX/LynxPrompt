import chalk from "chalk";
import { createSpinner } from "../utils/spinner.js";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { release } from "node:os";
import { api, ApiRequestError } from "../api.js";
import { setToken, setUser, isAuthenticated, getApiUrl } from "../config.js";
import { isSameServer } from "../utils/server-origin.js";

export async function loginCommand(): Promise<void> {
  if (isAuthenticated()) {
    console.log(
      chalk.yellow(
        "You are already logged in. Use 'lynxprompt logout' first to switch accounts."
      )
    );
    return;
  }

  // The whole login is with this server, also when the saved URL changes meanwhile
  const apiUrl = getApiUrl();
  const spinner = createSpinner("Initializing authentication...").start();

  try {
    // Initialize CLI session. The verifier stays in this process; the server
    // only sees its hash until we poll.
    const verifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(verifier).digest("base64url");
    const session = await api.initCliSession(codeChallenge, apiUrl);
    spinner.stop();
    let authUrl: string;
    try {
      authUrl = signInUrl(session.auth_url, apiUrl);
    } catch (error) {
      console.error(chalk.red(`✗ ${(error as Error).message}`));
      return process.exit(1);
    }

    console.log();
    console.log(chalk.cyan("🔐 Opening browser to authenticate..."));
    console.log(chalk.gray(`   ${authUrl}`));
    console.log();

    // Try to open the browser
    const openBrowser = await tryOpenBrowser(authUrl);
    if (!openBrowser) {
      console.log(
        chalk.yellow("Could not open browser automatically. Please open the URL above manually.")
      );
    }

    // Poll for completion
    const pollSpinner = createSpinner("Waiting for authentication...").start();
    
    const maxWaitTime = 5 * 60 * 1000; // 5 minutes
    const pollInterval = 2000; // 2 seconds
    const startTime = Date.now();

    while (Date.now() - startTime < maxWaitTime) {
      await sleep(pollInterval);

      try {
        const result = await api.pollCliSession(session.session_id, verifier, apiUrl);

        if (result.status === "completed" && result.token && result.user) {
          pollSpinner.succeed("Authentication successful!");
          
          // Store credentials
          setToken(result.token, apiUrl);
          setUser(result.user, apiUrl);

          // Show the welcome message
          displayWelcome(result.user);
          return;
        }

        if (result.status === "expired") {
          pollSpinner.fail("Authentication session expired. Please try again.");
          process.exit(1);
        }

        // status === "pending", continue polling
      } catch (error) {
        // Ignore polling errors, keep trying
      }
    }

    pollSpinner.fail("Authentication timed out. Please try again.");
    process.exit(1);
  } catch (error) {
    spinner.fail("Failed to initialize authentication");
    
    if (error instanceof ApiRequestError) {
      console.error(chalk.red(`Error: ${error.message}`));
      if (error.statusCode === 503) {
        console.error(chalk.gray("The server may be temporarily unavailable. Please try again later."));
      }
    } else {
      console.error(chalk.red("An unexpected error occurred."));
      console.error(chalk.gray("Make sure you have internet connectivity and try again."));
    }
    process.exit(1);
  }
}

/**
 * The sign-in address the server returned, or an error when it is not a page of
 * the server this login is for. Characters a shell or a terminal could read as
 * more than text are percent-encoded, which names the same page.
 */
export function signInUrl(authUrl: unknown, apiUrl: string): string {
  if (typeof authUrl !== "string" || !isSameServer(authUrl, apiUrl)) {
    let origin = "an invalid address";
    try {
      const parsed = new URL(String(authUrl));
      if (parsed.origin !== "null") origin = parsed.origin;
    } catch {
      // Not a URL
    }
    throw new Error(
      `The server's sign-in page is at ${origin}, but the CLI is set to ${apiUrl}. ` +
        "If that is your server's address, set it with 'lynxp config set-url <url>' and log in again."
    );
  }
  const url = new URL(authUrl);
  if (url.username || url.password) throw new Error("The server's sign-in address holds a user name or password.");
  return url.href.replace(/[^\w\-.~:/?#[\]@!&*+,=%]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
}

/**
 * Start the system's opener for a page. No shell reads the address, and there is
 * no wait for the browser to close. False when the caller has to print it: the
 * opener is missing or fails, or this is WSL, where only a Windows shell opens one.
 */
export async function tryOpenBrowser(url: string): Promise<boolean> {
  if (process.platform === "linux" && (process.env.WSL_DISTRO_NAME || /microsoft/i.test(release()))) return false;
  const [command, ...args] =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? // The full path, because Windows looks for a bare name in the current folder first
          [`${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\rundll32.exe`, "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url];
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    const wait = setTimeout(() => done(true), 3000); // Some openers run until the browser closes
    const done = (opened: boolean) => {
      clearTimeout(wait);
      resolve(opened);
    };
    child.on("error", () => done(false));
    child.on("exit", (code) => done(code === 0));
    child.unref();
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface UserInfo {
  id: string;
  email: string;
  name: string | null;
}

function displayWelcome(user: UserInfo): void {
  const name = user.name || user.email.split("@")[0];
  
  const W = 46;
  const b = chalk.bold;
  const pad = (s: string, len: number) => s + " ".repeat(Math.max(0, len - s.length));
  
  console.log();
  console.log(b("┌" + "─".repeat(W) + "┐"));
  console.log(b("│") + " ".repeat(W) + b("│"));
  console.log(b("│") + pad("   🐱 Welcome to LynxPrompt CLI!", W) + b("│"));
  console.log(b("│") + " ".repeat(W) + b("│"));
  console.log(b("│") + pad(`   User: ${name}`, W) + b("│"));
  console.log(b("│") + " ".repeat(W) + b("│"));
  console.log(b("└" + "─".repeat(W) + "┘"));
  console.log();
  
  console.log(chalk.bold("📋 Your CLI Capabilities:"));
  console.log();
  
  console.log(chalk.green("  ✓") + " " + chalk.white("lynxp wizard") + chalk.gray(" - Interactive config wizard"));
  console.log(chalk.green("  ✓") + " " + chalk.white("lynxp list") + chalk.gray(" - List your blueprints"));
  console.log(chalk.green("  ✓") + " " + chalk.white("lynxp pull <id>") + chalk.gray(" - Download blueprints"));
  console.log(chalk.green("  ✓") + " " + chalk.white("lynxp push") + chalk.gray(" - Upload blueprints to marketplace"));
  console.log(chalk.green("  ✓") + " " + chalk.white("lynxp link") + chalk.gray(" - Link project to blueprint"));
  console.log(chalk.green("  ✓") + " " + chalk.white("lynxp diff") + chalk.gray(" - Compare local vs cloud"));
  console.log(chalk.green("  ✓") + " " + chalk.white("lynxp whoami") + chalk.gray(" - Show account info"));
  console.log(chalk.green("  ✓") + " " + chalk.white("lynxp logout") + chalk.gray(" - Sign out of CLI"));
  
  console.log();
  console.log(chalk.gray("Token stored securely. Run ") + chalk.cyan("lynxp --help") + chalk.gray(" to see all commands."));
  console.log();
}




