// Eldorado's order chat runs on TalkJS, and TalkJS sends only through its own client SDK, so SellerDesk asks this
// small helper to do it. It keeps no secret and no state: every call brings the chat token SellerDesk got from
// Eldorado. Listen on the private compose network only; never publish its port.
//
//   POST /chat {appId, userId, token, conversationId}        -> {participant, lastAt}   (lastAt: ms or null)
//   POST /messages {appId, userId, token, conversationId} -> {messages}   (the buyer's texts, newest first)
//   POST /send {appId, userId, token, conversationId, text}  -> {sent: true}
import http from "node:http";
import { getTalkSession } from "@talkjs/core";

const PORT = Number(process.env.TALK_PORT || 8790);
const LIMIT_MS = 20000;
const tokens = new WeakMap();   // session -> the token last given to it

// Keyed by the session object, not by app/user: when a session dies (token expired, network gone), getTalkSession
// hands out a new one, and that one needs the token too, or every request on it waits forever.
function session({ appId, userId, token }) {
  const s = getTalkSession({ appId, userId });
  if (!tokens.has(s)) {
    // Without onNeedToken, TalkJS ends the session when its token runs out between passes. SellerDesk brings a
    // fresh token with each call, so there is nothing to fetch here.
    s.onNeedToken = () => {};
    s.onError(error => console.log(`talk session ended: ${error?.message || error}`));
  }
  if (tokens.get(s) !== token) {
    s.setToken(token);
    tokens.set(s, token);
  }
  return s;
}

function inTime(promise) {
  let timer;
  const late = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error("TalkJS did not answer in time")), LIMIT_MS); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// Opening a chat caches its last message, so the first snapshot can be that one alone. Take the whole chat, or, for one
// longer than a page, the page once it stopped growing.
async function theirMessages(conversation, userId) {
  let subscription, quiet;
  try {
    const all = await inTime(new Promise(resolve => {
      subscription = conversation.subscribeMessages((snapshot, loadedAll) => {
        clearTimeout(quiet);
        if (snapshot && loadedAll) resolve(snapshot);
        else if (snapshot) quiet = setTimeout(() => resolve(snapshot), 3000);
      });
    }));
    return all.filter(m => m.sender && m.sender.id !== userId).map(m => m.plaintext || "");
  } finally {
    clearTimeout(quiet);
    subscription?.unsubscribe();
  }
}

async function handle(path, body) {
  for (const field of ["appId", "userId", "token", "conversationId"]) {
    if (typeof body[field] !== "string" || !body[field]) throw Object.assign(new Error(`${field} is missing`), { status: 400 });
  }
  const conversation = session(body).conversation(body.conversationId);
  const snapshot = await inTime(conversation.get());
  if (path === "/chat") {
    return { participant: snapshot !== null, lastAt: snapshot?.lastMessage?.createdAt ?? null };
  }
  if (path === "/messages") {
    return { messages: snapshot === null ? [] : await theirMessages(conversation, body.userId) };
  }
  if (typeof body.text !== "string" || !body.text.trim() || body.text.length > 2000) {
    throw Object.assign(new Error("text must be 1 to 2000 characters"), { status: 400 });
  }
  if (snapshot === null) throw Object.assign(new Error("not a participant in this chat"), { status: 404 });
  await inTime(conversation.send(body.text));
  return { sent: true };
}

http.createServer((req, res) => {
  const reply = (status, data) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (req.method === "GET" && req.url === "/healthz") return reply(200, { ok: true });
  if (req.method !== "POST" || !["/chat", "/messages", "/send"].includes(req.url)) return reply(404, { error: "not found" });
  let raw = "";
  req.on("data", chunk => {
    raw += chunk;
    if (raw.length > 16384) req.destroy();
  });
  req.on("end", async () => {
    try {
      reply(200, await handle(req.url, JSON.parse(raw || "{}")));
    } catch (error) {
      reply(error.status || 502, { error: String(error?.message || error).slice(0, 300) });
    }
  });
}).listen(PORT, () => console.log(`talk helper listening on ${PORT}`));
