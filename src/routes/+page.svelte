<script lang="ts">
	import { resolve } from '$app/paths';
	import { MEDIA_URL } from '#lib/media.js';
	import { prefersReducedMotion } from 'svelte/motion';
	import TextOnCurve from '#lib/TextOnCurve.svelte';
	import { torusSpiral, torusNormal } from '#lib/curves.js';
	import { useDeviceOrientation } from '#lib/deviceOrientation.svelte.js';

	let { data } = $props();

	const curve = torusSpiral(1, 3, 0.83, 0.4);
	const normalFn = torusNormal(0.83);

	const orientation = useDeviceOrientation(() => !prefersReducedMotion.current);

	// Desktop: the mouse position (-1…1 across the viewport) stands in for tilt.
	let mouse = $state<{ x: number; y: number } | null>(null);
	$effect(() => {
		if (prefersReducedMotion.current) return;
		const onMove = (e: PointerEvent) => {
			if (e.pointerType !== 'mouse') return;
			mouse = { x: (e.clientX / innerWidth) * 2 - 1, y: (e.clientY / innerHeight) * 2 - 1 };
		};
		const onLeave = (e: MouseEvent) => {
			if (!e.relatedTarget) mouse = null;
		};
		window.addEventListener('pointermove', onMove);
		document.addEventListener('mouseout', onLeave);
		return () => {
			window.removeEventListener('pointermove', onMove);
			document.removeEventListener('mouseout', onLeave);
			mouse = null;
		};
	});

	const DEFAULT_PITCH = -0.26;
	const DEFAULT_SCROLL = -0.02;
	const DEFAULT_ROTATION = 0.26;

	const viewPitch = $derived(
		orientation.pitch !== null
			? Math.max(-1.5, Math.min(1.5, orientation.pitch * (1.5 / 90)))
			: mouse
				? DEFAULT_PITCH + mouse.y * 0.7
				: DEFAULT_PITCH,
	);

	// Compass heading deliberately has no effect: turning on the spot shouldn't
	// change anything.
	const scrollSpeed = $derived(prefersReducedMotion.current ? 0 : DEFAULT_SCROLL);
	const rotationSpeed = $derived(
		prefersReducedMotion.current
			? 0
			: orientation.roll !== null
				? (orientation.roll / 90) * 1.5
				: mouse
					? DEFAULT_ROTATION + mouse.x * 1.0
					: DEFAULT_ROTATION,
	);

	// zoom=1 fits the logo to the canvas height, and it's ~1.45× wider than tall,
	// so on narrower screens scale down to keep it inside the width.
	let stageW = $state(0);
	let stageH = $state(0);
	const zoom = $derived(stageH ? Math.min(0.92, (stageW / stageH) * 0.62) : 0.92);

	let hasMouse = $state(false);
	$effect(() => {
		hasMouse = matchMedia('(hover: hover) and (pointer: fine)').matches;
	});
	// Promo playlist over the logo: v01, then the intro, then back to v01, forever. Both are
	// stacked so the switch has no gap. Muted so browsers allow autoplay; reduced motion gets
	// the poster.
	const PROMOS = [
		{
			full: `${MEDIA_URL}/video/promo-v01.mp4`,
			small: `${MEDIA_URL}/video/promo-v01-mobile.mp4`,
			poster: `${MEDIA_URL}/video/promo-v01-poster.jpg`,
		},
		{
			full: `${MEDIA_URL}/video/promo-intro.mp4`,
			small: `${MEDIA_URL}/video/promo-intro-mobile.mp4`,
			poster: undefined,
		},
	];
	let promoVideos = $state<HTMLVideoElement[]>([]);
	let activePromo = $state(0);
	$effect(() => {
		const videos = promoVideos;
		if (videos.length < PROMOS.length) return;
		// The prerendered HTML has no src, so phones never start fetching the desktop file. src is
		// set here rather than in the template so it is in place before play(): this effect runs
		// before the template's attribute updates, and setting src after play() aborts it.
		// Phones and Data Saver get the 540p encodes (~12 MB for both instead of ~26 MB).
		const connection = (navigator as Navigator & { connection?: { saveData?: boolean } })
			.connection;
		const small = matchMedia('(max-width: 820px)').matches || !!connection?.saveData;
		videos.forEach((video, i) => {
			const src = small ? PROMOS[i].small : PROMOS[i].full;
			if (video.getAttribute('src') !== src) video.src = src;
		});
		if (prefersReducedMotion.current) return;
		// iOS only autoplays inline video that is muted as a property, not just an attribute.
		for (const video of videos) video.muted = true;
		const cleanups = videos.map((video, i) => {
			const onEnded = () => {
				const next = (i + 1) % videos.length;
				videos[next].currentTime = 0;
				videos[next].play().catch(() => {});
				activePromo = next;
			};
			video.addEventListener('ended', onEnded);
			return () => video.removeEventListener('ended', onEnded);
		});
		// Fetch the second video only once the first is buffered, so they don't compete on load.
		const onBuffered = () => (videos[1].preload = 'auto');
		videos[0].addEventListener('canplaythrough', onBuffered, { once: true });
		videos[0].play().catch(() => {});
		return () => {
			cleanups.forEach((cleanup) => cleanup());
			videos[0].removeEventListener('canplaythrough', onBuffered);
		};
	});

	const hint = $derived(
		prefersReducedMotion.current
			? null
			: orientation.pitch !== null
				? 'tilt to steer'
				: hasMouse
					? 'move to steer'
					: null,
	);
</script>

