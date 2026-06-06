function readStorage(storage, key) {
  try {
    return storage?.getItem(key) || "";
  } catch {
    return "";
  }
}

function writeStorage(storage, key, value) {
  try {
    storage?.setItem(key, value);
  } catch {
    // Storage can be blocked on some mobile/private browser modes.
  }
}

function createClientToken() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    try {
      return globalThis.crypto.randomUUID();
    } catch {
      // Non-secure LAN origins can expose crypto but block randomUUID.
    }
  }
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return `client_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  }
  return `client_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

const state = {
  path: location.pathname,
  params: new URLSearchParams(location.search),
  session: null,
  presenterKey: null,
  password: readStorage(globalThis.sessionStorage, "askwave_password"),
  eventSource: null,
  lastVotes: new Map(),
  submitting: false,
  fromEvent: false,
  lastError: null
};

const app = document.querySelector("#app");
const clientToken = readStorage(globalThis.localStorage, "askwave_client") || createClientToken();
writeStorage(globalThis.localStorage, "askwave_client", clientToken);

function route() {
  // Refresh path and query params on each navigation
  state.path = location.pathname;
  state.params = new URLSearchParams(location.search);
  const [view, code] = state.path.split("/").filter(Boolean);
  if (view === "join" && code) return renderAudience(code.toUpperCase());
  if (view === "presenter" && code) return renderPresenter(code.toUpperCase());
  if (view === "projector" && code) return renderProjector(code.toUpperCase());
  return renderHome();
}

function shell(content, options = {}) {
  const brand = state.session?.settings?.brandName || "AskWave";
  const accent = state.session?.settings?.accentColor || "#116A7B";
  document.documentElement.style.setProperty("--accent", accent);
  return `
    <div class="shell ${options.projector ? "projector" : ""}">
      <header class="topbar">
        <a class="brand" href="/" aria-label="AskWave home">
          ${state.session?.settings?.logoUrl ? `<img src="${escapeHtml(state.session.settings.logoUrl)}" alt="">` : `<img src="/mark.svg" alt="">`}
          <span>${escapeHtml(brand)}<small>${escapeHtml(state.session?.title || "Real-time Q&A")}</small></span>
        </a>
        <nav class="nav-actions">${options.actions || ""}</nav>
      </header>
      <main class="main">${content}</main>
    </div>
  `;
}

function renderHome() {
  closeEvents();
  app.innerHTML = shell(`
    <div class="home-grid">
      <section class="intro-band">
        <h1>Live Q&A for rooms that move fast.</h1>
        <p>Audience questions, real-time voting, moderation, analytics, projector mode, and exports in one event-ready platform.</p>
        <div class="row">
          <a class="button secondary" href="#create">Create session</a>
          <a class="button ghost" href="#join">Join with code</a>
        </div>
      </section>

      <aside class="panel" id="join">
        <h2 class="section-title">Join session</h2>
        <form class="form-grid" data-action="join-code">
          <label class="field">
            <span>Session code</span>
            <input class="input" name="code" placeholder="ABC123" autocomplete="off" required />
          </label>
          <div class="split">
            <button class="button" type="submit">Join audience</button>
            <button class="button secondary" type="button" data-action="join-presenter">As presenter</button>
          </div>
        </form>
      </aside>
    </div>

    <section class="panel" id="create" style="margin-top:20px">
      <div class="toolbar">
        <div>
          <h2 class="section-title">Create Q&A session</h2>
          <div class="muted">Presenter links are generated with a private key.</div>
        </div>
      </div>
      <form class="form-grid" data-action="create-session">
        <div class="split">
          <label class="field">
            <span>Event title</span>
            <input class="input" name="title" value="All Hands Q&A" required />
          </label>
          <label class="field">
            <span>Optional password (audience)</span>
            <input class="input" name="password" type="password" placeholder="Leave empty for open access" />
          </label>
        </div>
        <div class="split">
          <label class="field">
            <span>Presenter key</span>
            <input class="input" name="presenterKey" placeholder="Choose a key to moderate/re-enter this session" required />
          </label>
          <label class="field">
            <span>Slow mode seconds</span>
            <input class="input" name="slowModeSeconds" type="number" min="0" max="120" value="8" />
          </label>
        </div>
        <div class="split">
          <label class="field">
            <span>Brand name</span>
            <input class="input" name="brandName" value="AskWave" />
          </label>
          <label class="field">
            <span>Accent color</span>
            <input class="input" name="accentColor" type="color" value="#116A7B" />
          </label>
        </div>
        <div class="split" style="grid-template-columns: 1fr;">
          <label class="field">
            <span>Blocked words</span>
            <input class="input" name="blockWords" placeholder="spam, abuse, banned term" />
          </label>
        </div>
        <div class="row">
          <label class="toggle"><input type="checkbox" name="allowAnonymous" checked /><span>Allow anonymous questions</span></label>
          <label class="toggle"><input type="checkbox" name="requireApproval" /><span>Require approval</span></label>
        </div>
        <button class="button" type="submit">Create session</button>
      </form>
    </section>
  `);
}

