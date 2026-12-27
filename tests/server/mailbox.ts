import { createServer, type AddressInfo, type Socket } from "node:net";
import { TLSSocket } from "node:tls";

export type Mail = { to: string; raw: string; text: string };

/** A mail server that takes everything and keeps it. It offers TLS only with a certificate, or with `refuses.STARTTLS`: what it then says to that command. With `unlisted` it says that without an offer. */
export async function mailbox(port = 0, tls?: { key: string; cert: string }, refuses: { EHLO?: string; STARTTLS?: string; unlisted?: boolean } = {}) {
  const mails: Mail[] = [];
  const said: string[] = [];
  const talk = (socket: Socket) => {
    let to = "";
    let data: string | null = null;
    let line = "";
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      for (const char of chunk.toString("latin1")) {
        line += char;
        if (!line.endsWith("\r\n")) continue;
        const text = line;
        line = "";
        if (data !== null) {
          if (text !== ".\r\n") { data += text; continue; }
          const decode = (s: string) => Buffer.from(s.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
          mails.push({ to, raw: decode(data), text: decode(data.split(/Content-Type: text\/plain[^]*?\r\n\r\n/)[1]?.split("\r\n--")[0] ?? "") });
          data = null;
          socket.write("250 ok\r\n");
          continue;
        }
        const secure = socket instanceof TLSSocket;
        said.push(`${secure ? "TLS " : ""}${text.trimEnd()}`);
        if (/^RCPT TO:<(.*)>/i.test(text)) { to = /<(.*)>/.exec(text)![1]; socket.write("250 ok\r\n"); }
        else if (/^DATA/i.test(text)) { data = ""; socket.write("354 go\r\n"); }
        else if (/^QUIT/i.test(text)) socket.end("221 bye\r\n");
        else if (/^EHLO/i.test(text) && refuses.EHLO) socket.write(`${refuses.EHLO}\r\n`);
        else if (/^EHLO/i.test(text)) socket.write(`250-test\r\n${(tls || (refuses.STARTTLS && !refuses.unlisted)) && !secure ? "250-STARTTLS\r\n" : ""}250 AUTH PLAIN\r\n`);
        else if (/^AUTH/i.test(text)) socket.write("235 ok\r\n");
        else if (/^STARTTLS/i.test(text)) {
          if (!tls) { socket.write(`${refuses.STARTTLS ?? "502 5.5.1 command not implemented"}\r\n`); continue; }
          socket.removeAllListeners("data");
          socket.write("220 go\r\n");
          return talk(new TLSSocket(socket, { isServer: true, ...tls }));
        }
        else socket.write("250 ok\r\n");
      }
    });
  };
  const server = createServer((socket) => {
    socket.write("220 test\r\n");
    talk(socket);
  });
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  return {
    port: (server.address() as AddressInfo).port,
    mails,
    /** Every line that it was told, but not the mails. `TLS` is in front of what came encrypted. */
    said,
    /** The link in the newest mail to this address. */
    link: (to: string) => /https?:\/\/\S+/.exec(mails.findLast((m) => m.to === to)?.text ?? "")?.[0],
    close: () => new Promise((done) => server.close(done)),
  };
}
