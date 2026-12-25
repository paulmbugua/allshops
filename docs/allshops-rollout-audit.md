# AllShops rollout audit

**Decision — hold general release.** All eight flyer categories have local automated coverage. A production pilot still requires staging, merchant onboarding and device acceptance.

Scope covers the A5 flyer and source baseline d80991c plus the working-tree changes. Tests used synthetic companies and isolated PostgreSQL 16 with 51 migrations. No production data, payments, tax submissions or messaging accounts were used.

## Evidence by service

Phase numbers refer to apps/api/test/phaseN.e2e.test.ts. A local pass covers the specific paths exercised. It does not certify every screen or third-party service.

| Service | Local evidence | Acceptance check before rollout |
| --- | --- | --- |
| 1. Sales and payments | Phase 3 checked barcode lookup, cash change, holds, receipt PDFs, simulated M-Pesa, payment replay, refunds, concurrent shift opening and variance approval. Phase 7 checked sync conflicts. Web IndexedDB tests covered offline storage. | Scan and print on shop equipment. Disconnect, sell, restart and reconnect. Confirm exactly one sale and one stock deduction. Verify M-Pesa cancellation, timeout and success using the intended merchant. |
| 2. Purchasing and inventory | Phases 2 and 4 exercised purchase receiving, supplier payments, purchase PDF, decimal balances, transfers, reconciliation and branch scope. | Receive a supplier invoice, transfer stock to another branch, confirm both counts and reconcile the statement. |
| 3. Customers and services | Phases 3–5 covered customer credit, repayment, loyalty, gift cards, appointment conflicts and commissions. | Issue a funded card on web and redeem on Android. Check the remaining balance and refund from a second terminal. |
| 4. Restaurants and cafés | Phase 4 covered bookings, kitchen routing, bill splitting and merging, consumption, waste, delivery and menu visibility. | Run two terminals through a table order, kitchen service, split settlement and delivery. Verify real notification delivery. |
| 5. Manufacturing and quality | Manufacturing suite exercised a purchase lot, bulk production, stamps, separate quality release, sale, transfer and recall. | Reconcile real units, outputs, excise records and recall scope with the engineer and reviewer. |
| 6. People and payroll | Phase 4, HR workforce and Labourer suites covered attendance, overtime, sick leave, payroll access, payslips, training, case files and simulated transfers. | Test actual clock hardware. Have payroll staff reconcile one period independently and verify settlement and reversals before enabling payouts. |
| 7. Finance and reports | Phases 3, 4 and 6 exercised expenses, profit, balances, shift variance, report visibility and CSV audit records. | Compare the closed day with counted cash, refunds, card slips, PayBill statement and physical stock. Test the printer. |
| 8. Branch and team controls | Phases 1, 3, 4, 6 and 8 exercised company login, role scope, menu publication, reporting and subscription limits. | Use separate company and branch logins. Test role changes, publishing and sign-out on the intended devices. |

## Changes and operating limits

- Seven forms retain their form reference through asynchronous requests, including customer payments, appointments, commission rules, expense categories, branch creation and two eTIMS forms. Confirm successful saves and failed validation in a browser.
- Shift changes now validate branch and device, serialize competing updates and commit audit entries in the same transaction. Cash totals use the user recording a payment or refund.
- Owners and administrators can issue customer-linked prepaid cards from Customers on the web. Verify external funding first. Use a unique payment reference. There is no automatic collection or till entry for issuance. Finance must reconcile funding and outstanding liabilities. Verify the customer at checkout. One card must cover the full online bill. Unused value remains available. Refunds restore the card. Never pay out a second cash refund.
- Android supports redemption, separates declined checkouts from uncertain responses and skips other companies during payment replay.
- MPESA_ACCOUNTS is an optional server secret containing a JSON object keyed by organization UUID. Each value contains strings for MPESA_MODE, MPESA_PAYBILL, MPESA_CONSUMER_KEY, MPESA_CONSUMER_SECRET and MPESA_PASSKEY. Set HTTPS API_URL. Include existing merchants when switching. A configured map disables missing or malformed entries. An absent map preserves the single-merchant setup.
- The regression runner now includes manufacturing, HR workforce and Labourer suites and reads timings from the tested build.

## Release gates

1. Rehearse backup and restore on staging. Regenerate Prisma and apply the additive customer_gift_cards migration before deploying matching clients and API. Review the older migration warnings against the target database history.
2. Rerun the complete job on stable CI. Windows processes and PostgreSQL had intermittent access violations. Individual suites were rerun. The web production build, API test compilation, eight Flutter tests and focused Dart analysis passed locally. The deployed priority0 check needs a staging tenant and token.
3. Complete the acceptance column above. Record the build, branch, role, transaction ID, expected result, actual totals and reviewer. Keep secrets and personal records out of test evidence.
4. Keep eTIMS in draft or sandbox until merchant onboarding, branch and item mapping, accepted invoices and credit notes, and applicable production authorization are verified. Local contract and key-storage checks do not prove KRA acceptance. See docs/kra-etims.md.
5. Start with one supervised branch. Pause expansion for duplicate payments, inventory mismatches, unauthorized access or unreconciled payouts. Retain the prior release and preserve all transaction and card records during rollback.

## Local verification record

These entries reflect individual runs. The restaurant rerun made the test email and SMS jobs due before invoking concurrent workers. It retained the single-submission assertions. Provider calls were simulated.

| Suite | Result |
| --- | --- |
| hr-workforce.e2e | Passed |
| labourer-role.e2e | Passed |
| manufacturing.e2e | Passed |
| paystack.e2e | Passed |
| phase3.e2e | Passed |
| phase4.e2e | Passed |
| phase5.e2e | Passed |
| phase6.e2e | Passed |
| phase7.e2e | Passed |
| phase8.e2e | Passed |
| phase9 | Passed |
| web | Passed |
| Phase 1 integration | Passed |
| Phase 2 e2e | Passed |
| eTIMS credential encryption tests | Passed |
| Contracts tests | Passed |

Changed TypeScript files passed ESLint. These results do not cover the deployed HTTP smoke test, a signed Android build or physical-device acceptance.
