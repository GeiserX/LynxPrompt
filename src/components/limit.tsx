/** Below a field: a text that is too long stays as it is, and the person shortens it. The server counts in the same way and refuses it. */
export const Limit = ({ of, max }: { of: string; max: number }) => {
  const length = [...of.trim()].length;
  // Read out once, and not again with every key
  return length > max && <p className="hint" role="alert">This is too long. At most {max} characters fit.<span aria-hidden="true"> Now there are {length}.</span></p>;
};
