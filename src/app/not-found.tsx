import { Shell } from "@/components/shell";
import { visitor } from "@/server/web";

export default async function NotFound() {
  const { me } = await visitor();
  return (
    <Shell title="Nothing here" size="narrow">
      <h1>Nothing here</h1>
      <p>This page does not exist, or it is private and you may not see it. Both look the same on purpose.</p>
      <p>{me ? <a href="/library">Go to your library</a> : <><a href="/signin">Sign in</a> if it is yours, or look at what is <a href="/public">public</a>.</>}</p>
    </Shell>
  );
}