async function renderAudience(code) {
  const password = state.password;
  if (state.session?.eventEndedAt && state.session?.code === code) {
    // Session has ended for this code, redirect audience to home
    location.href = '/';
    return;
  }
  if (state.fromEvent && state.session?.code === code) {
    state.fromEvent = false;
  } else {
    await loadSession(code, { password });
  }
  if (!state.session) {
    return renderAccessGate(code, "audience");
  }
  connectEvents(code, { password });
  const s = state.session;
  app.innerHTML = shell(`
    ${s.hasPassword && !password ? passwordModal(code, "audience") : ""}
    <div class="dashboard-grid audience-grid">
      <section>
        <div class="toolbar">
          <div>
            <h1 class="section-title">${escapeHtml(s.title)}</h1>
            <div class="muted">Code ${s.code} &middot; ${s.analytics.totalQuestions} questions &middot; ${s.analytics.totalVotes} votes</div>
          </div>
          <span class="pill ok">Live</span>
        </div>
        <div class="question-list">${questionList(s.questions, "audience")}</div>
      </section>
      <aside class="panel">
        <h2 class="section-title">Ask a question</h2>
        <form class="form-grid" data-action="submit-question">
          <label class="field">
            <span>Question</span>
            <textarea class="textarea" name="text" maxlength="500" placeholder="What would you like to ask?" required></textarea>
          </label>
          <div class="split">
            <label class="field">
              <span>Category</span>
              <select class="select" name="category">${(s.settings.categories || []).map((c) => `<option>${escapeHtml(c)}</option>`).join("")}</select>
            </label>
            <label class="field">
              <span>Name</span>
              <input class="input" name="authorName" placeholder="Guest" />
            </label>
          </div>
          <label class="toggle">
            <input type="checkbox" name="anonymous" ${s.settings.allowAnonymous ? "checked" : "disabled"} />
            <span>Submit anonymously</span>
          </label>
          <button class="button" type="submit">Submit question</button>
          <div class="muted">Slow mode: ${s.settings.slowModeSeconds}s</div>
        </form>
      </aside>
    </div>
  `, {
    actions: `
      <a class="button ghost small" href="/presenter/${s.code}">Presenter</a>
      <a class="button ghost small" href="/projector/${s.code}">Projector</a>
      <a class="button ghost small" href="/">New session</a>
    `
  });
}

