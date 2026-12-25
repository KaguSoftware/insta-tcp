<picture>
  <source media="(prefers-color-scheme: dark)" srcset="branding/logo-dark.png">
  <img src="branding/logo-light.png" alt="insa-url" width="260">
</picture>

insa-url turns Instagram videos and carousels, and audio or video files you already have, into text. It is a desktop app for Windows and Mac, and everything runs on your own computer, including the speech recognition. There is no account, no API key and no hosted service.

![The insa-url window, showing the dashboard with the most recent transcripts](docs/home.png)

![A transcript with the spoken sentence highlighted and the player below](docs/transcript.png)

## What it does

- Takes up to 50 Instagram links at once, or up to 50 audio and video files of 2 GB each. You can also drop files or links onto the window.
- Reads the text on every slide of a carousel, keeps the pictures, and copies both together.
- Writes the transcript in the spoken language, detected automatically, and shows lines as they are recognised.
- Translates a transcript into English when you choose **English** above it.
- Plays the audio with the spoken sentence highlighted. Click a sentence to play from there. **Follow along** scrolls with it.
- Keeps every transcript in **History**, as a list or a grid of covers, grouped by date. Search looks through titles, authors, captions and text.
- Opens the transcript you already have when you paste the same link again, with **Transcribe again** if you want a new one.
- Keeps working in the background when you close its window, and tells you when a transcript is ready.
- Dark, light or system theme, five text sizes, and times beside each sentence if you want them.

## Download

You do not need Git, Node.js or Python for these. Allow 7 GB of free disk space.

