<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import type { TransactionDetailPageData } from '$lib/types/page-data';
	import type { ActionData } from './$types';
	import { TREATMENT_OPTIONS } from '$lib/financial-labels';
	import { ConfirmSubmit } from '$lib/confirm-submit.svelte';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Spinner from '$lib/components/ui/Spinner.svelte';
	import { SubmitState } from '$lib/submit-state.svelte';

	const confirmer = new ConfirmSubmit();
	const submits = new SubmitState();
	let deleting = $derived(submits.isPending('delete'));

	let { data, form }: { data: TransactionDetailPageData; form: ActionData } =
		$props();
	let tx = $derived(data.transaction);
	let editable = $derived(data.editable);
	let categories = $derived(data.categories ?? []);
	let profiles = $derived(data.profiles ?? []);
	let members = $derived(data.members ?? []);
	let parentCategories = $derived(categories.filter((c) => !c.parent_id));
	let selectedCategoryId = $state<string | null>(null);
	let selectedSubcategoryId = $state<string | null>(null);
	$effect(() => {
		// keep subcategory list in sync with the currently chosen category
		selectedCategoryId = tx.category_id ?? null;
		selectedSubcategoryId = tx.subcategory_id ?? null;
	});
	let subcategories = $derived(
		selectedCategoryId
			? categories.filter((c) => c.parent_id === selectedCategoryId)
			: []
	);

	$effect(() => {
		if (
			selectedSubcategoryId &&
			!subcategories.some((sub) => sub.id === selectedSubcategoryId)
		) {
			selectedSubcategoryId = null;
		}
	});
</script>

