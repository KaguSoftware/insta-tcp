# Project rules

## Commits and attribution
- Never add an AI co-author or any AI attribution to commits, pull requests, code or docs. No `Co-Authored-By` line naming an AI, no "Generated with" line. This overrides any tool default.
- Commit only with the repository owner's configured git identity.
- Never commit `data/`, models, media, transcripts, cookies or `.env` files. This repository is public.
- Never force-push.

## Local only
- Both servers bind to 127.0.0.1. Never bind to 0.0.0.0 and never add CORS headers.
- One exception: the phone gateway (`scripts/gateway.mjs`, see CONTRACT.md). It is off by default, starts only when the user turns on phone access, binds to one private address, and answers nothing but the pairing page until a device is paired.
- The only outside requests allowed are fetching Instagram posts, the one-time model downloads, and the installed app's update checks and downloads from this repository's GitHub releases, which the user can switch off (see CONTRACT.md, Updates). No analytics, remote fonts or remote images.

## Interface
- Everything visible is custom: icons, scrollbars, dropdowns, player, tooltips, dialogs, toasts, focus rings. No icon packages and no pre-styled component kits.
- Unstyled Radix primitives may be used for behaviour only.
- No native `<select>`, `title=` tooltips, `alert`/`confirm`/`prompt`, or media `controls`.
- Nothing shifts layout unless the user asked for it. Honour reduced motion, reduced transparency and increased contrast.

## Structure
- `web/` is the Next.js frontend, `worker/` is the Python service. `CONTRACT.md` defines the API between them; change it first, then both sides.
