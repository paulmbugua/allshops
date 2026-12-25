import 'package:allshops_mobile/core/api_client.dart';
import 'package:allshops_mobile/core/models.dart';
import 'package:allshops_mobile/features/modules/print_centre.dart';
import 'package:allshops_mobile/features/pos/payment_followup.dart';
import 'package:flutter/material.dart';
import 'package:dio/dio.dart';
import 'package:allshops_mobile/features/pos/pos_screen.dart';
import 'package:flutter_test/flutter_test.dart';

class PaymentApi implements ApiClient {
  final posts = <String>[];

  @override
  Future<T> get<T>(String path, {Map<String, dynamic>? query}) async =>
      <String, dynamic>{'enabled': true, 'active': null} as T;

  @override
  Future<T> post<T>(
    String path, {
    Object? data,
    Map<String, dynamic>? headers,
  }) async {
    posts.add(path);
    if (path.endsWith('/loyalty-award')) {
      expect(data, {'phone': '0712345678'});
      return <String, dynamic>{'memberName': 'Amina', 'points': 2} as T;
    }
    return <String, dynamic>{
          'id': 'pending',
          'status': 'PENDING',
          'amountMinor': 20000,
        }
        as T;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  test(
    'checkout separates definitive declines from uncertain network results',
    () {
      DioException failed(int status, String code) => DioException(
        requestOptions: RequestOptions(path: '/sales/checkout'),
        error: ApiFailure('Declined', status: status, code: code),
      );
      expect(checkoutDeclined(failed(409, 'GIFT_CARD_DECLINED')), isTrue);
      expect(checkoutDeclined(failed(400, 'VALIDATION_ERROR')), isTrue);
      expect(checkoutDeclined(failed(409, 'REQUEST_IN_PROGRESS')), isFalse);
      expect(checkoutDeclined(failed(503, 'NETWORK_ERROR')), isFalse);
    },
  );

  test(
    'cashiers can find the Print Centre without management reporting access',
    () {
      const cashier = Membership(
        organizationId: 'shop',
        organizationName: 'Shop',
        role: 'CASHIER',
        employeeNumber: '1',
        permissions: ['organization.read', 'sale.read'],
      );
      const restricted = Membership(
        organizationId: 'shop',
        organizationName: 'Shop',
        role: 'STAFF',
        employeeNumber: '2',
        permissions: ['organization.read'],
      );
      expect(canOpenPrintCentre(cashier), true);
      expect(canOpenPrintCentre(restricted), false);
    },
  );

  testWidgets('M-Pesa sends first and checks for confirmation separately', (
    tester,
  ) async {
    final api = PaymentApi();
    await tester.pumpWidget(
      MaterialApp(
        home: MpesaPaymentScreen(
          api: api,
          base: '/organizations/shop',
          checkout: const {'items': []},
          total: 20000,
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '0712345678');
    await tester.tap(find.text('Send payment prompt'));
    await tester.pumpAndSettle();
    expect(find.text('Check payment'), findsOneWidget);
    expect(api.posts, ['/organizations/shop/pos/mpesa']);
    await tester.tap(find.text('Check payment'));
    await tester.pumpAndSettle();
    expect(api.posts.last, '/organizations/shop/pos/mpesa/pending/check');
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('loyalty asks only for a phone and shows the enrolled name', (
    tester,
  ) async {
    final api = PaymentApi();
    await tester.pumpWidget(
      MaterialApp(
        home: SaleCompleteScreen(
          api: api,
          base: '/organizations/shop',
          canAward: true,
          canPrint: false,
          result: (
            sale: const {
              'id': 'sale',
              'totalMinor': 20000,
              'paymentStatus': 'PAID',
            },
            payer: null,
            fromCart: true,
          ),
        ),
      ),
    );
    await tester.tap(find.text('Add loyalty points'));
    await tester.pumpAndSettle();
    expect(find.byType(TextField), findsOneWidget);
    await tester.enterText(find.byType(TextField), '0712345678');
    await tester.tap(find.text('Award loyalty points'));
    await tester.pumpAndSettle();
    expect(find.text('Amina'), findsOneWidget);
    expect(find.text('2 loyalty points'), findsOneWidget);
    expect(find.text('0712345678'), findsNothing);
  });
}
