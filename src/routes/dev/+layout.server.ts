import { dev } from '$app/env';
import { error } from '@sveltejs/kit';

// Visual showcase routes exist only while developing.
export const load = () => {
	if (!dev) error(404, 'Not found');
	return {};
};
