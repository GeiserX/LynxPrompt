import { Lexer, Tokenizer, type Token, type TokensList } from "marked";

// Takes Markdown apart within a bound. `marked` needs time that grows with the
// square of some texts, and a file can be made to be such a text. So the work is
// counted before it is done: the same text always ends in the same way, on the
// server and in the browser.

/** Longer files are shown as their source. */
export const MOST_CHARACTERS = 50_000;
const MOST_TOKENS = 8_000;
const MOST_DEPTH = 24;
/** Characters that the passes over blocks and over lines may look at. */
const MOST_BLOCK_WORK = 1_500_000;
const MOST_RUN_WORK = 10_000_000;
const MOST_INLINE_WORK = 160_000;

class TooMuch extends Error {}

const RUN_END = /\n(?:[ \t]*\n| {0,3}#{1,6}[ \t\n])/;
/** For every block, some rules look for its end in all lines up to the next empty one. */
const runLength = (text: string) => { const at = text.search(RUN_END); return at < 0 ? text.length : at; };

/** What a pass over one run of text can cost: its marks look for their partner in all that follows. */
const inlineWork = (text: string) => text.length / 4 + (text.match(/[*_~`[\]<]+/g)?.length ?? 0) * text.length / 8;

class Counted extends Tokenizer {
  private runs = MOST_RUN_WORK;
  /** The first rule that is tried for every block. */
  override space(text: string) {
    if ((this.runs -= runLength(text)) < 0) throw new TooMuch();
    return super.space(text);
  }
}

class Bounded extends Lexer {
  private depth = 0;
  private blocks = MOST_BLOCK_WORK;
  private inlines = MOST_INLINE_WORK;
  private count = 0;

  private inside<T>(tokens: Token[], work: () => T): T {
    if (++this.depth > MOST_DEPTH) throw new TooMuch();
    const before = tokens.length;
    const done = work();
    this.depth--;
    if ((this.count += tokens.length - before) > MOST_TOKENS) throw new TooMuch();
    return done;
  }
  override blockTokens(text: string, tokens?: Token[], last?: boolean): Token[];
  override blockTokens(text: string, tokens?: TokensList, last?: boolean): TokensList;
  override blockTokens(text: string, tokens: Token[] = [], last?: boolean): Token[] {
    if ((this.blocks -= text.length) < 0) throw new TooMuch();
    return this.inside(tokens, () => super.blockTokens(text, tokens, last));
  }
  override inlineTokens(text: string, tokens: Token[] = []): Token[] {
    if ((this.inlines -= inlineWork(text)) < 0) throw new TooMuch();
    return this.inside(tokens, () => super.inlineTokens(text, tokens));
  }
}

/** Null when the text would cost too much, or when `marked` gives up on it. */
export function tokensOf(text: string): TokensList | null {
  if (text.length > MOST_CHARACTERS) return null;
  try {
    return new Bounded({ gfm: true, tokenizer: new Counted() }).lex(text);
  } catch {
    return null;
  }
}
