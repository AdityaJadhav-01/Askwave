<<<<<<< HEAD
# AskWave - Real-Time Q&A Platform

AskWave is a Slido-style live Q&A platform for conferences, all-hands meetings, classrooms, and webinars. Audience members join with a short code, submit questions, upvote popular topics, and react in real time. Presenters moderate, answer, pin, hide, approve, analyze, and export the session.

## Features

- Create Q&A sessions with unique join codes and optional passwords.
- Mobile-friendly audience submission with anonymous mode.
- Real-time question and vote updates using Server-Sent Events.
- Presenter moderation: approve, hide, unhide, pin, unpin, answer, reopen.
- Projector screen with large live vote counters.
- Word filtering, approval queue, and slow-mode rate limiting.
- Presenter analytics: response rate, questions per minute, pending/hidden counts, top categories.
- CSV and PDF report export.
- Custom brand name, logo URL, accent color, categories, and moderation settings.
- Session persistence with 30-day post-event retention cleanup.

## Run Locally

```bash
npm start
```

Open:

- App: http://localhost:3000
- Audience: generated after creating a session
- Presenter: generated after creating a session
- Projector: generated after creating a session

No package install is required because the implementation uses Node.js built-in modules.

## Open on Mobile During Development

Do not open `localhost:3000` on your phone. On a phone, `localhost` means the phone itself, not your laptop/PC.

1. Start the server in VS Code:

   ```bash
   npm start
   ```

2. Look at the terminal output. It prints a line like:

   ```text
   Mobile/LAN URL: http://{address}:3000
   ```

3. Make sure your phone and computer are on the same Wi-Fi.
4. Open that `Mobile/LAN URL` on your phone.
5. If it does not load, allow Node.js through Windows Firewall and restart `npm start`.

## Test

```bash
npm test
```

## Submission Notes

The app is built as a production-shaped Node.js platform with no third-party dependencies so it can run reliably in restricted evaluation environments. `ARCHITECTURE.md` explains the real-time flow, scale path for 1,000+ users, moderation pipeline, anonymity guarantees, persistence, and deployment approach.



## Important Paths

- `server.js` - HTTP API, real-time SSE, persistence, moderation, exports.
- `public/app.js` - audience, presenter, and projector SPA logic.
- `public/styles.css` - responsive UI and projector styling.
- `ARCHITECTURE.md` - architecture and moderation flow.
- `AI_DECLARATION.md` and `prompts/` - required AI-use disclosure materials.
=======
# Askwave
AskWave is a Slido-style live Q&amp;A platform for conferences, all-hands meetings, classrooms, and webinars. Audience members join with a short code, submit questions, upvote popular topics, and react in real time. Presenters moderate, answer, pin, hide, approve, analyze, and export the session.
>>>>>>> 5f79c66642216d1613157c820bfb998d87fee6da
