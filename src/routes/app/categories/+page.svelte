<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import type { Category } from '$lib/types/app';
	import { TREATMENT_OPTIONS } from '$lib/financial-labels';
	import Button from '$lib/components/ui/Button.svelte';
	import Spinner from '$lib/components/ui/Spinner.svelte';
	import TextButton from '$lib/components/ui/TextButton.svelte';
	import { SubmitState } from '$lib/submit-state.svelte';

	type Variant = 'cell' | 'chip' | 'touch';
	const SELECT_CLASS: Record<Variant, string> = {
		cell: 'rounded border-gray-300 bg-surface px-1.5 py-1 text-xs',
		chip: 'rounded border-gray-300 bg-surface px-1 py-0.5 text-[11px]',
		touch: 'min-h-11 w-full rounded border-gray-300 bg-surface px-2 text-sm'
	};
	const DELETE_CLASS: Record<Variant, string> = {
		cell: 'text-sm text-red-600 hover:text-red-800',
		chip: 'text-red-600 hover:text-red-800',
		touch: 'min-h-11 min-w-11 px-2 text-sm text-red-600 hover:text-red-800'
	};

	let {
		data,
		form
	}: {
		data: { categories: Category[]; hiddenCategories: Category[] };
		form?: { success?: boolean; message?: string };
	} = $props();
	const submits = new SubmitState();
	let categories = $derived(data.categories ?? []);
	let hiddenCategories = $derived(data.hiddenCategories ?? []);
	let parentCategories = $derived(
		categories.filter((category) => !category.parent_id)
	);

	function subcategoriesFor(categoryId: string) {
		return categories.filter((category) => category.parent_id === categoryId);
	}

	function isPersonal(category: Category) {
		return !!category.created_by_user_id;
	}

	function originLabel(category: Category) {
		return isPersonal(category) ? 'Pessoal' : 'Sugestão oficial';
	}
</script>

