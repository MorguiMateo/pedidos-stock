export type LocationId = string;
export type Unit = 'g' | 'kg' | 'ml' | 'l' | 'unidad';
export type ItemKind = 'ingredient' | 'product';
export type PaymentMethod = 'transferencia' | 'efectivo' | 'desconocido' | 'gratis';
export type OrderStatus = 'pendiente_entrega' | 'entregado' | 'cancelado';
export type PurchaseStatus = 'planificada' | 'recibida' | 'cancelada';
export type ProductionStatus = 'planificado' | 'en_produccion' | 'finalizado' | 'cancelado';
export interface Location { id: LocationId; name: string; color: string; active?: boolean; is_pickup?: boolean; version?: number; }
export interface PickupClosure { closed?: boolean; id: string; location_id: LocationId; pickup_date: string; reason: string; version: number; }
export type ItemCategory = 'alimento' | 'suplemento' | 'accesorio';
export interface Item { first_purchase_gift_eligible?: boolean; id: string; kind: ItemKind; name: string; unit: Unit; price: string; minimum: string; active: boolean; version: number; category?: ItemCategory; code?: string; presentation?: string; weight_kg?: string | null; package_size?: string | null; price_effective_on?: string; }
export interface Pet { notes?: string; photo_data_url?: string; age_years?: string; age_recorded_on?: string; species?: 'perro' | 'gato'; name: string; weight_kg: string | null; diet: string; }
export interface FirstPurchaseGift { eligible: boolean; order_id: string | null; state: 'available' | 'reserved' | 'first_purchase' | 'unavailable'; }
export interface Client { first_purchase_gift?: FirstPurchaseGift; preferred_location_id?: LocationId | null; id: string; name: string; version: number; phone?: string; email?: string; address?: string; notes?: string; pets?: Pet[]; created_at?: string | null; }
export interface RecipeLine { ingredient_id: string; quantity: string; unit: Unit; }
export interface Recipe { id: string; product_id: string; yield_quantity: number; revision: number; lines: RecipeLine[]; created_at: string; approved_at?: string; }
export interface OrderLine { is_gift?: boolean; list_unit_price?: string | null; id: string; product_id: string; quantity: number | string; unit_price: string; reserved: number | string; shortage: number | string; future_reserved?: number | string; product_unit?: Unit; product_name?: string; product_package_size?: string | null; }
export interface Order { first_purchase_commercial_at?: string | null; id: string; client_id: string | null; pickup_date: string; location_id: LocationId; payment_method: PaymentMethod; transfer_name?: string | null; status: OrderStatus; notes: string; total: string; version: number; allocation_version: number; created_at: string; delivered_at: string | null; lines: OrderLine[]; pickup_time?: string | null; uber?: boolean; packages?: number; prepared_packages?: number; delivery_notes?: string; returned_at?: string | null; return_reason?: string | null; restocked?: boolean; sale_kind?: 'pedido' | 'espontanea'; created_by?: string | null; delivered_by?: string | null; payment_confirmed_at?: string | null; }
export interface PurchaseLine { ingredient_id: string; quantity: string; unit: Unit; unit_price: string; }
export interface Purchase { id: string; supplier: string; expected_date: string; received_at: string | null; status: PurchaseStatus; notes: string; total: string; version: number; lines: PurchaseLine[]; manufactured_on?: string | null; batch_code?: string | null; }
export interface ActualIngredient { ingredient_id: string; quantity: string; unit: Unit; waste_quantity: string; }
export interface Production { id: string; product_id: string; recipe_id: string; planned_date: string; target_quantity: number; actual_quantity: number | null; status: ProductionStatus; notes: string; cancellation_reason: string | null; version: number; created_at: string; started_at: string | null; finished_at: string | null; recipe_snapshot?: Record<string, unknown>; actual_ingredients?: ActualIngredient[]; manufactured_on?: string | null; expires_on?: string | null; batch_code?: string | null; }
export interface ProductionPlan { id: string; product_id: string; quantity: string; available_on: string; fulfilled_quantity: string; actual_quantity?: string | null; status: 'planificado' | 'finalizado' | 'cancelado'; notes: string; version: number; created_at: string; unit?: Unit; allocated_quantity: string; available_quantity: string; }
export interface StockBalance { item_id: string; location_id: LocationId; on_hand: string; reserved: string; shortage: string; usable?: string; }
export interface Movement { id: string; item_id: string; location_id: LocationId; quantity: string; kind: string; reason: string; event_id: string; created_at: string; actor_id?: string | null; reversal_of?: string | null; reversed_by?: string | null; manufactured_on?: string | null; batch_code?: string | null; }
export interface Batch { id: string; item_id: string; code: string; manufactured_on: string; expires_on: string; production_id: string | null; created_at: string; date_source?: 'recorded' | 'estimated'; }
export interface BatchStock { batch_id: string; item_id: string; location_id: LocationId; quantity: string; }
export interface MovementBatch { movement_id: string; batch_id: string; quantity: string; }
export interface AuditEvent { id: string; command_id: string; operation: string; entity_id: string; actor_id: string | null; occurred_at: string; reason?: string; before_data?: Record<string, unknown> | null; after_data?: Record<string, unknown> | null; request_data?: Record<string, unknown> | null; location_id?: string | null; }
export interface FinancialMovement { location_id?: LocationId | null; id: string; kind: 'payment' | 'expense' | 'refund' | 'reversal'; order_id: string | null; purchase_id: string | null; amount: string; method: PaymentMethod; transfer_name?: string | null; category: string; occurred_on: string; notes: string; reconciled: boolean; version: number; created_at: string; reverses_id: string | null; }
export interface MemberProfile { id: string; role: 'admin' | 'responsable'; location_id: LocationId | null; display_name: string; }
export interface ProductPrice { id: string; product_id: string; price: string; effective_on: string; created_at: string; actor_id?: string | null; }
export interface WorkspaceMember { id: string; email?: string; role: 'admin' | 'responsable' | null; location_id: LocationId | null; display_name: string; active: boolean; }
export interface Supplier {
  id: string;
  name: string;
  cuit: string;
  default_iva_rate: string;
  notes: string;
  active: boolean;
  version: number;
  created_at?: string;
  updated_at?: string;
}
export interface PurchaseInvoice {
  id: string;
  supplier_id: string;
  supplier_name: string;
  supplier_cuit: string;
  purchase_date: string;
  invoice_number: string;
  payment_method: Exclude<PaymentMethod, 'gratis'>;
  total_amount: string;
  iva_rate: string | null;
  iva_amount: string;
  net_amount: string;
  has_receipt_photo?: boolean;
  notes: string;
  deleted_at?: string | null;
  version: number;
  created_at: string;
  updated_at?: string;
}
export interface Snapshot { features?: { first_purchase_gifts?: boolean; editable_delivered_orders?: boolean; purchases_invoices?: boolean; revert_order_payment?: boolean }; profile?: MemberProfile; members?: WorkspaceMember[]; product_prices?: ProductPrice[]; pickup_closures?: PickupClosure[]; locations: Location[]; clients: Client[]; items: Item[]; recipes: Recipe[]; orders: Order[]; purchases: Purchase[]; suppliers?: Supplier[]; purchase_invoices?: PurchaseInvoice[]; productions: Production[]; production_plans?: ProductionPlan[]; stock: StockBalance[]; movements: Movement[]; updated_at: string; schema_version?: number; batches?: Batch[]; batch_stock?: BatchStock[]; movement_batches?: MovementBatch[]; audit_events?: AuditEvent[]; financial_movements?: FinancialMovement[]; }
export interface WorkspaceExport { format: 'pedidos-stock'; schema_version: 2; exported_at: string; data: Snapshot; raw_tables: Record<string, Record<string, unknown>[]>; idempotency_commands: Record<string, unknown>[]; integrity?: { algorithm: 'SHA-256'; payload_hash: string }; }
export type Operation = 'save_client' | 'save_item' | 'save_recipe' | 'save_order' | 'deliver_order' | 'cancel_order' | 'save_purchase' | 'receive_purchase' | 'cancel_purchase' | 'plan_production' | 'start_production' | 'finish_production' | 'cancel_production' | 'transfer_stock' | 'adjust_stock' | 'save_location' | 'record_payment' | 'record_refund' | 'record_expense' | 'reconcile_movement' | 'return_order' | 'reverse_movement' | 'reverse_financial_movement' | 'reschedule_order' | 'set_pickup_closure' | 'set_order_payment_method' | 'delete_order' | 'append_spontaneous_sale' | 'save_production_plan' | 'cancel_production_plan' | 'reconcile_production_plan' | 'revert_delivery' | 'revert_order_payment' | 'save_supplier' | 'save_purchase_invoice' | 'delete_purchase_invoice';
export interface CommandResult { id: string; affected_order_ids: string[]; }
