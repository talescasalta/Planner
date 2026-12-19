import type { LayoutServerLoad } from './$types';
import { brazilToday } from '$lib/server/brazil-date';
import { getUserHouseholdId } from '$lib/server/household';
import {
	buildOverview,
	EMPTY_OVERVIEW,
	loadInvestmentRows,
	loadOverviewRows
} from '$lib/server/investment-overview';

// Runs once per full page load (it reads nothing from the URL, so switching
// tabs client-side does not repeat it) and feeds the summary strip that every
// tab shows under the navigation.
export const load: LayoutServerLoad = async ({
	locals: { supabase, safeGetSession },
	route,
	untrack
}) => {
	const { user } = await safeGetSession();
	if (!user) return { overview: EMPTY_OVERVIEW };
	const householdId = await getUserHouseholdId(supabase, user.id);
	if (!householdId) return { overview: EMPTY_OVERVIEW };

	const today = brazilToday();
	// Share the full query when the child already needs the complete series.
	const child = untrack(() => route.id);
	const rows =
		child === '/app/investments/returns'
			? await loadInvestmentRows(supabase, householdId)
			: await loadOverviewRows(supabase, householdId, today);
	if (rows.assets.length === 0) return { overview: EMPTY_OVERVIEW };

	return { overview: await buildOverview(rows, today) };
};
