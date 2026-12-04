import { describe, expect, it } from 'vitest';
import {
	assignImportDedupKeys,
	buildImportDedupKey,
	detectMapping,
	FOREIGN_CURRENCY_REFUSAL_MESSAGE,
	importRefusalReason,
	parseAmount,
	parseCsvBuffer,
	parseInstallment,
	invoiceClosingMonth,
	resolveReferenceMonth,
	stripInstallmentMarker,
	WISE_STATEMENT_REFUSAL_MESSAGE,
	ZIP_REFUSAL_MESSAGE
} from './csv-parser';

describe('resolveReferenceMonth', () => {
	it('files statement rows in the month of their own date', () => {
		// A 60-day statement lands its rows in two months rather than all in
		// the month the upload happened to be labelled with.
		expect(resolveReferenceMonth('bank_account', '2026-07-31', '2026-08')).toBe(
			'2026-07'
		);
		expect(resolveReferenceMonth('bank_account', '2026-08-03', '2026-08')).toBe(
			'2026-08'
		);
		expect(
			resolveReferenceMonth('vale_alimentacao', '2026-06-15', '2026-08')
		).toBe('2026-06');
		expect(
			resolveReferenceMonth('vale_refeicao', '2026-06-15', '2026-08')
		).toBe('2026-06');
	});

	it('does not roll a December row into the next year', () => {
		expect(resolveReferenceMonth('bank_account', '2026-12-28', '2026-12')).toBe(
			'2026-12'
		);
	});

	it('keeps the chosen closing month for credit card rows', () => {
		// The invoice is a unit and is labelled by the month it closed, so a
		// purchase made just before closing keeps that label even though its
		// own date falls in the previous month.
		expect(resolveReferenceMonth('credit_card', '2026-07-26', '2026-07')).toBe(
			'2026-07'
		);
		expect(resolveReferenceMonth('credit_card', '2026-06-27', '2026-07')).toBe(
			'2026-07'
		);
	});

	it('falls back to the chosen month when the date is unusable', () => {
		expect(resolveReferenceMonth('bank_account', '', '2026-08')).toBe(
			'2026-08'
		);
		expect(resolveReferenceMonth('bank_account', 'sem data', '2026-08')).toBe(
			'2026-08'
		);
		expect(resolveReferenceMonth('bank_account', '2026-13-01', '2026-08')).toBe(
			'2026-08'
		);
	});
});

describe('stripInstallmentMarker', () => {
	it('strips trailing k/n markers so patterns match sibling installments', () => {
		expect(stripInstallmentMarker('MAGAZINE LUIZA 3/5')).toBe('MAGAZINE LUIZA');
		expect(stripInstallmentMarker('MAGAZINE LUIZA - 3/5')).toBe(
			'MAGAZINE LUIZA'
		);
		expect(stripInstallmentMarker('LOJA PARCELA 2/10')).toBe('LOJA');
		expect(stripInstallmentMarker('LOJA PARC. 2 DE 10')).toBe('LOJA');
	});

	it('keeps descriptions without markers untouched', () => {
		expect(stripInstallmentMarker('IFOOD RESTAURANTE')).toBe(
			'IFOOD RESTAURANTE'
		);
		expect(stripInstallmentMarker('POSTO 24/7 LTDA')).toBe('POSTO 24/7 LTDA');
	});
});

describe('buildImportDedupKey', () => {
	it('normalizes description whitespace, amount precision, and currency', () => {
		const key = buildImportDedupKey({
			date: '2026-04-01',
			clean_description: '  mercado   central  ',
			amount: 10.5,
			currency: 'BRL'
		});

		expect(key).toBe('2026-04-01|MERCADO CENTRAL|10.50|BRL');
	});
});

describe('assignImportDedupKeys', () => {
	const row = (description: string, amount = -18.9) => ({
		date: '2026-04-01',
		description,
		clean_description: description,
		amount,
		currency: 'BRL'
	});

	it('keeps the bare key for the first occurrence and numbers repeats', () => {
		const keys = assignImportDedupKeys([
			row('UBER'),
			row('UBER'),
			row('UBER')
		]).map((r) => r.dedup_key);

		expect(keys).toEqual([
			'2026-04-01|UBER|-18.90|BRL',
			'2026-04-01|UBER|-18.90|BRL|#2',
			'2026-04-01|UBER|-18.90|BRL|#3'
		]);
	});

	it('does not suffix rows that differ', () => {
		const keys = assignImportDedupKeys([
			row('UBER'),
			row('99'),
			row('UBER', -20)
		]).map((r) => r.dedup_key);

		expect(new Set(keys).size).toBe(3);
		expect(keys.some((key) => key.includes('#'))).toBe(false);
	});

	it('is idempotent across runs of the same input', () => {
		const rows = [row('UBER'), row('UBER')];

		expect(assignImportDedupKeys(rows)).toEqual(assignImportDedupKeys(rows));
	});
});

