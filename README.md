# Photo metadata

A web page that shows everything stored inside a photo, then gives you a clean copy with all of it removed. It runs entirely in the browser, so photos are never uploaded. It's styled with the katsuma.ca theme (`katsuma-theme.css`).

## What it shows

- A plain summary: when the photo was taken, the camera and lens, the exposure settings, the location (with map links), serial numbers, the author, the software and the colour profile.
- What the file gives away: location, serial numbers, names, dates, devices, edit history, unique IDs, face regions, captions and keywords, a hidden preview image, data hidden after the picture, and content credentials (C2PA).
- Every field found: EXIF, GPS, XMP, IPTC, ICC colour profile, manufacturer maker notes, embedded thumbnails, PNG text (including compressed text), JPEG and GIF comments, SVG titles and editor data, plus file hashes, real format, size, JPEG quality estimate and the file's internal structure.
- Warnings when a file's extension doesn't match what it really is, or when extra data (such as a Motion Photo video) is hidden after the picture.

## Cleaning

- **JPEG, PNG, WebP and GIF:** only the metadata is cut out. The picture data is untouched, so quality doesn't change. Sideways photos keep only their rotation setting, so they still display upright.
- **SVG:** comments, titles, descriptions, `<metadata>` and Inkscape, Sodipodi, Adobe, Sketch and Figma editor data are removed.
- **HEIC, AVIF, TIFF, BMP and other formats:** the picture is redrawn and saved as JPEG or PNG. This only works where the browser can open the format. Safari opens HEIC and TIFF; Chrome and Firefox don't.
- **Camera RAW files** can be read but not cleaned.
- Each clean copy is read again to confirm nothing is left.

## Files in and out

- Choose files, drop them onto the page, or drop whole folders. ZIP files are opened, including ZIPs inside ZIPs, and junk such as `__MACOSX` is skipped.
- Download one clean copy, or all of them as a ZIP that keeps the folder structure.
- Download the full report as JSON or CSV.

## Running it

It's a static site with no build step, so serve the folder from any web server:

```bash
python3 -m http.server 8000   # then open http://localhost:8000
```

To put it on katsuma.ca, copy these files to a folder on the site: `index.html`, `app.css`, `app.js`, `metadata.js`, `katsuma-theme.css` and `vendor/`. The libraries are vendored (exifr 7.1.3 and fflate 0.8.2, both MIT), so the page makes no requests to other sites.

## Tests

```bash
python3 tests/make_fixtures.py tests/fixtures   # needs Pillow
node --test tests/metadata.test.js
```
