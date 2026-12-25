import chalk from "chalk";
import { createSpinner } from "../utils/spinner.js";
import { createHash, randomBytes } from "node:crypto";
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

  const spinner = createSpinner("Initializing authentication...").start();

  try {
    // Initialize CLI session. The verifier stays in this process; the server
    // only sees its hash until we poll.
    const verifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(verifier).digest("base64url");
    const session = await api.initCliSession(codeChallenge);
    spinner.stop();
    let authUrl: string;
    try {
      authUrl = signInUrl(session.auth_url, getApiUrl());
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
        const result = await api.pollCliSession(session.session_id, verifier);

        if (result.status === "completed" && result.token && result.user) {
          pollSpinner.succeed("Authentication successful!");
          
          // Store credentials
          setToken(result.token);
          setUser(result.user);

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
 * the server this login is for.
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
  return new URL(authUrl).href;
}

export async function tryOpenBrowser(url: string): Promise<boolean> {
  try {
    // Dynamic import for open package
    const { default: open } = await import("open");
    await open(url);
    return true;
  } catch {
    // If open package is not available or fails, try the system's opener,
    // started directly so no shell reads the address
    const { execFile } = await import("child_process");
    const [command, args] =
      process.platform === "darwin"
        ? ["open", [url]]
        : process.platform === "win32"
          ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
          : ["xdg-open", [url]];
    return new Promise((resolve) => {
      execFile(command as string, args as string[], (error) => resolve(!error));
    });
  }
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