describe('detectMapping', () => {
	it('detects common Portuguese columns and an optional identifier', () => {
		const mapping = detectMapping(
			Buffer.from(
				' Data , Descrição , Valor R$ , Identificador\n01/05/2026,Padaria,10,abc'
			)
		);

		expect(mapping).toEqual({
			dateColumn: ' Data ',
			descriptionColumn: ' Descrição ',
			amountColumn: ' Valor R$ ',
			identifierColumn: ' Identificador',
			currency: 'BRL'
		});
	});

	it('rejects files without all required columns', () => {
		expect(
			detectMapping(Buffer.from('Data,Descrição\n01/05/2026,Padaria'))
		).toBeNull();
	});
});

describe('statement cleanup', () => {
	const nubankBankMapping = {
		dateColumn: 'Data',
		descriptionColumn: 'Descrição',
		amountColumn: 'Valor',
		identifierColumn: 'Identificador',
		currency: 'BRL'
	};

	function bufferOf(csv: string): Buffer {
		return Buffer.from(csv, 'utf-8');
	}

	it('cleans verbose Pix descriptions before classification and deduplication', () => {
		const csv = [
			'Data,Valor,Identificador,Descrição',
			'01/05/2026,-416.27,abc,Transferência enviada pelo Pix - AGORA SOU MAE - 16.624.250/0001-32 - PAGSEGURO INTERNET IP S.A. (0290) Agência: 1 Conta: 9876543-2',
			'02/05/2026,240.00,def,Transferência recebida pelo Pix - JULIA COSTA PEREIRA - •••.987.654-•• - BCO DO BRASIL S.A. (0001) Agência: 1234 Conta: 12345-6',
			'08/05/2026,-4470.01,ghi,Pagamento de boleto efetuado - GRPQA',
			'09/05/2026,-2.00,jkl,Compra no débito - IFD*Padaria Bom Pao'
		].join('\n');

		const rows = parseCsvBuffer(bufferOf(csv), nubankBankMapping, {
			sourceType: 'bank_account'
		});

		expect(rows.map((r) => r.clean_description)).toEqual([
			'PIX ENVIADO - AGORA SOU MAE',
			'PIX RECEBIDO - JULIA COSTA PEREIRA',
			'BOLETO - GRPQA',
			'DEBITO - IFD*PADARIA BOM PAO'
		]);
	});

	it('removes same-identifier debit/credit pairs that cancel each other out', () => {
		const csv = [
			'Data,Valor,Identificador,Descrição',
			'11/05/2026,4029.54,same-id,Compra de ETF - HYBR11',
			'11/05/2026,-4029.54,same-id,Compra de ETF - HYBR11',
			'13/05/2026,212.50,other-id,Crédito em conta'
		].join('\n');

		const rows = parseCsvBuffer(bufferOf(csv), nubankBankMapping, {
			sourceType: 'bank_account'
		});

		expect(rows).toHaveLength(1);
		expect(rows[0].description).toBe('Crédito em conta');
	});
});

describe('parseCsvBuffer credit card payment filter', () => {
	const mapping = {
		dateColumn: 'date',
		descriptionColumn: 'title',
		amountColumn: 'amount',
		currency: 'BRL'
	};

	function bufferOf(csv: string): Buffer {
		return Buffer.from(csv, 'utf-8');
	}

	it('drops the bill payment row but keeps refunds when source is credit_card', () => {
		const csv = [
			'date,title,amount',
			'2026-04-01,Mercado Central,100.00',
			'2026-04-10,Pagamento recebido,-500.00',
			'2026-04-15,Estorno de Loja XYZ,-30.00'
		].join('\n');

		const rows = parseCsvBuffer(bufferOf(csv), mapping, {
			sourceType: 'credit_card'
		});

		expect(rows).toHaveLength(2);
		expect(rows.map((r) => r.description)).toEqual([
			'Mercado Central',
			'Estorno de Loja XYZ'
		]);
		// charge flipped to negative, refund flipped to positive
		expect(rows[0].amount).toBe(-100);
		expect(rows[1].amount).toBe(30);
	});

	it('does not drop payment rows when source is bank_account', () => {
		const csv = [
			'date,title,amount',
			'2026-04-10,Pagamento de boleto,-500.00'
		].join('\n');
		const rows = parseCsvBuffer(bufferOf(csv), mapping, {
			sourceType: 'bank_account'
		});
		expect(rows).toHaveLength(1);
		expect(rows[0].amount).toBe(-500);
	});

	it('parses Brazilian currency values and dash-separated dates', () => {
		const csv = [
			'date,title,amount',
			'01-04-2026,Mercado Central,"R$ 1.234,56"'
		].join('\n');
		const rows = parseCsvBuffer(bufferOf(csv), mapping, {
			sourceType: 'bank_account'
		});

		expect(rows).toHaveLength(1);
		expect(rows[0].date).toBe('2026-04-01');
		expect(rows[0].amount).toBe(1234.56);
	});

	it('skips incomplete or invalid rows and preserves installment metadata for vouchers', () => {
		const csv = [
			'date,title,amount',
			'2026-04-01,Compra parcelada 2/3,25.00',
			'2026-04-02,,10.00',
			'2026-04-03,Valor inválido,abc',
			'invalid-date,Data inválida,10.00'
		].join('\n');

		const rows = parseCsvBuffer(bufferOf(csv), mapping, {
			sourceType: 'vale_alimentacao'
		});

		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			date: '2026-04-01',
			amount: -25,
			installment_number: 2,
			installment_total: 3,
			installment_group_key: 'COMPRA PARCELADA|3|25.00'
		});
	});
});