async function renderPresenter(code) {
  state.presenterKey = state.params.get("key") || readStorage(globalThis.localStorage, `askwave_presenter_${code}`) || "";
  if (state.presenterKey) writeStorage(globalThis.localStorage, `askwave_presenter_${code}`, state.presenterKey);
  // If no presenter key, prompt for it before loading session
  if (!state.presenterKey) {
    app.innerHTML = shell(`
      <section class="panel modal">
        <h1 class="section-title">Presenter access</h1>
        <form class="form-grid" data-action="presenter-key">
          <label class="field"><span>Presenter key</span><input class="input" name="key" required /></label>
          <button class="button" type="submit">Open dashboard</button>
        </form>
      </section>
    `);
    return;
  }
  if (state.fromEvent && state.session?.code === code) {
    state.fromEvent = false;
  } else {
    await loadSession(code, { key: state.presenterKey });
  }
  if (!state.session) {
    app.innerHTML = shell(`
      <section class="panel modal">
        <h1 class="section-title">Presenter access</h1>
        <form class="form-grid" data-action="presenter-key">
          <label class="field"><span>Presenter key</span><input class="input" name="key" required /></label>
          <button class="button" type="submit">Open dashboard</button>
        </form>
      </section>
    `);
    return;
  }
  connectEvents(code, { key: state.presenterKey });
  const s = state.session;
  const a = s.analytics || {};
  app.innerHTML = shell(`
    <section class="stats-grid">
      ${stat("Questions", a.totalQuestions ?? 0)}
      ${stat("Pending", a.pendingQuestions ?? 0)}
      ${stat("Response", `${a.responseRate ?? 0}%`)}
      ${stat("Q/min", a.questionsPerMinute ?? 0)}
    </section>
    <div class="dashboard-grid">
      <section>
        <div class="toolbar">
          <div>
            <h1 class="section-title">${escapeHtml(s.title)}</h1>
            <div class="muted">Presenter dashboard &middot; Code ${s.code}</div>
          </div>
          <div class="row">
            <a class="button ghost small" href="/api/session/${s.code}/export.csv?key=${encodeURIComponent(state.presenterKey)}">CSV</a>
            <a class="button ghost small" href="/api/session/${s.code}/export.pdf?key=${encodeURIComponent(state.presenterKey)}">PDF</a>
            <a class="button secondary small" href="/projector/${s.code}" target="_blank" rel="noreferrer">Projector</a>
          </div>
        </div>
        <div class="question-list">${questionList(s.questions, "presenter")}</div>
      </section>
      <aside class="panel">
        <h2 class="section-title">Moderation</h2>
        <form class="settings-grid" data-action="update-settings">
          <label class="toggle"><input type="checkbox" name="allowAnonymous" ${s.settings.allowAnonymous ? "checked" : ""} /><span>Allow anonymous</span></label>
          <label class="toggle"><input type="checkbox" name="requireApproval" ${s.settings.requireApproval ? "checked" : ""} /><span>Require approval</span></label>
          <label class="field"><span>Slow mode seconds</span><input class="input" type="number" name="slowModeSeconds" min="0" max="120" value="${s.settings.slowModeSeconds}" /></label>
          <label class="field"><span>Blocked words</span><input class="input" name="blockWords" value="${escapeAttr((s.settings.blockWords || []).join(", "))}" /></label>
          <label class="field"><span>Brand name</span><input class="input" name="brandName" value="${escapeAttr(s.settings.brandName)}" /></label>
          <label class="field"><span>Accent color</span><input class="input" name="accentColor" type="color" value="${escapeAttr(s.settings.accentColor)}" /></label>
          <button class="button" type="submit">Save settings</button>
        </form>
        <hr style="border:0;border-top:1px solid var(--line);margin:18px 0">
        <h2 class="section-title">Top categories</h2>
        <div class="question-list">
          ${(a.topCategories && a.topCategories.length ? a.topCategories.map((item) => `<div class="row"><span class="pill">${escapeHtml(item.category)}</span><strong>${item.count}</strong></div>`).join("") : `<div class="muted">No questions yet.</div>`)}
        </div>
      </aside>
    </div>
  `, {
    actions: `
      <a class="button ghost small" href="/join/${s.code}">Audience</a>
      <button class="button danger small" data-action="end-session" type="button">End</button>
    `
  });
}

async function renderProjector(code) {
  if (state.fromEvent && state.session?.code === code) {
    state.fromEvent = false;
  } else {
    await loadSession(code, { password: state.password });
  }
  if (!state.session) {
    return renderAccessGate(code, "projector");
  }
  connectEvents(code, { password: state.password });
  const s = state.session;
  const top = s.questions.slice(0, 8);
  app.innerHTML = shell(`
    ${s.hasPassword && !state.password ? passwordModal(code, "projector") : ""}
    <section class="projector-title">
      <div>
        <h1>${escapeHtml(s.title)}</h1>
        <div class="muted">Live questions &middot; ${s.code}</div>
      </div>
      <span class="pill ok">${s.analytics.totalVotes} votes</span>
    </section>
    <div class="projector-list">
      ${top.length ? top.map((q) => projectorCard(q)).join("") : `<div class="empty">No visible questions yet.</div>`}
    </div>
  `, { projector: true, actions: `<a class="button secondary small" href="/join/${s.code}">Ask</a>` });
}

function questionList(questions, role) {
  if (!questions.length) return `<div class="panel empty">No questions yet.</div>`;
  return questions.map((q) => questionCard(q, role)).join("");
}

