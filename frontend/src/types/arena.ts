export type SportType = "Padel" | "Futsal" | "Cricket" | "Tennis";

export type CourtStatus = "Active" | "Maintenance";

export type BookingStatus = "Reserved" | "Confirmed" | "Completed" | "Cancelled";

export type PaymentStatus = "Paid" | "Pending";

export interface EquipmentItem {
  equipment_id: number;
  item_name: string;
  stock_qty: number;
  is_included: boolean;
  rental_rate: string;
}

export interface Court {
  court_id: number;
  court_name: string;
  sport_type: SportType;
  hourly_rate: string;
  status: CourtStatus;
  average_rating: number;
  review_count: number;
  equipment: EquipmentItem[];
}

export interface OccupiedInterval {
  start_time?: string;
  end_time?: string;
  startTime?: string;
  endTime?: string;
}

export interface CourtAvailabilityResponse {
  court_id?: number;
  operating_date?: string;
  status?: CourtStatus;
  occupied?: OccupiedInterval[];
  occupiedIntervals?: OccupiedInterval[];
}

export interface Coach {
  coach_id: number;
  full_name: string;
}

export interface CustomerProfile {
  customerId: number;
  fullName: string;
  email: string;
  phone: string;
}

export interface CustomerAuthResponse {
  token: string;
  expiresAt: string;
  customer: CustomerProfile;
}

export interface StaffAuthResponse {
  token: string;
  expiresAt?: string;
  staff?: {
    staffId?: number;
    user_id?: number;
    fullName?: string;
    full_name?: string;
    staffRole?: string;
    staff_role?: string;
  };
}

export interface PaymentInfo {
  payment_id: number;
  payment_method: string;
  payment_status: PaymentStatus;
  amount?: string;
  payment_date?: string | null;
}

export interface ReviewInfo {
  review_id?: number;
  rating: number;
  comment?: string | null;
  created_at?: string;
}

export interface Booking {
  booking_id: number;
  court_id?: number;
  court_name?: string;
  sport_type?: SportType;
  coach_id?: number | null;
  coach_name?: string | null;
  operating_date: string;
  start_time: string;
  end_time: string;
  status: BookingStatus;
  total_amount: string;
  payment: PaymentInfo | null;
  can_cancel: boolean;
  can_review: boolean;
  review?: ReviewInfo | null;
}

export interface StaffScheduleBooking {
  booking_id: number;
  start_time: string;
  end_time: string;
  status: BookingStatus;
  booking_source: string;
  customer_name?: string | null;
  guest_name?: string | null;
  coach_name?: string | null;
  payment: PaymentInfo | null;
}

export interface StaffScheduleCourt {
  court_id: number;
  court_name: string;
  sport_type: SportType;
  hourly_rate: string;
  status: CourtStatus;
  bookings: StaffScheduleBooking[];
}

export interface StaffScheduleResponse {
  operating_date: string;
  opens_at: string;
  closes_at: string;
  courts: StaffScheduleCourt[];
}

export interface PendingCashPayment {
  payment_id: number;
  booking_id: number;
  amount: string;
  payment_status: PaymentStatus;
  court_name?: string;
  operating_date?: string;
  start_time?: string;
  customer_name?: string | null;
  guest_name?: string | null;
}
