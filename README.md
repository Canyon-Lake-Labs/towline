# Towline

> [!IMPORTANT]
> **Archived and sunset.** Towline has been sunset and is no longer maintained or hosted by Canyon Lake Labs. Its live servers are offline, and sensitive data and credentials have been stripped from this release. The source code and architecture are released into the public domain under the Canyon Lake Labs Public Dedication ([CLL-PD0-A3C-1.0](LICENSE)). See [`/sunset`](server/web/sunset.html) for the public sunset notice.

Towline was an Electron app for encrypted remote help on Windows and Linux: see a friend's screen, use their mouse and keyboard, copy and paste, chat, and send files. It was originally built for a specific use case and is preserved here as an archival release so anyone can read how it worked, fork it, or self-host their own instance.

## Adopt / Ownership Transfer

Towline is no longer maintained or hosted by Canyon Lake Labs. Its live servers are offline, and sensitive data and credentials have been stripped.

Anyone willing to take over the project is welcome to adopt it for free: email **support@canyonlakelabs.com** to request a repository/ownership transfer at zero fee. Full copyright transfers are subject to a quick written handoff and exclude Canyon Lake Labs trademarks and branding.

You do not need to wait for an email to use the code. The public repository is released under CLL-PD0-A3C-1.0, so you can fork or self-host immediately: <https://github.com/Canyon-Lake-Labs/towline>.

## How the client and server worked

**Client (`src/`):** The Windows/Linux desktop app is an Electron application. `src/main.js` owns the app lifecycle, settings, account token, WebSocket connection to the meeting server, and native screen/input/file integration. `src/ui/` contains the HTML/CSS/JavaScript interface and the WebRTC peer connection; `src/input/` contains the platform mouse and keyboard drivers; `src/shared/pake.mjs` implements the CPace password-authenticated handshake; `src/files.js` handles file and folder transfer; and `src/update.js` verifies signed updates.

Connections are end-to-end encrypted. An eight-character connection code is fed into CPace, and the resulting key authenticates the WebRTC setup. Screen video, audio, mouse/keyboard input, clipboard, chat, and files then travel over WebRTC DTLS-SRTP and data channels. The server brokers accounts and signaling and can forward encrypted relay traffic, but it never learns the connection code or sees the screen, input, clipboard, or files.

**Server (`server/`):** A single Node.js 22+ process (`server/server.js`) provides the HTTP website and admin panel, account/invite/token API, SQLite storage via `node:sqlite`, a WebSocket meeting point at `/ws`, and an optional TURN-over-WebSocket relay door at `/relay` that forwards opaque encrypted bytes to coturn. Static public pages live in `server/web/` and the admin panel lives in `server/admin/`. Server configuration is read from environment variables documented in `.env.example` and at the top of `server/server.js`.

## Self-hosting a fork

Requirements: Node.js 22 or newer. Optional: coturn for relay support, and an HTTPS reverse proxy or tunnel in front of the server.

1. **Configure the server.** Copy `.env.example` to `.env` and fill in your own values (hostnames, data directory, and optional TURN settings). Never commit `.env` or runtime data.

2. **Start the server.**

   ```sh
   npm ci
   node --env-file=.env server/server.js
   ```

   The SQLite database is created inside `TOWLINE_DATA`. Create the first admin invite with:

   ```sh
   node --env-file=.env server/server.js invite admin
   ```

   New accounts require an invite by default. Put the server behind HTTPS, set `TOWLINE_HTTPS=1`, and proxy WebSockets for `/ws` (and `/relay` if using a TURN relay).

3. **Build or run the client.**

   ```sh
   npm ci
   npm test
   npm start
   npm run dist
   ```

   In the app, point **Settings → Your own server** at your instance (or change the default server URL in `src/main.js`). Official update signatures use the key in `src/update.pub`; self-hosted forks should disable official updates or provide their own signing key.

## Third-party dependencies

Third-party dependencies, fonts, and assets remain under their own upstream licenses and copyright notices. They are not relicensed by CLL-PD0-A3C-1.0. See [THIRD-PARTY.md](THIRD-PARTY.md), `package-lock.json`, and `server/web/inter-OFL.txt` for details.

## License

Source code and architecture in this repository are dedicated to the public domain under the **Canyon Lake Labs Public Dedication (CLL-PD0-A3C-1.0)**; see [LICENSE](LICENSE) and <https://licenses.canyonlakelabs.com/text/LICENSE-CLL-PD0-A3C-1.0.txt>. The work is provided "as is", without warranty. The Towline name and Canyon Lake Labs marks are not granted for official impersonation or to imply endorsement; forks should say they are modified.
