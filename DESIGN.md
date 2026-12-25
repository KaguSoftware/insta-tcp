# Design

**A blank page that fills with words.** A few plain pages, and a transcript that reads like an article. No cards. Premium comes from restraint: spacing, type and timing. The mascot is the only cartoon on the page and the only thing with personality.

**It should feel like a Kindle in dark mode.** Dark is the default theme: a dim near-black page, warm grey text that never reaches white, no glow, no colour, nothing asking for attention. You forget the app and read.

## Rules
- Two typefaces with separate jobs. Literata (`font-read`) for everything the video said and for transcript titles. Atkinson Hyperlegible Next (`font-body`) for the interface around it. Hierarchy comes from size, weight (400, 500, 650) and space.
- Neutral tokens from `globals.css` only. One filled button per view, for the thing people came to do. No outlines around things, no gradients (except the dark foot under a title on a cover), no badges, chips, coloured status pills or icon-in-a-circle. Shadow only on the field, menus, dialogs and the player.
- Separate with space first, then one `--line`. Never box a list.
- Actions look like buttons. Anything clickable has a resting shape, an icon plus a word, or sits in an obvious list. Plain grey text is for information only, never for an action. Nothing important appears only on hover.
- Left aligned, one column, 640px wide, generous top margin. Transcript body about 21px on 1.62 leading.
- Every control is custom, including scrollbars, menus, the player, tooltips and focus rings. Radix for behaviour only.
- Motion: critically damped springs, 0.3 to 0.4 s, interruptible, transform and opacity. Press feedback at pointer-down. Bounce only on the mascot. No entrance animations on load. Reduced motion becomes short fades.
- Nothing shifts layout by itself. Sentence case. Plain words. No emoji, no exclamation marks.

## Navigation
Everything is at most two clicks away, and people always see where they are and how to leave.

**Title bar** (desktop app only): a strip of 36px in the page's own colour that moves the window, with the system's window buttons on it and nothing else. It is part of the page, not a bar of its own: no line, no title, no second logo.

**Sidebar** (from 1024px, 272px wide, can be collapsed; the choice is remembered). It holds pages, not transcripts. Top to bottom: the cat's head and "insa-url", which go to the dashboard, with the collapse button beside them; search (Ctrl K); then **Dashboard**, **New**, **History**, **Highlights** and **Unsorted** (once there is a folder; its count appears in space kept for it, and none for 0), each an icon and a word, the current one clearly marked. Under them **Folders**, with a plus that makes one, as an outline that scrolls on its own when it is long. At the foot, one row of three icon buttons with tooltips: keyboard shortcuts, phone, settings. When an update is ready, **Restart to update** sits above that row. It sits on `--ground` with one `--line` at its edge.

**Collapsed**, the same things in the same order are icons with tooltips. The button that opens it again is at the top and shows the same panel icon as the one that closed it, so it is never in doubt how to get the sidebar back.

**Below 1024px** a top bar holds **Menu** (icon and word), the cat, and New. Menu opens the same pages and the same foot in a drawer from the left. Search is on the History page there.

**Shortcuts** work everywhere they make sense, never while typing, and are never required. Shown in tooltips and menus; `?` or the keyboard icon at the foot of the sidebar opens the full list.
Anywhere: Ctrl K or / search, N new, Ctrl B show or hide the sidebar, Alt Up and Alt Down previous and next transcript, ? list, Esc close. On a transcript: Space play, Left and Right 5 seconds, C copy, E export, T times, O original or English, F follow along, Delete with undo. In the library: Up, Down, Enter.

## Screens
**Dashboard (`/`)**: what is going on, at a glance, and the place to start. The same link field and **Folder** choice as on New, with **Transcribe** as the one filled button and **Paste link** beside it. Then, each left out when empty: "In progress"; **Unsorted**, one row with its count that leads to its page; "Folders", the top-level ones as plain rows with how many transcripts they hold, subfolders included; "Pinned"; "Recent" with the five newest and **See all**; and one quiet line of totals: transcripts, time transcribed, how many in the last 7 days. Plain rows and text, no cards or charts. With an empty library, three short plain steps say how it works.

