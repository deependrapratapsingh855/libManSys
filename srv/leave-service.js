'use strict';

const cds = require('@sap/cds');

// ============================================================
// Employee Service Implementation
// ============================================================

class EmployeeService extends cds.ApplicationService {
  async init() {

    const { Employees, LeaveRequests, LeaveBalances, LeaveTypes, Holidays } =
      this.entities;
    const db = await cds.connect.to('db');

    // --------------------------------------------------------
    // ACTION: Apply Leave
    // --------------------------------------------------------
    this.on('ApplyLeave', async (req) => {
      const {
        leaveTypeId, startDate, endDate, reason, halfDay, halfDayPeriod
      } = req.data;

      try {
        // Get current employee
        const employee = await getEmployeeByUser(req.user.id, db);
        if (!employee) return req.error(404, 'Employee profile not found');

        // Validate dates
        const validation = validateDates(startDate, endDate);
        if (!validation.valid) return req.error(400, validation.message);

        // Check leave type exists and is active
        const leaveType = await db.run(
          SELECT.one.from('com.leavemanagement.LeaveTypes')
            .where({ ID: leaveTypeId, isActive: true })
        );
        if (!leaveType) return req.error(404, 'Leave type not found or inactive');

        // Calculate working days (exclude weekends & holidays)
        const holidays = await db.run(
          SELECT.from('com.leavemanagement.Holidays')
            .where({ year: new Date(startDate).getFullYear() })
        );
        const workingDays = halfDay
          ? 0.5
          : calculateWorkingDays(startDate, endDate, holidays);

        if (workingDays <= 0) {
          return req.error(400, 'Selected dates fall on weekends or holidays only');
        }

        // Check leave balance (skip for Unpaid Leave)
        const year = new Date(startDate).getFullYear();
        if (leaveType.ID !== 'UL') {
          const balance = await db.run(
            SELECT.one.from('com.leavemanagement.LeaveBalances')
              .where({
                employee_ID: employee.ID,
                leaveType_ID: leaveTypeId,
                year: year
              })
          );

          if (!balance) {
            return req.error(400, `No leave balance found for ${leaveType.name} in ${year}`);
          }

          const remaining = balance.totalDays - balance.usedDays - balance.pendingDays;
          if (workingDays > remaining) {
            return req.error(400,
              `Insufficient balance. Available: ${remaining} days, Requested: ${workingDays} days`
            );
          }

          // Reserve pending days
          await db.run(
            UPDATE('com.leavemanagement.LeaveBalances')
              .set({ pendingDays: balance.pendingDays + workingDays })
              .where({
                employee_ID: employee.ID,
                leaveType_ID: leaveTypeId,
                year: year
              })
          );
        }

        // Create leave request
        const requestId = cds.utils.uuid();
        await db.run(
          INSERT.into('com.leavemanagement.LeaveRequests').entries({
            ID: requestId,
            employee_ID: employee.ID,
            leaveType_ID: leaveTypeId,
            startDate,
            endDate,
            numberOfDays: workingDays,
            halfDay: halfDay || false,
            halfDayPeriod: halfDayPeriod || null,
            reason,
            status: 'Pending',
            submittedAt: new Date().toISOString(),
            createdBy: req.user.id,
            createdAt: new Date().toISOString(),
            modifiedBy: req.user.id,
            modifiedAt: new Date().toISOString()
          })
        );

        // Create history record
        await createHistory(db, requestId, 'Submitted', employee.ID,
          null, 'Pending', `Leave applied for ${workingDays} day(s)`);

        return {
          success: true,
          message: `Leave request submitted successfully for ${workingDays} day(s)`,
          requestId
        };

      } catch (err) {
        req.error(500, `Failed to apply leave: ${err.message}`);
      }
    });

    // --------------------------------------------------------
    // ACTION: Cancel Leave
    // --------------------------------------------------------
    this.on('CancelLeave', async (req) => {
      const { requestId, reason } = req.data;

      try {
        const employee = await getEmployeeByUser(req.user.id, db);
        if (!employee) return req.error(404, 'Employee profile not found');

        const leaveRequest = await db.run(
          SELECT.one.from('com.leavemanagement.LeaveRequests')
            .where({ ID: requestId, employee_ID: employee.ID })
        );

        if (!leaveRequest) return req.error(404, 'Leave request not found');

        if (!['Pending', 'Approved'].includes(leaveRequest.status)) {
          return req.error(400, `Cannot cancel a ${leaveRequest.status} leave request`);
        }

        const prevStatus = leaveRequest.status;
        const year = new Date(leaveRequest.startDate).getFullYear();

        // Restore leave balance
        if (leaveRequest.leaveType_ID !== 'UL') {
          const balance = await db.run(
            SELECT.one.from('com.leavemanagement.LeaveBalances')
              .where({
                employee_ID: employee.ID,
                leaveType_ID: leaveRequest.leaveType_ID,
                year: year
              })
          );

          if (balance) {
            if (prevStatus === 'Pending') {
              // Restore pending days
              await db.run(
                UPDATE('com.leavemanagement.LeaveBalances')
                  .set({ pendingDays: Math.max(0, balance.pendingDays - leaveRequest.numberOfDays) })
                  .where({
                    employee_ID: employee.ID,
                    leaveType_ID: leaveRequest.leaveType_ID,
                    year: year
                  })
              );
            } else if (prevStatus === 'Approved') {
              // Restore used days
              await db.run(
                UPDATE('com.leavemanagement.LeaveBalances')
                  .set({ usedDays: Math.max(0, balance.usedDays - leaveRequest.numberOfDays) })
                  .where({
                    employee_ID: employee.ID,
                    leaveType_ID: leaveRequest.leaveType_ID,
                    year: year
                  })
              );
            }
          }
        }

        // Update status to Cancelled
        await db.run(
          UPDATE('com.leavemanagement.LeaveRequests')
            .set({
              status: 'Cancelled',
              managerComment: reason || 'Cancelled by employee',
              modifiedAt: new Date().toISOString(),
              modifiedBy: req.user.id
            })
            .where({ ID: requestId })
        );

        await createHistory(db, requestId, 'Cancelled', employee.ID,
          prevStatus, 'Cancelled', reason || 'Cancelled by employee');

        return { success: true, message: 'Leave request cancelled successfully' };

      } catch (err) {
        req.error(500, `Failed to cancel leave: ${err.message}`);
      }
    });

    // --------------------------------------------------------
    // FUNCTION: Get Working Days
    // --------------------------------------------------------
    this.on('GetWorkingDays', async (req) => {
      const { startDate, endDate } = req.data;
      const year = new Date(startDate).getFullYear();
      const holidays = await db.run(
        SELECT.from('com.leavemanagement.Holidays').where({ year })
      );
      return calculateWorkingDays(startDate, endDate, holidays);
    });

    // --------------------------------------------------------
    // FUNCTION: Get Team Calendar
    // --------------------------------------------------------
    this.on('GetTeamCalendar', async (req) => {
      const { month, year } = req.data;
      const employee = await getEmployeeByUser(req.user.id, db);
      if (!employee) return [];

      // Get all approved/pending leaves for team members in same dept
      const startOfMonth = `${year}-${String(month).padStart(2,'0')}-01`;
      const endOfMonth = new Date(year, month, 0).toISOString().split('T')[0];

      const teamLeaves = await db.run(
        SELECT.from('com.leavemanagement.LeaveRequests as lr')
          .join('com.leavemanagement.Employees as e').on('lr.employee_ID = e.ID')
          .join('com.leavemanagement.LeaveTypes as lt').on('lr.leaveType_ID = lt.ID')
          .columns([
            'e.ID as employeeId',
            "e.firstName || ' ' || e.lastName as employeeName",
            'lr.startDate', 'lr.endDate',
            'lt.name as leaveType', 'lr.status'
          ])
          .where(`e.manager_ID = '${employee.manager_ID || employee.ID}'`)
          .and(`lr.status IN ('Pending','Approved')`)
          .and(`lr.startDate <= '${endOfMonth}' AND lr.endDate >= '${startOfMonth}'`)
      );

      return teamLeaves;
    });

    await super.init();
  }
}

