<script lang="ts">
	import { updated, page } from '$app/state';
	import { afterNavigate } from '$app/navigation';
	import { isEditing, isImportPage } from '../../update-notice';
	import Button from './Button.svelte';

	let dismissed = $state(false);
	let importing = $derived(isImportPage(page.url.pathname));
	let interacted = $state(false);
	function markBusy(event?: Event) {
		if (
			event &&
			(!(event.target instanceof HTMLElement) || !isEditing(event.target))
		)
			return;
		interacted = true;
	}

	afterNavigate(({ from, to }) => {
		if (from?.route.id !== to?.route.id) interacted = false;
	});

	function reload() {
		if (
			interacted ||
			document.querySelector('[role=dialog], [aria-busy=true], dialog[open]')
		)
			return markBusy();
		window.location.reload();
	}
</script>

<svelte:window
	oninputcapture={markBusy}
	onchangecapture={markBusy}
	onsubmitcapture={() => markBusy()}
/>

{#if updated.current && !dismissed}
	<aside
		class="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface p-3 text-sm"
	>
		<p role="status" class="mr-auto">
			Nova versão do Planner disponível. {#if interacted || importing}Salve suas
				alterações antes de recarregar a página.{/if}
		</p>
		{#if !interacted && !importing}
			<Button size="sm" onclick={reload}>Atualizar agora</Button>
		{/if}
		<Button size="sm" variant="ghost" onclick={() => (dismissed = true)}
			>Mais tarde</Button
		>
	</aside>
{/if}
