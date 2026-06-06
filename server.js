const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { URL } = require("node:url");

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const DATA_FILE = path.join(DATA_DIR, "sessions.json");
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 128 * 1024;

const sseClients = new Map();
const rateBuckets = new Map();
let store = { sessions: {} };
let persistTimer = null;

function nowIso() {
  return new Date().toISOString();
}

function id(prefix = "id") {
  return `${prefix}_${crypto.randomBytes(9).toString("base64url")}`;
}

function joinCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i += 1) {
    code += alphabet[crypto.randomInt(alphabet.length)];
  }
  return code;
}

function hashSecret(secret, salt = crypto.randomBytes(16).toString("hex")) {
  if (!secret) return null;
  const hash = crypto.scryptSync(String(secret), salt, 32).toString("hex");
  return { salt, hash };
}

function verifySecret(secret, record) {
  if (!record) return true;
  if (!secret) return false;
  const test = hashSecret(String(secret), record.salt);
  return crypto.timingSafeEqual(Buffer.from(test.hash, "hex"), Buffer.from(record.hash, "hex"));
}

function normalizeText(input, max = 2000) {
  return String(input || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function safePresenterSession(session) {
  return {
    id: session.id,
    code: session.code,
    title: session.title,
    description: session.description,
    createdAt: session.createdAt,
    eventEndedAt: session.eventEndedAt,
    hasPassword: Boolean(session.password),
    settings: session.settings,
    questions: sortedQuestions(session.questions, true),
    analytics: analyticsFor(session)
  };
}

function safeAudienceSession(session) {
    return {
      id: session.id,
      code: session.code,
      title: session.title,
      description: session.description,
      createdAt: session.createdAt,
      hasPassword: Boolean(session.password),
      settings: publicSettings(session.settings),
      questions: sortedQuestions(session.questions, false),
      analytics: publicAnalytics(session),
      eventEndedAt: session.eventEndedAt
    };
}

function publicSettings(settings) {
  return {
    allowAnonymous: settings.allowAnonymous,
    requireApproval: settings.requireApproval,
    slowModeSeconds: settings.slowModeSeconds,
    brandName: settings.brandName,
    accentColor: settings.accentColor,
    logoUrl: settings.logoUrl,
    categories: settings.categories
  };
}

function sortedQuestions(questions, presenterView) {
  return questions
    .filter((q) => presenterView || (q.status === "visible" || q.status === "answered"))
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.status === "answered" && b.status !== "answered") return 1;
      if (b.status === "answered" && a.status !== "answered") return -1;
      if (b.votes !== a.votes) return b.votes - a.votes;
      return new Date(b.createdAt) - new Date(a.createdAt);
    })
    .map((q) => ({
      id: q.id,
      text: q.text,
      category: q.category,
      authorName: q.anonymous ? "Anonymous" : q.authorName,
      anonymous: q.anonymous,
      createdAt: q.createdAt,
      updatedAt: q.updatedAt,
      votes: q.votes,
      reactions: q.reactions,
      status: q.status,
      pinned: q.pinned,
      answerText: q.answerText
    }));
}

function publicAnalytics(session) {
  const visible = session.questions.filter((q) => q.status === "visible" || q.status === "answered");
  return {
    totalQuestions: visible.length,
    totalVotes: visible.reduce((sum, q) => sum + q.votes, 0),
    answered: visible.filter((q) => q.status === "answered").length
  };
}

function analyticsFor(session) {
  const questions = session.questions;
  const visible = questions.filter((q) => q.status === "visible" || q.status === "answered");
  const answered = questions.filter((q) => q.status === "answered").length;
  const first = questions[0] ? new Date(questions[0].createdAt).getTime() : Date.now();
  const minutes = Math.max(1, Math.ceil((Date.now() - first) / 60000));
  const categoryCounts = {};
  for (const q of questions) {
    categoryCounts[q.category] = (categoryCounts[q.category] || 0) + 1;
  }
  const topCategories = Object.entries(categoryCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([category, count]) => ({ category, count }));

  return {
    totalQuestions: questions.length,
    visibleQuestions: visible.length,
    pendingQuestions: questions.filter((q) => q.status === "pending").length,
    hiddenQuestions: questions.filter((q) => q.status === "hidden").length,
    answered,
    responseRate: questions.length ? Math.round((answered / questions.length) * 100) : 0,
    questionsPerMinute: Number((questions.length / minutes).toFixed(2)),
    totalVotes: questions.reduce((sum, q) => sum + q.votes, 0),
    topCategories,
    peakMinute: peakMinute(questions)
  };
}

