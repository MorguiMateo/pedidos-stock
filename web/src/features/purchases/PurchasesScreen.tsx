import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Building2,
  Camera,
  Eye,
  LoaderCircle,
  Pencil,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import Decimal from '@shared/lib/decimal';
import { formatDate, isValidDate, money, today } from '@shared/lib/format';
import {
  activePurchaseInvoices,
  calculateIvaBreakdown,
  formatCuit,
  inferIvaMode,
  IVA_RATE_OPTIONS,
  normalizeCuitDigits,
  searchSuppliers,
  validateCuit,
  type IvaMode,
} from '@shared/lib/purchases';
import type { PurchaseInvoice, Supplier } from '@shared/lib/types';
import { useWorkspace } from '@/lib/workspace';
import { Badge, Button, Card, Empty, Field, Metric, Modal, Note, Textarea, errorText } from '../reports/ui';
import { prepareReceiptPhoto } from './receiptPhoto';

type ScreenTab = 'invoices' | 'suppliers';
type PaymentFilter = 'all' | 'efectivo' | 'transferencia';
type InvoicePaymentMethod = PurchaseInvoice['payment_method'];
type DefaultIvaOption = (typeof IVA_RATE_OPTIONS)[number];

const IVA_MODE_OPTIONS: { value: IvaMode; label: string }[] = [
  { value: '21', label: '21%' },
  { value: '10.5', label: '10,5%' },
  { value: '27', label: '27%' },
  { value: '0', label: '0% (Sin IVA)' },
  { value: 'manual', label: 'Manual' },
];

const SUPPLIER_IVA_OPTIONS: { value: DefaultIvaOption; label: string }[] = [
  { value: '21', label: '21%' },
  { value: '10.5', label: '10,5%' },
  { value: '27', label: '27%' },
  { value: '0', label: '0% (Sin IVA)' },
];

const PAYMENT_LABELS: Record<InvoicePaymentMethod, string> = {
  transferencia: 'Transferencia',
  efectivo: 'Efectivo',
  desconocido: 'Sin especificar',
};

function formatRateLabel(rate: string | null | undefined): string {
  if (rate === null || rate === undefined || rate.trim() === '') return 'Manual';
  try {
    const parsed = new Decimal(rate.trim().replace(',', '.'));
    if (parsed.isZero()) return '0%';
    return `${parsed.toString().replace('.', ',')}%`;
  } catch {
    return `${rate}%`;
  }
}

