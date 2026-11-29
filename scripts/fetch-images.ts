/**
 * Downloads "Staying with the Friction" artwork images from the shared Google
 * Drive folder into src/lib/images/staying-with-the-friction/.
 *
 * Files in the folder are named <id>-<n>.jpg (e.g. 7-1.jpg, 7-2.jpg), where id
 * is the artwork's id in the sheet and n sets the order. Each image is rotated
 * upright, scaled to at most 2400px, stripped of metadata (including any GPS
 * location) and saved as JPEG; enhanced-img makes the AVIF/WebP sizes at build.
 *
 * The folder must be shared as "Anyone with the link". Only new or changed
 * files are downloaded, and local images no longer in the folder are removed.
 *
 * Usage:
 *   pnpm fetch-images
 */

import sharp from 'sharp';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';

const FOLDER_ID = '1ucJ61j6ZJN5y3H-8PqsQYbYxB07wNedp';
const OUT = 'src/lib/images/staying-with-the-friction';
// Drive file id for each saved image, to skip unchanged files next time.
const MANIFEST = `${OUT}/drive.json`;
const MAX_SIZE = 2400;

const NAME = /^(\d+)-(\d+)\.(jpe?g|png|webp|avif|tiff?|heic|heif)$/i;

type Manifest = Record<string, string>;

const res = await fetch(`https://drive.google.com/embeddedfolderview?id=${FOLDER_ID}`);
if (!res.ok) {
	throw new Error(
		`Couldn't list the Drive folder (HTTP ${res.status}). Is it shared as "Anyone with the link"?`,
	);
}
const html = await res.text();

// Each file is an element with id="entry-<file id>" containing its title.
const files = [
	...html.matchAll(/id="entry-([\w-]+)"[\s\S]*?class="flip-entry-title">([^<]+)</g),
].map(([, driveId, name]) => ({ driveId, name: decodeEntities(name.trim()) }));

mkdirSync(OUT, { recursive: true });
const manifest: Manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : {};

// An empty listing more likely means Drive's page changed than that every
// image was deleted, so don't wipe the local copies.
if (files.length === 0 && Object.keys(manifest).length > 0) {
	throw new Error('Found no files in the Drive folder; leaving local images as they are');
}
const next: Manifest = {};

for (const { driveId, name } of files) {
	const match = name.match(NAME);
	if (!match) {
		console.warn(`Skipping "${name}": expected a name like 7-1.jpg`);
		continue;
	}
	const filename = `${Number(match[1])}-${Number(match[2])}.jpg`;
	if (next[filename]) {
		console.warn(`Skipping "${name}": another file is already ${filename}`);
		continue;
	}

	if (manifest[filename] === driveId && existsSync(`${OUT}/${filename}`)) {
		next[filename] = driveId;
		continue;
	}

	const download = await fetch(
		`https://drive.usercontent.google.com/download?id=${driveId}&export=download`,
	);
	if (!download.ok || download.headers.get('content-type')?.startsWith('text/html')) {
		console.warn(`Couldn't download "${name}" (HTTP ${download.status})`);
		continue;
	}

	try {
		await sharp(Buffer.from(await download.arrayBuffer()))
			.rotate()
			.resize(MAX_SIZE, MAX_SIZE, { fit: 'inside', withoutEnlargement: true })
			.jpeg({ quality: 85, mozjpeg: true })
			.toFile(`${OUT}/${filename}`);
	} catch (error) {
		console.warn(`Couldn't read "${name}" as an image: ${(error as Error).message}`);
		continue;
	}
	next[filename] = driveId;
	console.log(`Saved ${name} as ${filename}`);
}

for (const filename of readdirSync(OUT)) {
	if (filename.endsWith('.jpg') && !next[filename]) {
		rmSync(`${OUT}/${filename}`);
		console.log(`Removed ${filename}`);
	}
}

writeFileSync(MANIFEST, JSON.stringify(next, null, '\t') + '\n');
console.log(`${Object.keys(next).length} images in ${OUT}`);

function decodeEntities(text: string) {
	return text
		.replace(/&amp;/g, '&')
		.replace(/&#39;/g, "'")
		.replace(/&quot;/g, '"')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>');
}
