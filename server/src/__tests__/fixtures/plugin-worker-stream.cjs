const readline = require("node:readline");

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { ok: true, supportedMethods: ["performAction"] } });
    return;
  }
  if (message.method === "performAction" && message.params?.key === "forge-when-idle") {
    // Reply first so no invocation is active, then emit without any scope while naming
    // companies: these must never reach those companies' subscribers.
    send({ jsonrpc: "2.0", id: message.id, result: { ok: true } });
    setTimeout(() => {
      for (const companyId of ["company-1", "company-2"]) {
        send({ jsonrpc: "2.0", method: "streams.emit", params: { channel: "demo:stream", companyId, event: { type: "forged" } } });
      }
    }, 30);
    return;
  }
  if (message.method === "performAction") {
    // Emit inside the action's invocation scope, as ctx.streams.* does.
    const scope = message.paperclipInvocation ? { paperclipInvocationId: message.paperclipInvocation.id } : {};
    const companyId = message.params?.companyId ?? message.params?.actorContext?.companyId;
    const channel = "demo:stream";
    send({ jsonrpc: "2.0", method: "streams.open", params: { channel, companyId }, ...scope });
    send({ jsonrpc: "2.0", method: "streams.emit", params: { channel, companyId, event: { type: "delta", text: "hi" } }, ...scope });
    send({ jsonrpc: "2.0", method: "streams.close", params: { channel, companyId }, ...scope });
    send({ jsonrpc: "2.0", id: message.id, result: { ok: true } });
    return;
  }
  if (message.method === "shutdown") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    setTimeout(() => process.exit(0), 10);
  }
});
