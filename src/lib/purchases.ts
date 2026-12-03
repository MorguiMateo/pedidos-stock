import Decimal from './decimal';
import type { PurchaseInvoice, Supplier } from './types';

export const MAX_RECEIPT_PHOTO_LENGTH = 950_000;
export const IVA_RATE_OPTIONS = ['21', '10.5', '27', '0'] as const;
export type IvaMode = (typeof IVA_RATE_OPTIONS)[number] | 'manual';

export function normalizeCuitDigits(raw: string): string {
  return raw.replace(/\D/g, '');
}

export function formatCuit(raw: string): string {
  const digits = normalizeCuitDigits(raw).slice(0, 11);
  if (!digits) return '';
  if (digits.length <= 2) return digits;
  if (digits.length <= 10) return `${digits.slice(0, 2)}-${digits.slice(2)}`;
  return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10, 11)}`;
}

export function validateCuit(raw: string): { valid: boolean; formatted: string; error?: string } {
  if (!raw.trim()) return { valid: true, formatted: '' };
  const digits = normalizeCuitDigits(raw);
  if (digits.length !== 11) {
    return {
      valid: false,
      formatted: formatCuit(digits),
      error: 'El CUIT debe tener 11 dígitos (XX-XXXXXXXX-X).',
    };
  }
  return { valid: true, formatted: formatCuit(digits) };
}

function parseMoneyInput(raw: string): Decimal | null {
  const normalized = raw.trim().replace(',', '.');
  if (!normalized || !/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(normalized)) return null;
  try {
    const value = new Decimal(normalized);
    return value.isFinite() ? value : null;
  } catch {
    return null;
  }
}

export interface IvaBreakdownResult {
  valid: boolean;
  total: string;
  ivaRate: string | null;
  ivaAmount: string;
  netAmount: string;
  error?: string;
}

export function calculateIvaBreakdown(totalInput: string, mode: IvaMode, manualIvaInput = ''): IvaBreakdownResult {
  const defaultRate = mode === 'manual' ? null : new Decimal(mode).toFixed(2);
  const total = parseMoneyInput(totalInput);
  if (!total || total.lte(0)) {
    return {
      valid: false,
      total: '0.00',
      ivaRate: defaultRate,
      ivaAmount: '0.00',
      netAmount: '0.00',
      error: 'Ingresá un total válido mayor a 0 (hasta 2 decimales).',
    };
  }

  if (mode === 'manual') {
    const iva = manualIvaInput.trim() === '' ? new Decimal(0) : parseMoneyInput(manualIvaInput);
    if (!iva) {
      return {
        valid: false,
        total: total.toFixed(2),
        ivaRate: null,
        ivaAmount: '0.00',
        netAmount: total.toFixed(2),
        error: 'Ingresá un importe de IVA válido (hasta 2 decimales).',
      };
    }
    if (iva.lt(0) || iva.gt(total)) {
      return {
        valid: false,
        total: total.toFixed(2),
        ivaRate: null,
        ivaAmount: iva.toFixed(2),
        netAmount: '0.00',
        error: 'El IVA manual debe ser mayor o igual a 0 y no puede superar el total.',
      };
    }
    const net = total.minus(iva).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return {
      valid: true,
      total: total.toFixed(2),
      ivaRate: null,
      ivaAmount: iva.toFixed(2),
      netAmount: net.toFixed(2),
    };
  }

  const rate = new Decimal(mode);
  const net = rate.isZero()
    ? total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : total.div(new Decimal(1).plus(rate.div(100))).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const iva = total.minus(net).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return {
    valid: true,
    total: total.toFixed(2),
    ivaRate: rate.toFixed(2),
    ivaAmount: iva.toFixed(2),
    netAmount: net.toFixed(2),
  };
}

export function inferIvaMode(invoice: Pick<PurchaseInvoice, 'iva_rate'>): IvaMode {
  if (invoice.iva_rate === null || invoice.iva_rate === undefined || invoice.iva_rate.trim() === '') {
    return 'manual';
  }
  try {
    const rate = new Decimal(invoice.iva_rate.trim().replace(',', '.'));
    for (const option of IVA_RATE_OPTIONS) {
      if (rate.eq(option)) return option;
    }
    return 'manual';
  } catch {
    return 'manual';
  }
}

function normalizeSearchText(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

export function searchSuppliers(suppliers: Supplier[], query: string): Supplier[] {
  const normalizedQuery = normalizeSearchText(query);
  const queryDigits = normalizeCuitDigits(query);
  return suppliers
    .filter(supplier => {
      if (!supplier.active) return false;
      if (!normalizedQuery) return true;
      if (normalizeSearchText(supplier.name).includes(normalizedQuery)) return true;
      if (queryDigits.length > 0 && normalizeCuitDigits(supplier.cuit).includes(queryDigits)) return true;
      return false;
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) || a.id.localeCompare(b.id));
}

export function activePurchaseInvoices(invoices: PurchaseInvoice[] | undefined): PurchaseInvoice[] {
  return (invoices ?? [])
    .filter(invoice => !invoice.deleted_at)
    .sort((a, b) => b.purchase_date.localeCompare(a.purchase_date) || b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
}