function questionCard(q, role) {
  const statusPill = q.status === "answered" ? "ok" : q.status === "pending" ? "warn" : q.status === "hidden" ? "danger" : "";
  const oldVote = state.lastVotes.get(q.id);
  const bump = oldVote !== undefined && oldVote !== q.votes ? "bump" : "";
  state.lastVotes.set(q.id, q.votes);
  return `
    <article class="card question-card ${q.status === "hidden" ? "hidden" : ""}" data-question-id="${q.id}">
      <button class="vote-button" data-action="vote" ${role === "presenter" ? "disabled" : ""} aria-label="Upvote question">
        <span class="vote-count ${bump}">${q.votes}</span>
        <span class="vote-label">votes</span>
      </button>
      <div class="question-main">
        <p class="question-text">${escapeHtml(q.text)}</p>
        <div class="meta">
          ${q.pinned ? `<span class="pill">Pinned</span>` : ""}
          <span class="pill ${statusPill}">${escapeHtml(q.status)}</span>
          <span>${escapeHtml(q.category)}</span>
          <span>${escapeHtml(q.authorName || "Anonymous")}</span>
          <span>${timeAgo(q.createdAt)}</span>
        </div>
        ${answerBlock(q, role)}
        ${role === "audience" ? reactions(q) : presenterActions(q)}
      </div>
    </article>
  `;
}

function answerBlock(q, role) {
  if (!q.answerText) return "";
  if (role === "presenter") {
    return `<div class="answer"><strong>Answer:</strong> ${escapeHtml(q.answerText)}</div>`;
  }
  const panelId = `answer-${q.id}`;
  return `
    <div class="answer-preview">
      <span class="pill ok">Answer available</span>
      <button class="button ghost small" type="button" data-action="toggle-answer" aria-expanded="false" aria-controls="${panelId}">View answer</button>
    </div>
    <div class="answer is-hidden" id="${panelId}" hidden><strong>Answer:</strong> ${escapeHtml(q.answerText)}</div>
  `;
}

function reactions(q) {
  return `
    <div class="reactions">
      <button class="reaction" data-action="react" data-reaction="applause">Applause ${q.reactions.applause}</button>
      <button class="reaction" data-action="react" data-reaction="laugh">Laugh ${q.reactions.laugh}</button>
      <button class="reaction" data-action="react" data-reaction="surprise">Surprise ${q.reactions.surprise}</button>
    </div>
  `;
}

function presenterActions(q) {
  return `
    <div class="moderation-actions">
      ${q.status === "pending" ? `<button class="button small" data-action="moderate" data-moderation="approve">Approve</button>` : ""}
      ${q.status !== "hidden" ? `<button class="button ghost small" data-action="moderate" data-moderation="hide">Hide</button>` : `<button class="button small" data-action="moderate" data-moderation="unhide">Unhide</button>`}
      ${q.pinned ? `<button class="button ghost small" data-action="moderate" data-moderation="unpin">Unpin</button>` : `<button class="button ghost small" data-action="moderate" data-moderation="pin">Pin</button>`}
      ${q.status === "answered" ? `<button class="button ghost small" data-action="moderate" data-moderation="reopen">Reopen</button>` : `<button class="button secondary small" data-action="quick-answer">Answer</button>`}
    </div>
  `;
}

function projectorCard(q) {
  return `
    <article class="projector-card" data-question-id="${q.id}">
      <div>
        <div class="vote-count">${q.votes}</div>
        <div class="vote-label">votes</div>
      </div>
      <div>
        <p class="question-text">${escapeHtml(q.text)}</p>
        <div class="meta">${q.pinned ? `<span class="pill">Pinned</span>` : ""}<span>${escapeHtml(q.category)}</span><span>${escapeHtml(q.authorName || "Anonymous")}</span></div>
      </div>
    </article>
  `;
}

function stat(label, value) {
  return `<div class="card stat"><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></div>`;
}

function passwordModal(code, role) {
  return `
    <div class="modal-backdrop">
      <section class="panel modal">
        <h1 class="section-title">Session password</h1>
        <form class="form-grid" data-action="session-password" data-code="${code}" data-role="${role}">
          <label class="field"><span>Password</span><input class="input" name="password" type="password" required autofocus /></label>
          <button class="button" type="submit">Enter session</button>
        </form>
      </section>
    </div>
  `;
}

function renderAccessGate(code, role) {
  const needsPassword = state.lastError === "Password required";
  const content = needsPassword
    ? passwordModal(code, role)
    : `
      <section class="panel modal">
        <h1 class="section-title">Session unavailable</h1>
        <p class="muted">${escapeHtml(state.lastError || "Could not load this session.")}</p>
        <a class="button" href="/">Go home</a>
      </section>
    `;
  app.innerHTML = shell(content);
}

