import { appendFile } from "node:fs/promises";
import { createServer } from "node:http";

const token = process.env.AUDIT_SINK_TOKEN;
const output = process.env.AUDIT_SINK_FILE;
const port = Number(process.env.AUDIT_SINK_PORT ?? "18334");
if (!token || !output || !Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("audit sink configuration is missing or invalid");

const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/health") {
    response.writeHead(200).end("ok");
    return;
  }
  if (request.method !== "POST" || request.url !== "/audit") {
    response.writeHead(404).end();
    return;
  }
  if (request.headers.authorization !== `Bearer ${token}`) {
    response.writeHead(401).end();
    return;
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_048_576) {
      response.writeHead(413).end();
      return;
    }
    chunks.push(chunk);
  }

  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    await appendFile(
      output,
      `${JSON.stringify({ authorization: request.headers.authorization, body })}\n`,
    );
    response.writeHead(200).end();
  } catch {
    response.writeHead(400).end();
  }
});

server.listen(port, "0.0.0.0");
