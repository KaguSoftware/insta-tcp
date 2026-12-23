# Design

**A blank page that fills with words.** No sidebar, no dashboard, no cards. One field, a plain list, and a transcript that reads like an article. Premium comes from restraint: spacing, type and timing. The mascot is the only cartoon on the page and the only thing with personality.

**It should feel like a Kindle in dark mode.** Dark is the default theme: a dim near-black page, warm grey text that never reaches white, no glow, no colour, nothing asking for attention. You forget the app and read.

## Rules
- Two typefaces with separate jobs. Literata (`font-read`) for everything the video said and for transcript titles. Atkinson Hyperlegible Next (`font-body`) for the interface around it. Hierarchy comes from size, weight (400, 500, 650) and space.
- Neutral tokens from `globals.css` only. One filled button per view. No outlines around things, no gradients, no badges, chips, coloured status pills or icon-in-a-circle. Shadow only on the field, menus, dialogs and the player.
- Separate with space first, then one `--line`. Never box a list.
- Prefer a word to an icon. Icons appear only where a word would be silly (play, close, search, clear), 20px, 1.75px stroke, no fill accents.
- Left aligned, one column, 640px wide, generous top margin. Transcript body about 21px on 1.62 leading.
- Every control is custom, including scrollbars, menus, the player, tooltips and focus rings. Radix for behaviour only.
- Motion: critically damped springs, 0.3 to 0.4 s, interruptible, transform and opacity. Press feedback at pointer-down. Bounce only on the mascot. No entrance animations on load. Reduced motion becomes short fades.
- Nothing shifts layout by itself. Sentence case. Plain words. No emoji, no exclamation marks.

## Screens
**Home `/`**: the mascot sits on the top edge of the field. The field takes one or many links, or a dropped or chosen file anywhere in the window. Below it, one list, newest first: title left, duration right. A running item shows its stage in words and a hairline progress line on the row's own separator. A failed item shows what happened and what to do, with Retry. Search appears once there are more than eight items. Row actions (delete, retry, cancel) show on hover, focus or, on touch, always as one quiet menu.

**Transcript `/t/<id>`**: title, one meta line, then paragraphs. Submitting a single link goes straight here, and the words arrive live with the mascot sitting at the end of the text, listening. This is the memorable moment; spend the craft here. When done, clicking any sentence plays from it and the spoken sentence gets a quiet `--mark` behind it. Actions are words: Copy, Export, Show times, English. A small floating player holds play, position and speed. The post's caption sits behind a "Caption" disclosure.

**Empty, error, not found**: the mascot plus one sentence and one action.

**The Aa menu**: one quiet "Aa" button in the top corner of both screens, like an e-reader. It holds text size (five steps, applied to the transcript through a `--read-size` variable, stored locally) and theme (Dark, Light, System). Nothing else is a setting.
