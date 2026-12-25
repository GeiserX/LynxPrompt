import { createServer, type AddressInfo } from "node:net";

export type Mail = { to: string; raw: string; text: string };

/** A mail server that takes everything and keeps it. */
export async function mailbox(port = 0) {
  const mails: Mail[] = [];
  const server = createServer((socket) => {
    let to = "";
    let data: string | null = null;
    let line = "";
    socket.on("error", () => {});
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      for (const char of chunk.toString("latin1")) {
        line += char;
        if (!line.endsWith("\r\n")) continue;
        const said = line;
        line = "";
        if (data !== null) {
          if (said !== ".\r\n") { data += said; continue; }
          const decode = (s: string) => Buffer.from(s.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
          mails.push({ to, raw: decode(data), text: decode(data.split(/Content-Type: text\/plain[^]*?\r\n\r\n/)[1]?.split("\r\n--")[0] ?? "") });
          data = null;
          socket.write("250 ok\r\n");
        } else if (/^RCPT TO:<(.*)>/i.test(said)) { to = /<(.*)>/.exec(said)![1]; socket.write("250 ok\r\n"); }
        else if (/^DATA/i.test(said)) { data = ""; socket.write("354 go\r\n"); }
        else if (/^QUIT/i.test(said)) socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  return {
    port: (server.address() as AddressInfo).port,
    mails,
    /** The link in the newest mail to this address. */
    link: (to: string) => /https?:\/\/\S+/.exec(mails.findLast((m) => m.to === to)?.text ?? "")?.[0],
    close: () => new Promise((done) => server.close(done)),
  };
}