<svelte:head>
	<title>loop[delirium]</title>
	<meta name="description" content="loop[delirium] is an art collective." />
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="loop[delirium]" />
	<meta property="og:title" content="loop[delirium]" />
	<meta property="og:description" content="loop[delirium] is an art collective." />
	<meta property="og:url" content="https://www.loopdelirium.com/" />
	<meta property="og:image" content="https://www.loopdelirium.com/img/og-home.png" />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<main class="stage" bind:clientWidth={stageW} bind:clientHeight={stageH}>
	<div class="logo" aria-hidden="true">
		<TextOnCurve
			text="loop [delirium]  "
			font={data.font}
			{curve}
			{normalFn}
			repeats={7}
			{zoom}
			{scrollSpeed}
			letterSpacing={-0.17}
			{rotationSpeed}
			viewYaw={-0.61}
			{viewPitch}
			smoothing={0.25}
		/>
	</div>

	<a
		class="promo"
		href={resolve('/(content)/staying-with-the-friction')}
		aria-label="Staying with the Friction: go to the show"
	>
		{#each PROMOS as promo, i (promo.full)}
			<video
				bind:this={promoVideos[i]}
				class:on={activePromo === i}
				poster={promo.poster}
				muted
				playsinline
				preload={i === 0 ? 'auto' : 'metadata'}
			></video>
		{/each}
	</a>

	<header class="corner top-left">
		<h1>loop[delirium]</h1>
		<p class="muted">art collective</p>
	</header>

	<nav class="corner top-right" aria-label="Elsewhere">
		<a href="https://www.instagram.com/loopdelirium">Instagram <span aria-hidden="true">↗</span></a>
	</nav>

	<section class="corner bottom-left" aria-labelledby="shows">
		<h2 id="shows" class="label"><a href={resolve('/(content)/shows')}>Shows</a></h2>
		<a class="show" href={resolve('/(content)/staying-with-the-friction')}>
			<span class="show-title">staying with the friction</span>
			<span class="muted">27 Nov 2026 – 10 Jan 2027</span>
			<span class="muted">Hypha Gallery South Bank</span>
		</a>
	</section>

	<div class="corner bottom-right">
		{#if orientation.needsPermission}
			<button class="label hint" onclick={orientation.grantPermission}>tap to enable motion</button>
		{:else if hint}
			<p class="label hint">{hint}</p>
		{/if}
	</div>
</main>

<style>
	.stage {
		position: relative;
		height: 100vh;
		height: 100svh;
		overflow: hidden;
		background: #000;
	}

	.logo {
		position: absolute;
		inset: 0;
	}

	.logo :global(canvas) {
		width: 100%;
		height: 100%;
		aspect-ratio: auto;
		background: transparent;
	}

	.promo {
		position: fixed;
		top: 50%;
		left: 50%;
		z-index: 1;
		display: block;
		height: min(64svh, 150vw);
		aspect-ratio: 9 / 16;
		transform: translate(-50%, -50%);
	}

	.promo video {
		position: absolute;
		inset: 0;
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
		visibility: hidden;
	}

	.promo video.on {
		visibility: visible;
	}

	.corner {
		position: absolute;
		max-width: min(22rem, 45vw);
		font-size: 0.9375rem;
		line-height: 1.45;
		animation: fade-in 1.2s 0.3s ease-out both;
	}

	.top-left {
		top: var(--gutter);
		left: var(--gutter);
	}

	.top-right {
		top: var(--gutter);
		right: var(--gutter);
		text-align: right;
	}

	.bottom-left {
		bottom: var(--gutter);
		left: var(--gutter);
	}

	.bottom-right {
		bottom: var(--gutter);
		right: var(--gutter);
		text-align: right;
	}

	h1,
	h2,
	p {
		margin: 0;
		font: inherit;
	}

	h1 {
		letter-spacing: 0.01em;
		font-weight: 700;
	}

	.muted {
		color: var(--muted);
	}

	.label {
		margin-bottom: 0.4rem;
		color: var(--muted);
		font-size: 0.6875rem;
		letter-spacing: 0.14em;
		text-transform: uppercase;
	}

	a {
		color: var(--fg);
		text-decoration: none;
	}

	.show {
		display: flex;
		flex-direction: column;
	}

	.label a {
		color: inherit;
	}

	.show-title,
	.label a,
	.top-right a {
		text-decoration: underline;
		text-decoration-color: rgb(255 255 255 / 0.3);
		text-decoration-thickness: 1px;
		text-underline-offset: 0.25em;
		transition: text-decoration-color 0.2s;
	}

	a:hover .show-title,
	.label a:hover,
	.top-right a:hover,
	a:focus-visible .show-title,
	.label a:focus-visible,
	.top-right a:focus-visible {
		text-decoration-color: var(--fg);
	}

	a:focus-visible,
	button:focus-visible {
		outline: 1px solid var(--fg);
		outline-offset: 4px;
	}

	.hint {
		margin: 0;
	}

	button.hint {
		padding: 0.5rem 0.8rem;
		border: 1px solid rgb(255 255 255 / 0.3);
		border-radius: 999px;
		background: rgb(0 0 0 / 0.6);
		color: var(--fg);
		font-family: inherit;
		cursor: pointer;
	}

	@media (max-width: 600px) {
		.corner {
			font-size: 0.875rem;
		}

		.bottom-left {
			max-width: 60vw;
		}

		.bottom-right {
			max-width: 35vw;
		}
	}

	@keyframes fade-in {
		from {
			opacity: 0;
			transform: translateY(4px);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.corner {
			animation: none;
		}
	}
</style>