async function loadSession(code, auth = {}) {
  const qs = new URLSearchParams();
  if (auth.password) qs.set("password", auth.password);
  if (auth.key) qs.set("key", auth.key);
  const result = await api(`/api/session/${code}${qs.toString() ? `?${qs}` : ""}`, { quiet: true });
  state.lastError = result?.error || null;
  state.session = result && !result.error ? result : null;
  if (result?.error && result.error !== "Password required") toast(result.error, true);
}

function connectEvents(code, auth = {}) {
  const qs = new URLSearchParams();
  if (auth.password) qs.set("password", auth.password);
  if (auth.key) qs.set("key", auth.key);
  const url = `/api/session/${code}/events${qs.toString() ? `?${qs}` : ""}`;
  if (state.eventSource?.url === new URL(url, location.origin).href) return;
  closeEvents();
  state.eventSource = new EventSource(url);
  state.eventSource.addEventListener("snapshot", (event) => {
    state.session = JSON.parse(event.data);
    state.fromEvent = true;
    Promise.resolve(route()).catch(renderAppError);
    setTimeout(() => document.querySelectorAll(".vote-count.bump").forEach((el) => el.classList.remove("bump")), 240);
  });
  state.eventSource.onerror = () => {
    // If the session has been marked as ended, redirect audience to home
    if (state.session?.eventEndedAt) {
      location.href = '/';
    }
  };
}

