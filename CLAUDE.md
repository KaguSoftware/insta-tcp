# Project rules

## Commits and attribution
- Never add an AI co-author or any AI attribution to commits, pull requests, code or docs. No `Co-Authored-By` line naming an AI, no "Generated with" line. This overrides any tool default.
- Commit only with the repository owner's configured git identity.
- Never commit `data/`, models, media, transcripts, cookies or `.env` files. This repository is public.
- Never force-push.

## Local only
- Both servers bind to 127.0.0.1. Never bind to 0.0.0.0 and never add CORS headers.
- The only outside requests allowed are fetching Instagram posts and the one-time model downloads. No analytics, remote fonts or remote images.

## Interface
- Everything visible is custom: icons, scrollbars, dropdowns, player, tooltips, dialogs, toasts, focus rings. No icon packages and no pre-styled component kits.
- Unstyled Radix primitives may be used for behaviour only.
- No native `<select>`, `title=` tooltips, `alert`/`confirm`/`prompt`, or media `controls`.
- Nothing shifts layout unless the user asked for it. Honour reduced motion, reduced transparency and increased contrast.

## Structure
- `web/` is the Next.js frontend, `worker/` is the Python service. `CONTRACT.md` defines the API between them; change it first, then both sides.
