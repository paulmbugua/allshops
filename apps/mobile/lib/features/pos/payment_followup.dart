import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_client.dart';
import '../modules/print_centre.dart';
import 'pos_orders_screen.dart' show orderMoney;

typedef RegisterResult = ({
  Map<String, dynamic> sale,
  Map<String, dynamic>? payer,
  bool fromCart,
});

class MpesaPaymentScreen extends StatefulWidget {
  const MpesaPaymentScreen({
    super.key,
    required this.api,
    required this.base,
    this.checkout,
    this.total,
    this.registerIntentId,
    this.onRegisterIntent,
  });
  final ApiClient api;
  final String base;
  final Map<String, dynamic>? checkout;
  final int? total;
  final String? registerIntentId;
  final ValueChanged<String?>? onRegisterIntent;

  @override
  State<MpesaPaymentScreen> createState() => _MpesaPaymentScreenState();
}

class _MpesaPaymentScreenState extends State<MpesaPaymentScreen> {
  final phone = TextEditingController();
  Map<String, dynamic>? active;
  Timer? timer;
  int automaticChecks = 0;
  bool enabled = false, busy = true, loaded = false;
  String? startedId;
  String? error;
  String get endpoint => '${widget.base}/pos/mpesa';

  @override
  void initState() {
    super.initState();
    startedId = widget.registerIntentId;
    load();
  }

  @override
  void dispose() {
    timer?.cancel();
    phone.dispose();
    super.dispose();
  }

  Future<void> load() async {
    if (mounted) {
      setState(() {
        busy = true;
        error = null;
      });
    }
    try {
      final result = await widget.api.get<Map<String, dynamic>>(endpoint);
      if (!mounted) return;
      enabled = result['enabled'] == true;
      active = result['active'] as Map<String, dynamic>?;
      if (active == null && startedId != null) {
        active = {'id': startedId, 'status': 'REVIEW'};
      }
      loaded = true;
    } catch (cause) {
      if (mounted) {
        error = apiErrorMessage(cause);
      }
    } finally {
      if (mounted) {
        setState(() => busy = false);
        schedule();
      }
    }
  }

  void schedule() {
    timer?.cancel();
    if (automaticChecks >= 12 ||
        !['PENDING', 'SENDING'].contains(active?['status'])) {
      return;
    }
    timer = Timer(const Duration(seconds: 5), () => pay(automatic: true));
  }