function normalizeSearch(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function defaultRateOption(rate: string | null | undefined): DefaultIvaOption {
  const mode = inferIvaMode({ iva_rate: rate ?? null });
  return mode === 'manual' ? '21' : mode;
}

export default function PurchasesScreen() {
  const ws = useWorkspace();
  const available = Boolean(ws.data?.profile?.role === 'admin' && ws.isConfigured && ws.isOnline && !ws.error);
  const [tab, setTab] = useState<ScreenTab>('invoices');
  const [search, setSearch] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>('all');
  const [supplierListSearch, setSupplierListSearch] = useState('');
  const [notice, setNotice] = useState('');
  const [screenError, setScreenError] = useState('');
  const [busy, setBusy] = useState(false);
  const savingRef = useRef(false);

  // Invoice form modal state
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<PurchaseInvoice | null>(null);
  const [supplierSearch, setSupplierSearch] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [supplierCuit, setSupplierCuit] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(today);
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<InvoicePaymentMethod>('transferencia');
  const [totalAmount, setTotalAmount] = useState('');
  const [ivaMode, setIvaMode] = useState<IvaMode>('21');
  const [manualIva, setManualIva] = useState('');
  const [notes, setNotes] = useState('');
  const [receiptPhotoDataUrl, setReceiptPhotoDataUrl] = useState<string | null>(null);
  const [existingPhotoPreview, setExistingPhotoPreview] = useState<string | null>(null);
  const [loadingExistingPhoto, setLoadingExistingPhoto] = useState(false);
  const [clearReceiptPhoto, setClearReceiptPhoto] = useState(false);
  const [pickingPhoto, setPickingPhoto] = useState(false);
  const [invoiceFormError, setInvoiceFormError] = useState('');

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Supplier form modal state
  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [supName, setSupName] = useState('');
  const [supCuit, setSupCuit] = useState('');
  const [supIvaRate, setSupIvaRate] = useState<DefaultIvaOption>('21');
  const [supNotes, setSupNotes] = useState('');
  const [supActive, setSupActive] = useState(true);
  const [supplierFormError, setSupplierFormError] = useState('');

  // Photo viewer modal state
  const [photoViewerInvoice, setPhotoViewerInvoice] = useState<PurchaseInvoice | null>(null);
  const [photoViewerUrl, setPhotoViewerUrl] = useState<string | null>(null);
  const [photoViewerLoading, setPhotoViewerLoading] = useState(false);
  const [photoViewerError, setPhotoViewerError] = useState('');
  const photoCacheRef = useRef<Map<string, string | null>>(new Map());

  // Delete confirmation modal state
  const [deleteTarget, setDeleteTarget] = useState<PurchaseInvoice | null>(null);

  const disabled = !available || busy || ws.isSaving;

  const suppliers = useMemo(
    () =>
      [...(ws.data?.suppliers ?? [])].sort(
        (a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }),
      ),
    [ws.data?.suppliers],
  );
  const allInvoices = useMemo(() => activePurchaseInvoices(ws.data?.purchase_invoices), [ws.data?.purchase_invoices]);

  const filteredInvoices = useMemo(() => {
    const query = normalizeSearch(search);
    const digits = normalizeCuitDigits(search);
    return allInvoices.filter(inv => {
      if (paymentFilter !== 'all' && inv.payment_method !== paymentFilter) return false;
      if (!query) return true;
      if (normalizeSearch(inv.supplier_name).includes(query)) return true;
      if (normalizeSearch(inv.invoice_number).includes(query)) return true;
      if (normalizeSearch(inv.notes).includes(query)) return true;
      if (digits.length > 0 && normalizeCuitDigits(inv.supplier_cuit).includes(digits)) return true;
      return false;
    });
  }, [allInvoices, search, paymentFilter]);

  const kpis = useMemo(() => {
    let total = new Decimal(0);
    let net = new Decimal(0);
    let iva = new Decimal(0);
    for (const inv of filteredInvoices) {
      total = total.plus(inv.total_amount);
      net = net.plus(inv.net_amount);
      iva = iva.plus(inv.iva_amount);
    }
    return { total: total.toFixed(2), net: net.toFixed(2), iva: iva.toFixed(2), count: filteredInvoices.length };
  }, [filteredInvoices]);

  const supplierStats = useMemo(() => {
    const map = new Map<string, { count: number; total: Decimal }>();
    for (const inv of allInvoices) {
      const entry = map.get(inv.supplier_id) ?? { count: 0, total: new Decimal(0) };
      entry.count += 1;
      entry.total = entry.total.plus(inv.total_amount);
      map.set(inv.supplier_id, entry);
    }
    return map;
  }, [allInvoices]);

  const filteredSuppliers = useMemo(() => {
    const query = normalizeSearch(supplierListSearch);
    const digits = normalizeCuitDigits(supplierListSearch);
    return suppliers.filter(sup => {
      if (!query) return true;
      if (normalizeSearch(sup.name).includes(query)) return true;
      if (normalizeSearch(sup.notes).includes(query)) return true;
      if (digits.length > 0 && normalizeCuitDigits(sup.cuit).includes(digits)) return true;
      return false;
    });
  }, [suppliers, supplierListSearch]);

  const selectableSuppliers = useMemo(() => searchSuppliers(suppliers, supplierSearch), [suppliers, supplierSearch]);
  const selectedSupplierRecord = useMemo(() => suppliers.find(sup => sup.id === supplierId) ?? null, [suppliers, supplierId]);
  const breakdown = useMemo(() => calculateIvaBreakdown(totalAmount, ivaMode, manualIva), [totalAmount, ivaMode, manualIva]);
  const cuitValidation = useMemo(() => validateCuit(supplierCuit), [supplierCuit]);
  const supplierModalCuitValidation = useMemo(() => validateCuit(supCuit), [supCuit]);

  async function fetchInvoicePhoto(inv: PurchaseInvoice): Promise<string | null> {
    const cacheKey = `${inv.id}:${inv.version}`;
    if (photoCacheRef.current.has(cacheKey)) {
      return photoCacheRef.current.get(cacheKey) ?? null;
    }
    const dataUrl = await ws.purchaseInvoicePhoto(inv.id);
    photoCacheRef.current.set(cacheKey, dataUrl);
    return dataUrl;
  }

  function openNewInvoice() {
    setScreenError('');
    setInvoiceFormError('');
    setEditingInvoice(null);
    setSupplierSearch('');
    setSupplierId('');
    setSupplierName('');
    setSupplierCuit('');
    setPurchaseDate(today());
    setInvoiceNumber('');
    setPaymentMethod('transferencia');
    setTotalAmount('');
    setIvaMode('21');
    setManualIva('');
    setNotes('');
    setReceiptPhotoDataUrl(null);
    setExistingPhotoPreview(null);
    setLoadingExistingPhoto(false);
    setClearReceiptPhoto(false);
    setInvoiceModalOpen(true);
  }

  function openEditInvoice(inv: PurchaseInvoice) {
    setScreenError('');
    setInvoiceFormError('');
    setEditingInvoice(inv);
    setSupplierSearch('');
    setSupplierId(inv.supplier_id);
    setSupplierName(inv.supplier_name);
    setSupplierCuit(formatCuit(inv.supplier_cuit));
    setPurchaseDate(inv.purchase_date);
    setInvoiceNumber(inv.invoice_number);
    setPaymentMethod(inv.payment_method);
    setTotalAmount(inv.total_amount);
    const inferred = inferIvaMode(inv);
    setIvaMode(inferred);
    setManualIva(inferred === 'manual' ? inv.iva_amount : '');
    setNotes(inv.notes);
    setReceiptPhotoDataUrl(null);
    setExistingPhotoPreview(null);
    setClearReceiptPhoto(false);
    setInvoiceModalOpen(true);

    if (inv.has_receipt_photo && ws.isOnline && ws.isConfigured) {
      setLoadingExistingPhoto(true);
      void fetchInvoicePhoto(inv)
        .then(url => setExistingPhotoPreview(url))
        .catch(() => {
          /* Preview load is optional; existing photo stays preserved on save. */
        })
        .finally(() => setLoadingExistingPhoto(false));
    } else {
      setLoadingExistingPhoto(false);
    }
  }

  function pickSavedSupplier(sup: Supplier) {
    setSupplierId(sup.id);
    setSupplierName(sup.name);
    setSupplierCuit(formatCuit(sup.cuit));
    if (!editingInvoice) {
      setIvaMode(defaultRateOption(sup.default_iva_rate));
      setManualIva('');
    }
  }

  function selectNewSupplierMode() {
    setSupplierId('');
    if (selectedSupplierRecord) {
      setSupplierName('');
      setSupplierCuit('');
    }
  }

  async function handleFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setInvoiceFormError('');
    setPickingPhoto(true);
    try {
      const prepared = await prepareReceiptPhoto(file);
      setReceiptPhotoDataUrl(prepared);
      setClearReceiptPhoto(false);
    } catch (caught) {
      setInvoiceFormError(errorText(caught));
    } finally {
      setPickingPhoto(false);
    }
  }

  async function saveInvoice() {
    if (disabled || pickingPhoto || savingRef.current) return;
    setInvoiceFormError('');
    const trimmedName = supplierName.trim();
    if (!trimmedName) {
      setInvoiceFormError('Ingresá o elegí un proveedor.');
      return;
    }
    if (!cuitValidation.valid) {
      setInvoiceFormError(cuitValidation.error || 'Revisá el CUIT del proveedor.');
      return;
    }
    if (!isValidDate(purchaseDate)) {
      setInvoiceFormError('Elegí una fecha de compra válida.');
      return;
    }
    if (!breakdown.valid) {
      setInvoiceFormError(breakdown.error || 'Revisá el importe total y el IVA.');
      return;
    }

    const useExistingSupplier = Boolean(supplierId && selectedSupplierRecord && trimmedName === selectedSupplierRecord.name);
    const payload: Record<string, unknown> = {
      ...(editingInvoice ? { id: editingInvoice.id } : {}),
      ...(useExistingSupplier ? { supplier_id: supplierId } : { supplier_name: trimmedName }),
      supplier_cuit: cuitValidation.formatted,
      purchase_date: purchaseDate,
      invoice_number: invoiceNumber.trim(),
      payment_method: paymentMethod,
      total_amount: breakdown.total,
      iva_rate: breakdown.ivaRate,
      iva_amount: breakdown.ivaAmount,
      net_amount: breakdown.netAmount,
      notes: notes.trim(),
      ...(receiptPhotoDataUrl ? { receipt_photo_data_url: receiptPhotoDataUrl } : {}),
      ...(clearReceiptPhoto ? { clear_receipt_photo: true } : {}),
    };

    savingRef.current = true;
    setBusy(true);
    try {
      await ws.command('save_purchase_invoice', payload, editingInvoice?.version);
      setInvoiceModalOpen(false);
      setNotice(
        editingInvoice
          ? 'Compra actualizada correctamente.'
          : useExistingSupplier
            ? 'Compra guardada correctamente.'
            : 'Compra guardada y proveedor agendado.',
      );
    } catch (caught) {
      setInvoiceFormError(errorText(caught));
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  function openNewSupplier() {
    setScreenError('');
    setSupplierFormError('');
    setEditingSupplier(null);
    setSupName('');
    setSupCuit('');
    setSupIvaRate('21');
    setSupNotes('');
    setSupActive(true);
    setSupplierModalOpen(true);
  }

  function openEditSupplier(sup: Supplier) {
    setScreenError('');
    setSupplierFormError('');
    setEditingSupplier(sup);
    setSupName(sup.name);
    setSupCuit(formatCuit(sup.cuit));
    setSupIvaRate(defaultRateOption(sup.default_iva_rate));
    setSupNotes(sup.notes);
    setSupActive(sup.active);
    setSupplierModalOpen(true);
  }

  async function saveSupplier() {
    if (disabled || savingRef.current) return;
    setSupplierFormError('');
    if (!supName.trim()) {
      setSupplierFormError('Ingresá el nombre del proveedor.');
      return;
    }
    if (!supplierModalCuitValidation.valid) {
      setSupplierFormError(supplierModalCuitValidation.error || 'Revisá el CUIT ingresado.');
      return;
    }

    const payload: Record<string, unknown> = {
      ...(editingSupplier ? { id: editingSupplier.id } : {}),
      name: supName.trim(),
      cuit: supplierModalCuitValidation.formatted,
      default_iva_rate: new Decimal(supIvaRate).toFixed(2),
      notes: supNotes.trim(),
      active: supActive,
    };

    savingRef.current = true;
    setBusy(true);
    try {
      await ws.command('save_supplier', payload, editingSupplier?.version);
      setSupplierModalOpen(false);
      setNotice(editingSupplier ? 'Proveedor actualizado.' : 'Proveedor agendado correctamente.');
    } catch (caught) {
      setSupplierFormError(errorText(caught));
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  async function openPhotoViewer(inv: PurchaseInvoice) {
    setPhotoViewerInvoice(inv);
    setPhotoViewerUrl(null);
    setPhotoViewerError('');
    setPhotoViewerLoading(true);
    try {
      const dataUrl = await fetchInvoicePhoto(inv);
      if (!dataUrl) {
        setPhotoViewerError('Este comprobante no tiene una imagen guardada.');
      } else {
        setPhotoViewerUrl(dataUrl);
      }
    } catch (caught) {
      setPhotoViewerError(errorText(caught));
    } finally {
      setPhotoViewerLoading(false);
    }
  }

  async function confirmDeleteInvoice() {
    if (!deleteTarget || disabled || savingRef.current) return;
    savingRef.current = true;
    setBusy(true);
    setScreenError('');
    try {
      await ws.command('delete_purchase_invoice', { id: deleteTarget.id }, deleteTarget.version);
      setDeleteTarget(null);
      setNotice('Comprobante eliminado.');
    } catch (caught) {
      setDeleteTarget(null);
      setScreenError(errorText(caught));
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  const activePhotoPreview = receiptPhotoDataUrl ?? (!clearReceiptPhoto ? existingPhotoPreview : null);
  const hasStoredPhotoNotCleared = Boolean(editingInvoice?.has_receipt_photo && !clearReceiptPhoto);
  const paymentMethodOptions: { value: InvoicePaymentMethod; label: string }[] = [
    { value: 'transferencia', label: 'Transferencia' },
    { value: 'efectivo', label: 'Efectivo' },
    ...(paymentMethod === 'desconocido' ? [{ value: 'desconocido' as const, label: 'Sin especificar' }] : []),
  ];

  return (
    <div className="mx-auto grid w-full max-w-[1440px] gap-6 text-ink">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Compras y comprobantes</p>
          <h1 className="page-title">Compras a proveedores</h1>
          <p className="page-lede">
            Cargá tickets con foto, agendá proveedores y diferenciá el IVA para facturación y balances.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            secondary
            aria-label="Actualizar compras"
            disabled={ws.isRefreshing || !ws.isOnline}
            onClick={() => void ws.refresh()}
          >
            <RefreshCw size={16} className={ws.isRefreshing ? 'animate-spin' : ''} />
            Actualizar
          </Button>
          <Button disabled={disabled} onClick={openNewInvoice}>
            <Plus size={18} />
            Cargar compra
          </Button>
        </div>
      </header>

      {!available ? (
        <Note>
          {!ws.isConfigured
            ? 'Configurá la conexión para cargar y consultar compras.'
            : !ws.isOnline
              ? 'Sin conexión. Mostramos el último estado sincronizado; los cambios y las fotos de tickets necesitan conexión.'
              : 'Solo la administración con conexión puede registrar o modificar compras.'}
        </Note>
      ) : null}
      {ws.error ? <Note error>{errorText(ws.error)}</Note> : null}
      {screenError ? <Note error>{screenError}</Note> : null}
      {notice ? <Note>{notice}</Note> : null}

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Secciones de compras">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'invoices'}
          onClick={() => setTab('invoices')}
          className={`inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 py-2 text-sm font-semibold transition-colors ${
            tab === 'invoices'
              ? 'border-orange-300 bg-orange-100/80 text-orange-900'
              : 'border-line bg-white text-stone-600 hover:bg-subtle hover:text-ink'
          }`}
        >
          <Receipt size={16} />
          Comprobantes ({allInvoices.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'suppliers'}
          onClick={() => setTab('suppliers')}
          className={`inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 py-2 text-sm font-semibold transition-colors ${
            tab === 'suppliers'
              ? 'border-orange-300 bg-orange-100/80 text-orange-900'
              : 'border-line bg-white text-stone-600 hover:bg-subtle hover:text-ink'
          }`}
        >
          <Building2 size={16} />
          Proveedores ({suppliers.length})
        </button>
      </div>

      {ws.isLoading && !ws.data ? (
        <Card>
          <p role="status" className="py-12 text-center text-stone-500">
            Cargando compras…
          </p>
        </Card>
      ) : tab === 'invoices' ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="Total compras" value={money(kpis.total)} caption="Según los filtros activos" />
            <Metric label="Neto gravado" value={money(kpis.net)} caption="Importe sin IVA discriminado" />
            <Metric label="IVA discriminado" value={money(kpis.iva)} caption="Crédito fiscal registrado" />
            <Metric label="Comprobantes" value={String(kpis.count)} caption="Facturas y tickets vigentes" />
          </div>

          <Card>
            <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_auto] lg:items-end">
              <div className="relative">
                <Search size={17} className="pointer-events-none absolute right-3 bottom-3.5 text-stone-500" />
                <Field
                  label="Buscar por proveedor, CUIT o N° de factura"
                  type="search"
                  placeholder="Ej: Distribuidora, 30-12345678-9, 0001-00012345…"
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                />
              </div>
              <div className="grid gap-1.5">
                <span className="text-xs font-semibold text-stone-600">Medio de pago</span>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      { value: 'all', label: 'Todos' },
                      { value: 'efectivo', label: 'Efectivo' },
                      { value: 'transferencia', label: 'Transferencia' },
                    ] as const
                  ).map(option => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setPaymentFilter(option.value)}
                      className={`min-h-10 rounded-xl border px-3.5 text-sm font-medium transition-colors ${
                        paymentFilter === option.value
                          ? 'border-orange-300 bg-orange-100/80 text-orange-900'
                          : 'border-line bg-white text-stone-600 hover:bg-subtle'
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </Card>

          {filteredInvoices.length ? (
            <div className="grid gap-4 lg:grid-cols-2">
              {filteredInvoices.map(inv => (
                <article
                  key={inv.id}
                  className="grid gap-4 rounded-2xl border border-line bg-white p-5 shadow-card"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <h2 className="break-words text-base font-semibold text-ink">{inv.supplier_name}</h2>
                      <p className="mt-0.5 text-xs text-stone-500">
                        {[
                          inv.supplier_cuit ? `CUIT ${inv.supplier_cuit}` : '',
                          inv.invoice_number ? `Factura N° ${inv.invoice_number}` : '',
                        ]
                          .filter(Boolean)
                          .join(' · ') || 'Sin CUIT ni número de factura'}
                      </p>
                    </div>
                    <p className="text-lg font-bold tracking-tight text-ink tabular-nums">
                      {money(inv.total_amount)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Badge>{formatDate(inv.purchase_date)}</Badge>
                    <Badge>{PAYMENT_LABELS[inv.payment_method]}</Badge>
                    {inv.has_receipt_photo ? <Badge warm>Con ticket</Badge> : null}
                  </div>

                  <div className="grid grid-cols-3 gap-3 rounded-xl border border-line-soft bg-paper px-4 py-3 text-sm">
                    <div>
                      <p className="text-[11px] font-medium text-stone-500">Neto gravado</p>
                      <p className="mt-0.5 font-semibold text-ink tabular-nums">{money(inv.net_amount)}</p>
                    </div>
                    <div>
                      <p className="text-[11px] font-medium text-stone-500">
                        IVA ({inv.iva_rate !== null ? formatRateLabel(inv.iva_rate) : 'Manual'})
                      </p>
                      <p className="mt-0.5 font-semibold text-orange-800 tabular-nums">{money(inv.iva_amount)}</p>
                    </div>
                    <div>
                      <p className="text-[11px] font-medium text-stone-500">Total</p>
                      <p className="mt-0.5 font-bold text-ink tabular-nums">{money(inv.total_amount)}</p>
                    </div>
                  </div>

                  {inv.notes ? (
                    <p className="whitespace-pre-wrap text-xs leading-relaxed text-stone-600">{inv.notes}</p>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line-soft pt-3">
                    {inv.has_receipt_photo ? (
                      <Button secondary disabled={!available} onClick={() => void openPhotoViewer(inv)}>
                        <Eye size={15} />
                        Ver ticket
                      </Button>
                    ) : null}
                    <Button secondary disabled={disabled} onClick={() => openEditInvoice(inv)}>
                      <Pencil size={15} />
                      Editar
                    </Button>
                    <Button danger disabled={disabled} onClick={() => setDeleteTarget(inv)}>
                      <Trash2 size={15} />
                      Eliminar
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <Empty
              title={
                search || paymentFilter !== 'all'
                  ? 'Sin comprobantes para esta búsqueda'
                  : 'Todavía no hay compras cargadas'
              }
              description={
                search || paymentFilter !== 'all'
                  ? 'Probá limpiando los filtros o buscando otro proveedor.'
                  : 'Usá "Cargar compra" para registrar tickets, facturas y el IVA discriminado.'
              }
            />
          )}
        </>
      ) : (
        <>
          <Card>
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="relative min-w-64 flex-1">
                <Search size={17} className="pointer-events-none absolute right-3 bottom-3.5 text-stone-500" />
                <Field
                  label="Buscar proveedor agendado"
                  type="search"
                  placeholder="Nombre, CUIT o notas…"
                  value={supplierListSearch}
                  onChange={event => setSupplierListSearch(event.target.value)}
                />
              </div>
              <Button disabled={disabled} onClick={openNewSupplier}>
                <Plus size={17} />
                Nuevo proveedor
              </Button>
            </div>
          </Card>

          {filteredSuppliers.length ? (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {filteredSuppliers.map(sup => {
                const stats = supplierStats.get(sup.id);
                return (
                  <article
                    key={sup.id}
                    className="grid gap-3 rounded-2xl border border-line bg-white p-5 shadow-card"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <h2 className="break-words text-base font-semibold text-ink">{sup.name}</h2>
                        <p className="mt-0.5 text-xs text-stone-500">
                          {sup.cuit ? `CUIT ${sup.cuit}` : 'Sin CUIT registrado'}
                        </p>
                      </div>
                      {!sup.active ? (
                        <span className="rounded-full bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700">
                          Inactivo
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <Badge warm>IVA habitual: {formatRateLabel(sup.default_iva_rate)}</Badge>
                      <Badge>
                        {stats
                          ? `${stats.count} ${stats.count === 1 ? 'compra' : 'compras'} · ${money(stats.total)}`
                          : 'Sin compras'}
                      </Badge>
                    </div>

                    {sup.notes ? (
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-stone-600">{sup.notes}</p>
                    ) : null}

                    <div className="flex justify-end border-t border-line-soft pt-3">
                      <Button secondary disabled={disabled} onClick={() => openEditSupplier(sup)}>
                        <Pencil size={15} />
                        Editar
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <Empty
              title="Sin proveedores agendados"
              description="Agregá un proveedor manualmente o cargá una compra nueva para agendarlo de forma automática."
            />
          )}
        </>
      )}

      {/* Modal: Cargar / Editar Compra */}
      {invoiceModalOpen ? (
        <Modal
          title={editingInvoice ? 'Editar compra' : 'Cargar compra'}
          close={() => {
            if (!busy && !pickingPhoto) setInvoiceModalOpen(false);
          }}
          save={() => void saveInvoice()}
          submitLabel={editingInvoice ? 'Guardar cambios' : 'Guardar compra'}
          busy={busy || ws.isSaving}
          disabled={disabled || pickingPhoto}
          error={invoiceFormError}
        >
          {/* 1. Foto del ticket / factura */}
          <section className="grid gap-3 rounded-xl border border-line bg-paper p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-stone-600">
              Foto del ticket / factura (opcional)
            </p>
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={event => void handleFileSelected(event)}
            />
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={event => void handleFileSelected(event)}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                secondary
                disabled={pickingPhoto || busy}
                onClick={() => cameraInputRef.current?.click()}
              >
                <Camera size={16} />
                {pickingPhoto ? 'Procesando…' : 'Sacar foto'}
              </Button>
              <Button
                secondary
                disabled={pickingPhoto || busy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={16} />
                Subir imagen
              </Button>
            </div>

            {loadingExistingPhoto ? (
              <p className="flex items-center gap-2 text-xs text-stone-500">
                <LoaderCircle size={15} className="animate-spin" />
                Cargando foto guardada…
              </p>
            ) : activePhotoPreview ? (
              <div className="grid gap-2">
                <img
                  src={activePhotoPreview}
                  alt="Vista previa del ticket"
                  className="max-h-56 w-full rounded-xl border border-line bg-white object-contain"
                />
                <div className="flex justify-end">
                  <Button
                    danger
                    disabled={pickingPhoto || busy}
                    onClick={() => {
                      setReceiptPhotoDataUrl(null);
                      setExistingPhotoPreview(null);
                      if (editingInvoice?.has_receipt_photo) setClearReceiptPhoto(true);
                    }}
                  >
                    <Trash2 size={15} />
                    Quitar foto
                  </Button>
                </div>
              </div>
            ) : hasStoredPhotoNotCleared ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600">
                <span>Este comprobante conserva su foto guardada.</span>
                <Button danger onClick={() => setClearReceiptPhoto(true)}>
                  Quitar foto
                </Button>
              </div>
            ) : null}
          </section>

          {/* 2. Proveedor agendado */}
          <section className="grid gap-3 rounded-xl border border-line bg-paper p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-stone-600">Proveedor agendado</p>
            {suppliers.some(sup => sup.active) ? (
              <>
                <Field
                  label="Filtrar proveedores agendados"
                  type="search"
                  placeholder="Escribí nombre o CUIT…"
                  value={supplierSearch}
                  onChange={event => setSupplierSearch(event.target.value)}
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={selectNewSupplierMode}
                    className={`min-h-9 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                      !supplierId
                        ? 'border-orange-300 bg-orange-100/80 text-orange-900'
                        : 'border-line bg-white text-stone-600 hover:bg-subtle'
                    }`}
                  >
                    + Nuevo proveedor
                  </button>
                  {selectableSuppliers.map(sup => {
                    const selected = supplierId === sup.id;
                    return (
                      <button
                        key={sup.id}
                        type="button"
                        onClick={() => pickSavedSupplier(sup)}
                        className={`min-h-9 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                          selected
                            ? 'border-orange-300 bg-orange-100/80 text-orange-900'
                            : 'border-line bg-white text-stone-600 hover:bg-subtle'
                        }`}
                      >
                        {sup.name}
                      </button>
                    );
                  })}
                </div>
              </>
            ) : null}

            {!supplierId ? (
              <Note>El proveedor quedará agendado automáticamente para futuras compras.</Note>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Nombre del proveedor"
                required
                placeholder="Ej: Molino San Juan"
                value={supplierName}
                onChange={event => {
                  const next = event.target.value;
                  setSupplierName(next);
                  if (supplierId && selectedSupplierRecord && next.trim() !== selectedSupplierRecord.name) {
                    setSupplierId('');
                  }
                }}
              />
              <div className="grid gap-1">
                <Field
                  label="CUIT (opcional)"
                  inputMode="numeric"
                  placeholder="20-12345678-9"
                  value={supplierCuit}
                  onChange={event => setSupplierCuit(formatCuit(event.target.value))}
                />
                {supplierCuit.trim() && !cuitValidation.valid ? (
                  <p className="text-xs text-red-700">{cuitValidation.error}</p>
                ) : (
                  <p className="text-xs text-stone-500">Formato automático XX-XXXXXXXX-X.</p>
                )}
              </div>
            </div>
          </section>

          {/* 3. Datos del comprobante */}
          <section className="grid gap-4 rounded-xl border border-line bg-paper p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-stone-600">Datos del comprobante</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Fecha de compra"
                type="date"
                required
                value={purchaseDate}
                onChange={event => setPurchaseDate(event.target.value)}
              />
              <Field
                label="Número de factura / ticket (opcional)"
                placeholder="Ej: 0001-00012345"
                value={invoiceNumber}
                onChange={event => setInvoiceNumber(event.target.value)}
              />
            </div>

            <div className="grid gap-1.5">
              <span className="text-xs font-semibold text-stone-600">Medio de pago</span>
              <div className="flex flex-wrap gap-2">
                {paymentMethodOptions.map(option => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setPaymentMethod(option.value)}
                    className={`min-h-10 rounded-xl border px-3.5 text-sm font-medium transition-colors ${
                      paymentMethod === option.value
                        ? 'border-orange-300 bg-orange-100/80 text-orange-900'
                        : 'border-line bg-white text-stone-600 hover:bg-subtle'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* 4. Importe total e IVA diferenciado */}
          <section className="grid gap-4 rounded-xl border border-line bg-paper p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-stone-600">
              Importe total e IVA diferenciado
            </p>
            <Field
              label="Importe total ($)"
              inputMode="decimal"
              required
              placeholder="Ej: 121000"
              value={totalAmount}
              onChange={event => setTotalAmount(event.target.value)}
            />

            <div className="grid gap-1.5">
              <span className="text-xs font-semibold text-stone-600">Alícuota de IVA</span>
              <div className="flex flex-wrap gap-2">
                {IVA_MODE_OPTIONS.map(option => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setIvaMode(option.value)}
                    className={`min-h-10 rounded-xl border px-3 text-sm font-medium transition-colors ${
                      ivaMode === option.value
                        ? 'border-orange-300 bg-orange-100/80 text-orange-900'
                        : 'border-line bg-white text-stone-600 hover:bg-subtle'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            {ivaMode === 'manual' ? (
              <Field
                label="Importe de IVA ($)"
                inputMode="decimal"
                placeholder="Ej: 21000"
                value={manualIva}
                onChange={event => setManualIva(event.target.value)}
              />
            ) : null}

            <div className="grid gap-2 rounded-xl border border-orange-200 bg-orange-50/80 p-4 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-stone-600">Neto gravado</span>
                <span className="font-semibold text-ink tabular-nums">{money(breakdown.netAmount)}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-stone-600">
                  IVA discriminado {ivaMode !== 'manual' ? `(${formatRateLabel(ivaMode)})` : '(Manual)'}
                </span>
                <span className="font-semibold text-orange-800 tabular-nums">{money(breakdown.ivaAmount)}</span>
              </div>
              <div className="my-1 border-t border-orange-200" />
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-ink">Total comprobante</span>
                <span className="text-base font-bold text-ink tabular-nums">{money(breakdown.total)}</span>
              </div>
              {totalAmount.trim() && !breakdown.valid && breakdown.error ? (
                <p className="text-xs text-red-700">{breakdown.error}</p>
              ) : null}
            </div>

            <Textarea label="Notas (opcional)" value={notes} onChange={setNotes} />
          </section>
        </Modal>
      ) : null}

      {/* Modal: Nuevo / Editar Proveedor */}
      {supplierModalOpen ? (
        <Modal
          title={editingSupplier ? 'Editar proveedor' : 'Nuevo proveedor'}
          close={() => {
            if (!busy) setSupplierModalOpen(false);
          }}
          save={() => void saveSupplier()}
          submitLabel={editingSupplier ? 'Guardar proveedor' : 'Agendar proveedor'}
          busy={busy || ws.isSaving}
          disabled={disabled}
          error={supplierFormError}
        >
          <Field
            label="Nombre del proveedor"
            required
            placeholder="Ej: Frigorífico Andes"
            value={supName}
            onChange={event => setSupName(event.target.value)}
          />
          <div className="grid gap-1">
            <Field
              label="CUIT (opcional)"
              inputMode="numeric"
              placeholder="20-12345678-9"
              value={supCuit}
              onChange={event => setSupCuit(formatCuit(event.target.value))}
            />
            {supCuit.trim() && !supplierModalCuitValidation.valid ? (
              <p className="text-xs text-red-700">{supplierModalCuitValidation.error}</p>
            ) : (
              <p className="text-xs text-stone-500">Formato automático XX-XXXXXXXX-X.</p>
            )}
          </div>
          <div className="grid gap-1.5">
            <span className="text-xs font-semibold text-stone-600">Alícuota de IVA habitual</span>
            <div className="flex flex-wrap gap-2">
              {SUPPLIER_IVA_OPTIONS.map(option => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setSupIvaRate(option.value)}
                  className={`min-h-10 rounded-xl border px-3 text-sm font-medium transition-colors ${
                    supIvaRate === option.value
                      ? 'border-orange-300 bg-orange-100/80 text-orange-900'
                      : 'border-line bg-white text-stone-600 hover:bg-subtle'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          {editingSupplier ? (
            <label className="flex cursor-pointer items-center gap-2 text-sm text-stone-700">
              <input
                type="checkbox"
                className="size-4 accent-brand"
                checked={supActive}
                onChange={event => setSupActive(event.target.checked)}
              />
              Proveedor activo para nuevas compras
            </label>
          ) : null}
          <Textarea label="Notas (opcional)" value={supNotes} onChange={setSupNotes} />
        </Modal>
      ) : null}

      {/* Modal: Visor de Ticket */}
      {photoViewerInvoice ? (
        <PhotoViewerDialog
          invoice={photoViewerInvoice}
          url={photoViewerUrl}
          loading={photoViewerLoading}
          error={photoViewerError}
          onClose={() => setPhotoViewerInvoice(null)}
        />
      ) : null}

      {/* Modal: Confirmar eliminación */}
      {deleteTarget ? (
        <Modal
          title="Eliminar comprobante"
          close={() => {
            if (!busy) setDeleteTarget(null);
          }}
          save={() => void confirmDeleteInvoice()}
          submitLabel="Eliminar comprobante"
          busy={busy || ws.isSaving}
          disabled={disabled}
        >
          <p className="text-sm leading-relaxed text-stone-700">
            Se eliminará la compra de <strong>{deleteTarget.supplier_name}</strong> del{' '}
            <strong>{formatDate(deleteTarget.purchase_date)}</strong> por{' '}
            <strong>{money(deleteTarget.total_amount)}</strong>. Esta acción la quitará del listado y de los totales.
          </p>
        </Modal>
      ) : null}
    </div>
  );
}

function PhotoViewerDialog({
  invoice,
  url,
  loading,
  error,
  onClose,
}: {
  invoice: PurchaseInvoice;
  url: string | null;
  loading: boolean;
  error: string;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const node = dialogRef.current;
    node?.showModal();
    return () => {
      node?.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      className="ui-dialog w-[min(760px,calc(100%_-_1.5rem))] overflow-y-auto"
    >
      <div className="ui-dialog-head sticky top-0 z-10 bg-paper">
        <div className="min-w-0">
          <h2 id={titleId} className="ui-dialog-title">
            Ticket de compra
          </h2>
          <p className="mt-0.5 text-xs text-stone-500">
            {invoice.supplier_name} · {formatDate(invoice.purchase_date)}
            {invoice.invoice_number ? ` · N° ${invoice.invoice_number}` : ''}
          </p>
        </div>
        <button type="button" aria-label="Cerrar ticket" onClick={onClose} className="ui-dialog-close">
          <X size={18} />
        </button>
      </div>
      <div className="p-5 sm:p-6">
        {loading ? (
          <div role="status" className="flex flex-col items-center justify-center gap-3 py-16 text-sm text-stone-500">
            <LoaderCircle size={24} className="animate-spin text-orange-700" />
            Cargando imagen del comprobante…
          </div>
        ) : error ? (
          <Note error>{error}</Note>
        ) : url ? (
          <img
            src={url}
            alt={`Ticket de compra de ${invoice.supplier_name}`}
            className="max-h-[70vh] w-full rounded-xl border border-line bg-paper object-contain"
          />
        ) : (
          <Note>No hay imagen disponible para este comprobante.</Note>
        )}
      </div>
      <div className="ui-dialog-foot sticky bottom-0">
        <Button secondary onClick={onClose}>
          Cerrar
        </Button>
      </div>
    </dialog>
  );
}
