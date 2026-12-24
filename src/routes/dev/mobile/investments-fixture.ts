import type { PageData as InvestmentsData } from '../../app/investments/$types';
import type { PageData as ReturnsData } from '../../app/investments/returns/$types';
import { classLabel } from '$lib/investments/classes';
import { wealthFixture } from './wealth-fixture';

// Invented holdings, only for the visual showcase.
const HOLDINGS: [string, string, number, number][] = [
	['Tesouro IPCA+ 2035', 'tesouro', 18200, 0.011],
	['Tesouro Selic 2029', 'tesouro', 9400, 0.009],
	['ETFX11', 'etf', 14100, 0.034],
	['ETFY11', 'etf', 5200, -0.021],
	['LCA Banco Exemplo', 'lca_lci', 12000, 0.008],
	['FIIA11', 'fii', 6100, -0.012],
	['FIIB11', 'fii', 3900, 0.006],
	['Fundo Exemplo', 'fundo', 7300, 0.015],
	['ACAO3', 'acao', 2600, 0.082]
];
const months = Array.from({ length: 12 }, (_, i) =>
	new Date(Date.UTC(2025, 9 + i, 1)).toISOString().slice(0, 7)
);
const income = months.map((month, i) => ({
	month,
	recurring: 180 + ((i * 37) % 90) + i * 6,
	maturity: i === 7 ? 940 : 0
}));

export const investmentsData = {
	positions: HOLDINGS.map(([label, assetClass, value]) => ({
		assetId: label,
		ownerUserId: 'u1',
		label,
		name: label,
		assetClass,
		classLabel: classLabel(assetClass),
		quantity: 100,
		price: value / 100,
		priceDate: '2026-09-30',
		value,
		averageCost: value / 108,
		maturityDate: null,
		indexType: assetClass === 'lca_lci' ? 'cdi' : null,
		indexPercent: assetClass === 'lca_lci' ? 96 : null,
		indexSpread: null,
		needsCarryRate: false
	})),
	income,
	owners: ['u1'],
	currentUserId: 'u1',
	lastSnapshotDate: '2026-09-30',
	unknownEventTypes: [],
	freshness: null
} as unknown as InvestmentsData;

// `sign` turns a month into a losing one, so both directions can be checked.
function period(key: string, sign = 1) {
	const assets = HOLDINGS.map(([assetId, , value, rate]) => ({
		assetId,
		startValue: value,
		endValue: value * (1 + rate * sign),
		netFlow: 0,
		gain: value * rate * sign,
		returnRate: rate * sign,
		percentOfCdi: ((rate * sign) / 0.01) * 100,
		unpriced: false,
		divergent: false,
		unexplainedQuantity: 0
	}));
	const startValue = assets.reduce((sum, a) => sum + a.startValue, 0);
	const gain = assets.reduce((sum, a) => sum + a.gain, 0);
	return {
		key,
		start: `${key}-01`,
		end: `${key}-28`,
		startValue,
		endValue: startValue + 1500 + gain,
		netFlow: 1500,
		gain,
		returnRate: gain / startValue,
		cdiRate: 0.01,
		percentOfCdi: (gain / startValue / 0.01) * 100,
		cdiThrough: `${key}-28`,
		cdiEstimatedFrom: null,
		cdiStale: false,
		unpricedCount: 0,
		divergentCount: 0,
		assets
	};
}

export const returnsData = {
	wealth: wealthFixture,
	personalWealth: [],
	performance: {
		sinceInception: {
			from: '2024-01-10',
			to: '2026-09-30',
			portfolioAnnual: 0.128,
			cdiAnnual: 0.112,
			percentOfCdi: 114.3
		},
		curve: Array.from({ length: 60 }, (_, i) => ({
			date: new Date(Date.UTC(2026, 6, 1 + i * 1.5)).toISOString().slice(0, 10),
			portfolioIndex: 100 + i * 0.07 + Math.sin(i / 5) * 1.2,
			cdiIndex: 100 + i * 0.055
		})),
		excludedLabels: [],
		coveragePercent: 100
	},
	income,
	applied: {
		points: months.map((month, i) => ({
			month,
			applied: 52000 + i * 1500,
			gross: 52000 + i * 1500 + (i - 3) * 480
		})),
		excludedCount: 0,
		excludedValue: 0
	},
	days: [],
	months: [period('2026-09'), period('2026-08', -1)],
	years: [],
	labels: Object.fromEntries(
		HOLDINGS.map(([label, assetClass]) => [
			label,
			{ label, owner: 'u1', assetClass }
		])
	),
	currentUserId: 'u1',
	owners: ['u1']
} as unknown as ReturnsData;
