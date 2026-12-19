# NexMeet
Video conferencing + collaboration: multi-user WebRTC video, screen sharing, encrypted file sharing, live whiteboard, E2E-encrypted chat, user auth.

## Run
npm install
npm start            # http://localhost:3100  (set PORT to change)

## Stack
- Backend: Node.js, Express, Socket.io (signalling + realtime), JWT + bcrypt auth
- Local DB: SQLite (node:sqlite, file at data/nexmeet.db; uploads in data/uploads)
- Frontend: vanilla JS modules, WebRTC mesh (max 8 peers), Canvas whiteboard

## Security model
- Passwords hashed with bcrypt; sessions are 7-day JWTs.
- WebRTC media is encrypted by DTLS-SRTP.
- Chat, file names/contents and whiteboard strokes are AES-256-GCM encrypted in the browser. The key is in the invite link's #fragment, so the server only stores ciphertext.
- Camera/mic need HTTPS or localhost. For other devices put it behind HTTPS; for strict NATs add a TURN server in public/js/room.js (ICE constant).

## Features
- Multi-user video calls (WebRTC mesh, up to 8 peers)
- Screen sharing
- Live collaborative whiteboard
- End-to-end encrypted chat and file sharing
- User registration and login

## Project structure
- `server/` – Express + Socket.io server, SQLite database layer
- `public/` – frontend (HTML, CSS, vanilla JS modules)
- `data/` – local database, uploads and secret key (git-ignored)

## Author
CodeAlpha internship project – [mdsabit05](https://github.com/mdsabit05)
