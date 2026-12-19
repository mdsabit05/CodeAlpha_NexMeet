import express from "express";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { Server } from "socket.io";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import db, { DATA_DIR } from "./db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3100;
const MAX_PEERS = 8;
const MAX_FILE = 50 * 1024 * 1024;

const secretFile = path.join(DATA_DIR, "secret.key");
let SECRET = process.env.JWT_SECRET;
if (!SECRET) {
  if (!fs.existsSync(secretFile))
    fs.writeFileSync(secretFile, crypto.randomBytes(48).toString("hex"));
  SECRET = fs.readFileSync(secretFile, "utf8");
}
const signToken = (u) =>
  jwt.sign({ id: u.id, username: u.username }, SECRET, { expiresIn: "7d" });

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2e6 });

app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy":
      "camera=(self), microphone=(self), display-capture=(self)",
  });
  next();
});
app.use(express.json({ limit: "10kb" }));

const hits = new Map();
function limit(max, windowMs) {
  return (req, res, next) => {
    const k = req.ip + req.path,
      now = Date.now();
    const arr = (hits.get(k) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max)
      return res
        .status(429)
        .json({ error: "Too many attempts. Try again shortly." });
    arr.push(now);
    hits.set(k, arr);
    next();
  };
}

function auth(req, res, next) {
  const h = req.get("authorization") || "";
  try {
    req.user = jwt.verify(h.replace(/^Bearer /, ""), SECRET);
    next();
  } catch {
    res.status(401).json({ error: "Not authenticated" });
  }
}

const q = {
  userByName: db.prepare("SELECT * FROM users WHERE username = ?"),
  insertUser: db.prepare(
    "INSERT INTO users (username, password_hash, created_at) VALUES (?,?,?)",
  ),
  room: db.prepare(
    "SELECT id, name, owner_id, created_at FROM rooms WHERE id = ?",
  ),
  insertRoom: db.prepare(
    "INSERT INTO rooms (id, name, owner_id, created_at) VALUES (?,?,?,?)",
  ),
  msgs: db.prepare(
    "SELECT id, user_id AS userId, username, kind, payload, ts FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT 300",
  ),
  insertMsg: db.prepare(
    "INSERT INTO messages (room_id, user_id, username, kind, payload, ts) VALUES (?,?,?,?,?,?)",
  ),
  insertFile: db.prepare(
    "INSERT INTO files (id, room_id, user_id, size, ts) VALUES (?,?,?,?,?)",
  ),
  file: db.prepare("SELECT * FROM files WHERE id = ?"),
  wb: db.prepare(
    "SELECT payload FROM whiteboard WHERE room_id = ? ORDER BY id",
  ),
  insertWb: db.prepare(
    "INSERT INTO whiteboard (room_id, payload) VALUES (?,?)",
  ),
  clearWb: db.prepare("DELETE FROM whiteboard WHERE room_id = ?"),
};

app.post("/api/register", limit(10, 60_000), async (req, res) => {
  const { username, password } = req.body || {};
  if (!/^[A-Za-z0-9_]{3,24}$/.test(username || ""))
    return res
      .status(400)
      .json({ error: "Username: 3–24 letters, numbers or underscores." });
  if (
    typeof password !== "string" ||
    password.length < 8 ||
    password.length > 128
  )
    return res
      .status(400)
      .json({ error: "Password must be 8–128 characters." });
  if (q.userByName.get(username))
    return res.status(409).json({ error: "That username is taken." });
  const hash = await bcrypt.hash(password, 11);
  const info = q.insertUser.run(username, hash, Date.now());
  const user = { id: Number(info.lastInsertRowid), username };
  res.json({ token: signToken(user), user });
});

app.post("/api/login", limit(10, 60_000), async (req, res) => {
  const { username, password } = req.body || {};
  const row = typeof username === "string" ? q.userByName.get(username) : null;
  const ok =
    row &&
    typeof password === "string" &&
    (await bcrypt.compare(password, row.password_hash));
  if (!ok)
    return res.status(401).json({ error: "Invalid username or password." });
  const user = { id: row.id, username: row.username };
  res.json({ token: signToken(user), user });
});

app.get("/api/me", auth, (req, res) =>
  res.json({ user: { id: req.user.id, username: req.user.username } }),
);

const newRoomId = () => {
  const a = "abcdefghjkmnpqrstuvwxyz23456789";
  const part = (n) =>
    Array.from(crypto.randomBytes(n), (b) => a[b % a.length]).join("");
  return `${part(3)}-${part(4)}-${part(3)}`;
};

app.post("/api/rooms", auth, (req, res) => {
  const name =
    String(req.body?.name || "")
      .trim()
      .slice(0, 60) || "Untitled room";
  const id = newRoomId();
  q.insertRoom.run(id, name, req.user.id, Date.now());
  res.json({ id, name });
});

