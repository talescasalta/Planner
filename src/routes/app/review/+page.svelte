<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { dateShort, money } from '$lib/format';
	import { enhance } from '$app/forms';
	import Button from '$lib/components/ui/Button.svelte';
	import TextButton from '$lib/components/ui/TextButton.svelte';
	import { SubmitState } from '$lib/submit-state.svelte';
	import type { Transaction, Category, FinancialProfile } from '$lib/types/app';

	let {
		data,
		form
	}: {
		data: {
			transactions: Transaction[];
			categories: Category[];
			profiles: FinancialProfile[];
		};
		form?: { success?: boolean; message?: string };
	} = $props();
	const submits = new SubmitState();
	let transactions = $derived(data.transactions ?? []);
	let categories = $derived(data.categories ?? []);
	let profiles = $derived(data.profiles ?? []);
	let parentCategories = $derived(categories.filter((c) => !c.parent_id));
	let selectedCategories = $state<Record<string, string>>({});
	let selectedSubcategories = $state<Record<string, string>>({});

	// The same rows the `classify` action picks.
	let unclassified = $derived(
		transactions.filter(
			(tx) =>
				!tx.category_id && !tx.is_transfer && !tx.financial_treatment_override
		).length
	);

	const classifySubmit = submits.enhance({
		key: 'classify',
		submit:
			() =>
			async ({ update }) => {
				await update();
				// Show the new suggestions, keeping what was picked meanwhile.
				for (const tx of transactions) {
					if (selectedCategories[tx.id]) continue;
					selectedCategories[tx.id] = tx.category_id ?? '';
					selectedSubcategories[tx.id] = tx.subcategory_id ?? '';
				}
			}
	});

	$effect(() => {
		for (const tx of transactions) {
			if (!(tx.id in selectedCategories))
				selectedCategories[tx.id] = tx.category_id ?? '';
			if (!(tx.id in selectedSubcategories))
				selectedSubcategories[tx.id] = tx.subcategory_id ?? '';
			if (!isSelectedSubcategoryValid(tx.id)) selectedSubcategories[tx.id] = '';
		}
	});

	function subcategoriesFor(transactionId: string) {
		const categoryId = selectedCategories[transactionId];
		return categoryId
			? categories.filter((c) => c.parent_id === categoryId)
			: [];
	}

	function isSelectedSubcategoryValid(transactionId: string) {
		const subcategoryId = selectedSubcategories[transactionId];
		return (
			!subcategoryId ||
			subcategoriesFor(transactionId).some((sub) => sub.id === subcategoryId)
		);
	}
</script>

<div class="max-w-4xl mx-auto space-y-6">
	<div class="flex flex-wrap items-center justify-between gap-3">
		<h2 class="text-xl font-semibold text-gray-900">Fila de Revisão</h2>
		{#if unclassified > 0}
			<form
				method="POST"
				action="?/classify"
				{@attach fromAction(enhance, () => classifySubmit)}
			>
				<Button
					type="submit"
					loading={submits.isPending('classify')}
					loadingLabel="Classificando...">Classificar com IA</Button
				>
			</form>
		{/if}
	</div>

	{#if form?.message}
		<p
			class="text-sm {form.success ? 'text-income' : 'text-red-600'}"
			role="status"
		>
			{form.message}
		</p>
	{/if}

	{#if transactions.length === 0}
		<p class="text-gray-600">Nenhuma transação pendente de revisão.</p>
	{:else}
		<div class="space-y-4">
			{#each transactions as tx (tx.id)}
				<form
					method="POST"
					action="?/confirm"
					{@attach fromAction(enhance, () => submits.enhance({ key: tx.id }))}
					aria-busy={submits.isPending(tx.id)}
					class="bg-surface p-4 rounded-lg shadow space-y-3"
				>
					<input type="hidden" name="transaction_id" value={tx.id} />

					<div class="flex items-center justify-between">
						<div>
							<p class="text-sm font-medium text-gray-900">{tx.description}</p>
							<p class="text-xs text-gray-500">
								{dateShort(tx.date)} — {money(tx.amount, tx.currency ?? 'BRL')}
							</p>
						</div>
						<div class="text-right">
							<p class="text-xs text-gray-500">
								Método: {tx.classification_method}
							</p>
							{#if tx.classification_suggestion}
								<p class="text-xs text-gray-500">
									Confiança: {tx.classification_confidence ?? '-'}
								</p>
							{/if}
						</div>
					</div>

					<div class="grid grid-cols-1 md:grid-cols-4 gap-3">
						<div>
							<label
								for="cat-{tx.id}"
								class="block text-xs font-medium text-gray-700">Categoria</label
							>
							<select
								id="cat-{tx.id}"
								name="category_id"
								bind:value={selectedCategories[tx.id]}
								onchange={() => (selectedSubcategories[tx.id] = '')}
								class="mt-1 block w-full rounded-md border-gray-300 shadow-sm text-sm px-2 py-1"
							>
								<option value="">Selecione...</option>
								{#each parentCategories as cat (cat.id)}
									<option value={cat.id}>{cat.name}</option>
								{/each}
							</select>
						</div>

						<div>
							<label
								for="sub-{tx.id}"
								class="block text-xs font-medium text-gray-700"
								>Subcategoria</label
							>
							<select
								id="sub-{tx.id}"
								name="subcategory_id"
								disabled={!selectedCategories[tx.id]}
								bind:value={selectedSubcategories[tx.id]}
								class="mt-1 block w-full rounded-md border-gray-300 shadow-sm text-sm px-2 py-1 disabled:bg-gray-100"
							>
								<option value="">Selecione...</option>
								{#each subcategoriesFor(tx.id) as sub (sub.id)}
									<option value={sub.id}>{sub.name}</option>
								{/each}
							</select>
						</div>

						<div>
							<label
								for="prof-{tx.id}"
								class="block text-xs font-medium text-gray-700"
								>Atribuir a</label
							>
							<select
								id="prof-{tx.id}"
								name="owner_profile_id"
								class="mt-1 block w-full rounded-md border-gray-300 shadow-sm text-sm px-2 py-1"
							>
								<option value="">Selecione...</option>
								{#each profiles as p (p.id)}
									<option value={p.id} selected={p.id === tx.owner_profile_id}
										>{p.name}</option
									>
								{/each}
							</select>
						</div>

						<div class="flex items-end gap-3">
							<TextButton
								class="ml-auto px-3 py-1.5 text-sm font-medium text-white bg-primary rounded hover:bg-primary-hover"
								spinnerClass="h-3.5 w-3.5"
								loading={submits.isPending(tx.id)}
								loadingLabel="Salvando...">Confirmar</TextButton
							>
						</div>
					</div>
				</form>
			{/each}
		</div>
	{/if}

	{#if form?.success && !form.message}
		<p class="text-sm text-income">Revisão salva.</p>
	{/if}
</div>
