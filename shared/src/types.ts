export type UserType = 'SUPER_ADMIN' | 'CA_OWNER' | 'EMPLOYEE' | 'CLIENT';

export type OfficeStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';

export type MembershipStatus = 'INVITED' | 'ACTIVE' | 'DEACTIVATED';

export type SubscriptionPlan = 'FREE' | 'BASIC' | 'PROFESSIONAL' | 'ENTERPRISE';

export type SubscriptionStatus = 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'CANCELLED';

export type ClientEntityType =
  | 'INDIVIDUAL'
  | 'BUSINESS'
  | 'PROPRIETORSHIP'
  | 'PARTNERSHIP'
  | 'LLP'
  | 'PRIVATE_LIMITED'
  | 'OTHER';

export type ClientStatus = 'ACTIVE' | 'ARCHIVED';