app.get("/api/rooms/:id", auth, (req, res) => {
  const r = q.room.get(req.params.id);
  if (!r) return res.status(404).json({ error: "Room not found." });
  res.json({ id: r.id, name: r.name });
});

const fileOk = (id) => /^[a-f0-9-]{36}$/.test(id);
app.post(
  "/api/rooms/:id/files",
  auth,
  express.raw({ type: "*/*", limit: MAX_FILE }),
  (req, res) => {
    if (!q.room.get(req.params.id))
      return res.status(404).json({ error: "Room not found." });
    if (!Buffer.isBuffer(req.body) || !req.body.length)
      return res.status(400).json({ error: "Empty upload." });
    const id = crypto.randomUUID();
    fs.writeFileSync(path.join(DATA_DIR, "uploads", id), req.body);
    q.insertFile.run(
      id,
      req.params.id,
      req.user.id,
      req.body.length,
      Date.now(),
    );
    res.json({ id });
  },
);

app.get("/api/files/:id", auth, (req, res) => {
  const f = fileOk(req.params.id) && q.file.get(req.params.id);
  if (!f) return res.status(404).json({ error: "File not found." });
  res
    .type("application/octet-stream")
    .sendFile(path.join(DATA_DIR, "uploads", f.id));
});

app.use(express.static(path.join(__dirname, "..", "public")));
app.get("/room/:id", (_req, res) =>
  res.sendFile(path.join(__dirname, "..", "public", "index.html")),
);
app.use("/api", (_req, res) => res.status(404).json({ error: "Not found" }));

io.use((socket, next) => {
  try {
    const u = jwt.verify(socket.handshake.auth?.token || "", SECRET);
    socket.data.user = { id: u.id, username: u.username };
    next();
  } catch {
    next(new Error("unauthorized"));
  }
});

io.on("connection", (socket) => {
  const user = socket.data.user;
  const inRoom = (roomId) =>
    socket.data.roomId && socket.data.roomId === roomId;

  socket.on("join", async ({ roomId } = {}, ack = () => {}) => {
    if (socket.data.roomId) return ack({ error: "Already in a room." });
    const room = typeof roomId === "string" && q.room.get(roomId);
    if (!room) return ack({ error: "Room not found." });
    const others = await io.in(roomId).fetchSockets();
    if (others.length >= MAX_PEERS)
      return ack({ error: `Room is full (${MAX_PEERS} participants max).` });

    socket.data.roomId = roomId;
    socket.data.state = { mic: true, cam: true, screen: false };
    socket.join(roomId);
    ack({
      ok: true,
      self: socket.id,
      room: { id: room.id, name: room.name },
      peers: others.map((s) => ({
        id: s.id,
        username: s.data.user.username,
        state: s.data.state,
      })),
      messages: q.msgs.all(roomId).reverse(),
      board: q.wb.all(roomId).map((r) => r.payload),
    });
    socket
      .to(roomId)
      .emit("peer-joined", {
        id: socket.id,
        username: user.username,
        state: socket.data.state,
      });
  });

  // relay offer/answer/ice inside the room
  socket.on("signal", ({ to, data } = {}) => {
    const target = io.sockets.sockets.get(to);
    if (!target || !inRoom(target.data.roomId)) return;
    target.emit("signal", { from: socket.id, data });
  });

  socket.on("state", (s = {}) => {
    if (!socket.data.roomId) return;
    socket.data.state = { mic: !!s.mic, cam: !!s.cam, screen: !!s.screen };
    socket
      .to(socket.data.roomId)
      .emit("state", { id: socket.id, state: socket.data.state });
  });

  socket.on("chat", ({ kind, payload } = {}, ack = () => {}) => {
    const roomId = socket.data.roomId;
    if (!roomId || typeof payload !== "string" || payload.length > 200_000)
      return ack({ error: "Invalid message" });
    kind = kind === "file" ? "file" : "text";
    const ts = Date.now();
    const info = q.insertMsg.run(
      roomId,
      user.id,
      user.username,
      kind,
      payload,
      ts,
    );
    io.to(roomId).emit("chat", {
      id: Number(info.lastInsertRowid),
      userId: user.id,
      username: user.username,
      kind,
      payload,
      ts,
    });
    ack({ ok: true });
  });

  socket.on("wb", (payload) => {
    const roomId = socket.data.roomId;
    if (!roomId || typeof payload !== "string" || payload.length > 500_000)
      return;
    q.insertWb.run(roomId, payload);
    socket.to(roomId).emit("wb", payload);
  });
  socket.on("wb-clear", () => {
    const roomId = socket.data.roomId;
    if (!roomId) return;
    q.clearWb.run(roomId);
    socket.to(roomId).emit("wb-clear");
  });

  socket.on("disconnect", () => {
    if (socket.data.roomId)
      socket.to(socket.data.roomId).emit("peer-left", { id: socket.id });
  });
});

server.listen(PORT, () =>
  console.log(`NexMeet running → http://localhost:${PORT}`),
);