| Your computer | Download |
|---|---|
| Windows 10 or 11 | [insa-url-windows.exe](https://github.com/KaguSoftware/insta-tcp/releases/latest/download/insa-url-windows.exe) |
| Mac with Apple silicon (M1 and later), macOS 14 or newer | the file ending in `mac-arm64.dmg` on the [releases page](https://github.com/KaguSoftware/insta-tcp/releases/latest), or the line below |
| Mac with an Intel processor, macOS 13.5 or newer | the file ending in `mac-x64.dmg` on the [releases page](https://github.com/KaguSoftware/insta-tcp/releases/latest), or the line below |

### On Windows

Open the file you downloaded. It needs no administrator rights. Windows may warn that it does not know the publisher, because the file is not signed: choose **More info**, then **Run anyway**. Setup downloads the speech packages (250 MB, or 900 MB with an NVIDIA graphics card) and opens insa-url when it is done.

insa-url is then in the Start menu. To remove it, choose **Uninstall insa-url** there.

### On a Mac

**With Terminal**, which avoids the warning below. Open **Terminal**, paste this line and press Return:

```
curl -fsSL https://github.com/KaguSoftware/insta-tcp/releases/latest/download/install.sh | bash
```

It asks for no password and opens insa-url when it is done. The app is in the **Applications** folder inside your home folder.

**With the disk image.** Open the `.dmg` and drag insa-url into **Applications**. The app is not signed with a paid Apple certificate, so macOS stops it the first time: open it once, then go to **System Settings, Privacy & Security**, scroll down and choose **Open Anyway**. The first launch sets up the speech packages, which takes a few minutes.

Transcription on a Mac uses the processor, not the graphics chip.

To remove insa-url from a Mac, run this; it asks whether to delete your transcripts too. If you installed from the disk image and never updated, quit insa-url and move it to the Bin instead; your transcripts stay in `Library/Application Support/insa-url` in your home folder.

```
bash "$HOME/Library/Application Support/insa-url/uninstall.sh"
```

### Updates

insa-url looks for a new version shortly after it opens, then once a day, and downloads it in the background. When it is ready, **Restart to update** appears in the sidebar. Choose it and insa-url closes, updates and opens again; your transcripts stay. It waits until you choose it, and does not start while a transcript is being made.

You can also choose **Check for updates** in the settings, or turn **Check automatically** off there.

Version 0.1.2, which ran in the browser, updates to the desktop app the same way. The theme, text size and list or grid choice start from their defaults once, because the browser kept those. Versions 0.1.0 and 0.1.1 cannot update themselves: install the newest version once by hand, over the old one.

## How to start

1. **Open insa-url** from the Start menu, or from **Applications** on a Mac. Its window opens at once and is ready a few seconds later.
2. **Paste an Instagram link and choose Transcribe**, or choose **Choose a file** for audio or video you already have.
3. **Read along.** Lines appear as they are recognised. The first transcript waits for the speech model (1.6 GB) to download; later ones start right away, and files you add yourself work offline too.

**Closing the window does not stop insa-url.** It stays in the tray, next to the clock, or in the menu bar on a Mac, so that transcripts finish and your phone stays connected. To stop it, right-click its icon and choose **Quit**. If you stop it during a transcription, that one starts again the next time you open insa-url.

Two switches in the settings change this: **Keep running when closed**, and **Open at login**, which is off.

To use it from your phone, see [Using it from your phone](#using-it-from-your-phone).

## Run it from the code

Only needed if you want to change insa-url. Otherwise use the [download](#download) above.

It is developed on Windows 11. Macs with Apple silicon and Intel work too, and every release is tested on both.

| You need | Get it on Windows |
|---|---|
| Git | `winget install Git.Git` |
| Node.js 20.9 or newer | `winget install OpenJS.NodeJS.LTS` |
| pnpm 10 | `npm install -g pnpm@10` |
| uv (installs the right Python for you) | `winget install astral-sh.uv` |

Allow a few gigabytes of free disk space for the speech models and dependencies. An NVIDIA graphics card makes transcription much faster but is not required.

### Install and start

```
git clone https://github.com/KaguSoftware/insta-tcp.git
cd insta-tcp
```

On Windows, double-click `start.bat`. It checks for Node.js, pnpm and uv, installs and builds what is missing or out of date, starts the app and opens your browser. The first run takes longer than later ones. Close the window, or press Ctrl+C, to stop.

Or from a terminal:

```
pnpm bootstrap
pnpm build
pnpm start
```

`bootstrap` installs everything, `build` builds the web app and `start` runs it at http://localhost:3000 in your browser. `pnpm desktop` opens it in its own window instead, as the installed app does.

After pulling new code, run `pnpm bootstrap` and `pnpm build` again, or just use `start.bat`, which works that out itself.

## Supported links

Public posts and reels on `instagram.com`:

- `https://www.instagram.com/reel/<code>/` (also `/reels/`)
- `https://www.instagram.com/p/<code>/`
- `https://www.instagram.com/tv/<code>/`
- the same with a username in front, and `/share/` links

The pictures of a post become one entry, with the text read from each slide. A post with several videos becomes one entry per video, and a post with both becomes one entry for the pictures and one for each video with sound. Stories, profiles and private posts are not supported.

## Keyboard shortcuts

Press `?` in the app for the same list. On a Mac keyboard, use Command for Ctrl and Option for Alt.

| Anywhere | Key |
|---|---|
| Search | `Ctrl K` or `/` |
| New transcript | `N` |
| Show or hide the sidebar | `Ctrl B` |
| Previous or next transcript | `Alt ↑`, `Alt ↓` |
| List of shortcuts | `?` |
| Close | `Esc` |

| On a transcript | Key |
|---|---|
| Play or pause | `Space` |
| Back or forward 5 seconds, with the player open | `←`, `→` |
| Copy | `C` |
| Export | `E` |
| Show times | `T` |
| Original or English | `O` |
| Follow along, with the player open | `F` |
| Delete, with undo | `Delete` |

In History, the arrow keys move and `Enter` opens.

## Folders

Sort transcripts into folders, such as *Software* with *Front end* and *Back end* inside it, or *Cooking*. Folders can be up to 5 levels deep, and a transcript is in one folder at a time.

- **Make one:** choose the plus beside **Folders** in the sidebar. For a subfolder, open a folder, then its more menu, then **New folder inside**.
- **Fill it:** choose **Add to folder** in a transcript's more menu. You can make a new folder there too.
- **Change it:** a folder's more menu has **Rename**, **Move** and **Delete folder**. Deleting a folder never deletes transcripts: what was inside moves up one level.

History still shows everything, with the folder's name on each entry, and search looks through all folders.

## Exports

**Copy** puts the transcript on the clipboard. **Export** saves it as a file:

| Choice | File |
|---|---|
| Text | `.txt`, one line for each recognised phrase |
| Text with times | `.txt`, the same with the start time on each line |
| Subtitles (SRT) | `.srt`, cues of at most two lines |

You get the language you are looking at: the original, or the English translation.

For a carousel, **Copy** asks what you want:

| Choice | What one paste gives you |
|---|---|
| Images for a chat | every slide as an image file, for apps such as Claude, ChatGPT, WhatsApp and Discord |
| Images and text for a document | every slide's picture, each followed by its text, for apps such as Word and Google Docs |
| Text only | the text of every slide |

Chats take pictures as files and ignore everything else copied with them, so the text is not included there: copy it separately if you need it. On your phone the choices are **With images** and **Text only**. **Export** also has **Images and text (ZIP)**, with one `.jpg` per slide and a `text.txt`.

## Using it from your phone

<img src="docs/phone.png" alt="A transcript on a phone screen" width="300">

Your phone can open the app while the computer does the work. In the app on your computer choose the phone icon at the bottom of the sidebar, turn on **Phone access** and scan the code with the phone's camera. The code works once and lasts five minutes. Your computer may ask whether to allow insa-url to accept connections; allow it, for private networks only.

Phone and computer need to be on the same Wi-Fi, and the computer has to stay awake with insa-url running.

**Only do this on a network you trust**, such as your home. The connection is not encrypted, so on café, hotel, dorm or other shared Wi-Fi someone else on it could read your transcripts, take the pairing code or the phone's session and use the app as your phone, or change what is sent. Phone access is off until you turn it on, and it pauses by itself when the computer moves to a different network until you turn it on there.

**Away from home,** install [Tailscale](https://tailscale.com) on both the computer and the phone, sign in to the same account, and pick the Tailscale address in the dialog. Tailscale encrypts the connection.

**To remove a phone,** open the same dialog and choose **Remove** next to it. It is cut off at once. Turning phone access off disconnects every phone. A pairing otherwise lasts 90 days.

## What leaves your computer, and what does not

Uploaded files, downloaded audio and pictures, transcripts and the database stay on your computer, in the `data` folder of `%LOCALAPPDATA%\insa-url` on Windows and of `~/Library/Application Support/insa-url` on a Mac. Nothing is sent to a transcription, translation or text recognition service. The parts of the app talk to each other on an address that only this computer has, so other devices cannot reach it, and with a key that is new at every start, so other programs and web pages are refused. The one exception is phone access, described above, which is off unless you turn it on. There is no analytics or telemetry, and the app's fonts and images are part of the app.

While running, it goes online only for these:

- **Fetching an Instagram post.** Instagram sees requests from your IP address for that post, without your login or cookies.
- **Downloading the speech models, once each.** They come from Hugging Face: 1.6 GB the first time you transcribe, and another 1.5 GB the first time you translate. They are kept in the `models` folder beside `data` and used offline after that. The model that reads slides is part of the app.
- **Looking for a new version of insa-url.** The installed app asks GitHub shortly after it opens, then once a day, and downloads a newer version from there. GitHub sees your IP address, and nothing about you or your transcripts is sent. You can turn this off in the settings.

Installing and updating also download packages. **Open original** opens the post in your browser.

Deleting an entry hides it at once and removes its files, and the pictures of it that the window kept, about 30 seconds later.

## Troubleshooting

**Instagram says a post is private or removed, but you can see it.** Instagram hides some posts from visitors who are not logged in, and this app is always logged out. Save the video yourself and add the file instead.

**Instagram asks for a login, or "rate limited".** Instagram throttles repeated requests. Wait a while, sometimes hours, and retry with fewer links.

**Links that used to work now fail.** Instagram changes often and the downloader, yt-dlp, has to keep up. Update insa-url first. If you run it from the code, you can also stop it, put the newest version number from [yt-dlp's releases page](https://github.com/yt-dlp/yt-dlp/releases) in this command, and start again:

```
cd worker
uv add "yt-dlp[curl-cffi,default]==<version>"
```

**Transcription is very slow.** It is probably running on the processor. Check that you have an NVIDIA card with an up to date driver. A card with little free memory, for example while a game is running, also makes the app fall back to the processor.

**insa-url says it could not start.** Choose **Try again**. If that does not help, quit it from the tray or menu bar and open it again. What went wrong is written to `shell/app.log`, beside the `data` folder.

**"Port 3000 is already in use."** This only happens when you run it from the code; the installed app picks free ports by itself. Other development servers often use this port. The message names the program that has it. Close that program and start again; insa-url never stops it for you and never switches to another port. Port 8210 works the same way.

**The phone shows a blank page, then an error.** It cannot reach the computer. On your home Wi-Fi, open Windows Settings, Network & internet, Wi-Fi, the network's properties, and choose **Private network**: Windows blocks other devices on networks marked Public. Shared networks, such as in dorms and offices, often keep devices apart, and are not safe for this anyway. Use Tailscale there.

**A model download stopped.** Retry the entry. The download continues where it stopped.

## Limits

- Accuracy depends on the audio. Music, overlapping voices and noise cause mistakes, and the speech model sometimes writes words that were not said.
- Text on slides is read best in Latin letters. Turkish capitals such as İ and Ğ can come out wrong, and Arabic, Persian and Cyrillic writing is not read at all. The pictures are still saved.
- Translation is into English only, and only for speech.
- Instagram support can break at any time.
- Files over 2 GB are refused.
- Without a supported graphics card, transcription can take a few times as long as the video.
- It is built for one person. There are no users or passwords, so anyone who can use your account on this computer can read the transcripts.
- It brings its own browser engine, so it uses more memory than a browser tab would.

## For developers

A Next.js app in `web/` serves the pages and passes `/api` requests to a Python (FastAPI) worker in `worker/`. The Electron shell in `desktop/` starts both, hidden, on free ports and shows the page in a window; from the code they use ports 3000 and 8210. The worker fetches posts with yt-dlp, prepares audio with PyAV, transcribes with faster-whisper and reads slides with RapidOCR. Jobs and transcripts are kept in SQLite. `CONTRACT.md` describes how the parts talk to each other and `DESIGN.md` the interface. `scripts/` installs, builds, checks and runs both.

```
pnpm dev
pnpm desktop
pnpm check
```

`dev` runs the page and the worker with reloading at http://localhost:3000. `desktop` opens the built page in the app window. `check` runs the linters, type check and tests.

Set `INSA_HOME` to keep `data/` and `models/` in another folder. In development only, `INSA_DEV_PORT` runs the web server on another port, and `INSA_WORKER_PORT` moves the worker.