<div class="space-y-6">
	<div class="flex items-center justify-between">
		<h2 class="text-xl font-semibold text-gray-900">Categorias</h2>
		<a
			href={resolve('/app/rules')}
			class="text-sm text-gray-600 hover:text-gray-900">Ver regras</a
		>
	</div>

	{#if form?.message}
		<p class={`text-sm ${form.success ? 'text-income' : 'text-red-600'}`}>
			{form.message}
		</p>
	{/if}

	<div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
		<form
			method="POST"
			action="?/create_category"
			{@attach fromAction(enhance, () =>
				submits.enhance({ key: 'create_category' })
			)}
			class="bg-surface p-4 rounded-lg shadow space-y-3"
		>
			<h3 class="text-sm font-semibold text-gray-900">
				Nova categoria pessoal
			</h3>
			<div>
				<label
					for="category-name"
					class="block text-xs font-medium text-gray-700">Nome</label
				>
				<input
					id="category-name"
					name="name"
					type="text"
					required
					class="mt-1 block w-full rounded-md border-gray-300 shadow-sm text-sm px-3 py-2"
				/>
			</div>
			<div>
				<label
					for="category-treatment"
					class="block text-xs font-medium text-gray-700"
					>Tratamento financeiro</label
				>
				<select
					id="category-treatment"
					name="financial_treatment"
					class="mt-1 block w-full rounded-md border-gray-300 shadow-sm text-sm px-3 py-2"
				>
					<option value="">Automático / operacional</option>
					{#each TREATMENT_OPTIONS as option (option.value)}
						<option value={option.value}>{option.label}</option>
					{/each}
				</select>
			</div>
			<div class="flex justify-end">
				<Button
					type="submit"
					loading={submits.isPending('create_category')}
					loadingLabel="Criando...">Criar categoria</Button
				>
			</div>
		</form>

		<form
			method="POST"
			action="?/create_subcategory"
			{@attach fromAction(enhance, () =>
				submits.enhance({ key: 'create_subcategory' })
			)}
			class="bg-surface p-4 rounded-lg shadow space-y-3"
		>
			<h3 class="text-sm font-semibold text-gray-900">
				Nova subcategoria pessoal
			</h3>
			<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
				<div>
					<label for="parent-id" class="block text-xs font-medium text-gray-700"
						>Categoria</label
					>
					<select
						id="parent-id"
						name="parent_id"
						required
						class="mt-1 block w-full rounded-md border-gray-300 shadow-sm text-sm px-3 py-2"
					>
						<option value="">Selecione...</option>
						{#each parentCategories as category (category.id)}
							<option value={category.id}>{category.name}</option>
						{/each}
					</select>
				</div>
				<div>
					<label
						for="subcategory-name"
						class="block text-xs font-medium text-gray-700">Subcategoria</label
					>
					<input
						id="subcategory-name"
						name="name"
						type="text"
						required
						class="mt-1 block w-full rounded-md border-gray-300 shadow-sm text-sm px-3 py-2"
					/>
				</div>
			</div>
			<div class="flex justify-end">
				<Button
					type="submit"
					loading={submits.isPending('create_subcategory')}
					loadingLabel="Criando...">Criar subcategoria</Button
				>
			</div>
		</form>
	</div>

	<div class="hidden overflow-x-auto rounded-lg bg-surface shadow sm:block">
		<table class="min-w-full divide-y divide-gray-200 text-sm">
			<thead class="bg-gray-50">
				<tr>
					<th
						class="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase"
						>Categoria</th
					>
					<th
						class="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase"
						>Subcategorias</th
					>
					<th
						class="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase"
						>Origem</th
					>
					<th
						class="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase"
						>Ações</th
					>
				</tr>
			</thead>
			<tbody class="divide-y divide-gray-200">
				{#each parentCategories as category (category.id)}
					<tr>
						<td class="px-4 py-3 font-medium text-gray-900">{category.name}</td>
						<td class="px-4 py-3 text-gray-700">
							<div class="flex flex-wrap gap-2">
								{#each subcategoriesFor(category.id) as subcategory (subcategory.id)}
									<span
										class="inline-flex items-center gap-2 rounded bg-gray-100 px-2 py-1 text-xs text-gray-700"
									>
										{subcategory.name}
										{@render treatmentForm(subcategory, 'chip')}
										{@render deleteForm(subcategory, 'chip')}
									</span>
								{/each}
								{#if subcategoriesFor(category.id).length === 0}
									<span class="text-gray-400">Sem subcategorias</span>
								{/if}
							</div>
						</td>
						<td class="px-4 py-3 text-gray-600">
							<div>{originLabel(category)}</div>
							{@render treatmentForm(category, 'cell')}
						</td>
						<td class="px-4 py-3 text-right">
							{@render deleteForm(category, 'cell')}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>

	<ul class="space-y-3 sm:hidden">
		{#each parentCategories as category (category.id)}
			<li class="space-y-3 rounded-lg bg-surface p-4 shadow">
				<div class="flex items-start justify-between gap-3">
					<div class="min-w-0">
						<p class="font-medium text-gray-900">{category.name}</p>
						<p class="text-xs text-gray-600">{originLabel(category)}</p>
					</div>
					{@render deleteForm(category, 'touch')}
				</div>
				{@render treatmentForm(category, 'touch')}
				{#if subcategoriesFor(category.id).length > 0}
					<ul class="divide-y divide-gray-100 border-t border-gray-100">
						{#each subcategoriesFor(category.id) as subcategory (subcategory.id)}
							<li class="space-y-2 py-3">
								<div class="flex items-center justify-between gap-3">
									<span class="text-sm text-gray-800">{subcategory.name}</span>
									{@render deleteForm(subcategory, 'touch')}
								</div>
								{@render treatmentForm(subcategory, 'touch')}
							</li>
						{/each}
					</ul>
				{:else}
					<p class="text-sm text-gray-400">Sem subcategorias</p>
				{/if}
			</li>
		{/each}
	</ul>

	{#if hiddenCategories.length > 0}
		<div class="bg-surface rounded-lg shadow overflow-x-auto">
			<table class="min-w-full divide-y divide-gray-200 text-sm">
				<thead class="bg-gray-50">
					<tr>
						<th
							class="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase"
							>Sugestões excluídas</th
						>
						<th
							class="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase"
							>Tipo</th
						>
						<th
							class="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase"
							>Ações</th
						>
					</tr>
				</thead>
				<tbody class="divide-y divide-gray-200">
					{#each hiddenCategories as category (category.id)}
						<tr>
							<td class="px-4 py-3 font-medium text-gray-900"
								>{category.name}</td
							>
							<td class="px-4 py-3 text-gray-600"
								>{category.parent_id ? 'Subcategoria' : 'Categoria'}</td
							>
							<td class="px-4 py-3 text-right">
								<form
									method="POST"
									action="?/restore"
									{@attach fromAction(enhance, () =>
										submits.enhance({
											key: `restore:${category.id}`
										})
									)}
									class="inline"
								>
									<input type="hidden" name="category_id" value={category.id} />
									<TextButton
										class="text-sm text-indigo-600 hover:text-indigo-800"
										loading={submits.isPending(`restore:${category.id}`)}
										loadingLabel="Restaurando...">Restaurar</TextButton
									>
								</form>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</div>

{#snippet treatmentForm(category: Category, variant: Variant)}
	<form
		method="POST"
		action="?/update_treatment"
		{@attach fromAction(enhance, () =>
			submits.enhance({ key: `treatment:${category.id}` })
		)}
		aria-busy={submits.isPending(`treatment:${category.id}`)}
		class={variant === 'touch'
			? 'flex'
			: variant === 'chip'
				? 'inline-flex items-center gap-1'
				: 'mt-1 inline-flex items-center gap-1'}
	>
		<input type="hidden" name="category_id" value={category.id} />
		<select
			name="financial_treatment"
			class={`${SELECT_CLASS[variant]} disabled:cursor-wait disabled:opacity-60`}
			aria-label="Tratamento de {category.name}"
			disabled={submits.isPending(`treatment:${category.id}`)}
			onchange={(event) => event.currentTarget.form?.requestSubmit()}
		>
			<option value="" selected={!category.financial_treatment}
				>Automático</option
			>
			{#each TREATMENT_OPTIONS as option (option.value)}
				<option
					value={option.value}
					selected={category.financial_treatment === option.value}
					>{option.label}</option
				>
			{/each}
		</select>
		{#if submits.isPending(`treatment:${category.id}`)}
			<Spinner class="h-3.5 w-3.5 text-gray-500" />
		{/if}
	</form>
{/snippet}

{#snippet deleteForm(category: Category, variant: Variant)}
	<form
		method="POST"
		action="?/delete"
		{@attach fromAction(enhance, () =>
			submits.enhance({ key: `delete:${category.id}` })
		)}
		class="inline"
	>
		<input type="hidden" name="category_id" value={category.id} />
		<TextButton
			class={DELETE_CLASS[variant]}
			loading={submits.isPending(`delete:${category.id}`)}
			loadingLabel="Excluindo...">Excluir</TextButton
		>
	</form>
{/snippet}
