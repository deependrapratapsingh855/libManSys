// ============================================================
// Leave Management Service Definition
// ============================================================

using { com.leavemanagement as db } from '../db/schema';

// ----------------------------------------------------------
// Shared read-only entities (no auth needed for lookups)
// ----------------------------------------------------------

@path: '/common'
service CommonService {

  @readonly
  entity LeaveTypes as projection on db.LeaveTypes
  { ID, name, description, defaultDays, isPaid, carryForward }
  where isActive = true;

  @readonly
  entity Holidays as projection on db.Holidays;
}

// ----------------------------------------------------------
// Employee Service
// ----------------------------------------------------------

@path: '/employee'
service EmployeeService //@(requires: 'Employee') 
{

  // ── Fix: where clause AFTER column list ──────────────────
  @readonly
  entity MyProfile as projection on db.Employees {
    ID, firstName, lastName, department,
    joinDate, isManager,
    manager : redirected to MyProfile
  } ;

  @readonly
  entity MyLeaveBalances as projection on db.LeaveBalanceView
    where employeeId = (
      select ID from db.Employees where userId = $user
    );

  // ── Fix: where clause AFTER column list ──────────────────
  entity MyLeaveRequests as projection on db.LeaveRequests {
    *,
    employee  : redirected to MyProfile,
    leaveType : redirected to CommonService.LeaveTypes
  } where employee.userId = $user;

  action ApplyLeave(
    leaveTypeId   : String(10),
    startDate     : Date,
    endDate       : Date,
    reason        : String(500),
    halfDay       : Boolean,
    halfDayPeriod : String(10)
  ) returns {
    success   : Boolean;
    message   : String;
    requestId : String;
  };

  action CancelLeave(
    requestId : String,
    reason    : String(200)
  ) returns {
    success : Boolean;
    message : String;
  };

  function GetWorkingDays(
    startDate : Date,
    endDate   : Date
  ) returns Decimal(5,1);

  @readonly
  function GetTeamCalendar(
    month : Integer,
    year  : Integer
  ) returns array of {
    employeeId   : String;
    employeeName : String;
    startDate    : Date;
    endDate      : Date;
    leaveType    : String;
    status       : String;
  };
}

// ----------------------------------------------------------
// Manager Service
// ----------------------------------------------------------

@path: '/manager'
service ManagerService //@(requires: 'Manager') 
{
  
  @readonly
  entity MyProfile as projection on db.Employees {
    ID, firstName, lastName, email, department,
    designation, joinDate, isManager
  } where userId = $user;

  // ── Mark this as the default redirection target for db.Employees ──
  @cds.redirection.target
  @readonly
  entity TeamMembers as projection on db.Employees {
    ID, firstName, lastName, email,
    department, designation, joinDate, isActive
  } where manager.userId = $user;

  @readonly
  entity TeamLeaveBalances as projection on db.LeaveBalanceView
    where employeeId in (
      select ID from db.Employees where manager.userId = $user
    );

  entity PendingLeaveRequests as projection on db.LeaveRequests {
    *,
    employee  : redirected to TeamMembers,
    leaveType : redirected to CommonService.LeaveTypes
  } where employee.manager.userId = $user
      and status = 'Pending';

  entity AllTeamLeaveRequests as projection on db.LeaveRequests {
    *,
    employee  : redirected to TeamMembers,
    leaveType : redirected to CommonService.LeaveTypes
  } where employee.manager.userId = $user;

  action ApproveLeave(
    requestId : String,
    comment   : String(500)
  ) returns {
    success : Boolean;
    message : String;
  };

  action RejectLeave(
    requestId : String,
    comment   : String(500) not null
  ) returns {
    success : Boolean;
    message : String;
  };

  @readonly
  function GetTeamLeaveAnalytics(
    year : Integer
  ) returns array of {
    employeeId    : String;
    employeeName  : String;
    leaveTypeName : String;
    totalDays     : Decimal(5,1);
    usedDays      : Decimal(5,1);
    remainingDays : Decimal(5,1);
  };

  action AdjustLeaveBalance(
    employeeId  : String(10),
    leaveTypeId : String(10),
    year        : Integer,
    days        : Decimal(5,1),
    reason      : String(200)
  ) returns {
    success : Boolean;
    message : String;
  };
}

// ----------------------------------------------------------
// Admin Service
// ----------------------------------------------------------

@path: '/admin'
service AdminService //@(requires: 'Admin') 
{

  entity Employees     as projection on db.Employees;
  entity LeaveTypes    as projection on db.LeaveTypes;
  entity LeaveBalances as projection on db.LeaveBalances;
  entity Holidays      as projection on db.Holidays;

  action InitializeYearlyBalances(year: Integer) returns {
    success        : Boolean;
    message        : String;
    recordsCreated : Integer;
  };
}