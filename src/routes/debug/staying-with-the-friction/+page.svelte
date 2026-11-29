<script lang="ts">
	import { resolve } from '$app/paths';
	import { artworks } from '#lib/data/staying-with-the-friction.js';

	const fields = ['title', 'artist', 'year', 'medium', 'instagram', 'label'] as const;
	const missing = (field: (typeof fields)[number]) => artworks.filter((a) => !a[field]).length;
	const built = new Date().toLocaleString('en-GB', { timeZone: 'Europe/London' });
</script>

<svelte:head>
	<title>Artwork data - Staying with the Friction</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<main>
	<h1>Staying with the Friction: artwork data</h1>
	<p class="muted">
		{artworks.length} artworks · built {built} · missing:
		{fields
			.filter((f) => missing(f))
			.map((f) => `${f} ${missing(f)}`)
			.join(', ')}
	</p>

	<table>
		<thead>
			<tr>
				<th>id</th>
				{#each fields as field}<th>{field}</th>{/each}
			</tr>
		</thead>
		<tbody>
			{#each artworks as artwork}
				<tr>
					<td>
						<a href={resolve('/staying-with-the-friction/[id]', { id: artwork.id })}>{artwork.id}</a
						>
					</td>
					{#each fields as field}
						<td class:empty={!artwork[field]} class={field}>{artwork[field] || '—'}</td>
					{/each}
				</tr>
			{/each}
		</tbody>
	</table>
</main>

<style>
	main {
		padding: var(--gutter);
		font-size: 0.875rem;
	}

	h1 {
		margin: 0 0 0.4rem;
		font-size: 1.5rem;
		font-weight: 300;
	}

	.muted {
		margin: 0 0 1.5rem;
		color: var(--muted);
	}

	table {
		width: 100%;
		border-collapse: collapse;
	}

	th,
	td {
		padding: 0.5rem 0.6rem;
		border-bottom: 1px solid var(--faint);
		text-align: left;
		vertical-align: top;
	}

	th {
		color: var(--muted);
		font-weight: 300;
		font-size: 0.6875rem;
		letter-spacing: 0.14em;
		text-transform: uppercase;
	}

	.label {
		min-width: 24rem;
		white-space: pre-line;
	}

	.empty {
		background: rgb(255 120 120 / 0.12);
		color: rgb(255 160 160 / 0.7);
	}
</style>
