# iPhone setup

Goal: **Instagram → Share → Reel Intelligence → done.** Processing starts automatically on your PC.

## 1. Connect your iPhone to the app

Pick one. Option A is recommended.

### A. Tailscale — private HTTPS, works at home and away (free)

1. On the PC: `powershell -ExecutionPolicy Bypass -File scripts\tailscale.ps1`
   It prints a private address like `https://dukespc.tail1234.ts.net`.
2. On the iPhone: install **Tailscale** from the App Store and sign in with the same account.
3. Open that address in Safari and sign in with your access token
   (in `%USERPROFILE%\ReelIntelligence\access-token.txt` on the PC).

Only devices signed in to your own tailnet can reach it. Nothing is exposed to the public
internet, and Ollama, your files and your repositories are never exposed at all.

### B. Home Wi-Fi only

1. On the PC: `powershell -ExecutionPolicy Bypass -File scripts\start.ps1 -Lan`
   (adds a firewall rule for **Private** networks only and prints `http://192.168.x.x:8765`).
2. Open that address in Safari on the iPhone and sign in.

Plain HTTP on a LAN works, but the offline app shell needs HTTPS, so use Option A if you can.

### Install as an app

In Safari: **Share → Add to Home Screen**. It opens full-screen like a native app.

## 2. Create the share-sheet shortcut

Shortcuts app → **+** → name it **Reel Intelligence**.

1. Tap the **ⓘ** (details) button:
   - Turn on **Show in Share Sheet**.
   - Under **Share Sheet Types**, keep only **URLs** and **Text**.
   - Set **If there's no input** to **Get Clipboard**, so you can also run it after copying a link.
2. Add the action **Get Contents of URL**:
   - URL: `https://YOUR-ADDRESS/api/ingest`
   - Tap **Show More**, then set **Method** to **POST**.
   - **Headers**: add `Authorization` with the value `Bearer YOUR_ACCESS_TOKEN`.
   - **Request Body**: **JSON**. Add a field named `text` (type Text) and set its value to the
     **Shortcut Input** variable.
3. Add **Get Dictionary Value**: Get **Value** for key `jobs` in **Contents of URL**.
4. Add **Get Item from List**: **First Item** of **Dictionary Value**.
5. Add **Get Dictionary Value**: Get **Value** for key `message` in **Item from List**.
6. Add **Show Notification**: text `Reel Intelligence: ` followed by **Dictionary Value**.

Now in Instagram, tap **Share → Reel Intelligence**. You'll get a notification like
"Queued", "Already in your library", or "Already being processed". TikTok, YouTube Shorts and
Safari links work the same way.

> The access token is stored inside the shortcut on your phone. If your phone is lost, rotate it
> in **Settings → Security** and update the shortcut.

### Simpler alternative (no token in the shortcut)

Use a single **Open URLs** action with
`https://YOUR-ADDRESS/share/?text=` followed by **Shortcut Input** (URL-encoded with **URL Encode**).
This opens the app's share page, which submits using your signed-in session and shows the result.

## 3. When a reel can't be downloaded

Instagram often blocks anonymous downloads. Reel Intelligence never asks for your Instagram
password or cookies. When retrieval fails, the job shows **Waiting for a manual upload**:

1. Save the reel (or make a screen recording: Control Centre → Screen Recording).
2. Open the job in **Queue** and tap **Upload file**, or share the video from Photos using the
   upload shortcut below. The original link stays attached to the analysis.

### Optional: upload shortcut for screen recordings

Shortcuts → **+** → name it **Reel Intelligence Upload**:

1. **ⓘ** → **Show in Share Sheet**, with types **Media** only.
2. **Get Contents of URL**: `https://YOUR-ADDRESS/api/upload`, **POST**,
   header `Authorization: Bearer YOUR_ACCESS_TOKEN`, **Request Body: Form**, add a **File**
   field named `files` with the value **Shortcut Input**.
3. **Show Notification**: `Uploaded to Reel Intelligence`.

Then in Photos: select the recording → **Share → Reel Intelligence Upload**.