// ============================================================
// Manager Service Implementation
// ============================================================

class ManagerService extends cds.ApplicationService {
  async init() {
    const db = await cds.connect.to('db');

    // --------------------------------------------------------
    // ACTION: Approve Leave
    // --------------------------------------------------------
    this.on('ApproveLeave', async (req) => {
      const { requestId, comment } = req.data;

      try {
        const manager = await getEmployeeByUser(req.user.id, db);
        if (!manager) return req.error(404, 'Manager profile not found');

        // Verify the request belongs to a team member
        const leaveRequest = await db.run(
          SELECT.one.from('com.leavemanagement.LeaveRequests as lr')
            .join('com.leavemanagement.Employees as e').on('lr.employee_ID = e.ID')
            .where(`lr.ID = '${requestId}' AND e.manager_ID = '${manager.ID}'`)
        );

        if (!leaveRequest) {
          return req.error(404, 'Leave request not found or not in your team');
        }

        if (leaveRequest.status !== 'Pending') {
          return req.error(400, `Cannot approve a ${leaveRequest.status} request`);
        }

        const year = new Date(leaveRequest.startDate).getFullYear();

        // Update balance: move from pending to used
        if (leaveRequest.leaveType_ID !== 'UL') {
          const balance = await db.run(
            SELECT.one.from('com.leavemanagement.LeaveBalances')
              .where({
                employee_ID: leaveRequest.employee_ID,
                leaveType_ID: leaveRequest.leaveType_ID,
                year: year
              })
          );

          if (balance) {
            await db.run(
              UPDATE('com.leavemanagement.LeaveBalances')
                .set({
                  usedDays: balance.usedDays + leaveRequest.numberOfDays,
                  pendingDays: Math.max(0, balance.pendingDays - leaveRequest.numberOfDays)
                })
                .where({
                  employee_ID: leaveRequest.employee_ID,
                  leaveType_ID: leaveRequest.leaveType_ID,
                  year: year
                })
            );
          }
        }

        // Update request status
        await db.run(
          UPDATE('com.leavemanagement.LeaveRequests')
            .set({
              status: 'Approved',
              managerComment: comment || '',
              reviewedBy_ID: manager.ID,
              reviewedAt: new Date().toISOString(),
              modifiedAt: new Date().toISOString(),
              modifiedBy: req.user.id
            })
            .where({ ID: requestId })
        );

        await createHistory(db, requestId, 'Approved', manager.ID,
          'Pending', 'Approved', comment || 'Approved');

        return { success: true, message: 'Leave request approved successfully' };

      } catch (err) {
        req.error(500, `Failed to approve leave: ${err.message}`);
      }
    });

    // --------------------------------------------------------
    // ACTION: Reject Leave
    // --------------------------------------------------------
    this.on('RejectLeave', async (req) => {
      const { requestId, comment } = req.data;

      try {
        if (!comment || comment.trim() === '') {
          return req.error(400, 'Comment is mandatory when rejecting a leave request');
        }

        const manager = await getEmployeeByUser(req.user.id, db);
        if (!manager) return req.error(404, 'Manager profile not found');

        const leaveRequest = await db.run(
          SELECT.one.from('com.leavemanagement.LeaveRequests as lr')
            .join('com.leavemanagement.Employees as e').on('lr.employee_ID = e.ID')
            .where(`lr.ID = '${requestId}' AND e.manager_ID = '${manager.ID}'`)
        );

        if (!leaveRequest) {
          return req.error(404, 'Leave request not found or not in your team');
        }

        if (leaveRequest.status !== 'Pending') {
          return req.error(400, `Cannot reject a ${leaveRequest.status} request`);
        }

        const year = new Date(leaveRequest.startDate).getFullYear();

        // Restore pending days to available
        if (leaveRequest.leaveType_ID !== 'UL') {
          const balance = await db.run(
            SELECT.one.from('com.leavemanagement.LeaveBalances')
              .where({
                employee_ID: leaveRequest.employee_ID,
                leaveType_ID: leaveRequest.leaveType_ID,
                year: year
              })
          );

          if (balance) {
            await db.run(
              UPDATE('com.leavemanagement.LeaveBalances')
                .set({
                  pendingDays: Math.max(0, balance.pendingDays - leaveRequest.numberOfDays)
                })
                .where({
                  employee_ID: leaveRequest.employee_ID,
                  leaveType_ID: leaveRequest.leaveType_ID,
                  year: year
                })
            );
          }
        }

        // Update request status
        await db.run(
          UPDATE('com.leavemanagement.LeaveRequests')
            .set({
              status: 'Rejected',
              managerComment: comment,
              reviewedBy_ID: manager.ID,
              reviewedAt: new Date().toISOString(),
              modifiedAt: new Date().toISOString(),
              modifiedBy: req.user.id
            })
            .where({ ID: requestId })
        );

        await createHistory(db, requestId, 'Rejected', manager.ID,
          'Pending', 'Rejected', comment);

        return { success: true, message: 'Leave request rejected' };

      } catch (err) {
        req.error(500, `Failed to reject leave: ${err.message}`);
      }
    });

    // --------------------------------------------------------
    // ACTION: Adjust Leave Balance
    // --------------------------------------------------------
    this.on('AdjustLeaveBalance', async (req) => {
      const { employeeId, leaveTypeId, year, days, reason } = req.data;

      try {
        const manager = await getEmployeeByUser(req.user.id, db);
        if (!manager) return req.error(404, 'Manager profile not found');

        // Verify employee is in team
        const employee = await db.run(
          SELECT.one.from('com.leavemanagement.Employees')
            .where({ ID: employeeId, manager_ID: manager.ID })
        );

        if (!employee) {
          return req.error(403, 'Employee not in your team');
        }

        const existingBalance = await db.run(
          SELECT.one.from('com.leavemanagement.LeaveBalances')
            .where({ employee_ID: employeeId, leaveType_ID: leaveTypeId, year })
        );

        if (existingBalance) {
          await db.run(
            UPDATE('com.leavemanagement.LeaveBalances')
              .set({ totalDays: existingBalance.totalDays + days })
              .where({ employee_ID: employeeId, leaveType_ID: leaveTypeId, year })
          );
        } else {
          await db.run(
            INSERT.into('com.leavemanagement.LeaveBalances').entries({
              employee_ID: employeeId,
              leaveType_ID: leaveTypeId,
              year,
              totalDays: days,
              usedDays: 0,
              pendingDays: 0
            })
          );
        }

        return {
          success: true,
          message: `Leave balance adjusted by ${days} days. Reason: ${reason}`
        };

      } catch (err) {
        req.error(500, `Failed to adjust balance: ${err.message}`);
      }
    });

    // --------------------------------------------------------
    // FUNCTION: Get Team Leave Analytics
    // --------------------------------------------------------
    this.on('GetTeamLeaveAnalytics', async (req) => {
      const { year } = req.data;
      const manager = await getEmployeeByUser(req.user.id, db);
      if (!manager) return [];

      const analytics = await db.run(
        SELECT.from('com.leavemanagement.LeaveBalanceView')
          .where({ year })
          .and(`employeeId IN (SELECT ID FROM com.leavemanagement.Employees WHERE manager_ID = '${manager.ID}')`)
          .orderBy('firstName', 'leaveTypeName')
      );

      return analytics.map(r => ({
        employeeId: r.employeeId,
        employeeName: `${r.firstName} ${r.lastName}`,
        leaveTypeName: r.leaveTypeName,
        totalDays: r.totalDays,
        usedDays: r.usedDays,
        remainingDays: r.remainingDays
      }));
    });

    await super.init();
  }
}