function peakMinute(questions) {
  const buckets = {};
  for (const q of questions) {
    const minute = q.createdAt.slice(0, 16);
    buckets[minute] = (buckets[minute] || 0) + 1;
  }
  const [minute, count] = Object.entries(buckets).sort((a, b) => b[1] - a[1])[0] || [null, 0];
  return { minute, count };
}

async function loadStore() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    const parsed = JSON.parse(await fs.readFile(DATA_FILE, "utf8"));
    store = parsed && parsed.sessions ? parsed : { sessions: {} };
  } catch {
    store = { sessions: {} };
  }
  purgeExpiredSessions();
}

function schedulePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistStore().catch((error) => console.error("Persist failed", error));
  }, 75);
}

async function persistStore() {
  clearTimeout(persistTimer);
  persistTimer = null;
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(DATA_FILE, JSON.stringify(store, null, 2));
}

function purgeExpiredSessions() {
  const cutoff = Date.now() - THIRTY_DAYS_MS;
  for (const [code, session] of Object.entries(store.sessions)) {
    const endedAt = session.eventEndedAt ? new Date(session.eventEndedAt).getTime() : null;
    if (endedAt && endedAt < cutoff) {
      delete store.sessions[code];
    }
  }
}

function getSession(code) {
  return store.sessions[String(code || "").toUpperCase()];
}

function canAccessSession(session, password) {
  return verifySecret(password, session.password);
}

function requirePresenter(session, req) {
  const key = req.headers["x-presenter-key"];
  if (typeof key !== "string") return false;
  const keyBuf = Buffer.from(key);
  const presenterBuf = Buffer.from(session.presenterKey);
  if (keyBuf.length !== presenterBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, presenterBuf);
}

function clientAddress(req) {
  return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "local")
    .split(",")[0]
    .trim();
}

function rateLimitKey(req, sessionCode, clientToken) {
  const token = normalizeText(clientToken, 80);
  return `${sessionCode}:${token || clientAddress(req)}`;
}

function blockedByWords(text, words) {
  const clean = text.toLowerCase();
  return (words || []).find((word) => {
    const item = String(word || "").trim().toLowerCase();
    return item && clean.includes(item);
  });
}

function broadcast(session) {
  const clients = sseClients.get(session.code);
  if (!clients) return;
  for (const client of clients) {
    const payload = client.presenter ? safePresenterSession(session) : safeAudienceSession(session);
    client.res.write(`event: snapshot\ndata: ${JSON.stringify(payload)}\n\n`);
  }
}

function addClient(session, req, res, presenter) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive"
  });
  const client = { res, presenter };
  if (!sseClients.has(session.code)) sseClients.set(session.code, new Set());
  sseClients.get(session.code).add(client);
  const payload = presenter ? safePresenterSession(session) : safeAudienceSession(session);
  res.write(`event: snapshot\ndata: ${JSON.stringify(payload)}\n\n`);
  const heartbeat = setInterval(() => res.write("event: ping\ndata: {}\n\n"), 15000);
  req.on("close", () => {
    clearInterval(heartbeat);
    const clients = sseClients.get(session.code);
    if (clients) clients.delete(client);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text, type = "text/plain") {
  res.writeHead(status, { "Content-Type": `${type}; charset=utf-8` });
  res.end(text);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw Object.assign(new Error("Payload too large"), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Invalid JSON"), { status: 400 });
  }
}

async function serveStatic(req, res, pathname) {
  const cleanPath = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, cleanPath));
  if (!filePath.startsWith(PUBLIC_DIR)) return sendText(res, 403, "Forbidden");
  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath);
    const types = {
      ".html": "text/html",
      ".css": "text/css",
      ".js": "application/javascript",
      ".svg": "image/svg+xml",
      ".png": "image/png"
    };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
    res.end(data);
  } catch {
    if (/^\/(join|presenter|projector)\//.test(pathname)) {
      return serveStatic(req, res, "/");
    }
    sendText(res, 404, "Not found");
  }
}

