# Rep Pro

Rep Pro is a camera-based push-up duel and winter league. It uses a small Node.js backend and plain HTML/CSS/JavaScript, so the whole project is easy to open and edit in VS Code.

## Run locally

1. Install Node.js 22 or newer.
2. Open this folder in VS Code.
3. Complete the Supabase Auth setup below.
4. Run `npm install` once to install the local MediaPipe and Supabase runtimes.
5. Press **Ctrl+Shift+B** and choose **Rep Pro: Start full app** (or run `npm start` in the integrated terminal).
6. Open `http://localhost:4174`.

Stop the server with Ctrl+C. The local profile and round JSON database is created at `data/rep-pro.json` the first time the server saves a profile.

## Supabase Auth setup

1. Create or choose your Supabase project.
2. Copy `.env.example` to `.env` in this folder. Set `SUPABASE_URL` to your project's URL and `SUPABASE_PUBLISHABLE_KEY` to its publishable key from the Supabase API settings. The publishable key is meant for client apps; never put a `sb_secret_` or `service_role` key in this file.
3. In **Authentication → URL Configuration**, allow the app's email links to return to the local app. Add `http://localhost:4174/**` and `http://127.0.0.1:4174/**`. If you use Live Server during development, also add its `http://localhost:5500/**` or `http://127.0.0.1:5500/**` address.
4. Keep email/password sign-in enabled. New accounts must confirm their email when confirmation is enabled in your project. Password reset links return to the same app. Supabase's default email sender is rate-limited for testing; configure custom SMTP if you need more signup/reset emails.
5. Restart the full app after editing `.env`.

### Google sign-in setup

The login page includes **Continue with Google**. The Rep Pro Supabase project already has Google sign-in enabled and the local callback URLs configured. Its Google OAuth client is named **Rep Pro Web Client** in the **Rep Pro OAuth** Google Cloud project. The client secret is stored only in the Supabase provider settings.

Google has the app in **Testing** mode, so sign-in is limited to accounts on the test-user list. Add permitted accounts at **Google Auth Platform → Audience → Test users**. Publishing the app for all Google accounts can require Google verification.

To use a different Google OAuth client, create a **Web application** client, add the app's local origins (`http://localhost:4174`, `http://127.0.0.1:4174`, and optionally the matching `:5500` origins for Live Server), and register the exact Supabase callback URL shown on **Authentication → Sign In / Providers → Google** as its authorized redirect URI. Store the client ID and secret in Supabase provider settings only; never put the secret in this app's `.env` or browser code.

The button uses Supabase's browser OAuth flow and returns to the app after Google confirms the user. A Google account can create a Rep Pro account on its first successful sign-in. See [Supabase's Google sign-in guide](https://supabase.com/docs/guides/auth/social-sign-in/auth-google).

`.env` is ignored by Git. The app uses Supabase Auth for accounts and verifies each protected API request against the signed-in Supabase user. Profiles, results, and the matchmaking queue remain in the local Node backend for this prototype.

## Features

- Camera permission is requested only when you press **Enable camera**. The bundled `pose_landmarker_lite.task` is MediaPipe's pretrained pose landmark model. It finds body joints; Rep Pro combines elbow angles, a side-on plank check, and shoulder travel to count push-ups and reject arm-only movement. It was not trained specifically to recognize push-ups. The model file is 5.8 MB and is already in this folder.
- Supabase email/password sign-up, email verification, sign-in, password reset, and sign-out. Protected profile, score, and matchmaking APIs require a valid Supabase session.
- The MediaPipe JavaScript and WASM runtime is installed locally by `npm install`; camera setup no longer depends on the broken `0.10.22` CDN path.
- Model reference: [official MediaPipe web sample on GitHub](https://github.com/google-ai-edge/mediapipe/blob/master/mediapipe/tasks/web/vision/README.md) and [the Lite model download documented there](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task). The local model's SHA-256 is `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a`.
- Camera access needs `localhost` or HTTPS. Use the full app at port 4174; VS Code Live Server on port 5500 only serves files and cannot answer the `/api` backend routes. For pose tracking on Live Server, run `npm install` first so the local runtime files exist.
- Profiles, completed round results, personal bests, wins, levels, and weekly/all-time standings are saved by the backend under the Supabase Auth user ID.
- Find-a-rival matchmaking pairs the next two signed-in players on the same running app instance. Keep the Arena open while searching; use room codes as a manual fallback.
- Create and join room codes for direct peer-to-peer score duels. PeerJS uses its public signaling service; video is never sent to your opponent.
- Practice mode is local and does not award official league wins. Completed online duels count toward league wins.

## Backend notes

This is a hackathon prototype backend intended to run locally or as a single hosted Node process. Its JSON file and in-memory match queue are suitable for a demo, not multi-instance production deployment. Round submissions are client-reported, so add server-side score validation and shared persistent queue storage before opening a public competition.

To host it for a demo, deploy the project to a Node.js host with persistent disk, set `HOST=0.0.0.0`, and set `PORT` if the host requires it. The app and `/api` routes must stay on the same origin. The hosting URL must use HTTPS for camera access.

### Render demo deployment

This folder includes `render.yaml` for a free Render web service in Singapore. Connect the repository to Render as a Blueprint, enter the existing Supabase project URL and publishable key when prompted, and deploy. Render supplies `PORT`; the Blueprint sets `HOST=0.0.0.0` and checks `/api/health`.

After the first deploy, add the Render HTTPS URL to Supabase **Authentication → URL Configuration** as the Site URL and an allowed redirect URL (`https://YOUR-SERVICE.onrender.com/**`). Keep the Supabase callback URL at the existing Supabase callback address; Google sign-in continues through that callback.

The free Render instance sleeps after 15 minutes without traffic and has temporary local storage. Rep Pro currently stores its leaderboard on local JSON and its matchmaking queue in server memory, so leaderboard data can reset after a restart and players must search while the service is awake. The free plan does not charge, but the app is a demo rather than persistent production hosting.
