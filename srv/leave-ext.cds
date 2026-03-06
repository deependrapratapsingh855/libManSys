using EmployeeService from './leave-service';
using { com.leavemanagement as db } from '../db/schema';

extend projection EmployeeService.MyProfile with {
  designation : db.Employees:designation,
  email     : db.Employees:email
}


extend service EmployeeService with {

  @readonly
  entity MyFullProfile as projection on EmployeeService.MyProfile {
    *
  };
}