async function handleApi(req, res, url) {
  const method = req.method || "GET";
  const parts = url.pathname.split("/").filter(Boolean);

  if (method === "POST" && url.pathname === "/api/sessions") {
    const body = await readBody(req);
    let code = joinCode();
    while (store.sessions[code]) code = joinCode();
    const session = {
      id: id("ses"),
      code,
      title: normalizeText(body.title, 120) || "Live Q&A",
      description: normalizeText(body.description, 240),
      createdAt: nowIso(),
      eventEndedAt: null,
      password: hashSecret(body.password),
      presenterKey: normalizeText(body.presenterKey, 120) || crypto.randomBytes(24).toString("base64url"),
      settings: {
        allowAnonymous: body.allowAnonymous !== false,
        requireApproval: Boolean(body.requireApproval),
        slowModeSeconds: clamp(Number(body.slowModeSeconds ?? 8), 0, 120),
        blockWords: arrayOfWords(body.blockWords),
        brandName: normalizeText(body.brandName, 60) || "AskWave",
        accentColor: /^#[0-9a-fA-F]{6}$/.test(body.accentColor || "") ? body.accentColor : "#116A7B",
        logoUrl: normalizeText(body.logoUrl, 400),
        categories: normalizeCategories(body.categories)
      },
      questions: []
    };
    store.sessions[code] = session;
    schedulePersist();
    return sendJson(res, 201, {
      session: safePresenterSession(session),
      presenterKey: session.presenterKey,
      joinUrl: `/join/${code}`,
      presenterUrl: `/presenter/${code}?key=${session.presenterKey}`,
      projectorUrl: `/projector/${code}`
    });
  }

  if (parts[0] !== "api" || parts[1] !== "session" || !parts[2]) {
    return sendJson(res, 404, { error: "Unknown API route" });
  }

  const code = parts[2].toUpperCase();
  const session = getSession(code);
  if (!session) return sendJson(res, 404, { error: "Session not found" });

  if (method === "GET" && parts.length === 3) {
    const presenter = url.searchParams.get("key") && url.searchParams.get("key") === session.presenterKey;
    const password = url.searchParams.get("password");
    if (session.eventEndedAt && !presenter) {
      return sendJson(res, 403, { error: "Session ended" });
    }
    return sendJson(res, 200, presenter ? safePresenterSession(session) : safeAudienceSession(session));
  }

  if (method === "GET" && parts[3] === "events") {
    const presenter = url.searchParams.get("key") === session.presenterKey;
    const password = url.searchParams.get("password");
    if (session.eventEndedAt && !presenter) {
      return sendJson(res, 403, { error: "Session ended" });
    }
    if (!presenter && !canAccessSession(session, password)) {
      return sendJson(res, 401, { error: "Password required" });
    }
    return addClient(session, req, res, presenter);
  }

  if (method === "POST" && parts[3] === "join") {
    const body = await readBody(req);
    if (session.eventEndedAt) {
      return sendJson(res, 403, { error: "Session ended" });
    }
    if (!canAccessSession(session, body.password)) {
      return sendJson(res, 401, { error: "Incorrect session password" });
    }
    return sendJson(res, 200, safeAudienceSession(session));
  }

  if (method === "POST" && parts[3] === "questions" && parts.length === 4) {
    if (session.eventEndedAt) {
      return sendJson(res, 403, { error: "Session ended" });
    }
    const body = await readBody(req);
    if (!canAccessSession(session, body.password)) {
      return sendJson(res, 401, { error: "Incorrect session password" });
    }
    const text = normalizeText(body.text, 500);
    if (text.length < 5) return sendJson(res, 400, { error: "Question must be at least 5 characters" });
    const blocked = blockedByWords(text, session.settings.blockWords);
    if (blocked) return sendJson(res, 422, { error: `Question contains a blocked word: ${blocked}` });

    const bucketKey = rateLimitKey(req, code, body.clientToken);
    const waitMs = Number(session.settings.slowModeSeconds || 0) * 1000;
    const last = rateBuckets.get(bucketKey) || 0;
    if (waitMs && Date.now() - last < waitMs) {
      return sendJson(res, 429, {
        error: `Slow mode is on. Try again in ${Math.ceil((waitMs - (Date.now() - last)) / 1000)}s.`
      });
    }
    rateBuckets.set(bucketKey, Date.now());

    const anonymous = session.settings.allowAnonymous ? body.anonymous !== false : false;
    const question = {
      id: id("q"),
      text,
      category: normalizeCategory(body.category, session.settings.categories),
      authorName: anonymous ? null : normalizeText(body.authorName, 80) || "Guest",
      anonymous,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      votes: 0,
      voterTokens: [],
      reactions: { applause: 0, laugh: 0, surprise: 0 },
      reactorTokens: {},
      status: session.settings.requireApproval ? "pending" : "visible",
      pinned: false,
      answerText: ""
    };
    session.questions.push(question);
    schedulePersist();
    broadcast(session);
    return sendJson(res, 201, { question: sortedQuestions([question], true)[0] });
  }

  if (method === "POST" && parts[3] === "questions" && parts[5] === "vote") {
    if (session.eventEndedAt) {
      return sendJson(res, 403, { error: "Session ended" });
    }
    const body = await readBody(req);
    const question = session.questions.find((q) => q.id === parts[4]);
    if (!question) return sendJson(res, 404, { error: "Question not found" });
    if (question.status === "hidden" || question.status === "pending") {
      return sendJson(res, 403, { error: "Question is not available for voting" });
    }
    const token = normalizeText(body.clientToken, 120) || clientAddress(req);
    if (!question.voterTokens.includes(token)) {
      question.voterTokens.push(token);
      question.votes += 1;
      question.updatedAt = nowIso();
      schedulePersist();
      broadcast(session);
    }
    return sendJson(res, 200, { votes: question.votes });
  }

  if (method === "POST" && parts[3] === "questions" && parts[5] === "react") {
    if (session.eventEndedAt) {
      return sendJson(res, 403, { error: "Session ended" });
    }
    const body = await readBody(req);
    const reaction = ["applause", "laugh", "surprise"].includes(body.reaction) ? body.reaction : null;
    const question = session.questions.find((q) => q.id === parts[4]);
    if (!reaction || !question) return sendJson(res, 404, { error: "Reaction or question not found" });
    const token = `${reaction}:${normalizeText(body.clientToken, 120) || clientAddress(req)}`;
    if (!question.reactorTokens[token]) {
      question.reactorTokens[token] = true;
      question.reactions[reaction] += 1;
      question.updatedAt = nowIso();
      schedulePersist();
      broadcast(session);
    }
    return sendJson(res, 200, { reactions: question.reactions });
  }

  if (method === "PATCH" && parts[3] === "questions" && parts[4]) {
    if (!requirePresenter(session, req)) return sendJson(res, 403, { error: "Presenter key required" });
    const body = await readBody(req);
    const question = session.questions.find((q) => q.id === parts[4]);
    if (!question) return sendJson(res, 404, { error: "Question not found" });
    applyQuestionAction(question, body);
    schedulePersist();
    broadcast(session);
    return sendJson(res, 200, { question: safePresenterSession(session).questions.find((q) => q.id === question.id) });
  }

  if (method === "PATCH" && parts[3] === "settings") {
    if (!requirePresenter(session, req)) return sendJson(res, 403, { error: "Presenter key required" });
    const body = await readBody(req);
    if ("allowAnonymous" in body) session.settings.allowAnonymous = Boolean(body.allowAnonymous);
    if ("requireApproval" in body) session.settings.requireApproval = Boolean(body.requireApproval);
    if ("slowModeSeconds" in body) session.settings.slowModeSeconds = clamp(Number(body.slowModeSeconds), 0, 120);
    if ("blockWords" in body) session.settings.blockWords = arrayOfWords(body.blockWords);
    if ("brandName" in body) session.settings.brandName = normalizeText(body.brandName, 60) || "AskWave";
    if ("accentColor" in body && /^#[0-9a-fA-F]{6}$/.test(body.accentColor)) session.settings.accentColor = body.accentColor;
    if ("logoUrl" in body) session.settings.logoUrl = normalizeText(body.logoUrl, 400);
    if ("categories" in body) session.settings.categories = normalizeCategories(body.categories);
    schedulePersist();
    broadcast(session);
    return sendJson(res, 200, safePresenterSession(session));
  }

  if ((method === "POST" || method === "GET") && parts[3] === "end") {
    // Duplicate end block removed
    const presenterKeyHeader = req.headers["x-presenter-key"];
    const presenterKeyQuery = url.searchParams.get("key");
    const isPresenter = presenterKeyHeader === session.presenterKey || presenterKeyQuery === session.presenterKey;
    if (!isPresenter) return sendJson(res, 403, { error: "Presenter key required" });
    session.eventEndedAt = nowIso();
    schedulePersist();
    // Notify all clients about session end
    broadcast(session);
    // Close audience SSE connections after ending session
    const clientsSet = sseClients.get(session.code);
    if (clientsSet) {
        // Close and remove only audience clients
        for (const client of Array.from(clientsSet)) {
            if (!client.presenter) {
                try { client.res.end(); } catch {}
                clientsSet.delete(client);
            }
        }
        // If no presenter clients remain, clean up the set
        if (clientsSet.size === 0) sseClients.delete(session.code);
    }
    return sendJson(res, 200, { eventEndedAt: session.eventEndedAt });
  }

  if (method === "GET" && parts[3] === "analytics") {
    if (!requirePresenter(session, req)) return sendJson(res, 403, { error: "Presenter key required" });
    return sendJson(res, 200, analyticsFor(session));
  }

  if (method === "GET" && parts[3] === "export.csv") {
    if (url.searchParams.get("key") !== session.presenterKey) return sendText(res, 403, "Presenter key required");
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${session.code}-qa-report.csv"`
    });
    return res.end(csvReport(session));
  }

  if (method === "GET" && parts[3] === "export.pdf") {
    if (url.searchParams.get("key") !== session.presenterKey) return sendText(res, 403, "Presenter key required");
    const pdf = pdfReport(session);
    res.writeHead(200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${session.code}-qa-report.pdf"`
    });
    return res.end(pdf);
  }

  return sendJson(res, 404, { error: "Unknown API route" });
}

