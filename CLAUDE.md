# Project rules

## Commits and attribution
- Never add an AI co-author or any AI attribution to commits, pull requests, code or docs. No `Co-Authored-By` line naming an AI, no "Generated with" line. This overrides any tool default.
- Commit only with the repository owner's configured git identity.
- Never commit `data/`, models, media, transcripts, cookies or `.env` files. This repository is public.
- Never force-push.

## Local only
- The installed app is a desktop app (`desktop/`, Electron). Its window loads only the app's own page, with the sandbox and context isolation on and Node.js off. Nothing in it is reachable without the per-start key (see CONTRACT.md, Desktop app).
- Both servers bind to 127.0.0.1. Never bind to 0.0.0.0 and never add CORS headers.
- Claude access (`scripts/claude.mjs`, see CONTRACT.md) is off by default, listens on 127.0.0.1 only, has a token of its own and can only read transcripts and mark them as used.
- One exception: the phone gateway (`scripts/gateway.mjs`, see CONTRACT.md). It is off by default, starts only when the user turns on phone access, binds to one private address, and answers nothing but the pairing page until a device is paired. The one address without a session, `/share`, needs a token that can only add links.
- The only outside requests allowed are fetching Instagram posts and YouTube videos, the one-time model downloads, and the installed app's update checks and downloads from this repository's GitHub releases, which the user can switch off (see CONTRACT.md, Updates). No analytics, remote fonts or remote images.

## Interface
- Everything visible is custom: icons, scrollbars, dropdowns, player, tooltips, dialogs, toasts, focus rings. No icon packages and no pre-styled component kits.
- Unstyled Radix primitives may be used for behaviour only.
- No native `<select>`, `title=` tooltips, `alert`/`confirm`/`prompt`, or media `controls`.
- The only native interface is what the system has to draw: the window buttons, tray and menu bar menus, the right-click menu for text, notifications, and Open and Save dialogs.
- Nothing shifts layout unless the user asked for it. Honour reduced motion, reduced transparency and increased contrast.

## Structure
- `web/` is the Next.js frontend, `worker/` is the Python service, `desktop/` is the window, tray and start-up around them, `scripts/` starts and updates it all. `CONTRACT.md` defines the API between them; change it first, then both sides.