describe('parseAmount', () => {
	it('supports common decimal and thousands separators', () => {
		expect(parseAmount('1,23')).toBe(1.23);
		expect(parseAmount('1.23')).toBe(1.23);
		expect(parseAmount('1.234,56')).toBe(1234.56);
		expect(parseAmount('1,234.56')).toBe(1234.56);
		expect(parseAmount('R$ -1.234,56')).toBe(-1234.56);
		expect(Number.isNaN(parseAmount('sem valor'))).toBe(true);
	});
});

describe('parseInstallment', () => {
	it('recognizes valid markers and rejects dates or invalid ranges', () => {
		expect(parseInstallment('Compra parcelada 3/8')).toEqual({
			number: 3,
			total: 8
		});
		expect(parseInstallment('Posto 24/7')).toBeNull();
		expect(parseInstallment('Parcela 0/3')).toBeNull();
		expect(parseInstallment('Parcela 3/2')).toBeNull();
	});
});

describe('invoiceClosingMonth', () => {
	// The newest purchase in an invoice falls on or just before the closing
	// date, so the file itself says which month it belongs to.
	it('reads the closing month from the newest purchase', () => {
		expect(
			invoiceClosingMonth(
				'credit_card',
				[{ date: '2026-07-27' }, { date: '2026-08-26' }],
				'2026-09'
			)
		).toBe('2026-08');
	});

	it('falls back to the chosen month with no usable date', () => {
		expect(
			invoiceClosingMonth(
				'credit_card',
				[{ date: 'sem data' }, { date: '' }],
				'2026-08'
			)
		).toBe('2026-08');
		expect(invoiceClosingMonth('credit_card', [], '2026-08')).toBe('2026-08');
	});

	// Statement rows take their month from each own date, so there is nothing
	// to infer for the file as a whole.
	it('leaves statement sources to the chosen month', () => {
		expect(
			invoiceClosingMonth('bank_account', [{ date: '2026-08-26' }], '2026-09')
		).toBe('2026-09');
	});
});

describe('importRefusalReason', () => {
	const wiseHeader =
		'"TransferWise ID",Date,"Date Time",Amount,Currency,Description,"Payment Reference","Running Balance"';

	it('refuses the Wise statement, whose amounts are not in reais', () => {
		const csv = `${wiseHeader}\nTRANSFER-1,10-11-2026,"10-11-2026 10:00:00.000",1500.00,USD,"Received money",,1500.00`;
		expect(importRefusalReason(Buffer.from(csv))).toBe(
			WISE_STATEMENT_REFUSAL_MESSAGE
		);
		expect(importRefusalReason(Buffer.from(`\uFEFF${csv}`))).toBe(
			WISE_STATEMENT_REFUSAL_MESSAGE
		);
	});

	it('refuses any CSV with a row in another currency', () => {
		const csv =
			'Data,Descrição,Valor,Moeda\n01/11/2026,Café,10,BRL\n02/11/2026,Hotel,90,EUR';
		expect(importRefusalReason(Buffer.from(csv))).toBe(
			FOREIGN_CURRENCY_REFUSAL_MESSAGE
		);
	});

	it('refuses a zip, which only the Wise import reads', () => {
		expect(importRefusalReason(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(
			ZIP_REFUSAL_MESSAGE
		);
	});

	it('accepts statements in reais', () => {
		const nubank =
			'Data,Valor,Identificador,Descrição\n03/11/2026,-50.00,abc,Pix enviado';
		expect(importRefusalReason(Buffer.from(nubank))).toBeNull();
		const withCurrency =
			'date,title,amount,currency\n2026-11-03,Mercado,12.5,BRL';
		expect(importRefusalReason(Buffer.from(withCurrency))).toBeNull();
	});
});