**New (`/new`)**: the page belongs to one job. The cat sits on the field, a little above centre on a wide screen and near the top on a phone. In the field: the text, and **Transcribe**, the one filled button. Under it two visible secondary buttons with icons, **Paste link** (reads the clipboard in one click) and **Choose a file** (on a phone they are side by side, equal width, 48px high), then one reserved line that says files can be dropped anywhere or says what went wrong. While videos are running they appear below as "In progress" with stage, progress and Cancel. With an empty library, three short plain steps say how it works. Under the field, **Folder** says where new ones go and opens the list of folders: the folder the user came from, otherwise No folder.

**History (`/history`)**: every transcript, newest first under Today, Yesterday, Earlier this week, and months. Each entry has a small cover, a two-line title, and one line of details: author and length, or the stage and a progress hairline while it runs, or "Failed" in the danger colour. A more button on every entry, always visible and quiet, holds Copy text, Open original, Retry or Cancel, Delete. **List** or **Grid**, remembered, sits beside the heading. In the grid each entry is its cover at 3:4 with the title and details over the foot of the picture, two across on a phone and three on a wide screen. In both, the title leads in size and weight, and the details are small and quiet. Searching, from the sidebar or here, replaces the list with what matches. An entry in a folder says which, quietly, after its length; a used one has a small quiet tick, a pinned one a small pin, both with words for a screen reader. **Unused only** filters the list, here and in folders.

**Selecting several**: **Select** beside List and Grid, or Ctrl (Cmd) click on an entry, turns selecting on. Then a click anywhere on an entry selects it, Shift click takes everything between, Ctrl A takes all shown, and Escape ends it. Selected entries carry a tick and a `--fill` ground. A bar docked to the bottom, in space of its own so it covers nothing, says how many and holds Move, Copy, Export, Mark as used, Delete, and close. On a phone the actions are icons with labels under them. Delete is undone from its toast.

**Unsorted (`/unsorted`)**: the same page for everything in no folder. Empty, it says everything is sorted.

**Highlights (`/highlights`)**: every highlight, newest first, searchable: the words in the reading face with the quiet `--mark`, the note under them, and the title of the transcript as a link to the exact place. More menu: Copy, Edit note, Delete with undo.

**Folder (`/f/<id>`)**: the History page for one folder. Its name is the heading, with the folders around it as links above, then List or Grid and a more menu: New folder inside, Copy all text, Export all (ZIP), Rename, Move, Delete folder. When there are subfolders, Copy and Export include them and say so. Folders inside come first as plain rows, then the transcripts directly in it. Add to folder is in every transcript's more menu. All of it happens in one dialog: the folders as an outline with the current one ticked, and a field for a new one. Deleting asks first and says that nothing inside is deleted.

**Transcript (`/t/<id>`)**: title, one line of facts, then one toolbar, in order of use: **Copy** (the filled button), **Export** (menu), **Play**, then the Original / English switch when the video is not in English, and at the far end **Aa** and **more** (Open original post, Show caption, Delete). All icon plus word at 40px, except Aa and more. The toolbar sticks to the top while reading, together with a shortened title, in one 56px strip. Then the transcript. Submitting a single link goes straight here and the words arrive live, with the cat at the end of the text, listening. When done, clicking a sentence plays from it and the spoken sentence gets a quiet `--mark`.

**Highlighting**: selecting words brings up a small bar beside them with **Highlight** and **Add note**; on a phone it sits at the bottom, out of the way of the system's own menu. Highlighted words keep a soft ground of their own that differs from the spoken sentence's. Clicking one opens the same bar with its note, Copy and Remove.