// ============================================================
// Admin Service Implementation
// ============================================================

class AdminService extends cds.ApplicationService {
  async init() {
    const db = await cds.connect.to('db');

    this.on('InitializeYearlyBalances', async (req) => {
      const { year } = req.data;
      let count = 0;

      try {
        const employees = await db.run(
          SELECT.from('com.leavemanagement.Employees').where({ isActive: true })
        );
        const leaveTypes = await db.run(
          SELECT.from('com.leavemanagement.LeaveTypes').where({ isActive: true })
        );

        for (const emp of employees) {
          for (const lt of leaveTypes) {
            const exists = await db.run(
              SELECT.one.from('com.leavemanagement.LeaveBalances')
                .where({ employee_ID: emp.ID, leaveType_ID: lt.ID, year })
            );

            if (!exists) {
              // Check for carry-forward from previous year
              let carryForwardDays = 0;
              if (lt.carryForward) {
                const prevBalance = await db.run(
                  SELECT.one.from('com.leavemanagement.LeaveBalances')
                    .where({ employee_ID: emp.ID, leaveType_ID: lt.ID, year: year - 1 })
                );
                if (prevBalance) {
                  const remaining = prevBalance.totalDays - prevBalance.usedDays;
                  carryForwardDays = Math.min(remaining, lt.maxCarryForward || 0);
                }
              }

              await db.run(
                INSERT.into('com.leavemanagement.LeaveBalances').entries({
                  employee_ID: emp.ID,
                  leaveType_ID: lt.ID,
                  year,
                  totalDays: lt.defaultDays + carryForwardDays,
                  usedDays: 0,
                  pendingDays: 0
                })
              );
              count++;
            }
          }
        }

        return {
          success: true,
          message: `Year ${year} balances initialized`,
          recordsCreated: count
        };
      } catch (err) {
        req.error(500, `Initialization failed: ${err.message}`);
      }
    });

    await super.init();
  }
}