  Future<void> pay({bool automatic = false}) async {
    if (busy || !mounted) return;
    final pending = active;
    if (pending == null &&
        (!enabled || widget.checkout == null || phone.text.trim().isEmpty)) {
      return;
    }
    timer?.cancel();
    if (automatic) automaticChecks++;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = pending == null
          ? await widget.api.post<Map<String, dynamic>>(
              endpoint,
              data: {
                'phone': phone.text.trim(),
                'checkout': widget.checkout,
                'expectedMinor': widget.total,
              },
            )
          : await widget.api.post<Map<String, dynamic>>(
              '$endpoint/${pending['id']}/check',
            );
      if (!mounted) return;
      if (result['sale'] case final Map<String, dynamic> sale) {
        Navigator.pop<RegisterResult>(context, (
          sale: sale,
          payer: result['payer'] as Map<String, dynamic>?,
          fromCart: startedId != null && startedId == result['id'],
        ));
        return;
      }
      active = result['status'] == 'FAILED' ? null : result;
      if (pending == null) {
        startedId = active?['id']?.toString();
        widget.onRegisterIntent?.call(startedId);
      }
      if (result['status'] == 'FAILED') {
        if (pending?['id'] == startedId) {
          startedId = null;
          widget.onRegisterIntent?.call(null);
        }
        automaticChecks = 0;
        error =
            'The request was declined or cancelled. Confirm with the customer before retrying.';
      }
    } catch (cause) {
      if (!mounted) return;
      error = apiErrorMessage(cause);
      if (pending == null) {
        try {
          final status = await widget.api.get<Map<String, dynamic>>(endpoint);
          if (mounted) {
            active = status['active'] as Map<String, dynamic>?;
            startedId = active?['id']?.toString();
            widget.onRegisterIntent?.call(startedId);
          }
        } catch (_) {
          loaded = false;
        }
      }
    } finally {
      if (mounted) {
        setState(() => busy = false);
        schedule();
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final pending = active;
    return PopScope(
      canPop: !busy,
      child: Scaffold(
        appBar: AppBar(title: const Text('M-Pesa Express')),
        body: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            if (busy) const LinearProgressIndicator(),
            if (pending?['amountMinor'] != null || widget.total != null)
              Text(
                orderMoney(pending?['amountMinor'] ?? widget.total),
                style: Theme.of(context).textTheme.headlineMedium,
              ),
            const SizedBox(height: 14),
            if (pending != null)
              Text(
                pending['status'] == 'REVIEW'
                    ? 'Payment needs review. Check PayBill before taking another payment.'
                    : 'Ask the customer to approve the prompt. AllShops checks Safaricom for confirmation.',
              )
            else if (loaded && !enabled)
              const Text(
                'Ask the business owner to configure Safaricom PayBill for M-Pesa Express.',
              )
            else if (loaded && widget.checkout == null)
              const Text('There is no pending payment for this cashier.')
            else if (loaded)
              TextField(
                controller: phone,
                enabled: !busy,
                keyboardType: TextInputType.phone,
                decoration: const InputDecoration(
                  labelText: 'Customer M-Pesa phone',
                  hintText: '07xx xxx xxx',
                ),
              ),
            if (error != null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 12),
                child: Text(
                  error!,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              ),
            if (!loaded)
              OutlinedButton(
                onPressed: busy ? null : load,
                child: const Text('Check payment setup'),
              )
            else if (pending != null || (enabled && widget.checkout != null))
              FilledButton(
                onPressed: busy ? null : () => pay(),
                child: Text(
                  pending == null ? 'Send payment prompt' : 'Check payment',
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class SaleCompleteScreen extends StatefulWidget {
  const SaleCompleteScreen({
    super.key,
    required this.api,
    required this.base,
    required this.result,
    required this.canPrint,
    required this.canAward,
  });
  final ApiClient api;
  final String base;
  final RegisterResult result;
  final bool canPrint, canAward;

  @override
  State<SaleCompleteScreen> createState() => _SaleCompleteScreenState();
}

class _SaleCompleteScreenState extends State<SaleCompleteScreen> {
  final phone = TextEditingController();
  Map<String, dynamic>? award;
  bool entering = false, busy = false;
  String? error;
  Map<String, dynamic> get sale => widget.result.sale;

  @override
  void initState() {
    super.initState();
    award = sale['loyaltyAward'] as Map<String, dynamic>?;
  }

  @override
  void dispose() {
    phone.dispose();
    super.dispose();
  }

  Future<void> save() async {
    if (busy || phone.text.trim().isEmpty) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final updated = await widget.api.post<Map<String, dynamic>>(
        '${widget.base}/sales/${sale['id']}/loyalty-award',
        data: {'phone': phone.text.trim()},
      );
      if (mounted) {
        setState(() {
          award = updated;
          entering = false;
          phone.clear();
        });
      }
    } catch (cause) {
      if (mounted) {
        setState(() => error = apiErrorMessage(cause));
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Sale complete')),
    body: ListView(
      padding: const EdgeInsets.all(20),
      children: [
        const Icon(Icons.check_circle_outline, size: 52),
        const SizedBox(height: 12),
        Text(
          orderMoney(sale['totalMinor']),
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.headlineMedium,
        ),
        Text(
          sale['invoiceNumber']?.toString() ?? '',
          textAlign: TextAlign.center,
        ),
        if ((sale['changeMinor'] as num? ?? 0) > 0)
          Text(
            'Change due ${orderMoney(sale['changeMinor'])}',
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.titleLarge,
          ),
        if (widget.result.payer case final Map<String, dynamic> payer)
          ListTile(
            leading: const Icon(Icons.verified_outlined),
            title: Text(
              payer['enrolledName']?.toString() ?? 'Customer not enrolled',
            ),
            subtitle: Text('M-Pesa received · ${payer['maskedPhone']}'),
          ),
        if (sale['fiscalStatus'] != null &&
            sale['fiscalStatus'] != 'NOT_REQUIRED')
          ListTile(title: Text('KRA eTIMS · ${sale['fiscalStatus']}')),
        if (award != null)
          ListTile(
            leading: const Icon(Icons.stars_outlined),
            title: Text('${award!['points']} loyalty points'),
            subtitle: Text(
              [
                award!['memberName'].toString(),
                if (DateTime.tryParse(award?['expiresAt']?.toString() ?? '')
                    case final expiry?)
                  'Expires ${MaterialLocalizations.of(context).formatMediumDate(expiry.toUtc().add(const Duration(hours: 3)))}',
              ].join('\n'),
            ),
          )
        else if (widget.canAward &&
            (sale['totalMinor'] as num? ?? 0) >= 10000 &&
            sale['paymentStatus'] == 'PAID')
          if (entering) ...[
            TextField(
              controller: phone,
              enabled: !busy,
              keyboardType: TextInputType.phone,
              decoration: const InputDecoration(
                labelText: 'Enrolled customer phone',
              ),
            ),
            if (error != null)
              Text(
                error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            FilledButton(
              onPressed: busy ? null : save,
              child: const Text('Award loyalty points'),
            ),
            TextButton(
              onPressed: busy
                  ? null
                  : () => setState(() {
                      entering = false;
                      error = null;
                    }),
              child: const Text('Skip loyalty'),
            ),
          ] else
            OutlinedButton.icon(
              onPressed: () => setState(() => entering = true),
              icon: const Icon(Icons.stars_outlined),
              label: const Text('Add loyalty points'),
            ),
        if (widget.canPrint)
          FilledButton.icon(
            onPressed: busy || entering
                ? null
                : () => Navigator.push(
                    context,
                    MaterialPageRoute(
                      builder: (_) => PdfDocumentScreen(
                        api: widget.api,
                        path: '${widget.base}/sales/${sale['id']}/receipt/pdf',
                        title:
                            sale['invoiceNumber']?.toString() ??
                            'Sales receipt',
                      ),
                    ),
                  ),
            icon: const Icon(Icons.receipt_long),
            label: const Text('Open receipt'),
          ),
        TextButton(
          onPressed: busy || entering ? null : () => Navigator.pop(context),
          child: const Text('Done'),
        ),
      ],
    ),
  );
}
