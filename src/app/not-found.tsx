import { SignInHere } from "@/components/controls";
import { Shell } from "@/components/shell";
import { visitor } from "@/server/web";

export default async function NotFound() {
  const { me } = await visitor();
  return (
    <Shell title="Nothing here" size="narrow">
      <h1>Nothing here</h1>
      <p>This page does not exist, or it is private. We do not say which.</p>
      <p>{me ? <a href="/library">Go to your library</a> : <><SignInHere>Sign in</SignInHere> if it is yours, or look at what is <a href="/public">public</a>.</>}</p>
    </Shell>
  );
}
