import React, { useMemo, useRef, useState } from 'react';
import { Image, Modal, ScrollView, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Button, IconButton, Text, TextInput } from 'react-native-paper';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { Chip } from '../../components/ui';
import Decimal from '../../lib/decimal';
import { money } from '../../lib/format';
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
  type IvaMode,
} from '../../lib/purchases';
import { COLORS, FONTS, RADII, SPACE } from '../../lib/theme';
import type { PurchaseInvoice, Supplier } from '../../lib/types';
import { useWorkspace } from '../../lib/workspace';
import { Confirm, DatePicker } from '../sales/components';
import {
  accent,
  Action,
  Blank,
  Card,
  dateLabel,
  dateToday,
  errorText,
  Form,
  Heading,
  Input,
  Loading,
  Note,
  Options,
  Page,
  s,
  Title,
  validDate,
} from '../stock/featureUi';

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

const PAYMENT_METHOD_LABELS: Record<InvoicePaymentMethod, string> = {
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

async function compressReceiptAsset(asset: ImagePicker.ImagePickerAsset): Promise<string> {
  const steps = [
    { maxDim: 1280, compress: 0.72 },
    { maxDim: 1024, compress: 0.62 },
    { maxDim: 800, compress: 0.52 },
  ];
  for (const step of steps) {
    const width = asset.width || 0;
    const height = asset.height || 0;
    const resize: ImageManipulator.Action[] =
      Math.max(width, height) > step.maxDim
        ? [{ resize: width >= height ? { width: step.maxDim } : { height: step.maxDim } }]
        : [];
    const manipulated = await ImageManipulator.manipulateAsync(asset.uri, resize, {
      compress: step.compress,
      format: ImageManipulator.SaveFormat.JPEG,
      base64: true,
    });
    const cleanBase64 = (manipulated.base64 ?? '').replace(/\s+/g, '');
    if (!cleanBase64) continue;
    const dataUrl = `data:image/jpeg;base64,${cleanBase64}`;
    if (/^data:image\/jpeg;base64,\/9j\//.test(dataUrl) && dataUrl.length <= MAX_RECEIPT_PHOTO_LENGTH) {
      return dataUrl;
    }
  }
  throw new Error('La foto del ticket es demasiado grande. Probá sacar una nueva foto con menos detalle o recortarla.');
}

export default function PurchasesScreen() {
  const ws = useWorkspace();
  const available = ws.isConfigured && ws.isOnline;
  const [tab, setTab] = useState<ScreenTab>('invoices');
  const [search, setSearch] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>('all');
  const [supplierListSearch, setSupplierListSearch] = useState('');
  const [notice, setNotice] = useState('');
  const [screenError, setScreenError] = useState('');
  const [busy, setBusy] = useState(false);
  const savingRef = useRef(false);

  // Invoice form state
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<PurchaseInvoice | null>(null);
  const [supplierSearch, setSupplierSearch] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [supplierCuit, setSupplierCuit] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(dateToday);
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

  // Supplier form state
  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [supName, setSupName] = useState('');
  const [supCuit, setSupCuit] = useState('');
  const [supIvaRate, setSupIvaRate] = useState<DefaultIvaOption>('21');
  const [supNotes, setSupNotes] = useState('');
  const [supActive, setSupActive] = useState<'active' | 'inactive'>('active');
  const [supplierFormError, setSupplierFormError] = useState('');

  // Receipt viewer modal state
  const [photoViewerInvoice, setPhotoViewerInvoice] = useState<PurchaseInvoice | null>(null);
  const [photoViewerUrl, setPhotoViewerUrl] = useState<string | null>(null);
  const [photoViewerLoading, setPhotoViewerLoading] = useState(false);
  const [photoViewerError, setPhotoViewerError] = useState('');
  const photoCacheRef = useRef<Map<string, string | null>>(new Map());

  // Delete confirmation state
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
    setPurchaseDate(dateToday());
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

  async function pickReceiptPhoto(source: 'camera' | 'library') {
    setInvoiceFormError('');
    setPickingPhoto(true);
    try {
      const permission =
        source === 'camera'
          ? await ImagePicker.requestCameraPermissionsAsync()
          : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setInvoiceFormError(
          source === 'camera'
            ? 'Permití el acceso a la cámara para sacar una foto del ticket.'
            : 'Permití el acceso a la galería para elegir una foto del ticket.',
        );
        return;
      }
      const result =
        source === 'camera'
          ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.85 })
          : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85 });
      if (result.canceled || !result.assets[0]) return;
      const compressed = await compressReceiptAsset(result.assets[0]);
      setReceiptPhotoDataUrl(compressed);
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
    if (!validDate(purchaseDate)) {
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
    setSupActive('active');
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
    setSupActive(sup.active ? 'active' : 'inactive');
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
      active: supActive === 'active',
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
    <Page refresh={ws.refresh} loading={ws.isRefreshing}>
      <Heading
        eyebrow="COMPRAS Y COMPROBANTES"
        title="Compras a proveedores"
        subtitle="Cargá tickets con foto, agendá proveedores y diferenciá el IVA para facturación y balances."
        action={
          <Action icon="plus" disabled={disabled} onPress={openNewInvoice}>
            Cargar compra
          </Action>
        }
      />

      {!available ? (
        <Note>
          {!ws.isConfigured
            ? 'Configurá la conexión compartida para cargar compras y proveedores.'
            : 'Sin conexión. Podés consultar las compras cargadas; para guardar cambios o ver fotos necesitás internet.'}
        </Note>
      ) : null}
      {screenError ? <Note error>{screenError}</Note> : null}
      {notice ? <Note>{notice}</Note> : null}

      <Options
        values={[
          { value: 'invoices', label: `Comprobantes (${allInvoices.length})` },
          { value: 'suppliers', label: `Proveedores (${suppliers.length})` },
        ]}
        value={tab}
        onChange={setTab}
      />

      {ws.isLoading && !ws.data ? (
        <Loading />
      ) : tab === 'invoices' ? (
        <>
          <View style={localStyles.kpiGrid}>
            <View style={s.summary}>
              <Text style={s.metricLabel}>TOTAL COMPRAS</Text>
              <Text style={s.value}>{money(kpis.total)}</Text>
            </View>
            <View style={s.summary}>
              <Text style={s.metricLabel}>NETO GRAVADO</Text>
              <Text style={s.value}>{money(kpis.net)}</Text>
            </View>
            <View style={s.summary}>
              <Text style={s.metricLabel}>IVA DISCRIMINADO</Text>
              <Text style={[s.value, { color: accent }]}>{money(kpis.iva)}</Text>
            </View>
            <View style={s.summary}>
              <Text style={s.metricLabel}>COMPROBANTES</Text>
              <Text style={s.value}>{kpis.count}</Text>
            </View>
          </View>

          <Card>
            <Input
              label="Buscar por proveedor, CUIT o N° factura"
              value={search}
              onChange={setSearch}
            />
            <Options
              label="Medio de pago"
              values={[
                { value: 'all', label: 'Todos' },
                { value: 'efectivo', label: 'Efectivo' },
                { value: 'transferencia', label: 'Transferencia' },
              ]}
              value={paymentFilter}
              onChange={setPaymentFilter}
            />
          </Card>

          {filteredInvoices.length ? (
            filteredInvoices.map(inv => (
              <Card key={inv.id}>
                <View style={localStyles.cardTop}>
                  <View style={s.grow}>
                    <Text style={s.smallTitle}>{inv.supplier_name}</Text>
                    <Text style={s.caption}>
                      {[inv.supplier_cuit ? `CUIT ${inv.supplier_cuit}` : '', inv.invoice_number ? `N° ${inv.invoice_number}` : '']
                        .filter(Boolean)
                        .join(' · ') || 'Sin CUIT ni número de factura'}
                    </Text>
                  </View>
                  <Text style={localStyles.invoiceTotal}>{money(inv.total_amount)}</Text>
                </View>

                <View style={s.wrap}>
                  <Text style={s.stat}>{dateLabel(inv.purchase_date)}</Text>
                  <Text style={s.stat}>{PAYMENT_METHOD_LABELS[inv.payment_method]}</Text>
                  {inv.has_receipt_photo ? <Text style={s.badge}>Con ticket</Text> : null}
                </View>

                <View style={localStyles.breakdownStrip}>
                  <View style={localStyles.breakdownItem}>
                    <Text style={localStyles.breakdownLabel}>Neto gravado</Text>
                    <Text style={localStyles.breakdownValue}>{money(inv.net_amount)}</Text>
                  </View>
                  <View style={localStyles.breakdownItem}>
                    <Text style={localStyles.breakdownLabel}>
                      IVA ({inv.iva_rate !== null ? formatRateLabel(inv.iva_rate) : 'Manual'})
                    </Text>
                    <Text style={[localStyles.breakdownValue, { color: accent }]}>{money(inv.iva_amount)}</Text>
                  </View>
                  <View style={localStyles.breakdownItem}>
                    <Text style={localStyles.breakdownLabel}>Total</Text>
                    <Text style={localStyles.breakdownValueBold}>{money(inv.total_amount)}</Text>
                  </View>
                </View>

                {inv.notes ? <Text style={s.caption}>{inv.notes}</Text> : null}

                <View style={[s.line, localStyles.cardActions]}>
                  {inv.has_receipt_photo ? (
                    <Button
                      mode="outlined"
                      compact
                      icon="receipt-text-outline"
                      textColor={accent}
                      style={localStyles.compactBtn}
                      disabled={!available}
                      onPress={() => void openPhotoViewer(inv)}
                    >
                      Ver ticket
                    </Button>
                  ) : null}
                  <Button
                    mode="text"
                    compact
                    icon="pencil-outline"
                    textColor={COLORS.ink}
                    disabled={disabled}
                    onPress={() => openEditInvoice(inv)}
                  >
                    Editar
                  </Button>
                  <Button
                    mode="text"
                    compact
                    icon="trash-can-outline"
                    textColor={COLORS.danger}
                    disabled={disabled}
                    onPress={() => setDeleteTarget(inv)}
                  >
                    Eliminar
                  </Button>
                </View>
              </Card>
            ))
          ) : (
            <Card>
              <Blank
                title={search || paymentFilter !== 'all' ? 'Sin comprobantes para este filtro' : 'Todavía no hay compras cargadas'}
                text={
                  search || paymentFilter !== 'all'
                    ? 'Probá limpiando la búsqueda o cambiando el medio de pago.'
                    : 'Tocá "Cargar compra" para registrar tu primer ticket con IVA diferenciado.'
                }
              />
            </Card>
          )}
        </>
      ) : (
        <>
          <Card>
            <Title
              caption="Agenda de proveedores con CUIT y alícuota habitual para cargar comprobantes más rápido."
              action={
                <Action icon="plus" disabled={disabled} onPress={openNewSupplier}>
                  Nuevo proveedor
                </Action>
              }
            >
              Proveedores agendados
            </Title>
            <Input
              label="Buscar proveedor por nombre o CUIT"
              value={supplierListSearch}
              onChange={setSupplierListSearch}
            />
          </Card>

          {filteredSuppliers.length ? (
            filteredSuppliers.map(sup => {
              const stats = supplierStats.get(sup.id);
              return (
                <Card key={sup.id}>
                  <View style={localStyles.cardTop}>
                    <View style={s.grow}>
                      <Text style={s.smallTitle}>{sup.name}</Text>
                      <Text style={s.caption}>{sup.cuit ? `CUIT ${sup.cuit}` : 'Sin CUIT registrado'}</Text>
                    </View>
                    {!sup.active ? <Text style={[s.stat, s.statLow]}>Inactivo</Text> : null}
                  </View>

                  <View style={s.wrap}>
                    <Text style={s.badge}>IVA habitual: {formatRateLabel(sup.default_iva_rate)}</Text>
                    <Text style={s.stat}>
                      {stats ? `${stats.count} ${stats.count === 1 ? 'compra' : 'compras'} · ${money(stats.total)}` : 'Sin compras registradas'}
                    </Text>
                  </View>

                  {sup.notes ? <Text style={s.caption}>{sup.notes}</Text> : null}

                  <View style={[s.line, localStyles.cardActions]}>
                    <Button
                      mode="outlined"
                      compact
                      icon="pencil-outline"
                      textColor={accent}
                      style={localStyles.compactBtn}
                      disabled={disabled}
                      onPress={() => openEditSupplier(sup)}
                    >
                      Editar
                    </Button>
                  </View>
                </Card>
              );
            })
          ) : (
            <Card>
              <Blank
                title="Sin proveedores agendados"
                text="Creá un proveedor o cargá una compra nueva para agendarlo automáticamente."
              />
            </Card>
          )}
        </>
      )}

      {/* Modal: Cargar / Editar Compra */}
      <Form
        visible={invoiceModalOpen}
        title={editingInvoice ? 'Editar compra' : 'Cargar compra'}
        close={() => {
          if (!busy && !pickingPhoto) setInvoiceModalOpen(false);
        }}
        save={() => void saveInvoice()}
        saving={busy || ws.isSaving}
        disabled={disabled || pickingPhoto}
        submitLabel={editingInvoice ? 'Guardar cambios' : 'Guardar compra'}
        error={invoiceFormError}
      >
        <View style={localStyles.sectionBox}>
          <Text style={s.label}>Foto del ticket / factura (opcional)</Text>
          <View style={localStyles.photoButtonsRow}>
            <Button
              mode="contained-tonal"
              icon="camera-outline"
              disabled={pickingPhoto || busy}
              loading={pickingPhoto}
              onPress={() => void pickReceiptPhoto('camera')}
              style={localStyles.photoBtn}
              contentStyle={{ minHeight: 46 }}
            >
              Sacar foto
            </Button>
            <Button
              mode="outlined"
              icon="image-outline"
              textColor={accent}
              disabled={pickingPhoto || busy}
              onPress={() => void pickReceiptPhoto('library')}
              style={[localStyles.photoBtn, { borderColor: COLORS.sand }]}
              contentStyle={{ minHeight: 46 }}
            >
              Galería
            </Button>
          </View>

          {loadingExistingPhoto ? (
            <View style={localStyles.photoLoading}>
              <ActivityIndicator color={accent} size="small" />
              <Text style={s.caption}>Cargando ticket guardado…</Text>
            </View>
          ) : activePhotoPreview ? (
            <View style={localStyles.previewWrap}>
              <Image
                source={{ uri: activePhotoPreview }}
                accessibilityLabel="Vista previa del ticket"
                style={localStyles.previewImage}
                resizeMode="contain"
              />
              <Button
                mode="text"
                icon="trash-can-outline"
                textColor={COLORS.danger}
                disabled={pickingPhoto || busy}
                onPress={() => {
                  setReceiptPhotoDataUrl(null);
                  setExistingPhotoPreview(null);
                  if (editingInvoice?.has_receipt_photo) setClearReceiptPhoto(true);
                }}
              >
                Quitar foto
              </Button>
            </View>
          ) : hasStoredPhotoNotCleared ? (
            <View style={localStyles.storedPhotoRow}>
              <Text style={s.caption}>Este comprobante conserva su foto guardada.</Text>
              <Button
                mode="text"
                compact
                textColor={COLORS.danger}
                onPress={() => setClearReceiptPhoto(true)}
              >
                Quitar foto
              </Button>
            </View>
          ) : null}
        </View>

        <View style={localStyles.sectionBox}>
          <Text style={s.label}>Proveedor agendado</Text>
          {suppliers.some(sup => sup.active) ? (
            <>
              <TextInput
                mode="outlined"
                label="Filtrar proveedores agendados"
                value={supplierSearch}
                onChangeText={setSupplierSearch}
                outlineColor={COLORS.sand}
                activeOutlineColor={accent}
                outlineStyle={{ borderRadius: RADII.field }}
                style={{ backgroundColor: COLORS.surface }}
              />
              <View style={s.wrap}>
                <Chip
                  selected={!supplierId}
                  onPress={selectNewSupplierMode}
                  showSelectedCheck={false}
                  style={{
                    minHeight: 38,
                    borderRadius: RADII.chip,
                    backgroundColor: !supplierId ? COLORS.orangeSoft : COLORS.surface,
                    borderWidth: 1,
                    borderColor: !supplierId ? COLORS.primary : COLORS.border,
                  }}
                  textStyle={{
                    color: !supplierId ? accent : COLORS.ink,
                    fontFamily: !supplierId ? FONTS.semibold : FONTS.medium,
                  }}
                >
                  + Nuevo proveedor
                </Chip>
                {selectableSuppliers.map(sup => {
                  const selected = supplierId === sup.id;
                  return (
                    <Chip
                      key={sup.id}
                      selected={selected}
                      onPress={() => pickSavedSupplier(sup)}
                      showSelectedCheck={false}
                      style={{
                        minHeight: 38,
                        borderRadius: RADII.chip,
                        backgroundColor: selected ? COLORS.orangeSoft : COLORS.surface,
                        borderWidth: 1,
                        borderColor: selected ? COLORS.primary : COLORS.border,
                      }}
                      textStyle={{
                        color: selected ? accent : COLORS.ink,
                        fontFamily: selected ? FONTS.semibold : FONTS.medium,
                      }}
                    >
                      {sup.name}
                    </Chip>
                  );
                })}
              </View>
            </>
          ) : null}

          {!supplierId ? <Note>El proveedor quedará agendado automáticamente para futuras compras.</Note> : null}

          <Input
            label="Nombre del proveedor"
            value={supplierName}
            onChange={value => {
              setSupplierName(value);
              if (supplierId && selectedSupplierRecord && value.trim() !== selectedSupplierRecord.name) {
                setSupplierId('');
              }
            }}
          />

          <View style={{ gap: 4 }}>
            <TextInput
              label="CUIT (opcional)"
              value={supplierCuit}
              onChangeText={value => setSupplierCuit(formatCuit(value))}
              placeholder="20-12345678-9"
              mode="outlined"
              keyboardType="phone-pad"
              outlineColor={COLORS.sand}
              activeOutlineColor={accent}
              outlineStyle={{ borderRadius: RADII.field }}
              style={{ backgroundColor: COLORS.surface }}
              accessibilityLabel="CUIT"
            />
            {supplierCuit.trim() && !cuitValidation.valid ? (
              <Text style={[s.caption, s.danger]}>{cuitValidation.error}</Text>
            ) : (
              <Text style={s.caption}>Formato automático XX-XXXXXXXX-X.</Text>
            )}
          </View>
        </View>

        <View style={localStyles.sectionBox}>
          <Text style={s.label}>Datos del comprobante</Text>
          <DatePicker label="Fecha de compra" value={purchaseDate} onChange={setPurchaseDate} />
          <TextInput
            label="Número de factura / ticket (opcional)"
            value={invoiceNumber}
            onChangeText={setInvoiceNumber}
            placeholder="Ej: 0001-00012345"
            mode="outlined"
            outlineColor={COLORS.sand}
            activeOutlineColor={accent}
            outlineStyle={{ borderRadius: RADII.field }}
            style={{ backgroundColor: COLORS.surface }}
            accessibilityLabel="Número de factura o ticket"
          />
          <Options
            label="Medio de pago"
            values={paymentMethodOptions}
            value={paymentMethod}
            onChange={setPaymentMethod}
          />
        </View>

        <View style={localStyles.sectionBox}>
          <Text style={s.label}>Importe total e IVA diferenciado</Text>
          <Input
            label="Importe total ($)"
            value={totalAmount}
            onChange={setTotalAmount}
            numeric
            helper="Ingresá el total final del comprobante."
          />
          <Options
            label="Alícuota de IVA"
            values={IVA_MODE_OPTIONS}
            value={ivaMode}
            onChange={setIvaMode}
          />
          {ivaMode === 'manual' ? (
            <Input
              label="Importe de IVA ($)"
              value={manualIva}
              onChange={setManualIva}
              numeric
              helper="Ingresá el monto exacto de IVA discriminado en la factura."
            />
          ) : null}

          <View style={localStyles.liveBreakdownBox}>
            <View style={localStyles.liveRow}>
              <Text style={localStyles.liveLabel}>Neto gravado</Text>
              <Text style={localStyles.liveAmount}>{money(breakdown.netAmount)}</Text>
            </View>
            <View style={localStyles.liveRow}>
              <Text style={localStyles.liveLabel}>
                IVA discriminado {ivaMode !== 'manual' ? `(${formatRateLabel(ivaMode)})` : '(Manual)'}
              </Text>
              <Text style={[localStyles.liveAmount, { color: accent }]}>{money(breakdown.ivaAmount)}</Text>
            </View>
            <View style={localStyles.liveDivider} />
            <View style={localStyles.liveRow}>
              <Text style={localStyles.liveTotalLabel}>Total comprobante</Text>
              <Text style={localStyles.liveTotalValue}>{money(breakdown.total)}</Text>
            </View>
            {totalAmount.trim() && !breakdown.valid && breakdown.error ? (
              <Text style={[s.caption, s.danger]}>{breakdown.error}</Text>
            ) : null}
          </View>

          <Input label="Notas (opcional)" value={notes} onChange={setNotes} multiline />
        </View>
      </Form>

      {/* Modal: Nuevo / Editar Proveedor */}
      <Form
        visible={supplierModalOpen}
        title={editingSupplier ? 'Editar proveedor' : 'Nuevo proveedor'}
        close={() => {
          if (!busy) setSupplierModalOpen(false);
        }}
        save={() => void saveSupplier()}
        saving={busy || ws.isSaving}
        disabled={disabled}
        submitLabel={editingSupplier ? 'Guardar proveedor' : 'Agendar proveedor'}
        error={supplierFormError}
      >
        <Input label="Nombre del proveedor" value={supName} onChange={setSupName} />
        <View style={{ gap: 4 }}>
          <TextInput
            label="CUIT (opcional)"
            value={supCuit}
            onChangeText={value => setSupCuit(formatCuit(value))}
            placeholder="20-12345678-9"
            mode="outlined"
            keyboardType="phone-pad"
            outlineColor={COLORS.sand}
            activeOutlineColor={accent}
            outlineStyle={{ borderRadius: RADII.field }}
            style={{ backgroundColor: COLORS.surface }}
            accessibilityLabel="CUIT del proveedor"
          />
          {supCuit.trim() && !supplierModalCuitValidation.valid ? (
            <Text style={[s.caption, s.danger]}>{supplierModalCuitValidation.error}</Text>
          ) : (
            <Text style={s.caption}>Formato automático XX-XXXXXXXX-X.</Text>
          )}
        </View>
        <Options
          label="Alícuota de IVA habitual"
          values={SUPPLIER_IVA_OPTIONS}
          value={supIvaRate}
          onChange={setSupIvaRate}
        />
        {editingSupplier ? (
          <Options
            label="Estado en agenda"
            values={[
              { value: 'active', label: 'Activo' },
              { value: 'inactive', label: 'Inactivo' },
            ]}
            value={supActive}
            onChange={setSupActive}
          />
        ) : null}
        <Input label="Notas (opcional)" value={supNotes} onChange={setSupNotes} multiline />
      </Form>

      {/* Modal: Ver ticket guardado */}
      <Modal
        visible={Boolean(photoViewerInvoice)}
        transparent
        animationType="fade"
        onRequestClose={() => setPhotoViewerInvoice(null)}
      >
        <View style={s.overlay}>
          <View style={s.modal}>
            <View style={s.modalHeader}>
              <View style={s.grow}>
                <Text accessibilityRole="header" style={s.sectionTitle}>
                  Ticket de compra
                </Text>
                {photoViewerInvoice ? (
                  <Text style={s.caption}>
                    {photoViewerInvoice.supplier_name} · {dateLabel(photoViewerInvoice.purchase_date)}
                    {photoViewerInvoice.invoice_number ? ` · N° ${photoViewerInvoice.invoice_number}` : ''}
                  </Text>
                ) : null}
              </View>
              <IconButton
                icon="close"
                accessibilityLabel="Cerrar ticket"
                onPress={() => setPhotoViewerInvoice(null)}
              />
            </View>
            <ScrollView contentContainerStyle={localStyles.viewerBody}>
              {photoViewerLoading ? (
                <View style={localStyles.viewerCenter}>
                  <ActivityIndicator color={accent} size="large" />
                  <Text style={s.caption}>Cargando imagen del comprobante…</Text>
                </View>
              ) : photoViewerError ? (
                <Note error>{photoViewerError}</Note>
              ) : photoViewerUrl ? (
                <Image
                  source={{ uri: photoViewerUrl }}
                  accessibilityLabel="Foto del comprobante de compra"
                  style={localStyles.viewerImage}
                  resizeMode="contain"
                />
              ) : (
                <Note>No hay imagen disponible para este comprobante.</Note>
              )}
            </ScrollView>
            <View style={s.modalFooter}>
              <Action secondary onPress={() => setPhotoViewerInvoice(null)}>
                Cerrar
              </Action>
            </View>
          </View>
        </View>
      </Modal>

      {/* Confirmación de eliminación */}
      <Confirm
        visible={Boolean(deleteTarget)}
        title="Eliminar comprobante"
        body={
          deleteTarget
            ? `Se eliminará la compra de ${deleteTarget.supplier_name} del ${dateLabel(deleteTarget.purchase_date)} por ${money(deleteTarget.total_amount)}. Esta acción la quitará del listado y de los totales.`
            : ''
        }
        confirmLabel="Eliminar"
        onDismiss={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDeleteInvoice()}
        loading={busy || ws.isSaving}
        disabled={!available}
      />
    </Page>
  );
}

