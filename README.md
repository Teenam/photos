# teenam photos

A quiet photo gallery deployed to GitHub Pages from a Google Drive folder. See [DESIGN.md](./DESIGN.md) for the design specification.

## Adding photos

Drop files into Google Drive under:

```text
My Drive › teenam-site › <Album Name> › photo.jpg
```

- Each top-level folder inside `teenam-site` becomes an album using its exact folder name.
- Supported formats:
  - Images: `.jpg`, `.jpeg`, `.png`, `.webp`, `.heic`, `.avif` (converted to AVIF + WebP at build time; EXIF and GPS stripped)
  - Video: `.mp4`, `.mov`, `.webm` (poster frame extracted automatically; plays muted inline)
  - Audio: `.mp3`, `.m4a`, `.wav`
- Optional ambient track: place `_ambient.mp3` directly inside `teenam-site`. The sound toggle starts off and is hidden when the file is absent.
- Any other file or folder starting with `_` or `.` is ignored.
- Photos sort newest first (EXIF `DateTimeOriginal` → Drive capture date → Drive created time → file modified time).

## How updates publish

- **Automatic:** GitHub Actions checks Google Drive every hour at `:17` past the hour. If nothing changed since the last build, it exits early without rebuilding or deploying. New or changed photos typically appear within an hour (a few minutes once the run starts).
- **Schedule keepalive (no commits):** GitHub disables scheduled workflows in public repos after 60 days without repo activity. On the 1st of each month (`0 4 1 * *`), a dedicated `keepalive` job in `.github/workflows/deploy.yml` (with `permissions: actions: write` scoped only to that job) calls `PUT /repos/<owner>/<repo>/actions/workflows/deploy.yml/enable` using `GITHUB_TOKEN` to keep the hourly schedule active without pushing any commits.
- **Force an immediate rebuild:** Open the repo on GitHub → **Actions** → **Deploy to GitHub Pages** → **Run workflow** → **Run workflow**.

## One-time Google Drive setup

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project (or pick an existing one) and enable the **Google Drive API**.
2. Go to **IAM & Admin → Service Accounts → Create service account** (e.g. `photos-reader`). No project-level IAM role is needed.
3. Open the new service account → **Keys → Add key → Create new key → JSON** and download the `.json` file. Copy the service account's email address (`...@....iam.gserviceaccount.com`).
4. In Google Drive, create (or open) `My Drive › teenam-site`, click **Share**, and share it with that service account email as **Viewer** (read-only).
5. Copy the folder ID from the Drive URL (`https://drive.google.com/drive/folders/<FOLDER_ID>`).
6. In this GitHub repo, go to **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `GDRIVE_SA_KEY`: the full contents of the downloaded service-account JSON file
   - `GDRIVE_FOLDER_ID`: the `<FOLDER_ID>` string
7. In **Settings → Pages**, set **Source** to **GitHub Actions**.
8. Trigger **Actions → Deploy to GitHub Pages → Run workflow** once to publish.

## Local development

When `GDRIVE_SA_KEY` and `GDRIVE_FOLDER_ID` are not set, the build reads from `PHOTOS_DIR` (default: `fixtures/photos/`).

```bash
npm ci
npm run dev:fixtures      # generate sample albums and start Vite dev server
npm run build:fixtures    # generate sample albums and build dist/
npm run preview           # preview dist/ locally
npm run lint              # run ESLint
```

To preview with a local folder of your own albums:

```bash
PHOTOS_DIR=/path/to/teenam-site npm run dev
```

To test against Google Drive locally:

```bash
GDRIVE_SA_KEY=/path/to/service-account.json GDRIVE_FOLDER_ID=<FOLDER_ID> npm run build
```

## Before Drive is connected

Until the `GDRIVE_SA_KEY` and `GDRIVE_FOLDER_ID` secrets exist, the deploy publishes the `starter/` folder (album "Old") so the site is never empty. Once Drive is connected, `starter/` is ignored and can be deleted.
