import { expect, it } from "vitest";
import { verifyTicket } from "../src/ticket";
import { ProposalError, readReply } from "../src/model";

it("verifies the encoded bytes, target and expiry before addressing storage", async () => {
  const sessionId = crypto.randomUUID(), secret = "a".repeat(64);
  const now = Math.floor(Date.now() / 1000);
  const payload = { v: 1, iat: now, exp: now + 60, sub: crypto.randomUUID(), projectId: crypto.randomUUID(), jti: crypto.randomUUID(), sessionId };
  const part = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const key = await crypto.subtle.importKey("raw", Buffer.from(secret), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, Buffer.from(part));
  const ticket = part + "." + Buffer.from(sig).toString("base64url");
  expect(await verifyTicket(ticket, secret, sessionId, now)).toEqual(payload);
  expect(await verifyTicket(ticket, secret, sessionId, now + 60)).toBeNull();
  expect(await verifyTicket(ticket, secret, crypto.randomUUID(), now)).toBeNull();
  expect(await verifyTicket(ticket + "a", secret, sessionId, now)).toBeNull();
});

it("streams split UTF-8, assembles partial tool arguments and rejects incomplete SSE", async () => {
  const frames = [
    {content:"客厅"},
    {tool_calls:[{index:0,function:{name:"propose_edits",arguments:'{"edits":['}}]},
    {tool_calls:[{index:0,function:{arguments:'{"kind":"room","id":"a","name":"书房"}]}'}}]},
  ];
  const sse = frames.map(delta => "data: " + JSON.stringify({choices:[{delta}]}) + "\r\n\r\n").join("");
  const bytes = new TextEncoder().encode(sse + "data: [DONE]\n\n");
  const response = new Response(new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(Uint8Array.of(b)); c.close(); } }));
  let result = "";
  const edits = await readReply(response, text => { result += text; });
  expect(result).toBe("客厅");
  expect(edits).toEqual([{ kind:"room",id:"a",name:"书房" }]);
  await expect(readReply(new Response(sse), () => {})).rejects.toThrow();
});

it("accepts a mixed proposal but rejects an entire turn containing structural edits", async () => {
  function toolReply(edits: unknown[]) {
    const call = { function: { name: "propose_edits", arguments: JSON.stringify({ edits }) } };
    const data = { choices: [{ message: { tool_calls: [call] }, finish_reason: "tool_calls" }] };
    return readReply(new Response("data: " + JSON.stringify(data)), () => {});
  }
  const edits = [
    { kind: "furniture", id: "fridge", roomId: "kitchen", w: 400, d: 450, height: 1250 },
    { kind: "add_furniture", catalogId: "table:餐桌", roomId: "dining", rot: 90 },
    { kind: "add_furniture", catalogId: "chair:餐椅", roomId: "dining" },
    { kind: "delete_furniture", id: "chair-1" },
    { kind: "room", id: "dining", mat: "walnut" },
  ];
  await expect(toolReply(edits)).resolves.toEqual(edits);
  await expect(toolReply([...edits, { kind: "delete_wall", id: "w" }])).rejects.toThrow(ProposalError);
});