**Note**: one quiet line under the facts, "Add a note", that becomes a field and saves by itself. **More** also holds Pin and Mark as used.

**On screen**: under the transcript, a heading and the texts shown in the video with their times; a click plays from there. While it is read: "Reading the text on screen" with a hairline. If there was no speech, this takes the transcript's place. Nothing shown: one muted sentence. Not read yet: **Read on-screen text** in the more menu.

**Slides** (a post made of pictures): the same page, without player, times or language. The facts line says how many slides. Then every slide in order, separated by one line: the picture in a 4:5 frame (other shapes sit inside it) with its words beside it on a wide screen and under it on a phone, numbered quietly. A slide without text says so in one muted sentence. While it runs, the frames are there from the start, the words arrive slide by slide, and the cat waits where the next ones will appear. The stages are "Getting the slides" and "Reading the slides". **Copy** opens a menu (C opens it too): Images for a chat, which copies the picture files; Images and text for a document, where one paste gives each picture followed by its words; and Text only. A phone or browser cannot copy files, so there it is With images or Text only. Export offers Text, and Images and text (ZIP). In the library an entry says "10 slides" where a video has its length.

**Player**: appears after Play is pressed, as a strip docked to the bottom of the reading area. It takes its own space and never covers text: play or pause, back and forward 5 seconds, the track, time, speed, Follow along, and close.

**Aa**: text size (five steps), Show times, and theme (Dark, Light, System). It lives in the toolbar on a transcript.

**Settings**: a panel from the settings icon at the foot of the sidebar, on every page: text size, theme, the version, **Check for updates**, and a switch for checking automatically. In the desktop app also **Keep running when closed**, **Open at login** and **Offer copied links**. **Claude Code**: a switch, one sentence saying that Claude can read transcripts and mark them as used, and that what it reads leaves this computer; when Claude Code was not found, the command with a copy button.

**Starting** (desktop app): the window opens at once with the cat and one line saying what is happening, in the theme used last. The page replaces it without a flash. First-time setup on a Mac uses the same screen with its steps and a progress line. If something fails: one sentence on what happened, one on what to do, and **Try again**.

**A link already in the library** opens its transcript straight away, with a toast that says so and offers **Transcribe again**.

**Empty, error, not found**: the cat, one sentence, and one filled button that solves it.

## Motion
Animation is part of the design. Each one explains a change; together they feel like one calm hand. Springs, critically damped, 0.25 to 0.4 s, interruptible, transform and opacity only.
- **Opening a transcript:** its cover and title travel from the library row to the page (View Transitions); going back reverses it. Moving to the next or previous one slides a little in that direction.
- **A new link:** the row grows into the library from the field, and the cat pounces on it.
- **Live words:** each line fades in like ink settling. When the job finishes, the progress line closes, the toolbar's actions come in, and the cat stretches and lies down.
- **Lists:** adding, deleting and undoing make the other rows slide to their new place.
- **Controls:** press on pointer-down; Copy's icon draws into a check; play and pause morph; segmented controls slide their marker; the spoken sentence's mark glides from line to line.
- **Panels:** sidebar, drawer, menus, dialogs and player come from where they live and leave the same way.
- **The cat** is the only thing that bounces. Its eyes, and those of the head beside the name, follow the mouse. They stay still for touch and with reduced motion.
Nothing loops except the cat, nothing plays on load, and nothing delays an action. Reduced motion turns movement into short fades.

## Phone access
The phone icon sits at the foot of the sidebar. It opens a dialog: a switch, one sentence on what it does, then a QR code drawn by us, the address in plain text, the time left, and the paired phones with a Remove button each. The phone sees the same app, installable to the home screen, with a "Connected to your PC" note only when the connection is lost.

On a phone, **Send from Instagram** in the menu's foot opens a short guide to the iPhone's Share menu: numbered steps in the Shortcuts app's own words, each value with a copy button, and a way to make a new token.
