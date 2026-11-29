import { csvParse } from 'd3-dsv';
import type { Picture } from '@sveltejs/enhanced-img';
import csv from './staying-with-the-friction-artworks.csv?raw';

// Downloaded from Google Drive with `pnpm fetch-images`, named <id>-<n>.jpg.
const imageModules = import.meta.glob<Picture>('../images/staying-with-the-friction/*.jpg', {
	eager: true,
	import: 'default',
	// Widths for srcset, so phones and the debug thumbnails get small files.
	query: '?enhanced&w=2400;1600;1200;800;400',
});

const images = Object.entries(imageModules)
	.map(([path, picture]) => {
		const [, id, n] = path.match(/(\d+)-(\d+)\.jpg$/)!;
		return { id, n: Number(n), picture };
	})
	.sort((a, b) => a.n - b.n);

// Regenerate the CSV from the Google Sheet with `pnpm fetch-artworks`.
export const artworks = csvParse(csv, ({ id, artist, title, label, year, medium, instagram }) => ({
	id: id!,
	artist: artist!,
	title: title!,
	label: label ?? '',
	year: year ?? '',
	medium: medium ?? '',
	instagram: instagram ?? '',
	images: images.filter((image) => image.id === id).map(({ picture }) => picture),
}));
