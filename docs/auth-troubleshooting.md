# Login / sign-in troubleshooting

"When I try to log in it says **Something went wrong. Please try again.**"

That message is only the *fallback* for an authentication failure this app could
not classify. In practice it almost always means the Firebase **project
configuration** is rejecting the request — not that the email or password is
wrong. Since the sign-in form now classifies failures, the message itself should
tell you which of the cases below you are in. If it still shows the generic
line, the code is logged to the console (see step 1).

## Step 1 — get the real code

The raw Firebase code is never shown to ordinary users, but it is available in
two ways:

1. **Browser console** — every non-credential failure logs a line such as:

   ```
   [SeedwelHub auth] configuration failure (auth/unauthorized-domain)
     Add "seedwelhub.vercel.app" to Firebase Console → Authentication →
     Settings → Authorized domains for project phiko-trading.
   ```

2. **In the page** — open `/login?authDebug=1` and the error panel appends
   `Error code: auth/...` underneath the friendly message. Useful for a
   screenshot from a phone where the console is hard to reach.

## Step 2 — match the code to the fix

| Code | Meaning | Fix (Firebase / Google Cloud console) |
| --- | --- | --- |
| `auth/unauthorized-domain` | The origin the app is served from is not allowed to use Auth | **Authentication → Settings → Authorized domains** → add the exact hostname (`seedwelhub.vercel.app`, every Vercel preview domain you use, `localhost` for local dev, the custom domain once live) |
| `auth/operation-not-allowed` | Email/Password sign-in is disabled for the project | **Authentication → Sign-in method** → enable **Email/Password** |
| `auth/configuration-not-found` | Auth is not initialised for the project / Identity Toolkit API off | Enable **Identity Toolkit API** in Google Cloud → APIs & Services for `phiko-trading`; confirm Authentication has been set up |
| `auth/invalid-api-key`, `auth/api-key-not-valid…` | The web API key is wrong, deleted, or restricted to other referrers | **Google Cloud → APIs & Services → Credentials** → open the key → under *Application restrictions* allow the site origin (HTTP referrers), and under *API restrictions* allow Identity Toolkit |
| `auth/app-not-authorized` | API key exists but the calling origin is not authorised | Same as above — HTTP-referrer restriction |
| `auth/internal-error` | Firebase itself failed on the request | Check [Firebase status](https://status.firebase.google.com/) and the project's Auth configuration; retry |
| `auth/unauthorized-continue-uri` | A verification/reset link points at an origin that is not authorised | Add that origin to **Authorized domains** (the app sends `https://seedwelhub.vercel.app/verify-email` and `/login?passwordReset=complete`) |
| `auth/web-storage-unsupported` | The browser/WebView blocks storage | Leave private browsing, allow site data, or use a normal browser tab |
| `auth/too-many-requests` | Rate limited after repeated attempts | Wait, or reset the account's password |
| `auth/invalid-credential` / `auth/wrong-password` | Genuinely bad email or password | Use **Forgot password?** — this is the one case where retrying with a different password helps |

## Step 3 — confirm which Firebase project the build talks to

The client config lives in `src/firebase/config.js`. It uses the compiled
defaults below unless the build environment overrides them:

| Key | Default |
| --- | --- |
| `projectId` | `phiko-trading` |
| `authDomain` | `phiko-trading.firebaseapp.com` |
| `messagingSenderId` | `502225836758` |
| `appId` | `1:502225836758:web:6ef2df26362622b359c777` |

If Vercel (or any host) sets **some but not all** of the `VITE_FIREBASE_*`
variables, the app can end up mixing an API key from one project with the
`projectId`/`authDomain` of another. That combination produces
`auth/invalid-api-key` or `auth/configuration-not-found` on every sign-in. Check
the host's environment dashboard and either set the whole set or none of it.

## Step 4 — platform-specific notes

- **Web (Vercel / Firebase Hosting / custom domain):** every hostname that serves
  the app must be an Authorized domain. Preview deployments get a new hostname
  each time and will not work until added.
- **Android (Capacitor):** the WebView serves the app from `https://localhost`,
  which must be an Authorized domain. If you change `server.androidScheme` in
  `capacitor.config.json`, the new origin must be added too.
- **Local dev:** `localhost` is authorized by default in Firebase; if you open
  the dev server through a tunnel or a preview proxy, add that hostname.

## What changed in the app (so this is self-diagnosing next time)

- `src/utils/authErrors.js` now maps the full set of Firebase Auth codes to
  plain-language messages and keeps a developer hint for each one.
- `authErrorInfo()` (in `src/firebase/auth.js`) logs the raw code plus the exact
  console setting to change, and is used by the login screen.
- `/login?authDebug=1` shows the raw code inline.
- `npm run verify` runs `scripts/verify-auth.mjs`, which fails if any known code
  falls back to the dead-end message or leaks a raw code into user-facing copy.
