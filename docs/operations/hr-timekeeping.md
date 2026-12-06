# HR timekeeping and separation

## Fingerprint clock and payroll

1. Confirm the terminal can locally verify an employee and export timestamped, distinguishable IN and OUT events through its supported interface. The terminal controller needs a durable event ID and a shared shift ID for each staff member’s pair. Both events in a pair use the same registered clock or gateway identity.
2. Establish the lawful basis, privacy notice, impact assessment, retention, and employee correction process before enrollment. Enroll on the approved terminal. AllShops receives a pseudonymous staff code and attendance event. The terminal keeps fingerprint images and templates.
3. Under **Time and attendance → Fingerprint devices**, register the gateway and copy its one-time credential into the gateway secret store. Link terminal employee codes to assigned staff profiles. Enroll and link every participating staff member. A staff account change requires HR to review the mapping before more events are accepted.
4. Configure the manufacturer-supported connector to send one normalized event per JSON line into `node scripts/hr-clock-bridge.mjs`, or call the API directly. The bridge forwards only allowed fields. Keep the device’s outbound events until acknowledged, and replay with the original event IDs after a failed network send.

The bridge uses `ALLSHOPS_CLOCK_URL=https://api.allshopspos.com/api/v1`, `ALLSHOPS_CLOCK_ID` and `ALLSHOPS_CLOCK_TOKEN`. It calls `POST /api/v1/timekeeping/devices/{deviceId}/punches` with bearer authentication. Use this event format:

```json
{"eventRef":"terminal-event-9876","shiftRef":"shift-123","employeeCode":"E034","direction":"OUT","punchedAt":"2026-12-04T17:00:00+03:00","breakMinutes":45}
```

The terminal can send either event first. A complete pair posts one attendance row using its Nairobi start date. Duplicate events return the saved state. Unmatched events and conflicting shifts appear in the timekeeping review area. Payroll staff can record corrections using the existing attendance form. Staff should have an approved manual route when the terminal cannot read a fingerprint. Clock credentials can be revoked or rotated without changing previously posted attendance.

Configure role-based regular hourly rates, effective dates and overtime multipliers. Schedule a named worker, then verify payable minutes against completed attendance. Leave and breaks are checked on review. An authorized reviewer can reopen an overtime decision while payroll for that month is open. Payroll previews and drafts include approved overtime automatically and keep the work records behind that calculation. Approval checks for changes since the draft was saved. Payslips show overtime separately. Approved sick leave stays at base pay under the company policy requested here. The system does not create an absence deduction from missed scans.

## Cases, exits and documents

Use **HR cases** for company incidents, employee grievances, employment claims and separations. Record hearing, notice, final-dues and handover evidence where applicable. A second HR custodian closes a separation after the effective date. Payroll still reviews and processes final dues as a separate monetary step. Use the existing staff access controls at the appropriate point in offboarding, and provide the certificate of service before removing portal access.

HR can print case records, process records, written outcomes and certificates of service. Employees can use **My HR documents** to download their own attendance, approved overtime and available certificates of service. Newly posted attendance is linked to the employee account at posting so a later profile link cannot transfer old records. HR can provide older unlinked records through authorized reports.

Hardware activation needs the reader model, approved supplier interface and a plant acceptance test. Include overnight shifts, network outages, missed punches, approved sick leave and overtime in the first payroll rehearsal. The timekeeping register supports one completed shift per staff member per Nairobi start date. Confirm the applicable wage order, CBA, statutory limits, and actual wage rate for each role before relying on payroll. Check the existing payroll calculation coverage for the intended month.

[Kenya Employment Act](https://kenyalaw.org/akn/ke/act/2007/11) · [Regulation of Wages (General) Order](https://kenyalaw.org/akn/ke/act/ln/1982/120/eng%402026-06-26) · [ODPC biometric data guidance](https://www.odpc.go.ke/wp-content/uploads/2025/11/ODPC-%E2%80%93-Guidance-Note-on-Biometric-Data.pdf)
