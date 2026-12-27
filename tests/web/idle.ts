import { NEW, Session } from "@/lib/drafts";

/**
 * Waits until the page for new items has read what the browser keeps for it. It reads three times, one after
 * the other. A test that ends before that leaves it to go on without a window, and that fails the whole run.
 */
export async function idle(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Session("idle", NEW).others();
}
