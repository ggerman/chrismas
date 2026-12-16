# Whose window?

A Christmas party game for a team call. Everyone adds their name and a photo of the view from their window, then the group guesses whose window each photo is, one photo at a time, against a countdown. The game reveals the owner and who guessed right after each round, and ends with a leaderboard.

It is a static site (GitHub Pages) backed by Firebase: Anonymous Authentication gives each browser its own player id, and Cloud Firestore keeps the game state, names, photos and votes in real time. The free Spark plan is enough; Cloud Storage is not used.

## Files

| File | What it is |
|---|---|
| `index.html` | The page and its styles |
| `app.js` | Game logic and the Firebase connection |
| `firebase-config.js` | Your Firebase web app settings (fill this in) |
| `firestore.rules` | Who may read and write what (paste into Firebase) |

## Setup

1. **Create a Firebase project** at https://console.firebase.google.com (Google Analytics is not needed).
2. **Add a web app**: Project settings → General → Your apps → the `</>` icon. Copy the `firebaseConfig` values into `firebase-config.js`. They are not secret; the rules control access.
3. **Turn on anonymous sign-in**: Build → Authentication → Get started → Sign-in method → Anonymous → Enable. Then, under Settings → Authorized domains, add `YOUR-USER.github.io`.
4. **Create the database**: Build → Firestore Database → Create database (production mode, any location). In its Rules tab, paste the contents of `firestore.rules` and click Publish.
5. **Publish on GitHub Pages**: push these files to a repository, then Settings → Pages → Deploy from a branch → `main`, folder `/ (root)`. The game is served at `https://YOUR-USER.github.io/REPO/`. (On a free GitHub account, Pages needs a public repository.)

## Running the game

1. Before the call, open the site on the computer you'll use and click **Become the host**. The first person to click it is the host; to change it, delete the `config/host` document in the Firestore console.
2. Share the link with the team. Everyone adds their name and photo.
3. As the host, choose the seconds per window and click **Start the game**. Keep your tab open: the host's page closes each round and moves to the next.
4. Voting closes when time runs out or when everyone has voted. One point for every window guessed right.
5. At the end, **Download all photos** saves a zip, and **Remove everyone** deletes the players, photos and votes from Firestore.

Anyone with the link can join, so share it only with the team. Photos are resized in the browser and re-encoded as JPEG before upload, which also removes their location data.
