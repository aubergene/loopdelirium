<script lang="ts">
	import { parseInline } from 'marked';

	let { data } = $props();

	const artwork = $derived(data.artwork);

	// Some labels use " // " to separate the medium line from the description.
	const paragraphs = $derived(
		artwork.label
			.split(/\n+|\s+\/\/\s+/)
			.map((p) => p.trim())
			.filter(Boolean),
	);
</script>

<svelte:head>
	<title>{artwork.title} – {artwork.artist}</title>
</svelte:head>

<main>
	<p class="label">Staying with the Friction</p>
	<h1>{artwork.title}</h1>
	<p class="artist">
		{artwork.artist}
		{#if artwork.instagram}
			<a href="https://www.instagram.com/{artwork.instagram}">
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<rect x="3" y="3" width="18" height="18" rx="5" />
					<circle cx="12" cy="12" r="4.2" />
					<circle class="dot" cx="17.3" cy="6.7" r="0.6" />
				</svg>@{artwork.instagram}</a
			>
		{/if}
	</p>
	{#if artwork.medium || artwork.year}
		<p class="label details">{[artwork.medium, artwork.year].filter(Boolean).join(', ')}</p>
	{/if}

	{#each paragraphs as paragraph}
		<p class="text">{@html parseInline(paragraph)}</p>
	{/each}

	{#each artwork.images as image, i}
		<enhanced:img
			class="image"
			src={image}
			sizes="(min-width: 40rem) 36rem, 100vw"
			alt="{artwork.title} by {artwork.artist}, image {i + 1}"
		/>
	{/each}
</main>

<style>
	main {
		max-width: 36rem;
		padding: var(--gutter) var(--gutter) 4rem;
	}

	p,
	h1 {
		margin: 0;
	}

	.label {
		color: var(--muted);
		font-size: 0.6875rem;
		letter-spacing: 0.14em;
		text-transform: uppercase;
	}

	h1 {
		margin: 2.5rem 0 0.4rem;
		font-size: clamp(2rem, 9vw, 3rem);
		font-weight: 300;
		line-height: 1.05;
	}

	.artist {
		margin-bottom: 2rem;
		color: var(--muted);
		font-size: 1.125rem;
	}

	.artist a {
		margin-left: 0.4em;
		color: var(--muted);
		text-decoration: underline;
		text-decoration-color: rgb(200 232 255 / 0.3);
		text-decoration-thickness: 1px;
		text-underline-offset: 0.25em;
	}

	.artist a:hover,
	.artist a:focus-visible {
		color: var(--fg);
	}

	.artist svg {
		width: 1em;
		height: 1em;
		margin-right: 0.3em;
		vertical-align: -0.15em;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.6;
	}

	.artist .dot {
		fill: currentColor;
		stroke: none;
	}

	.details {
		margin: -1.25rem 0 2rem;
		line-height: 1.6;
	}

	.image {
		display: block;
		width: 100%;
		height: auto;
		margin-top: 2rem;
	}

	.text {
		margin-bottom: 1em;
		color: rgb(200 232 255 / 0.82);
		font-size: 1.0625rem;
		line-height: 1.65;
	}
</style>