function closeEvents() {
  if (state.eventSource) state.eventSource.close();
  state.eventSource = null;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method || "GET",
    headers: {
      "Content-Type": "application/json",
      ...(options.presenter ? { "X-Presenter-Key": state.presenterKey } : {})
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const type = response.headers.get("content-type") || "";
  const payload = type.includes("json") ? await response.json() : await response.text();
  if (!response.ok && !options.quiet) {
    toast(payload.error || "Request failed", true);
  }
  return payload;
}

document.addEventListener("submit", async (event) => {
  const form = event.target.closest("form");
  if (!form) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  const action = form.dataset.action;

  if (action === "join-code") {
    location.href = `/join/${String(data.code || "").trim().toUpperCase()}`;
  }

  if (action === "create-session") {
    const payload = {
      ...data,
      allowAnonymous: Boolean(data.allowAnonymous),
      requireApproval: Boolean(data.requireApproval),
      slowModeSeconds: Number(data.slowModeSeconds || 0)
    };
    const result = await api("/api/sessions", { method: "POST", body: payload });
    if (result.presenterKey) {
      writeStorage(globalThis.localStorage, `askwave_presenter_${result.session.code}`, result.presenterKey);
      app.innerHTML = shell(`
        <section class="panel">
          <h1 class="section-title">Session created</h1>
          <div class="code-box">
            <span>Join code</span>
            <strong>${result.session.code}</strong>
            <div class="row">
              <a class="button secondary" href="${result.joinUrl}">Audience</a>
              <a class="button secondary" href="${result.presenterUrl}">Presenter</a>
              <a class="button secondary" href="${result.projectorUrl}">Projector</a>
            </div>
          </div>
        
        </section>
      `);
    }
  }

  if (action === "session-password") {
    state.password = data.password;
    writeStorage(globalThis.sessionStorage, "askwave_password", state.password);
    await route();
  }

  if (action === "presenter-key") {
    const code = state.path.split("/").filter(Boolean)[1].toUpperCase();
    writeStorage(globalThis.localStorage, `askwave_presenter_${code}`, data.key);
    location.href = `/presenter/${code}?key=${encodeURIComponent(data.key)}`;
  }

  if (action === "submit-question" && !state.submitting) {
    state.submitting = true;
    const result = await api(`/api/session/${state.session.code}/questions`, {
      method: "POST",
      body: {
        text: data.text,
        category: data.category,
        authorName: data.authorName,
        anonymous: Boolean(data.anonymous),
        password: state.password,
        clientToken
      }
    });
    state.submitting = false;
    if (!result.error) {
      form.reset();
      toast(state.session.settings.requireApproval ? "Question sent for approval." : "Question submitted.");
    }
  }

  if (action === "update-settings") {
    const payload = {
      allowAnonymous: Boolean(data.allowAnonymous),
      requireApproval: Boolean(data.requireApproval),
      slowModeSeconds: Number(data.slowModeSeconds || 0),
      blockWords: data.blockWords,
      brandName: data.brandName,
      accentColor: data.accentColor
    };
    const result = await api(`/api/session/${state.session.code}/settings`, { method: "PATCH", body: payload, presenter: true });
    if (!result.error) toast("Settings saved.");
  }
});

document.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const card = target.closest("[data-question-id]");
  const qid = card?.dataset.questionId;

  if (target.dataset.action === "vote" && qid) {
    await api(`/api/session/${state.session.code}/questions/${qid}/vote`, {
      method: "POST",
      body: { clientToken }
    });
  }

  if (target.dataset.action === "react" && qid) {
    await api(`/api/session/${state.session.code}/questions/${qid}/react`, {
      method: "POST",
      body: { clientToken, reaction: target.dataset.reaction }
    });
  }

  if (target.dataset.action === "toggle-answer") {
    const panelId = target.getAttribute("aria-controls");
    const panel = panelId ? document.getElementById(panelId) : null;
    if (!panel) return;
    const expanded = target.getAttribute("aria-expanded") === "true";
    target.setAttribute("aria-expanded", String(!expanded));
    target.textContent = expanded ? "View answer" : "Hide answer";
    panel.hidden = expanded;
    panel.classList.toggle("is-hidden", expanded);
  }

  if (target.dataset.action === "moderate" && qid) {
    await api(`/api/session/${state.session.code}/questions/${qid}`, {
      method: "PATCH",
      presenter: true,
      body: { action: target.dataset.moderation }
    });
  }

  if (target.dataset.action === "quick-answer" && qid) {
    const answerText = prompt("Answer shown to the audience");
    if (answerText !== null) {
      const keyParam = state.presenterKey ? `?key=${encodeURIComponent(state.presenterKey)}` : "";
      await api(`/api/session/${state.session.code}/questions/${qid}${keyParam}`, {
        method: "PATCH",
        presenter: true,
        body: { action: "answer", answerText }
      });
    }
  }

  if (target.dataset.action === "end-session") {
    await api(`/api/session/${state.session.code}/end`, { method: "POST", presenter: true });
    toast("Session marked as ended.");
  }

  if (target.dataset.action === "join-presenter") {
    const form = target.closest("form");
    if (form) {
      const code = String(form.code.value || "").trim().toUpperCase();
      if (code) {
        // Use stored presenter key if available to ensure key in URL
        const storedKey = readStorage(globalThis.localStorage, `askwave_presenter_${code}`);
        const url = storedKey ? `/presenter/${code}?key=${encodeURIComponent(storedKey)}` : `/presenter/${code}`;
        location.href = url;
      } else {
        form.code.reportValidity();
      }
    }
  }

  if (target.dataset.action === "copy-created-presenter-link") {
    const link = target.dataset.link;
    navigator.clipboard.writeText(link).then(() => {
      toast("Presenter recovery link copied to clipboard!");
    }).catch(() => {
      toast("Failed to copy. Please select and copy manually.", true);
    });
  }

  if (target.dataset.action === "copy-presenter-link") {
    const link = location.origin + "/presenter/" + state.session.code + "?key=" + encodeURIComponent(state.presenterKey);
    navigator.clipboard.writeText(link).then(() => {
      toast("Presenter recovery link copied to clipboard!");
    }).catch(() => {
      toast("Failed to copy. Please copy manually.", true);
    });
  }
});

function toast(message, error = false) {
  const old = document.querySelector(".toast");
  if (old) old.remove();
  const node = document.createElement("div");
  node.className = `toast ${error ? "error" : ""}`;
  node.textContent = message;
  document.body.append(node);
  setTimeout(() => node.remove(), 3200);
}

function timeAgo(iso) {
  const seconds = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.round(minutes / 60)}h ago`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#039;"
  })[char]);
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, "&#096;");
}

function renderAppError(error) {
  console.error(error);
  const message = typeof error === 'object' && error !== null && error.message ? error.message : 'Could not open AskWave';
  app.innerHTML = shell(`
    <section class="panel modal">
      <h1 class="section-title">${escapeHtml(message)}</h1>
      <p class="muted">Refresh the page. If you are opening this on a phone, use your computer's network IP address instead of localhost.</p>
      <a class="button" href="/">Go home</a>
    </section>
  `);
}

Promise.resolve(route()).catch(renderAppError);
