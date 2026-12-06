// Tiny HTTPS front door for the KINGBOT website + Paystack webhook.
// Passes every request straight through to the bot (TARGET) unchanged.
//   TARGET   where the bot listens, e.g. http://51.68.34.78:20096   (required)
//   PORT     given to you by the host automatically

const http = require("http");
const https = require("https");

const TARGET = process.env.TARGET;
if (!TARGET || !/^https?:\/\//i.test(TARGET)) {
  console.error("Set TARGET to the bot's address, e.g. TARGET=http://195.123.189.241:25943");
  process.exit(1);
}
const target = new URL(TARGET);
const client = target.protocol === "https:" ? https : http;
const HOP_BY_HOP = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host"];
const MAX_BODY = 1024 * 1024; // the bot never needs more than this; refuse anything bigger

const server = http.createServer((req, res) => {
  if (req.url === "/_proxy-health") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end('{"ok":true,"proxy":true}');
  }

  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP_BY_HOP.includes(k.toLowerCase())) headers[k] = v;
  headers.host = target.host;
  // the hosting edge already put the real visitor's address in x-forwarded-for; keep it (add ours only if it's missing)
  if (!headers["x-forwarded-for"]) headers["x-forwarded-for"] = (req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  headers["x-forwarded-proto"] = "https";

  let size = 0;
  const upstream = client.request(
    { protocol: target.protocol, hostname: target.hostname, port: target.port || (target.protocol === "https:" ? 443 : 80), method: req.method, path: req.url, headers, timeout: 25_000 },
    (up) => {
      const out = {};
      for (const [k, v] of Object.entries(up.headers)) if (!HOP_BY_HOP.includes(k.toLowerCase())) out[k] = v;
      res.writeHead(up.statusCode || 502, out);
      up.pipe(res);
    }
  );
  upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
  upstream.on("error", (err) => {
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "bot_unreachable", detail: err.code || err.message }));
  });
  req.on("data", (c) => {
    size += c.length;
    if (size > MAX_BODY) {
      upstream.destroy();
      if (!res.headersSent) res.writeHead(413).end();
      req.destroy();
    }
  });
  req.pipe(upstream);
});

server.listen(Number(process.env.PORT) || 3000, () => console.log(`HTTPS proxy ready -> ${TARGET}`));