// ============================================================
// Helper Functions
// ============================================================

async function getEmployeeByUser(userId, db) {
  return await db.run(
    SELECT.one.from('com.leavemanagement.Employees').where({ userId, isActive: true })
  );
}

function validateDates(startDate, endDate) {
  const start = new Date(startDate);
  const end = new Date(endDate);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  if (start < today) return { valid: false, message: 'Start date cannot be in the past' };
  if (end < start) return { valid: false, message: 'End date must be after start date' };

  const maxFutureDays = 365;
  const daysDiff = (end - today) / (1000 * 60 * 60 * 24);
  if (daysDiff > maxFutureDays) {
    return { valid: false, message: 'Cannot apply leave more than 1 year in advance' };
  }

  return { valid: true };
}

function calculateWorkingDays(startDate, endDate, holidays = []) {
  const holidayDates = new Set(holidays.map(h => h.date));
  let count = 0;
  const current = new Date(startDate);
  const end = new Date(endDate);

  while (current <= end) {
    const dayOfWeek = current.getDay();
    const dateStr = current.toISOString().split('T')[0];

    // Skip weekends (0=Sunday, 6=Saturday) and holidays
    if (dayOfWeek !== 0 && dayOfWeek !== 6 && !holidayDates.has(dateStr)) {
      count++;
    }
    current.setDate(current.getDate() + 1);
  }

  return count;
}

async function createHistory(db, requestId, action, actionById, fromStatus, toStatus, comment) {
  await db.run(
    INSERT.into('com.leavemanagement.LeaveRequestHistory').entries({
      ID: cds.utils.uuid(),
      leaveRequest_ID: requestId,
      action,
      actionBy_ID: actionById,
      actionAt: new Date().toISOString(),
      fromStatus,
      toStatus,
      comment
    })
  );
}

module.exports = { EmployeeService, ManagerService, AdminService };
