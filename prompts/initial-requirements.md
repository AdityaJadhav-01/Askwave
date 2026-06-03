# Prompt Notes

The project brief requested a real-time Q&A platform similar to Slido:

- Session creation with join codes and optional passwords.
- Audience question submission with anonymous mode.
- Real-time upvoting and popularity sorting.
- Presenter moderation and analytics.
- Projector screen with animated vote counters.
- Word filtering, approval mode, and slow mode.
- CSV/PDF export.
- Architecture documentation and AI declaration.

The implementation was planned as a dependency-light Node.js application with REST APIs, SSE realtime updates, persistent local storage, and production architecture notes for Redis/PostgreSQL scaling.
