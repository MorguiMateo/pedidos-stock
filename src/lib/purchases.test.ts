import { describe, expect, it } from 'vitest';
import Decimal from './decimal';
import {
  activePurchaseInvoices,
  calculateIvaBreakdown,
  formatCuit,
  inferIvaMode,
  IVA_RATE_OPTIONS,
  MAX_RECEIPT_PHOTO_LENGTH,
  normalizeCuitDigits,
  searchSuppliers,
  validateCuit,
} from './purchases';
import type { PurchaseInvoice, Supplier } from './types';

describe('Compras: CUIT', () => {
  it('normaliza dígitos y formatea incrementalmente como XX-XXXXXXXX-X', () => {
    expect(normalizeCuitDigits('30-71234567-9')).toBe('30712345679');
    expect(formatCuit('')).toBe('');
    expect(formatCuit('30')).toBe('30');
    expect(formatCuit('307')).toBe('30-7');
    expect(formatCuit('3071234567')).toBe('30-71234567');
    expect(formatCuit('30712345679')).toBe('30-71234567-9');
    expect(formatCuit('30-71234567-999')).toBe('30-71234567-9');
  });

  it('acepta CUIT vacío o de 11 dígitos y rechaza longitudes incorrectas', () => {
    expect(validateCuit('')).toEqual({ valid: true, formatted: '' });
    expect(validateCuit('   ')).toEqual({ valid: true, formatted: '' });
    expect(validateCuit('30712345679')).toEqual({ valid: true, formatted: '30-71234567-9' });
    expect(validateCuit('30-71234567-9')).toEqual({ valid: true, formatted: '30-71234567-9' });
    expect(validateCuit('30-7123456')).toMatchObject({ valid: false, formatted: '30-7123456' });
    expect(validateCuit('307123456790')).toMatchObject({ valid: false });
    expect(validateCuit('---')).toMatchObject({ valid: false, formatted: '' });
  });
});

describe('Compras: cálculo de IVA y neto', () => {
  it('calcula IVA 21%, 10.5%, 27% y 0% aceptando coma o punto', () => {
    expect(calculateIvaBreakdown('121', '21')).toEqual({
      valid: true, total: '121.00', ivaRate: '21.00', ivaAmount: '21.00', netAmount: '100.00',
    });
    expect(calculateIvaBreakdown('100,00', '21')).toEqual({
      valid: true, total: '100.00', ivaRate: '21.00', ivaAmount: '17.36', netAmount: '82.64',
    });
    expect(calculateIvaBreakdown('110,50', '10.5')).toEqual({
      valid: true, total: '110.50', ivaRate: '10.50', ivaAmount: '10.50', netAmount: '100.00',
    });
    expect(calculateIvaBreakdown('127.00', '27')).toEqual({
      valid: true, total: '127.00', ivaRate: '27.00', ivaAmount: '27.00', netAmount: '100.00',
    });
    expect(calculateIvaBreakdown('150,25', '0')).toEqual({
      valid: true, total: '150.25', ivaRate: '0.00', ivaAmount: '0.00', netAmount: '150.25',
    });
  });

  it('mantiene el invariante exacto neto + IVA === total al centavo para todas las alícuotas', () => {
    const totals = ['0.01', '0.03', '1.00', '33.33', '99.99', '100.00', '1234.56', '99999.99'];
    for (const rate of IVA_RATE_OPTIONS) {
      for (const amount of totals) {
        const result = calculateIvaBreakdown(amount, rate);
        expect(result.valid).toBe(true);
        expect(new Decimal(result.netAmount).plus(result.ivaAmount).toFixed(2)).toBe(result.total);
        expect(new Decimal(result.ivaAmount).gte(0)).toBe(true);
        expect(new Decimal(result.netAmount).gte(0)).toBe(true);
      }
    }
  });

  it('soporta IVA manual y valida límites y formato decimal', () => {
    expect(calculateIvaBreakdown('500,00', 'manual', '85,50')).toEqual({
      valid: true, total: '500.00', ivaRate: null, ivaAmount: '85.50', netAmount: '414.50',
    });
    expect(calculateIvaBreakdown('500', 'manual', '')).toEqual({
      valid: true, total: '500.00', ivaRate: null, ivaAmount: '0.00', netAmount: '500.00',
    });
    expect(calculateIvaBreakdown('500', 'manual', '500')).toEqual({
      valid: true, total: '500.00', ivaRate: null, ivaAmount: '500.00', netAmount: '0.00',
    });
    expect(calculateIvaBreakdown('500', 'manual', '500.01')).toMatchObject({ valid: false });
    expect(calculateIvaBreakdown('500', 'manual', '-10')).toMatchObject({ valid: false });
    expect(calculateIvaBreakdown('500', 'manual', '10.123')).toMatchObject({ valid: false });
    expect(calculateIvaBreakdown('500', 'manual', 'abc')).toMatchObject({ valid: false });
  });

  it('rechaza totales nulos, negativos o mal formados', () => {
    expect(calculateIvaBreakdown('', '21')).toMatchObject({ valid: false });
    expect(calculateIvaBreakdown('0', '21')).toMatchObject({ valid: false });
    expect(calculateIvaBreakdown('-100', '21')).toMatchObject({ valid: false });
    expect(calculateIvaBreakdown('100.123', '21')).toMatchObject({ valid: false });
    expect(calculateIvaBreakdown('1,234,56', '21')).toMatchObject({ valid: false });
    expect(MAX_RECEIPT_PHOTO_LENGTH).toBe(950_000);
  });

  it('infiere el modo de IVA desde una factura guardada', () => {
    expect(inferIvaMode({ iva_rate: '21' })).toBe('21');
    expect(inferIvaMode({ iva_rate: '21.00' })).toBe('21');
    expect(inferIvaMode({ iva_rate: '10.5' })).toBe('10.5');
    expect(inferIvaMode({ iva_rate: '10.50' })).toBe('10.5');
    expect(inferIvaMode({ iva_rate: '27.00' })).toBe('27');
    expect(inferIvaMode({ iva_rate: '0.00' })).toBe('0');
    expect(inferIvaMode({ iva_rate: null })).toBe('manual');
    expect(inferIvaMode({ iva_rate: '5.00' })).toBe('manual');
    expect(inferIvaMode({ iva_rate: '' })).toBe('manual');
  });
});

