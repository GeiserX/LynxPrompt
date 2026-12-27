import type { ItemSummary } from "@/lib/types";
import { count } from "@/lib/format";
import { KindMark, Name, Shown, Size, When } from "./text";

/** One line of a list of items. */
export function ItemRow({ item, now, from, children }: { item: ItemSummary; now: number; /** The name of its collection, where that is not clear. */ from?: string; children?: React.ReactNode }) {
  return (
    <li>
      {children}
      <div>
        <a className="title" href={`/c/${item.collectionId}/${item.id}`}><Name>{item.name}</Name></a><KindMark kind={item.kind} />
      </div>
      <div className="side">
        {from && <>in <Name>{from}</Name> · </>}{count(item.fileCount, "file")} · <Size>{item.size}</Size> · <When at={item.updatedAt} now={now} />
      </div>
      {item.description && <p className="about"><Shown>{item.description}</Shown></p>}
    </li>
  );
}
