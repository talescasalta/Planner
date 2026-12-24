import { categoriesData } from './fixtures';
import { transactionsData } from './transactions-fixture';

// Invented data for the review queue and the tax report.
export const reviewData = {
	transactions: transactionsData.transactions
		.filter((tx) => tx.review_status === 'needs_review')
		.map((tx) => ({ ...tx, category_id: null, subcategory_id: null })),
	categories: categoriesData.categories,
	profiles: []
};

const fii = {
	grossSales: 21000,
	gain: 1000,
	lossOffset: 200,
	taxableGain: 800,
	tax: 160,
	exempt: false,
	salesWithoutCost: 1
};

export const taxesData = {
	months: [
		{
			month: '2026-08',
			buckets: { fii },
			taxDue: 160,
			darfAmount: 160,
			carriedIntoNext: 0,
			dueDate: '2026-09-30'
		}
	],
	costs: [],
	assets: [],
	salesWithoutCost: [
		{
			assetId: 'a1',
			label: 'FIIX11',
			date: '2026-08-12',
			quantity: 100,
			saleValue: 10000
		}
	],
	darfStatus: [],
	carryforward: { fii: 0, acoes: 0, etf_rv: 0 }
};