describe('Compras: búsqueda de proveedores y facturas activas', () => {
  const suppliers: Supplier[] = [
    { id: 's-1', name: 'Frigorífico Los Andes', cuit: '30-71234567-9', default_iva_rate: '10.50', notes: '', active: true, version: 1 },
    { id: 's-2', name: 'Aves del Sur', cuit: '30-60000001-2', default_iva_rate: '21.00', notes: '', active: true, version: 1 },
    { id: 's-3', name: 'Proveedor Inactivo', cuit: '30-99999999-9', default_iva_rate: '21.00', notes: '', active: false, version: 1 },
  ];

  it('filtra proveedores activos por nombre sin acentos o dígitos de CUIT y ordena alfabéticamente', () => {
    expect(searchSuppliers(suppliers, '').map(s => s.id)).toEqual(['s-2', 's-1']);
    expect(searchSuppliers(suppliers, 'frigorifico').map(s => s.id)).toEqual(['s-1']);
    expect(searchSuppliers(suppliers, '71234').map(s => s.id)).toEqual(['s-1']);
    expect(searchSuppliers(suppliers, '30-6000').map(s => s.id)).toEqual(['s-2']);
    expect(searchSuppliers(suppliers, 'Inactivo')).toEqual([]);
  });

  it('excluye facturas eliminadas y ordena de más nueva a más vieja', () => {
    const base: PurchaseInvoice = {
      id: 'inv-1',
      supplier_id: 's-1',
      supplier_name: 'Frigorífico Los Andes',
      supplier_cuit: '30-71234567-9',
      purchase_date: '2026-11-10',
      invoice_number: 'A-0001-00000001',
      payment_method: 'transferencia',
      total_amount: '110.50',
      iva_rate: '10.50',
      iva_amount: '10.50',
      net_amount: '100.00',
      notes: '',
      version: 1,
      created_at: '2026-11-10T10:00:00Z',
    };
    const invoices: PurchaseInvoice[] = [
      base,
      { ...base, id: 'inv-2', purchase_date: '2026-11-15', created_at: '2026-11-15T09:00:00Z' },
      { ...base, id: 'inv-3', purchase_date: '2026-11-10', created_at: '2026-11-10T15:00:00Z' },
      { ...base, id: 'inv-del', purchase_date: '2026-11-20', deleted_at: '2026-11-21T00:00:00Z' },
    ];
    expect(activePurchaseInvoices(undefined)).toEqual([]);
    expect(activePurchaseInvoices(invoices).map(inv => inv.id)).toEqual(['inv-2', 'inv-3', 'inv-1']);
  });
});
