# Towline

Encrypted remote help for Windows and Linux. See a friend's screen, use their mouse and keyboard, copy and paste between the two computers, and send files.

> **Alpha.** Nobody outside Canyon Lake Labs has reviewed the security yet. macOS is planned.

![A friend's screen with the yellow border and the bar that says who is connected](server/web/app.png)

Download and accounts: **https://towline.canyonlakelabs.com** (new accounts need an invite code).

## Nobody gets in quietly

* The person at the computer allows every connection. There is no unattended access, no password for later, and no hidden mode.
* A yellow border stays around the screen for as long as someone is connected.
* A bar at the top right says `<name> <email> Is Connected!`, with **Pause Control** and **Disconnect**. Ctrl + Alt + Shift + Q disconnects too.
* Mouse and keyboard are only passed on while that bar is there.

## What it does

* 720p at 60 frames per second to start with; 540p to the full size, 15 to 60 frames; H.264, VP9, AV1 or VP8
* Clipboard in both directions (text and pictures), files and folders by drag and drop, chat, screenshots, several screens, sound from Windows computers
* A direct connection where possible, and a relay where not
* Updates install by themselves, and only when they are signed

## How it is protected

The eight-sign code goes into [CPace](https://datatracker.ietf.org/doc/draft-irtf-cfrg-cpace/), so the server never learns it and a wrong guess costs one of five tries. The key from CPace encrypts the set-up of a [WebRTC](https://www.w3.org/TR/webrtc/) connection, whose DTLS-SRTP and data channels carry everything else. The server therefore can't swap keys and read along; the relay sees only encrypted data. [The security page](https://towline.canyonlakelabs.com/security) says what the server does know.

## What it can't do

* **Windows:** the dimmed “Do you want to allow this app to make changes?” question has to be answered by the person at the computer. Windows that run as administrator need Towline to run as administrator too (a button on the first page).
* **Windows:** the installer has no paid certificate yet, so SmartScreen warns.
* **Linux with Wayland:** screen and control go through the desktop's own permission windows. Control there is new and not tested on every desktop.
* **Linux:** the sound of the computer that gets help is not sent.

## Build it

    npm ci
    npm test            # crypto (with the draft's official test vectors), files, updates, server
    npm run e2e         # two whole apps and a server on this computer (Linux: needs xvfb and openbox)
    npm start
    npm run dist

Your own server: `TOWLINE_DATA=/some/folder node server/server.js`, then `node server/server.js invite admin` for the first account. `server/server.js` lists the settings at its top. Put it behind HTTPS and set its address under Settings, Your own server.

| Folder | What is in it |
|---|---|
| `src/shared` | the handshake and the sealed messages |
| `src/ui` | everything that is seen, and the WebRTC part |
| `src/input` | mouse and keyboard, one driver per system (a macOS driver goes here) |
| `server` | accounts, meeting point, relay door, website, admin panel |

## Thanks

Ideas and lessons, but no code, came from [RustDesk](https://github.com/rustdesk/rustdesk), [MeshCentral](https://github.com/Ylianster/MeshCentral), [Sunshine](https://github.com/LizardByte/Sunshine), [Moonlight](https://github.com/moonlight-stream/moonlight-qt), [Input Leap](https://github.com/input-leap/input-leap) and [Magic Wormhole](https://github.com/magic-wormhole/magic-wormhole). The parts Towline is built with are in [THIRD-PARTY.md](THIRD-PARTY.md). Towline has no connection with AnyDesk or RustDesk.

## License

[CLL Reciprocal License, network trigger](LICENSE) (`LicenseRef-CLL-RCP-NET-A3C-1.0`), Copyright (c) 2026 Canyon Lake Labs. It is a source-available license by Canyon Lake Labs and has not been approved by the OSI.
