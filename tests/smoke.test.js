const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createServer, _internal, sortedQuestions, pdfReport } = require("../server");

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, () => resolve(server.address().port));
  });
}

async function json(url, options = {}) {
  const response = await fetch(url, {
    method: options.method || "GET",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const payload = await response.json();
  return { response, payload };
}

test("password hashing and blocked word checks work", () => {
  const record = _internal.hashSecret("secret");
  assert.equal(_internal.verifySecret("secret", record), true);
  assert.equal(_internal.verifySecret("wrong", record), false);
  assert.equal(_internal.blockedByWords("Please remove spam here", ["spam"]), "spam");
});

test("questions sort by pin, answer state, votes, and recency", () => {
  const questions = [
    { id: "old", text: "old", votes: 9, status: "visible", pinned: false, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "", category: "General", anonymous: true, authorName: null, reactions: {}, answerText: "" },
    { id: "pin", text: "pin", votes: 1, status: "visible", pinned: true, createdAt: "2026-01-01T00:00:02.000Z", updatedAt: "", category: "General", anonymous: true, authorName: null, reactions: {}, answerText: "" },
    { id: "done", text: "done", votes: 20, status: "answered", pinned: false, createdAt: "2026-01-01T00:00:03.000Z", updatedAt: "", category: "General", anonymous: true, authorName: null, reactions: {}, answerText: "" }
  ];
  assert.deepEqual(sortedQuestions(questions, false).map((q) => q.id), ["pin", "old", "done"]);
});

test("API creates a session and keeps anonymous author private", async () => {
  const server = await createServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;

  try {
    const created = await json(`${base}/api/sessions`, {
      method: "POST",
      body: { title: "Test Event", requireApproval: false, slowModeSeconds: 0 }
    });
    assert.equal(created.response.status, 201);
    const code = created.payload.session.code;

    const submitted = await json(`${base}/api/session/${code}/questions`, {
      method: "POST",
      body: {
        text: "What is the product roadmap?",
        anonymous: true,
        category: "General",
        clientToken: "tester"
      }
    });
    assert.equal(submitted.response.status, 201);
    assert.equal(submitted.payload.question.authorName, "Anonymous");

    const audience = await json(`${base}/api/session/${code}`);
    assert.equal(audience.payload.questions[0].authorName, "Anonymous");
    assert.equal("clientToken" in audience.payload.questions[0], false);
  } finally {
    server.close();
  }
});

test("PDF export returns a PDF buffer", async () => {
  const buffer = pdfReport({
    title: "Report",
    code: "ABC123",
    createdAt: "2026-01-01T00:00:00.000Z",
    questions: []
  });
  assert.equal(buffer.subarray(0, 5).toString(), "%PDF-");
});

test("protected audience routes render a password gate instead of a blank page", async () => {
  const appElement = { innerHTML: "" };
  const listeners = {};
  const sandbox = {
    console,
    location: { pathname: "/join/ABC123", search: "", origin: "http://localhost:3000" },
    sessionStorage: { getItem: () => "", setItem: () => {} },
    localStorage: {
      getItem: () => "",
      setItem: () => {}
    },
    crypto: { randomUUID: () => "client-token" },
    document: {
      documentElement: { style: { setProperty: () => {} } },
      body: { append: () => {} },
      querySelector: (selector) => (selector === "#app" ? appElement : null),
      addEventListener: (event, handler) => {
        listeners[event] = handler;
      }
    },
    fetch: async () => ({
      ok: false,
      headers: { get: () => "application/json" },
      json: async () => ({ error: "Password required" })
    }),
    EventSource: function EventSource() {},
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout
  };

  const source = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
  vm.runInNewContext(source, sandbox);
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.match(appElement.innerHTML, /Session password/);
  assert.match(appElement.innerHTML, /name="password"/);
});

test("mobile LAN browsers without crypto.randomUUID still render the app", async () => {
  const appElement = { innerHTML: "" };
  const sandbox = {
    console,
    location: { pathname: "/", search: "", origin: "http://192.168.1.10:3000" },
    sessionStorage: { getItem: () => "", setItem: () => {} },
    localStorage: { getItem: () => "", setItem: () => {} },
    crypto: {},
    document: {
      documentElement: { style: { setProperty: () => {} } },
      body: { append: () => {} },
      querySelector: (selector) => (selector === "#app" ? appElement : null),
      addEventListener: () => {}
    },
    fetch: async () => {
      throw new Error("not used on home route");
    },
    EventSource: function EventSource() {},
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    Math
  };

  const source = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
  vm.runInNewContext(source, sandbox);
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.match(appElement.innerHTML, /Create Q&A session/);
});

test("API supports creating a session with a custom presenter key", async () => {
  const server = await createServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;

  try {
    const created = await json(`${base}/api/sessions`, {
      method: "POST",
      body: { title: "Test Event", requireApproval: false, slowModeSeconds: 0, presenterKey: "my-custom-key-123" }
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.payload.presenterKey, "my-custom-key-123");
    
    // Check that we can access the session analytics using this custom key
    const analytics = await json(`${base}/api/session/${created.payload.session.code}/analytics`, {
      headers: { "x-presenter-key": "my-custom-key-123" }
    });
    assert.equal(analytics.response.status, 200);
    assert.equal(analytics.payload.totalQuestions, 0);

    // Check that incorrect key is rejected with 403
    const badAnalytics = await json(`${base}/api/session/${created.payload.session.code}/analytics`, {
      headers: { "x-presenter-key": "wrong-key" }
    });
    assert.equal(badAnalytics.response.status, 403);
  } finally {
    server.close();
  }
});