<div class="max-w-2xl mx-auto space-y-6">
	<div class="flex items-center justify-between">
		<h2 class="text-xl font-semibold text-gray-900">Detalhe da transação</h2>
		<a
			href={resolve('/app/transactions')}
			class="text-sm text-gray-600 hover:text-gray-900">Voltar</a
		>
	</div>

	{#if form?.success}
		<div class="rounded-md bg-green-50 p-4 text-sm text-green-800">
			Transação atualizada.
		</div>
	{/if}

	<form
		method="POST"
		{@attach fromAction(enhance, () => submits.enhance({ key: 'save' }))}
		class="space-y-4 bg-surface p-6 rounded-lg shadow"
	>
		<div class="grid grid-cols-1 md:grid-cols-2 gap-4">
			<div>
				<label for="date" class="block text-sm font-medium text-gray-700"
					>Data</label
				>
				<input
					id="date"
					name="date"
					type="date"
					value={tx.date}
					disabled={!editable}
					class="mt-1 block w-full rounded-md border-gray-300 shadow-sm px-3 py-2 disabled:bg-gray-100"
				/>
			</div>

			<div>
				<label for="amount" class="block text-sm font-medium text-gray-700"
					>Valor</label
				>
				<input
					id="amount"
					name="amount"
					type="number"
					step="0.01"
					value={tx.amount}
					disabled={!editable}
					class="mt-1 block w-full rounded-md border-gray-300 shadow-sm px-3 py-2 disabled:bg-gray-100"
				/>
			</div>
		</div>

		<div>
			<label for="description" class="block text-sm font-medium text-gray-700"
				>Descrição</label
			>
			<input
				id="description"
				name="description"
				type="text"
				value={tx.description}
				disabled={!editable}
				class="mt-1 block w-full rounded-md border-gray-300 shadow-sm px-3 py-2 disabled:bg-gray-100"
			/>
		</div>

		<div>
			<label for="merchant" class="block text-sm font-medium text-gray-700"
				>Comerciante</label
			>
			<input
				id="merchant"
				name="merchant"
				type="text"
				value={tx.merchant ?? ''}
				disabled={!editable}
				class="mt-1 block w-full rounded-md border-gray-300 shadow-sm px-3 py-2 disabled:bg-gray-100"
			/>
		</div>

		<div class="grid grid-cols-1 md:grid-cols-3 gap-4">
			<div>
				<label for="category_id" class="block text-sm font-medium text-gray-700"
					>Categoria</label
				>
				<select
					id="category_id"
					name="category_id"
					disabled={!editable}
					bind:value={selectedCategoryId}
					onchange={() => (selectedSubcategoryId = null)}
					class="mt-1 block w-full rounded-md border-gray-300 shadow-sm px-3 py-2 disabled:bg-gray-100"
				>
					<option value="">Selecione...</option>
					{#each parentCategories as cat (cat.id)}
						<option value={cat.id}>{cat.name}</option>
					{/each}
				</select>
			</div>

			<div>
				<label
					for="subcategory_id"
					class="block text-sm font-medium text-gray-700">Subcategoria</label
				>
				<select
					id="subcategory_id"
					name="subcategory_id"
					disabled={!editable || !selectedCategoryId}
					bind:value={selectedSubcategoryId}
					class="mt-1 block w-full rounded-md border-gray-300 shadow-sm px-3 py-2 disabled:bg-gray-100"
				>
					<option value="">Selecione...</option>
					{#each subcategories as sub (sub.id)}
						<option value={sub.id}>{sub.name}</option>
					{/each}
				</select>
			</div>

			<div>
				<label
					for="owner_profile_id"
					class="block text-sm font-medium text-gray-700">Atribuir a</label
				>
				<select
					id="owner_profile_id"
					name="owner_profile_id"
					disabled={!editable}
					class="mt-1 block w-full rounded-md border-gray-300 shadow-sm px-3 py-2 disabled:bg-gray-100"
				>
					<option value="">Selecione...</option>
					{#each profiles as p (p.id)}
						<option value={p.id} selected={p.id === tx.owner_profile_id}
							>{p.name}</option
						>
					{/each}
				</select>
			</div>
		</div>

		<div class="grid grid-cols-1 md:grid-cols-2 gap-4">
			<div>
				<label
					for="paid_by_user_id"
					class="block text-sm font-medium text-gray-700">Pago por</label
				>
				<select
					id="paid_by_user_id"
					name="paid_by_user_id"
					disabled={!editable}
					class="mt-1 block w-full rounded-md border-gray-300 shadow-sm px-3 py-2 disabled:bg-gray-100"
				>
					<option value="">Selecione...</option>
					{#each members as m (m.user_id)}
						<option
							value={m.user_id}
							selected={m.user_id === tx.paid_by_user_id}
							>{m.display_name ?? m.user_id}</option
						>
					{/each}
				</select>
			</div>

			<div>
				<label
					for="split_method"
					class="block text-sm font-medium text-gray-700">Divisão</label
				>
				<select
					id="split_method"
					name="split_method"
					disabled={!editable}
					class="mt-1 block w-full rounded-md border-gray-300 shadow-sm px-3 py-2 disabled:bg-gray-100"
				>
					<option
						value="income_proportional"
						selected={tx.split_method === 'income_proportional'}
						>Por renda</option
					>
					<option value="equal" selected={tx.split_method === 'equal'}
						>50/50</option
					>
				</select>
			</div>
		</div>

		<div>
			<label for="source_name" class="block text-sm font-medium text-gray-700"
				>Fonte</label
			>
			<input
				id="source_name"
				name="source_name"
				type="text"
				value={tx.source_name ?? ''}
				disabled={!editable}
				class="mt-1 block w-full rounded-md border-gray-300 shadow-sm px-3 py-2 disabled:bg-gray-100"
			/>
		</div>

		<div>
			<label for="review_status" class="block text-sm font-medium text-gray-700"
				>Status de revisão</label
			>
			<input
				id="review_status"
				type="text"
				value={tx.review_status}
				disabled
				class="mt-1 block w-full rounded-md border-gray-300 shadow-sm px-3 py-2 disabled:bg-gray-100"
			/>
		</div>

		<div>
			<label
				for="financial_treatment_override"
				class="block text-sm font-medium text-gray-700"
				>Tratamento financeiro</label
			>
			<select
				id="financial_treatment_override"
				name="financial_treatment_override"
				disabled={!editable}
				class="mt-1 block w-full rounded-md border-gray-300 shadow-sm px-3 py-2 disabled:bg-gray-100"
			>
				<option value="" selected={!tx.financial_treatment_override}
					>Automático (herdar)</option
				>
				{#each TREATMENT_OPTIONS as option (option.value)}
					<option
						value={option.value}
						selected={tx.financial_treatment_override === option.value}
						>{option.label}</option
					>
				{/each}
			</select>
			<p class="mt-1 text-xs text-gray-500">
				Automático respeita transferência legada, subcategoria e categoria.
			</p>
		</div>

		{#if editable}
			<div class="flex justify-between gap-3 pt-4">
				<button
					type="submit"
					form="delete-transaction-form"
					disabled={submits.pending}
					aria-busy={deleting}
					class="inline-flex items-center gap-2 px-4 py-2 border border-red-200 rounded-md shadow-sm text-sm font-medium text-red-700 bg-red-50 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait"
				>
					{#if deleting}<Spinner />Excluindo...{:else}Excluir transação{/if}
				</button>
				<Button
					type="submit"
					class="shadow-sm"
					disabled={submits.pending}
					loading={submits.isPending('save')}
					loadingLabel="Salvando...">Salvar alterações</Button
				>
			</div>
		{/if}

		{#if form && !form.success}
			<p class="text-sm text-red-600">{form.message}</p>
		{/if}
	</form>

	{#if editable}
		<form
			id="delete-transaction-form"
			method="POST"
			action="?/delete"
			{@attach fromAction(enhance, () =>
				submits.enhance({
					key: 'delete',
					submit: ({ cancel, formElement }) =>
						confirmer.guard(cancel, formElement, {
							title: 'Excluir esta transação?',
							message: `"${tx.description}" será removida e não há como desfazer.`
						})
				})
			)}
		></form>
	{/if}
</div>

<ConfirmDialog
	open={confirmer.pending !== null}
	title={confirmer.pending?.title ?? ''}
	message={confirmer.pending?.message ?? ''}
	confirmLabel="Excluir"
	onConfirm={() => confirmer.confirm()}
	onCancel={() => confirmer.cancel()}
/>
