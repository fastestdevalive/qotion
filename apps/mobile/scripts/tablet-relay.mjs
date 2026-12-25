// Lets one device on the home network reach servers that listen on this computer only, to try the app on it.
// Usage: node tablet-relay.mjs <this computer's address> <device address> <port>[,<port>...]
// Every other device is refused. The servers keep listening on 127.0.0.1. Traffic is not encrypted.
import http from "node:http";
import net from "node:net";

const [listen, device, ports] = process.argv.slice(2);
if (!net.isIPv4(listen ?? "") || !net.isIPv4(device ?? "") || !/^\d+(,\d+)*$/.test(ports ?? "")) {
  console.error("Usage: node tablet-relay.mjs <this computer's address> <device address> <port>[,<port>...]");
  process.exit(1);
}

for (const port of ports.split(",").map(Number)) {
  const outside = `http://${listen}:${port}`;
  const inside = `http://localhost:${port}`;
  // The servers accept one origin only, their own.
  const options = (req) => {
    const headers = { ...req.headers, host: `localhost:${port}` };
    if (headers.origin === outside) headers.origin = inside;
    if (headers.referer?.startsWith(`${outside}/`)) headers.referer = inside + headers.referer.slice(outside.length);
    return { host: "127.0.0.1", port, method: req.method, path: req.url, headers };
  };

  const server = http.createServer((req, res) => {
    const upstream = http.request(options(req), (from) => {
      const headers = { ...from.headers };
      if (headers.location?.startsWith(`${inside}/`)) headers.location = outside + headers.location.slice(inside.length);
      res.writeHead(from.statusCode ?? 502, headers);
      from.pipe(res);
    });
    upstream.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });

  server.on("upgrade", (req, socket, head) => {
    const upstream = http.request(options(req));
    const close = () => (socket.destroy(), upstream.destroy());
    upstream.on("upgrade", (from, up, upHead) => {
      const lines = from.rawHeaders.reduce((all, value, i) => all + (i % 2 ? `: ${value}\r\n` : value), "");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines}\r\n`);
      if (upHead.length) socket.write(upHead);
      if (head.length) up.write(head);
      up.on("error", close).on("close", close).pipe(socket).pipe(up);
    });
    upstream.on("response", close).on("error", close);
    socket.on("error", close).on("close", close);
    upstream.end();
  });

  server.on("connection", (socket) => {
    if (socket.remoteAddress !== device) socket.destroy();
  });
  server.on("error", (err) => (console.error(`${port}: ${err.message}`), process.exit(1)));
  server.listen(port, listen, () => console.log(`${outside} -> ${inside}, for ${device} only`));
}
