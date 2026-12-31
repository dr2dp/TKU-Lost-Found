# Self-Service Lost & Found

## Project Overview
**Goal:** A shared lost-and-found system usable from a browser, a desktop app and an Android app, with all data kept on one server.

**Problem and motivation:** On campus, lost and found information is easily scattered. This project gives students and staff one searchable list of lost and found items, and lets staff record items even when the network is down.

## Project Member(s)
| Student ID | Name |
|---|---|
| 412855180 | 吳得豐 |
| 415853125 | 文嘉然 |
| 415853083 | 清連山 |
| 415853117 | 瑞卡 |
| 413854786 | 維維克 |
| 413854919 | 謝米辛 |

## Prerequisites & Build Tools
- Node.js v24 (22.13+ also works). The server uses Node's built-in SQLite, so an "experimental feature" warning on start is expected.
- Internet access for `npm install` and the Electron download
- Android Studio with Android SDK 34 and an emulator (the first Gradle sync needs internet)

## How to Build & Run
Start the server first and keep it running.

Open 2 different terminals and don't forget to place yourself in the folder that has this README file in both of them, for example:
```bash
cd C:\Users\user\Downloads\TKU-Lost-Found-main\TKU-Lost-Found-main
```

### 1. Server and browser client
In the first terminal:
```bash
cd server_src/server-client
npm install
npm start
```
Open http://127.0.0.1:3000

### 2. Electron client
In the second terminal:
```bash
cd electron_src/electron-client
npm install
node node_modules/electron/install.js
npm start
```
Log in with the staff account. The server URL defaults to `http://127.0.0.1:3000`.

### 3. Android client
1. In Android Studio, open `android_src/LostFoundApp`.
2. Trust all the sources (and use the specified JVM version if applicable)
3. Wait for Gradle sync to finish (The first sync may take a while [around 10 minutes or more]).
4. Start an emulator and press **Run 'app'** or shift+F10.
5. Check the **'running devices'** tab to see the Android app.

The app connects to `http://10.0.2.2:3000` over cleartext HTTP.

### Test accounts
| Role | Email | Password |
|---|---|---|
| Student | student@tku.edu.tw | student123 |
| Staff | staff@tku.edu.tw | staff123 |

## Synchronization
All data lives on the server. The browser and Android clients refresh the list every 10 seconds, and Electron every 15 seconds.

## Documents
- [Specifications](docs/SPECIFICATIONS.md)
- [Presentation](docs/LostNFoundPPT.pptx)

## Presentation Video
[![Watch the presentation](https://img.youtube.com/vi/I9QLAj43pbA/hqdefault.jpg)](https://youtu.be/VIDEO_ID](https://youtu.be/I9QLAj43pbA)
