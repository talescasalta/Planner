<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import Button from '$lib/components/ui/Button.svelte';
	import Spinner from '$lib/components/ui/Spinner.svelte';
	import { SubmitState } from '$lib/submit-state.svelte';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let isSignUp = $state(false);
	const submits = new SubmitState();
	// The Google form is a plain POST that leaves the page; reset the flag
	// when the browser restores this page from the back/forward cache.
	let leavingForGoogle = $state(false);
</script>

<svelte:window onpageshow={() => (leavingForGoogle = false)} />

<div class="min-h-screen flex items-center justify-center bg-gray-50 px-4">
	<div class="w-full max-w-sm space-y-6">
		<h1 class="text-2xl font-semibold text-center text-gray-900">
			{isSignUp ? 'Cadastrar' : 'Entrar'}
		</h1>

		<form
			method="POST"
			{@attach fromAction(enhance, () => submits.enhance())}
			class="space-y-4"
		>
			{#if isSignUp}
				<input type="hidden" name="action" value="signup" />
			{:else}
				<input type="hidden" name="action" value="login" />
			{/if}

			<div>
				<label for="email" class="block text-sm font-medium text-gray-700"
					>Email</label
				>
				<input
					id="email"
					name="email"
					type="email"
					required
					class="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm px-3 py-2"
				/>
			</div>

			<div>
				<label for="password" class="block text-sm font-medium text-gray-700"
					>Senha</label
				>
				<input
					id="password"
					name="password"
					type="password"
					required
					minlength="6"
					class="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm px-3 py-2"
				/>
			</div>

			<Button
				type="submit"
				class="w-full shadow-sm"
				loading={submits.pending}
				loadingLabel={isSignUp ? 'Cadastrando...' : 'Entrando...'}
			>
				{isSignUp ? 'Cadastrar' : 'Entrar'}
			</Button>
		</form>

		{#if form && !form.success}
			<p class="text-sm text-red-600 text-center">{form.message}</p>
		{/if}
		{#if form?.success && isSignUp}
			<p class="text-sm text-income text-center">{form.message}</p>
		{/if}

		{#if !isSignUp}
			<div class="relative">
				<div class="absolute inset-0 flex items-center" aria-hidden="true">
					<div class="w-full border-t border-gray-300"></div>
				</div>
				<div class="relative flex justify-center">
					<span class="bg-gray-50 px-2 text-sm text-gray-500">ou</span>
				</div>
			</div>

			<form
				method="POST"
				onsubmit={(event) => {
					if (leavingForGoogle) event.preventDefault();
					leavingForGoogle = true;
				}}
			>
				<input type="hidden" name="action" value="google" />
				<button
					type="submit"
					disabled={leavingForGoogle}
					aria-busy={leavingForGoogle}
					class="w-full flex items-center justify-center gap-2 py-2 px-4 border border-gray-300 rounded-md shadow-sm text-sm font-medium text-gray-700 bg-surface hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:cursor-wait disabled:opacity-80"
				>
					{#if leavingForGoogle}<Spinner />{/if}
					Entrar com Google
				</button>
			</form>
		{/if}

		{#if data.signupEnabled}
			<div class="text-center">
				<button
					type="button"
					class="text-sm text-indigo-600 hover:text-indigo-800 font-medium"
					onclick={() => (isSignUp = !isSignUp)}
				>
					{isSignUp ? 'Já tem conta? Entrar' : 'Não tem conta? Cadastrar'}
				</button>
			</div>
		{/if}

		{#if !isSignUp}
			<div class="text-center">
				<a
					href={resolve('/forgot-password')}
					class="text-sm text-gray-600 hover:text-indigo-700"
				>
					Esqueci minha senha
				</a>
			</div>
		{/if}
	</div>
</div>