function applyQuestionAction(question, body) {
  const action = body.action;
  if (action === "approve") question.status = "visible";
  if (action === "hide") question.status = "hidden";
  if (action === "unhide") question.status = "visible";
  if (action === "pin") question.pinned = true;
  if (action === "unpin") question.pinned = false;
  if (action === "answer") {
    question.status = "answered";
    question.answerText = normalizeText(body.answerText, 1000);
  }
  if (action === "markAnswered") question.status = "answered";
  if (action === "reopen") question.status = "visible";
  question.updatedAt = nowIso();
}

function normalizeCategory(category, allowed) {
  const clean = normalizeText(category, 40);
  return allowed.includes(clean) ? clean : allowed[0];
}

function normalizeCategories(input) {
  const values = arrayOfWords(input).map((item) => item.slice(0, 40));
  const unique = [...new Set(values)].filter(Boolean);
  return unique.length ? unique.slice(0, 8) : ["General", "Product", "People", "Process"];
}

function arrayOfWords(input) {
  if (Array.isArray(input)) return input.map((item) => normalizeText(item, 60)).filter(Boolean);
  return String(input || "")
    .split(",")
    .map((item) => normalizeText(item, 60))
    .filter(Boolean);
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvReport(session) {
  const rows = [
    ["Session", session.title],
    ["Code", session.code],
    ["Created", session.createdAt],
    [],
    ["Question", "Category", "Author", "Anonymous", "Votes", "Status", "Pinned", "Created", "Answer"]
  ];
  for (const q of sortedQuestions(session.questions, true)) {
    rows.push([q.text, q.category, q.authorName, q.anonymous, q.votes, q.status, q.pinned, q.createdAt, q.answerText]);
  }
  return rows.map((row) => row.map(csvEscape).join(",")).join("\n");
}

function pdfEscape(value) {
  return String(value ?? "").replace(/[\\()]/g, "\\$&");
}

function pdfReport(session) {
  const lines = [
    `${session.title} Q&A Report`,
    `Session code: ${session.code}`,
    `Created: ${session.createdAt}`,
    `Questions: ${session.questions.length} | Response rate: ${analyticsFor(session).responseRate}%`,
    ""
  ];
  for (const q of sortedQuestions(session.questions, true).slice(0, 42)) {
    lines.push(`${q.votes} votes [${q.status}] ${q.text}`);
    if (q.answerText) lines.push(`Answer: ${q.answerText}`);
  }
  const content = lines
    .map((line, index) => `BT /F1 10 Tf 48 ${760 - index * 16} Td (${pdfEscape(line.slice(0, 110))}) Tj ET`)
    .join("\n");
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj",
    "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
    `5 0 obj << /Length ${Buffer.byteLength(content)} >> stream\n${content}\nendstream endobj`
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const object of objects) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${object}\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer << /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

async function createServer() {
  await loadStore();
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
      return await serveStatic(req, res, url.pathname);
    } catch (error) {
      const status = error.status || 500;
      sendJson(res, status, { error: status === 500 ? "Server error" : error.message });
      if (status === 500) console.error(error);
    }
  });
}

if (require.main === module) {
  createServer().then((server) => {
    server.listen(PORT, "0.0.0.0", () => {
      console.log(`AskWave running at http://localhost:${PORT}`);
      for (const address of lanAddresses()) {
        console.log(`Mobile/LAN URL: http://${address}:${PORT}`);
      }
    });
  });
}

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((item) => item && item.family === "IPv4" && !item.internal)
    .map((item) => item.address);
}

module.exports = {
  createServer,
  analyticsFor,
  csvReport,
  pdfReport,
  sortedQuestions,
  _internal: { normalizeCategories, blockedByWords, hashSecret, verifySecret }
};