const localStyles = StyleSheet.create({
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 },
  invoiceTotal: {
    fontFamily: FONTS.bold,
    fontSize: 19,
    lineHeight: 24,
    color: COLORS.ink,
    fontVariant: ['tabular-nums'],
  },
  breakdownStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    backgroundColor: COLORS.background,
    borderRadius: RADII.field,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  breakdownItem: { flex: 1, minWidth: 92, gap: 2 },
  breakdownLabel: { fontFamily: FONTS.medium, fontSize: 11, color: COLORS.muted },
  breakdownValue: { fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.ink, fontVariant: ['tabular-nums'] },
  breakdownValueBold: { fontFamily: FONTS.bold, fontSize: 14, color: COLORS.ink, fontVariant: ['tabular-nums'] },
  cardActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 },
  compactBtn: { borderColor: COLORS.sand, borderRadius: RADII.pill },
  sectionBox: {
    gap: 12,
    padding: 14,
    borderRadius: RADII.field,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  photoButtonsRow: { flexDirection: 'row', gap: 10 },
  photoBtn: { flex: 1, borderRadius: RADII.pill },
  photoLoading: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
  previewWrap: { alignItems: 'center', gap: 8, paddingTop: 4 },
  previewImage: {
    width: '100%',
    height: 220,
    borderRadius: RADII.field,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  storedPhotoRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  liveBreakdownBox: {
    backgroundColor: COLORS.orangeSoft,
    borderRadius: RADII.field,
    borderWidth: 1,
    borderColor: COLORS.orangeLight,
    padding: 14,
    gap: 8,
  },
  liveRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  liveLabel: { fontFamily: FONTS.medium, fontSize: 13, color: COLORS.muted },
  liveAmount: { fontFamily: FONTS.semibold, fontSize: 15, color: COLORS.ink, fontVariant: ['tabular-nums'] },
  liveDivider: { height: 1, backgroundColor: COLORS.border },
  liveTotalLabel: { fontFamily: FONTS.bold, fontSize: 14, color: COLORS.ink },
  liveTotalValue: { fontFamily: FONTS.bold, fontSize: 18, color: COLORS.ink, fontVariant: ['tabular-nums'] },
  viewerBody: { padding: SPACE.panel, minHeight: 260 },
  viewerCenter: { alignItems: 'center', justifyContent: 'center', paddingVertical: 48, gap: 12 },
  viewerImage: { width: '100%', height: 460, borderRadius: RADII.field, backgroundColor: COLORS.background },
});
