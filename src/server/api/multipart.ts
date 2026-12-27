/** The parameters of a header value: `; name="a"; filename=b`. */
function parameters(value: string): Map<string, string> {
  const found = value.matchAll(/;\s*([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s;"]+))/g);
  return new Map([...found].map(([, name, quoted, word]) => [name.toLowerCase(), quoted ?? word]));
}

/** RFC 2046 allows no longer one, and the time to look for one grows with its length times the body. */
const LONGEST_BOUNDARY = 70;

/**
 * The parts of a `multipart/form-data` body by name, as the bytes that were
 * sent, or null when the body is no such thing.
 *
 * The parser of the platform reads a part without a file name as text, and a
 * zip does not survive that. This one knows only what the contract needs: parts
 * with a name. It copies nothing, each part is a view of `body`. What stands
 * before the first boundary is no part, and is skipped.
 */
export function partsOf(body: Buffer, contentType: string): [name: string, data: Buffer][] | null {
  const boundary = parameters(contentType).get("boundary");
  if (!boundary || boundary.length > LONGEST_BOUNDARY) return null;
  // A boundary stands after a line end that is not part of the data, or at the very start
  const next = Buffer.from(`\r\n--${boundary}`);
  const first = body.subarray(0, next.length - 2).equals(next.subarray(2)) ? -2 : body.indexOf(next);
  if (first === -1) return null;
  const parts: [string, Buffer][] = [];
  for (let at = first + next.length; ; ) {
    if (body.toString("latin1", at, at + 2) === "--") return parts;
    while (body[at] === 0x20 || body[at] === 0x09) at++;
    const headEnd = body.indexOf("\r\n\r\n", at);
    const dataEnd = body.indexOf(next, headEnd + 4);
    if (body.toString("latin1", at, at + 2) !== "\r\n" || headEnd < 0 || dataEnd < 0) return null;
    const name = parameters(/^content-disposition:\s*form-data(;.*)$/im.exec(body.toString("utf8", at, headEnd))?.[1] ?? "").get("name");
    if (name === undefined) return null;
    parts.push([name, body.subarray(headEnd + 4, dataEnd)]);
    at = dataEnd + next.length;
  }
}
