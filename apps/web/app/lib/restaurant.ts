export interface RestaurantTable {
  id: string;
  name: string;
  area: string;
  seats: number;
  row: number;
  column: number;
  status: string;
  waiterId: string | null;
  updatedAt: string;
  sales: { id: string; orderStage: string; totalMinor: number }[];
}

export interface RestaurantFloor {
  smsAvailable: boolean;
  tables: RestaurantTable[];
  waiters: { id: string; name: string }[];
  bookings: {
    id: string;
    tableId: string | null;
    guest: string;
    partySize: number;
    startsAt: string;
    endsAt: string;
    status: string;
    confirmation?: { status: string } | null;
    smsConfirmation?: { status: string } | null;
  }[];
}

export interface DeliveryOrder {
  id: string;
  orderReference: string;
  orderStage: string;
  customerName: string | null;
  restaurantDelivery: {
    address: string;
    driverId: string;
    dispatchedAt: string | null;
    deliveredAt: string | null;
    updatedAt: string;
  } | null;
}

export interface KitchenQueue {
  stations: string[];
  configuredStations: string[];
  total: number;
  items: {
    id: string;
    orderReference: string | null;
    orderChannel: string | null;
    notes: string | null;
    items: {
      id: string;
      productNameSnapshot: string;
      variantNameSnapshot: string | null;
      quantity: string;
      kitchenStation: string | null;
    }[];
  }[];
}

export interface KitchenRoutes {
  categories: { id: string; name: string; parent: { name: string } | null }[];
  routes: { categoryId: string; station: string }[];
}

export interface DeliveryCustomerHistory {
  customers: { id: string; name: string }[];
  orders: {
    id: string;
    customerName: string | null;
    orderReference: string | null;
    invoiceNumber: string | null;
    totalMinor: number;
    createdAt: string;
    restaurantDelivery: { address: string } | null;
  }[];
}
