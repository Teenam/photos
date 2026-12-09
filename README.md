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
- Photos sort newest first (EXIF `DateTimeOriginal` → Drive modified date if parseable → first-seen cache time; in service-account mode, Drive capture date → Drive created time).

## How updates publish

- **Automatic:** GitHub Actions checks Google Drive every hour at `:17` past the hour. If nothing changed since the last build, it exits early without rebuilding or deploying. New or changed photos typically appear within an hour (a few minutes once the run starts).
- **Schedule keepalive (no commits):** GitHub disables scheduled workflows in public repos after 60 days without repo activity. On the 1st of each month (`0 4 1 * *`), a dedicated `keepalive` job in `.github/workflows/deploy.yml` (with `permissions: actions: write` scoped only to that job) calls `PUT /repos/<owner>/<repo>/actions/workflows/deploy.yml/enable` using `GITHUB_TOKEN` to keep the hourly schedule active without pushing any commits.
- **Force an immediate rebuild:** Open the repo on GitHub → **Actions** → **Deploy to GitHub Pages** → **Run workflow** → **Run workflow**.

## Google Drive setup

The folder is **My Drive › teenam-site** (already created and shared with "Anyone with the link can view").

- Drop album folders inside `My Drive › teenam-site` and add your photos, videos, or audio files.
- New or changed files appear automatically within the hour, or immediately via **Actions → Deploy to GitHub Pages → Run workflow**.
- Only the `GDRIVE_FOLDER_ID` repository secret is required (no Google Cloud project or service account needed).
- **Privacy note:** Because the folder is link-shared, anyone who has the folder link can view and download the originals (including any GPS/EXIF metadata embedded in them). The folder ID is stored only as a GitHub Actions secret, and the published site strips all EXIF and GPS metadata from served images.

## Starter album

The committed `starter/` folder (album "Old") is always merged into the site alongside your Google Drive albums. If a Google Drive album has the same name as a starter album, the Drive album wins.

## Local development

With no Drive environment variables set, `npm run build` and `npm run dev` build from `starter/`. Use `build:fixtures` / `dev:fixtures` to work with generated sample albums (`PHOTOS_DIR=fixtures/photos`).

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

To test against the link-shared Google Drive folder locally:

```bash
GDRIVE_FOLDER_ID=<FOLDER_ID> npm run build
```

## Appendix: Private folder (optional service account)

If you ever want to restrict `My Drive › teenam-site` so it is not link-shared, the pipeline also supports a read-only Google Cloud service account:

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project (or pick an existing one) and enable the **Google Drive API**.
2. Go to **IAM & Admin → Service Accounts → Create service account** (e.g. `photos-reader`). No project-level IAM role is needed.
3. Open the new service account → **Keys → Add key → Create new key → JSON** and download the `.json` file. Copy the service account's email address (`...@....iam.gserviceaccount.com`).
4. In Google Drive, change `My Drive › teenam-site` sharing to **Restricted** and share it with that service account email as **Viewer** (read-only).
5. In this GitHub repo, go to **Settings → Secrets and variables → Actions → New repository secret** and add `GDRIVE_SA_KEY` with the full contents of the JSON file (alongside `GDRIVE_FOLDER_ID`).
6. Locally, pass both variables:

```bash
GDRIVE_SA_KEY=/path/to/service-account.json GDRIVE_FOLDER_ID=<FOLDER_ID> npm run build
```
