// ============================================================
// Leave Management - Database Schema
// ============================================================

namespace com.leavemanagement;

using { cuid, managed, User } from '@sap/cds/common';

// ----------------------------------------------------------
// Core Entities
// ----------------------------------------------------------

/**
 * Employees - Stores all employee records including managers
 */
entity Employees {
  key ID          : String(10);
      firstName   : String(50) not null;
      lastName    : String(50) not null;
      email       : String(100) not null;
      department  : String(100);
      designation : String(100);
      manager     : Association to Employees;  // Self-referential for hierarchy
      joinDate    : Date;
      isManager   : Boolean default false;
      isActive    : Boolean default true;
      userId      : String(100);  // Maps to XSUAA user
}

/**
 * Leave Types - Annual, Sick, Casual, Maternity, etc.
 */
entity LeaveTypes {
  key ID              : String(10);
      name            : String(50) not null;
      description     : String(200);
      defaultDays     : Integer not null default 0;
      isPaid          : Boolean default true;
      carryForward    : Boolean default false;
      maxCarryForward : Integer default 0;
      isActive        : Boolean default true;
}

/**
 * Leave Balances - Tracks days available per employee per leave type per year
 */
entity LeaveBalances {
  key employee    : Association to Employees;
  key leaveType   : Association to LeaveTypes;
  key year        : Integer;
      totalDays   : Decimal(5,1) not null default 0;
      usedDays    : Decimal(5,1) not null default 0;
      pendingDays : Decimal(5,1) not null default 0;  // Awaiting approval
}

/**
 * Leave Requests - Core leave application entity
 */
entity LeaveRequests : cuid, managed {
  employee        : Association to Employees;
  leaveType       : Association to LeaveTypes;
  startDate       : Date not null;
  endDate         : Date not null;
  numberOfDays    : Decimal(5,1) not null;
  halfDay         : Boolean default false;
  halfDayPeriod   : HalfDayPeriod;
  reason          : String(500) not null;
  status          : LeaveStatus  default 'Pending';
  managerComment  : String(500);
  reviewedBy      : Association to Employees;
  reviewedAt      : DateTime;
  submittedAt     : DateTime;
  attachmentUrl   : String(500);  // Optional document attachment
}

/**
 * Leave Request History - Audit trail for all status changes
 */
entity LeaveRequestHistory : cuid {
  leaveRequest  : Association to LeaveRequests;
  action        : String(50);  // Submitted, Approved, Rejected, Cancelled, etc.
  actionBy      : Association to Employees;
  actionAt      : DateTime;
  fromStatus    : String(20);
  toStatus      : String(20);
  comment       : String(500);
}

/**
 * Holiday Calendar - Public holidays & company holidays
 */
entity Holidays {
  key date        : Date;
      name        : String(100) not null;
      description : String(200);
      isOptional  : Boolean default false;  // Optional/restricted holidays
      year        : Integer;
}

// ----------------------------------------------------------
// Views / Calculated fields
// ----------------------------------------------------------

/**
 * Computed view for leave balance with remaining days
 */
define view LeaveBalanceView as
  select from LeaveBalances {
    employee.ID          as employeeId,
    employee.firstName   as firstName,
    employee.lastName    as lastName,
    leaveType.ID         as leaveTypeId,
    leaveType.name       as leaveTypeName,
    year,
    totalDays,
    usedDays,
    pendingDays,
    (totalDays - usedDays - pendingDays) as remainingDays : Decimal(5,1),
    leaveType.isPaid     as isPaid
  };



// ── Define enum types separately ──────────────────────────
type LeaveStatus : String(20) enum {
  Pending   = 'Pending';
  Approved  = 'Approved';
  Rejected  = 'Rejected';
  Cancelled = 'Cancelled';
  Withdrawn = 'Withdrawn';
}

type HalfDayPeriod : String(10) enum {
  Morning   = 'Morning';
  Afternoon = 'Afternoon';
}