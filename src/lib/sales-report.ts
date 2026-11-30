export type SalesReportSummary = {
  orderCount: number;
  salesOrderCount: number;
  cancelledCount: number;
  salesCentavos: number;
  averageCentavos: number | null;
  unrecordedCount: number;
  paymentEventCount: number;
  statusCounts: {
    new: number;
    ready: number;
    completed: number;
    cancelled: number;
  };
  paymentTotals: {
    cash: number;
    card: number;
    e_wallet: number;
    unrecorded: number;
  };
  collections: {
    received: number;
    returned: number;
    cash: number;
    e_wallet: number;
    card: number;
  };
  unpaidCount: number;
  peakHour: { hour: number; count: number } | null;
  dailySales: { date: string; total: number; orderCount?: number }[];
  rankedItems: { name: string; quantity: number }[];
  rankedAddons: { name: string; quantity: number }[];
  recentOrders: {
    id: string;
    order_date: string;
    order_number: number;
    customer_name: string | null;
    status: string;
    total_centavos: number;
    created_at: string;
    payment_method: string | null;
  }[];
};
