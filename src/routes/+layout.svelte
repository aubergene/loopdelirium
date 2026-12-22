<script>
	import { asset } from '$app/paths';

	let { children } = $props();
</script>

<svelte:head>
	<link rel="icon" href={asset('favicon.svg')} type="image/svg+xml" />
	<link rel="apple-touch-icon" href={asset('apple-touch-icon.png')} />
	<meta name="theme-color" content="#000000" />
</svelte:head>

{@render children()}

<style>
	:global(:root) {
		--bg: #000000;
		--fg: #ffffff;
		--muted: rgb(255 255 255 / 0.55);
		--faint: rgb(255 255 255 / 0.14);
		--gutter: clamp(1rem, 3.5vw, 2.5rem);
		color-scheme: dark;
	}

	:global(html, body) {
		margin: 0;
		background: var(--bg);
		color: var(--fg);
		font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;
		font-weight: 300;
		-webkit-font-smoothing: antialiased;
	}

	:global(a) {
		color: var(--fg);
	}
</style>
